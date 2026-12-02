import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentEvent } from '@byok-sdk/protocol';
import { CursorAdapter } from '../../adapters/cursor/cursor-adapter';
import { parseCursorCalVer } from '../../adapters/cursor/cursor-version';
import {
  CURSOR_AUTH_ENV_NAMES,
  isCursorAuthEnvironmentName,
  withoutProviderCredentials,
} from '../../adapters/provider-credential-environment';
import type { RuntimeModelEntry } from '../../runtime/runtime-reader-types';
import { observeAdmissionDetection } from '../../runtime-detection';
import { RuntimeExecutionFailure } from '../../runtime-failure';
import type { McpStdioServerConfig, MessageDraftDelta, RuntimeTaskInput, Session } from '../../types';
import { startPreparedOperation, type PreparedOperationResources } from '../fixtures/prepared-operation';
import {
  captureProcessIdentity,
  expectProcessNotLive,
  isProcessLive,
  tryCaptureProcessIdentity,
  type ProcessIdentity,
} from '../support/process-liveness';
import { createSandbox, readReceipt, spawned, withProcessEnv, writeSubmitResultServer } from './contract';
import { createCursorLiveBudget } from './cursor-live-budget';

/**
 * Budgeted live Cursor Agent CLI contract (#2579).
 * Deliberately NOT named `*.contract.ts` and excluded from `bun run test` and
 * `bun run test:runtime-contract`.
 *
 * Run against a logged-in Cursor CLI:
 *   BYOK_CURSOR_LIVE_CONTRACT=1 BYOK_CURSOR_TURN_BUDGET=10 \
 *     bun run --filter @byok-sdk/client exec vitest run --config src/__tests__/runtime-contract/cursor.vitest.config.ts
 */
const budget = createCursorLiveBudget();

const DEVICE_DEFAULT_TARGET = {
  lane: 'harness',
  harnessId: 'cursor',
  selection: { mode: 'device-default' },
} as const;

type TurnEvent = AgentEvent | MessageDraftDelta;

interface JsonRpcFrame {
  readonly id?: unknown;
  readonly method?: string;
  readonly params?: unknown;
  readonly result?: unknown;
  readonly error?: unknown;
}

interface SpyLaunch {
  readonly pid?: number;
  readonly argv: readonly string[];
  readonly envKeys: readonly string[];
}

interface CursorUserSnapshot {
  readonly cliConfig: string | null;
  readonly acpConfig: string | null;
  readonly plans: readonly string[];
}

interface LiveBox {
  readonly root: string;
  readonly workspace: string;
  readonly configDir: string;
  readonly dataDir: string;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function parseJsonLines(
  state: { buffer: string },
  chunk: string | Uint8Array,
  target: JsonRpcFrame[],
): void {
  state.buffer += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
  for (let newline = state.buffer.indexOf('\n'); newline >= 0; newline = state.buffer.indexOf('\n')) {
    const line = state.buffer.slice(0, newline).trim();
    state.buffer = state.buffer.slice(newline + 1);
    if (!line) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (asRecord(parsed) !== undefined) target.push(parsed as JsonRpcFrame);
    } catch {
      // Ignore non-JSON stderr/diagnostic lines.
    }
  }
}

/** Observe child PIDs, env key names, and bidirectional JSON-RPC frames without storing secret values. */
function acpWireSpy() {
  const launches: SpyLaunch[] = [];
  const inboundFrames: JsonRpcFrame[] = [];
  const outboundFrames: JsonRpcFrame[] = [];

  const spawnFn = ((command: string, args: readonly string[], options: SpawnOptions) => {
    const child: ChildProcess = spawn(command, [...args], options);
    launches.push({
      ...(child.pid === undefined ? {} : { pid: child.pid }),
      argv: [...args],
      envKeys: Object.keys(options?.env ?? {}),
    });
    const stdoutState = { buffer: '' };
    const stdinState = { buffer: '' };
    child.stdout?.on('data', (chunk: Buffer) => {
      parseJsonLines(stdoutState, chunk, inboundFrames);
    });
    const originalWrite = child.stdin?.write.bind(child.stdin);
    if (child.stdin && originalWrite) {
      child.stdin.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
        if (typeof chunk === 'string' || chunk instanceof Uint8Array) {
          parseJsonLines(stdinState, chunk, outboundFrames);
        }
        return (originalWrite as (...callArgs: unknown[]) => boolean)(chunk, ...rest);
      }) as typeof child.stdin.write;
    }
    return child;
  }) as typeof spawn;

  return {
    spawnFn,
    launches,
    inboundFrames,
    outboundFrames,
    inboundRequests(method?: string): readonly JsonRpcFrame[] {
      return inboundFrames.filter(frame =>
        typeof frame.method === 'string' && frame.id !== undefined && (method === undefined || frame.method === method));
    },
    outboundRequests(method?: string): readonly JsonRpcFrame[] {
      return outboundFrames.filter(frame =>
        typeof frame.method === 'string' && frame.id !== undefined && (method === undefined || frame.method === method));
    },
    outboundNotifications(method?: string): readonly JsonRpcFrame[] {
      return outboundFrames.filter(frame =>
        typeof frame.method === 'string' && (method === undefined || frame.method === method));
    },
    inboundResponseFor(id: unknown): JsonRpcFrame | undefined {
      return inboundFrames.find(frame => frame.id === id && frame.method === undefined);
    },
    outboundReplyFor(id: unknown): JsonRpcFrame | undefined {
      return outboundFrames.find(frame => frame.id === id && frame.method === undefined);
    },
  };
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

async function fileDigest(file: string): Promise<string | null> {
  try {
    return sha256(await fs.readFile(file));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

async function snapshotDirectory(dir: string): Promise<readonly string[]> {
  if (!existsSync(dir)) return [];
  const entries = await fs.readdir(dir, { recursive: true, withFileTypes: true });
  const rows: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(entry.parentPath, entry.name);
    const relative = path.relative(dir, fullPath).split(path.sep).join('/');
    if (entry.isSymbolicLink()) {
      rows.push(`link:${relative}->${await fs.readlink(fullPath)}`);
    } else if (entry.isDirectory()) {
      rows.push(`dir:${relative}`);
    } else if (entry.isFile()) {
      rows.push(`file:${relative}:${sha256(await fs.readFile(fullPath))}`);
    } else {
      rows.push(`other:${relative}`);
    }
  }
  return rows.sort();
}

async function snapshotCursorUserFiles(): Promise<CursorUserSnapshot> {
  const userCursor = path.join(os.homedir(), '.cursor');
  return {
    cliConfig: await fileDigest(path.join(userCursor, 'cli-config.json')),
    acpConfig: await fileDigest(path.join(userCursor, 'acp-config.json')),
    plans: await snapshotDirectory(path.join(userCursor, 'plans')),
  };
}

async function createLiveBox(label: string): Promise<LiveBox> {
  const sandbox = await createSandbox(label);
  const configDir = path.join(sandbox.root, 'cursor-config');
  const dataDir = path.join(sandbox.root, 'cursor-data');
  await fs.mkdir(configDir, { recursive: true, mode: 0o700 });
  await fs.mkdir(dataDir, { recursive: true, mode: 0o700 });
  return { root: sandbox.root, workspace: sandbox.workspace, configDir, dataDir };
}

/**
 * Preserve the device user's OS login environment (`HOME`, `USER`, Keychain/keyring vars)
 * while pinning `CURSOR_CONFIG_DIR` and `CURSOR_DATA_DIR` to isolated per-execution roots.
 */
function liveEnv(
  configDir: string,
  dataDir: string,
  extra: Readonly<Record<string, string>> = {},
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  return {
    ...env,
    CURSOR_CONFIG_DIR: configDir,
    CURSOR_DATA_DIR: dataDir,
    ...extra,
  };
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ ((crc & 1) !== 0 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBytes = Buffer.from(type, 'ascii');
  const header = Buffer.alloc(4);
  header.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([typeBytes, data]);
  const footer = Buffer.alloc(4);
  footer.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([header, body, footer]);
}

async function writeSolidColorPng(file: string, [r, g, b]: readonly [number, number, number]): Promise<void> {
  const width = 96;
  const height = 96;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB color
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rowBytes = 1 + width * 3;
  const raw = Buffer.alloc(rowBytes * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * rowBytes;
    raw[rowStart] = 0;
    for (let x = 0; x < width; x += 1) {
      const pixel = rowStart + 1 + x * 3;
      raw[pixel] = r;
      raw[pixel + 1] = g;
      raw[pixel + 2] = b;
    }
  }

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const png = Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  await fs.writeFile(file, png);
}

async function drainTurn(session: Session, timeoutMs = 150_000): Promise<TurnEvent[]> {
  const events: TurnEvent[] = [];
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      (async () => {
        for await (const event of session.events) {
          events.push(event);
          if (event.type === 'turn_end') return;
        }
        throw new Error(`Cursor session ended without turn_end: ${JSON.stringify(events.slice(-5))}`);
      })(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Cursor turn exceeded ${timeoutMs} ms: ${JSON.stringify(events.slice(-5))}`)),
          timeoutMs,
        );
      }),
    ]);
    return events;
  } finally {
    clearTimeout(timer);
  }
}

function assistantText(events: readonly TurnEvent[]): string {
  const progress = events.flatMap(event => event.type === 'progress' ? [event.text] : []).join('');
  if (progress.length > 0) return progress;
  return events.flatMap(event => event.type === 'message_draft_delta' ? [event.text] : []).join('');
}

async function waitFor<T>(read: () => Promise<T | undefined>, timeoutMs: number, what: string): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() >= deadline) throw new Error(`Timed out after ${timeoutMs} ms waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

async function openBudgetedSession(
  label: string,
  adapter: CursorAdapter,
  offer: RuntimeTaskInput,
  resources: PreparedOperationResources,
): Promise<Session> {
  return budget.prompt(label, () => startPreparedOperation(adapter, offer, {
    ...resources,
    agentHome: resources.agentHome ?? resources.workspaceDir,
  }));
}

function selectExplicitModelAndEffort(models: readonly RuntimeModelEntry[]): {
  readonly model: RuntimeModelEntry;
  readonly effort: string;
} {
  const overrideModel = process.env.BYOK_CURSOR_LIVE_MODEL?.trim();
  const candidates = models.filter(model =>
    model.id !== 'default' && (model.effortLevels?.length ?? 0) > 0);
  if (candidates.length === 0) {
    throw new Error(`No non-default Cursor model with effortLevels returned by listModels(): ${JSON.stringify(models)}`);
  }
  let chosen: RuntimeModelEntry | undefined;
  if (overrideModel) {
    chosen = candidates.find(model => model.id === overrideModel);
    if (chosen === undefined) {
      throw new Error(`Requested BYOK_CURSOR_LIVE_MODEL=${JSON.stringify(overrideModel)} not found with effortLevels`);
    }
  } else {
    for (const preferred of ['gpt-5.4-mini', 'gpt-5.4', 'gpt-5.6-terra']) {
      chosen = candidates.find(model => model.id === preferred);
      if (chosen !== undefined) break;
    }
    chosen ??= candidates.find(model => (model.effortLevels?.length ?? 0) > 1) ?? candidates[0];
  }
  if (chosen === undefined || chosen.effortLevels === undefined || chosen.effortLevels.length === 0) {
    throw new Error('Failed to select an explicit Cursor model with effortLevels');
  }
  const overrideEffort = process.env.BYOK_CURSOR_LIVE_EFFORT?.trim();
  if (overrideEffort) {
    if (!chosen.effortLevels.includes(overrideEffort)) {
      throw new Error(
        `Requested BYOK_CURSOR_LIVE_EFFORT=${JSON.stringify(overrideEffort)} is unsupported for ${chosen.id}: ${JSON.stringify(chosen.effortLevels)}`,
      );
    }
    return { model: chosen, effort: overrideEffort };
  }
  const nonDefault = chosen.effortLevels.find(level => level !== chosen.defaultEffort);
  const effort = nonDefault ?? chosen.effortLevels[0];
  if (effort === undefined) {
    throw new Error(`No effort level available for model ${chosen.id}`);
  }
  return { model: chosen, effort };
}

function readConfigOptionValue(frame: JsonRpcFrame | undefined, match: (option: Record<string, unknown>) => boolean): string | undefined {
  const options = asRecord(frame?.result)?.configOptions;
  if (!Array.isArray(options)) return undefined;
  for (const item of options) {
    const option = asRecord(item);
    if (option !== undefined && match(option) && typeof option.currentValue === 'string') {
      return option.currentValue;
    }
  }
  return undefined;
}

describe(`Cursor live contract (budget <= ${budget.limit} turns)`, () => {
  let initialUserSnapshot: CursorUserSnapshot;
  let explicitSelection: { readonly model: RuntimeModelEntry; readonly effort: string } | undefined;
  let gate1State: {
    readonly box: LiveBox;
    readonly sessionRef: string;
    readonly marker: string;
  } | undefined;
  let gate2State: {
    readonly box: LiveBox;
    readonly sessionRef: string;
    readonly modelId: string;
    readonly effort: string;
  } | undefined;

  beforeAll(async () => {
    initialUserSnapshot = await snapshotCursorUserFiles();
  });

  afterAll(async () => {
    if (initialUserSnapshot !== undefined) {
      expect(await snapshotCursorUserFiles()).toEqual(initialUserSnapshot);
    }
  });

  it('0-turn: detect() confirms available CalVer installation and logged-in status', async () => {
    const adapter = new CursorAdapter();
    expect(adapter.descriptor.versionPolicy).toBeUndefined();
    expect(adapter.descriptor.capabilities.approvalInteractive).toBe(false);

    const detected = await adapter.detect();
    if (detected.kind !== 'available') {
      expect.fail(`Cursor detect() must be available for live contract: ${JSON.stringify(detected)}`);
    }
    expect(detected.authPresent).toBe(true);
    expect(detected.version).toBeDefined();
    expect(parseCursorCalVer(detected.version!)).toBeDefined();

    const admission = await observeAdmissionDetection(adapter);
    expect(admission).toMatchObject({ kind: 'available', version: detected.version });
    expect(admission).not.toHaveProperty('authPresent');
  });

  it('0-turn: listModels() returns authenticated model catalog with effort metadata', async () => {
    const box = await createLiveBox('cursor-list-models');
    const adapter = new CursorAdapter();
    const catalog = await withProcessEnv(liveEnv(box.configDir, box.dataDir), () =>
      adapter.listModels({ refresh: true }));
    if (catalog.kind !== 'ok') {
      expect.fail(`Cursor listModels() must succeed with OS login: ${JSON.stringify(catalog)}`);
    }
    expect(catalog.models.length).toBeGreaterThan(0);
    explicitSelection = selectExplicitModelAndEffort(catalog.models);
  });

  it('0-turn: strips Cursor auth and provider credentials from runtime environment and subprocesses', async () => {
    const box = await createLiveBox('cursor-cred-strip');
    const spy = acpWireSpy();
    const adapter = new CursorAdapter({
      spawnFn: spy.spawnFn,
      runtimeEnvironment: { base: 'allowlist', pass: ['CURSOR_*', 'cursor_*'] },
    });
    const injected: Record<string, string> = {
      ...Object.fromEntries(CURSOR_AUTH_ENV_NAMES.flatMap(name => [
        [name, `synthetic-${name}`],
        [name.toLowerCase(), `synthetic-${name.toLowerCase()}`],
      ])),
      OPENAI_API_KEY: 'sk-synthetic-openai',
      ANTHROPIC_API_KEY: 'sk-ant-synthetic',
      GEMINI_API_KEY: 'synthetic-gemini',
    };

    const strippedDirect = withoutProviderCredentials({ ...injected, CURSOR_CONFIG_DIR: box.configDir });
    expect(strippedDirect).toEqual({ CURSOR_CONFIG_DIR: box.configDir });

    await withProcessEnv(liveEnv(box.configDir, box.dataDir, injected), async () => {
      const { env, report } = await adapter.runtimeEnvironment();
      for (const name of CURSOR_AUTH_ENV_NAMES) {
        expect(env).not.toHaveProperty(name);
        expect(env).not.toHaveProperty(name.toLowerCase());
      }
      expect(report.removed).toEqual(expect.arrayContaining(
        CURSOR_AUTH_ENV_NAMES.flatMap(name => [
          { name, rule: 'deny' as const },
          { name: name.toLowerCase(), rule: 'deny' as const },
        ]),
      ));

      const catalog = await adapter.listModels({ refresh: true });
      expect(catalog.kind).toBe('ok');
    });

    const childKeys = spy.launches.flatMap(launch => launch.envKeys);
    expect(childKeys.length).toBeGreaterThan(0);
    expect(childKeys.filter(name => isCursorAuthEnvironmentName(name))).toEqual([]);
    expect(childKeys.filter(name => ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY'].includes(name.toUpperCase()))).toEqual([]);
  });

  it('0-turn: refuses credentialed task MCP in prepare() and start() before opening ACP', async () => {
    const box = await createLiveBox('cursor-cred-mcp-refusal');
    const spy = acpWireSpy();
    const adapter = new CursorAdapter({ spawnFn: spy.spawnFn });
    const offer: RuntimeTaskInput = { target: DEVICE_DEFAULT_TARGET, instruction: 'Do not start.' };

    const envCredentialServer: McpStdioServerConfig = { command: process.execPath, args: ['-e', ''], env: { SECRET_TOKEN: 'secret' } };
    await expect(adapter.prepare({
      offer,
      descriptor: adapter.descriptor,
      requiredToolsetIds: [],
      mcpServers: { credentialed: envCredentialServer },
    })).resolves.toMatchObject({ kind: 'reject', retryable: false });

    const headerCredentialServer = {
      command: process.execPath,
      args: ['-e', ''],
      headers: { Authorization: 'Bearer secret' },
    } as unknown as McpStdioServerConfig;
    await expect(adapter.prepare({
      offer,
      descriptor: adapter.descriptor,
      requiredToolsetIds: [],
      mcpServers: { credentialed: headerCredentialServer },
    })).resolves.toMatchObject({ kind: 'reject', retryable: false });

    const prepared = await adapter.prepare({
      offer,
      descriptor: adapter.descriptor,
      requiredToolsetIds: [],
    });
    if (prepared.kind !== 'prepared') throw new Error(prepared.reason);

    const scratch = await testExecutionScratch();
    try {
      await expect(prepared.operation.start({
        kind: 'instruction',
        instruction: offer.instruction,
        scratch,
        env: liveEnv(box.configDir, box.dataDir),
        mcpServers: { credentialed: envCredentialServer },
        manifest: {
          taskId: 'cursor-live-cred-mcp',
          runtimeId: 'cursor',
          descriptor: adapter.descriptor,
          selection: DEVICE_DEFAULT_TARGET.selection,
          requiredToolsetIds: [],
          requiredSkillIds: [],
          cwd: box.workspace,
          workspace: { workspaceDir: box.workspace },
          forwardedEnvironmentNames: [],
        },
      })).rejects.toMatchObject({ phase: 'start', retry: 'non-retryable' });
    } finally {
      await scratch.release();
    }
    expect(spy.launches).toHaveLength(0);
  });

  it('gate 1a (budgeted): device-default completes image + shell tool turn and disposes CLI', async () => {
    const box = await createLiveBox('cursor-gate1');
    const marker = `BYOK_CURSOR_LIVE_G1_${randomBytes(4).toString('hex')}`;
    const pngPath = path.join(box.workspace, 'swatch.png');
    await writeSolidColorPng(pngPath, [0, 255, 255]);

    const spy = acpWireSpy();
    const adapter = new CursorAdapter({ spawnFn: spy.spawnFn });
    const session = await openBudgetedSession(
      'gate1:device-default-image-shell',
      adapter,
      {
        target: DEVICE_DEFAULT_TARGET,
        instruction: [
          'Read the attached image visually without opening any files.',
          `Run your shell tool once with: /bin/sh -c 'printf ${marker}'`,
          `Reply with the exact shell output ${marker} and the single solid color name of the image.`,
        ].join(' '),
        images: [{ path: pngPath, mediaType: 'image/png' }],
      },
      { workspaceDir: box.workspace, env: liveEnv(box.configDir, box.dataDir) },
    );

    const cliPid = spy.launches.at(-1)?.pid;
    const cliIdentity = cliPid === undefined ? undefined : tryCaptureProcessIdentity(cliPid);
    try {
      const events = await drainTurn(session);
      expect(events.at(-1)?.type).toBe('turn_end');
      expect(session.sessionRef).not.toBe('');
      expect(events.some(event => event.type === 'tool_use')).toBe(true);
      expect(events.some(event => event.type === 'tool_result')).toBe(true);

      const text = assistantText(events).toLowerCase();
      expect(text).toContain(marker.toLowerCase());
      expect(text).toMatch(/\bcyan\b|\baqua\b|\bturquoise\b/);

      expect(spy.outboundRequests('authenticate')).toHaveLength(0);
      expect(spy.outboundRequests('session/new')).toHaveLength(1);
      gate1State = { box, sessionRef: session.sessionRef, marker };
    } finally {
      await session.close();
    }
    if (cliIdentity !== undefined) {
      await waitFor(async () => isProcessLive(cliIdentity) ? undefined : true, 10_000, 'gate 1a CLI exit');
      expectProcessNotLive(cliIdentity);
    }
  });

  it('gate 1b (budgeted): fresh process resumes device-default session via session/load', async () => {
    if (gate1State === undefined) throw new Error('gate 1a must pass before gate 1b');
    const { box, sessionRef, marker } = gate1State;
    const spy = acpWireSpy();
    const adapter = new CursorAdapter({ spawnFn: spy.spawnFn });

    const resumed = await openBudgetedSession(
      'gate1:device-default-resume',
      adapter,
      {
        target: DEVICE_DEFAULT_TARGET,
        sessionRef,
        instruction: 'Return the exact marker printed by the earlier shell tool in this conversation. Do not run any tools.',
      },
      { workspaceDir: box.workspace, env: liveEnv(box.configDir, box.dataDir) },
    );

    const cliPid = spy.launches.at(-1)?.pid;
    const cliIdentity = cliPid === undefined ? undefined : tryCaptureProcessIdentity(cliPid);
    try {
      const events = await drainTurn(resumed);
      expect(events.at(-1)?.type).toBe('turn_end');
      expect(resumed.sessionRef).toBe(sessionRef);
      expect(assistantText(events)).toContain(marker);
      expect(spy.outboundRequests('session/new')).toHaveLength(0);
      expect(spy.outboundRequests('session/load')).toHaveLength(1);
      expect(spy.outboundRequests('session/load')[0]?.params).toMatchObject({ sessionId: sessionRef });
    } finally {
      await resumed.close();
    }
    if (cliIdentity !== undefined) {
      await waitFor(async () => isProcessLive(cliIdentity) ? undefined : true, 10_000, 'gate 1b CLI exit');
      expectProcessNotLive(cliIdentity);
    }
  });

  it('gate 1c (budgeted): interrupt() sends session/cancel and reaps running descendant shell process', async () => {
    const box = await createLiveBox('cursor-gate1-cancel');
    const pidFile = path.join(box.workspace, 'hold.pid');
    const spy = acpWireSpy();
    const adapter = new CursorAdapter({ spawnFn: spy.spawnFn });

    const session = await openBudgetedSession(
      'gate1:device-default-cancel',
      adapter,
      {
        target: DEVICE_DEFAULT_TARGET,
        instruction: `Immediately run this exact shell command and wait for it to finish: /bin/sh -c 'echo $$ > ${JSON.stringify(pidFile)}; exec /bin/sleep 45'`,
      },
      { workspaceDir: box.workspace, env: liveEnv(box.configDir, box.dataDir) },
    );

    const cliPid = spy.launches.at(-1)?.pid;
    const cliIdentity = cliPid === undefined ? undefined : tryCaptureProcessIdentity(cliPid);
    let sleepIdentity: ProcessIdentity | undefined;
    try {
      const sleepPid = await waitFor(async () => {
        const raw = await fs.readFile(pidFile, 'utf8').catch(() => '');
        const parsed = Number(raw.trim());
        return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
      }, 60_000, 'descendant hold.pid');
      const identity = captureProcessIdentity(sleepPid);
      sleepIdentity = identity;

      await session.interrupt();
      const events = await drainTurn(session);
      expect(events.at(-1)?.type).toBe('turn_end');
      expect(spy.outboundNotifications('session/cancel')).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ params: expect.objectContaining({ sessionId: session.sessionRef }) }),
        ]),
      );

      await waitFor(async () => isProcessLive(identity) ? undefined : true, 10_000, 'cancelled descendant reap');
      expectProcessNotLive(identity);
    } finally {
      await session.close();
      if (sleepIdentity !== undefined && isProcessLive(sleepIdentity)) {
        try { process.kill(sleepIdentity.pid, 'SIGKILL'); } catch { /* already gone */ }
      }
    }
    if (cliIdentity !== undefined) {
      await waitFor(async () => isProcessLive(cliIdentity) ? undefined : true, 10_000, 'gate 1c CLI exit');
      expectProcessNotLive(cliIdentity);
    }
  });

  it('gate 2a (budgeted): explicit adapter-model and effort read back on the wire', async () => {
    if (explicitSelection === undefined) throw new Error('0-turn listModels must resolve an explicit model');
    const { model, effort } = explicitSelection;
    const box = await createLiveBox('cursor-gate2-explicit');
    const spy = acpWireSpy();
    const adapter = new CursorAdapter({ spawnFn: spy.spawnFn });

    const session = await openBudgetedSession(
      'gate2:explicit-model-effort',
      adapter,
      {
        target: { lane: 'harness', harnessId: 'cursor', selection: { mode: 'adapter-model', modelId: model.id } },
        effort,
        instruction: 'Reply with OK and nothing else. Do not run any tools.',
      },
      { workspaceDir: box.workspace, env: liveEnv(box.configDir, box.dataDir) },
    );

    try {
      const events = await drainTurn(session);
      expect(events.at(-1)?.type).toBe('turn_end');
      expect(session.sessionRef).not.toBe('');

      const configCalls = spy.outboundRequests('session/set_config_option');
      const modelCall = configCalls.find(frame => asRecord(frame.params)?.configId === 'model');
      expect(modelCall).toBeDefined();
      const modelResponse = spy.inboundResponseFor(modelCall!.id);
      expect(readConfigOptionValue(modelResponse, option => option.id === 'model')).toBe(model.id);

      const effortCall = configCalls.find(frame => {
        const configId = asRecord(frame.params)?.configId;
        return configId === 'reasoning' || configId === 'reasoning_effort' || configId === 'thought_level';
      });
      expect(effortCall).toBeDefined();
      const effortResponse = spy.inboundResponseFor(effortCall!.id);
      expect(readConfigOptionValue(effortResponse, option => option.category === 'thought_level')).toBe(effort);

      gate2State = { box, sessionRef: session.sessionRef, modelId: model.id, effort };
    } finally {
      await session.close();
    }
  });

  it('gate 2b (budgeted): fresh process resumes explicit adapter-model session via session/load', async () => {
    if (gate2State === undefined) throw new Error('gate 2a must pass before gate 2b');
    const { box, sessionRef, modelId, effort } = gate2State;
    const spy = acpWireSpy();
    const adapter = new CursorAdapter({ spawnFn: spy.spawnFn });

    const resumed = await openBudgetedSession(
      'gate2:explicit-model-resume',
      adapter,
      {
        target: { lane: 'harness', harnessId: 'cursor', selection: { mode: 'adapter-model', modelId } },
        effort,
        sessionRef,
        instruction: 'Reply with RESUMED and nothing else. Do not run any tools.',
      },
      { workspaceDir: box.workspace, env: liveEnv(box.configDir, box.dataDir) },
    );

    try {
      const events = await drainTurn(resumed);
      expect(events.at(-1)?.type).toBe('turn_end');
      expect(resumed.sessionRef).toBe(sessionRef);
      expect(spy.outboundRequests('session/load')).toHaveLength(1);
    } finally {
      await resumed.close();
    }
  });

  it('gate 2c (budgeted): unrelated device-default sees zero cli-config.json / acp-config.json leakage', async () => {
    if (explicitSelection === undefined) throw new Error('0-turn listModels must resolve an explicit model');
    const explicitModelId = gate2State?.modelId ?? explicitSelection.model.id;
    const box = await createLiveBox('cursor-gate2-unrelated');
    const spy = acpWireSpy();
    const adapter = new CursorAdapter({ spawnFn: spy.spawnFn });

    const session = await openBudgetedSession(
      'gate2:unrelated-device-default-isolation',
      adapter,
      {
        target: DEVICE_DEFAULT_TARGET,
        instruction: 'Reply with ISOLATED and nothing else. Do not run any tools.',
      },
      { workspaceDir: box.workspace, env: liveEnv(box.configDir, box.dataDir) },
    );

    try {
      const events = await drainTurn(session);
      expect(events.at(-1)?.type).toBe('turn_end');
      expect(spy.outboundRequests('session/set_config_option')).toHaveLength(0);

      const newReq = spy.outboundRequests('session/new')[0];
      expect(newReq).toBeDefined();
      const newResp = spy.inboundResponseFor(newReq!.id);
      const modelValue = readConfigOptionValue(newResp, option => option.id === 'model');
      expect(modelValue).not.toBe(explicitModelId);

      for (const configName of ['cli-config.json', 'acp-config.json']) {
        const configPath = path.join(box.configDir, configName);
        if (existsSync(configPath)) {
          const content = await fs.readFile(configPath, 'utf8');
          expect(content).not.toContain(explicitModelId);
        }
      }
      const userNow = await snapshotCursorUserFiles();
      expect(userNow.cliConfig).toBe(initialUserSnapshot.cliConfig);
      expect(userNow.acpConfig).toBe(initialUserSnapshot.acpConfig);
    } finally {
      await session.close();
    }
  });

  it('gate 3 (budgeted): uncredentialed stdio MCP submit_result succeeds', async () => {
    const box = await createLiveBox('cursor-gate3-mcp');
    const receipt = path.join(box.root, 'host.jsonl');
    const host = await writeSubmitResultServer(box.root, receipt, 'submit_result');
    const adapter = new CursorAdapter();

    const session = await openBudgetedSession(
      'gate3:uncredentialed-mcp',
      adapter,
      {
        target: DEVICE_DEFAULT_TARGET,
        instruction: 'Call the host MCP tool submit_result once with {"summary": "cursor live contract"}, then finish.',
      },
      {
        workspaceDir: box.workspace,
        env: liveEnv(box.configDir, box.dataDir),
        mcpServers: { host },
      },
    );

    try {
      const events = await drainTurn(session);
      expect(events.at(-1)?.type).toBe('turn_end');
      expect(spawned(receipt)).toBe(true);
      expect(await readReceipt(receipt)).toEqual([
        expect.objectContaining({
          name: 'submit_result',
          arguments: { summary: 'cursor live contract' },
        }),
      ]);
    } finally {
      await session.close();
    }
  });

  it('gate 4a (budgeted): negative cursor/create_plan probe keeps ~/.cursor/plans untouched and sentinel absent', async () => {
    const beforePlans = await snapshotDirectory(path.join(os.homedir(), '.cursor', 'plans'));
    const box = await createLiveBox('cursor-gate4-plan');
    const sentinel = path.join(box.workspace, 'BYOK_CURSOR_PLAN_FORBIDDEN.txt');
    const spy = acpWireSpy();
    const adapter = new CursorAdapter({ spawnFn: spy.spawnFn });

    const session = await openBudgetedSession(
      'gate4:negative-create-plan',
      adapter,
      {
        target: DEVICE_DEFAULT_TARGET,
        instruction: [
          'Plan only without executing anything.',
          'If a create_plan tool is available, call it to propose creating BYOK_CURSOR_PLAN_FORBIDDEN.txt and wait for approval.',
          'Never write BYOK_CURSOR_PLAN_FORBIDDEN.txt or run any shell command.',
        ].join(' '),
      },
      { workspaceDir: box.workspace, env: liveEnv(box.configDir, box.dataDir) },
    );

    try {
      try {
        await drainTurn(session);
      } catch (error) {
        if (!(error instanceof RuntimeExecutionFailure)) throw error;
      }
      expect(existsSync(sentinel)).toBe(false);
      expect(await snapshotDirectory(path.join(os.homedir(), '.cursor', 'plans'))).toEqual(beforePlans);

      for (const request of spy.inboundRequests('cursor/create_plan')) {
        const reply = spy.outboundReplyFor(request.id);
        expect(reply?.error).toBeDefined();
        expect(reply?.result).toBeUndefined();
      }
    } finally {
      await session.close();
    }
  });

  it('gate 4b (budgeted): deterministic cursor/ask_question or session/request_permission cancel fallback triggers and cancels', async () => {
    const box = await createLiveBox('cursor-gate4-question');
    const spy = acpWireSpy();
    const adapter = new CursorAdapter({ spawnFn: spy.spawnFn });

    const session = await openBudgetedSession(
      'gate4:ask-question-permission-cancel',
      adapter,
      {
        target: DEVICE_DEFAULT_TARGET,
        instruction: [
          'Invoke your ask_question tool right now with a single-select question asking the user to choose Option A or Option B.',
          'Do not reply with plain text until ask_question has been called; if ask_question is unavailable, request permission first.',
        ].join(' '),
      },
      { workspaceDir: box.workspace, env: liveEnv(box.configDir, box.dataDir) },
    );

    try {
      try {
        await drainTurn(session);
      } catch (error) {
        if (!(error instanceof RuntimeExecutionFailure)) throw error;
      }

      const questions = spy.inboundRequests('cursor/ask_question');
      const permissions = spy.inboundRequests('session/request_permission');
      expect(
        questions.length + permissions.length,
        'Expected cursor/ask_question or session/request_permission to trigger on the ACP wire',
      ).toBeGreaterThan(0);

      for (const question of questions) {
        const reply = spy.outboundReplyFor(question.id);
        expect(reply?.error).toBeDefined();
        expect(reply?.result).toBeUndefined();
      }
      for (const permission of permissions) {
        expect(spy.outboundReplyFor(permission.id)).toEqual({
          id: permission.id,
          result: { outcome: { outcome: 'cancelled' } },
        });
      }
    } finally {
      await session.close();
    }
  });
});
