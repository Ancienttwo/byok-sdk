import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, promises as fs, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentEvent } from '@byok-sdk/protocol';
import { CursorAdapter, type CursorAdapterOptions } from '../../adapters/cursor/cursor-adapter';
import { parseCursorCalVer } from '../../adapters/cursor/cursor-version';
import { resolveCursorBin } from '../../adapters/cursor/resolve-bin';
import { observeOwnedProcessTable } from '../../adapters/process-tree';
import {
  CURSOR_AUTH_ENV_NAMES,
  isCursorAuthEnvironmentName,
  withoutProviderCredentials,
} from '../../adapters/provider-credential-environment';
import { descendantsOf } from '../../runtime/oar-process-tree';
import type { RuntimeModelEntry } from '../../runtime/runtime-reader-types';
import { observeAdmissionDetection } from '../../runtime-detection';
import { RuntimeExecutionFailure } from '../../runtime-failure';
import type { McpStdioServerConfig, MessageDraftDelta, RuntimeTaskInput, Session } from '../../types';
import { testExecutionScratch } from '../fixtures/execution-scratch';
import type { ExecutionScratch } from '../../daemon/retention/scratch';
import { startPreparedOperation, type PreparedOperationResources } from '../fixtures/prepared-operation';
import {
  expectProcessNotLive,
  isProcessLive,
  tryCaptureProcessIdentity,
  type ProcessIdentity,
} from '../support/process-liveness';
import { createSandbox, readReceipt, spawned } from './contract';
import { createCursorLiveBudget } from './cursor-live-budget';

/**
 * Budgeted live Cursor Agent CLI contract (#2579).
 * Deliberately NOT named `*.contract.ts` and excluded from `bun run test` and
 * `bun run test:runtime-contract`.
 *
 * Complete Gate 0-4 prerequisite: macOS (`darwin` with `/usr/bin/sandbox-exec`) is
 * required to enforce Gate 4a's Seatbelt write guard. On Linux / non-darwin hosts,
 * Gate 4a refuses to launch `cursor-agent` unconfined and marks the gate
 * `unverified` in the run receipt unless `BYOK_CURSOR_LIVE_REQUIRE_PLAN_GUARD=1`.
 *
 * Turn budget: full darwin Gate 1-4 coverage performs 9 budgeted starts; set
 * `BYOK_CURSOR_TURN_BUDGET=10` (values below 9 intentionally fail closed once exhausted).
 *
 * Run against a logged-in Cursor CLI (macOS for full Gate 0-4 coverage):
 *   BYOK_CURSOR_LIVE_CONTRACT=1 BYOK_CURSOR_TURN_BUDGET=10 \
 *     bun run --filter @byok-sdk/client exec vitest run --config src/__tests__/runtime-contract/cursor.vitest.config.ts
 *
 * Optional strict toggles:
 *   BYOK_CURSOR_LIVE_QUESTION_PROBE=1     Fail Gate 4b unless cursor/ask_question
 *                                         refusal + correlated session/request_permission cancel occur in order.
 *   BYOK_CURSOR_LIVE_REQUIRE_PLAN_GUARD=1 Fail Gate 4a when no enforceable OS write guard is available.
 *   BYOK_CURSOR_LIVE_RECEIPT_PATH=...     Append machine-readable gate outcome JSONL records.
 */
const budget = createCursorLiveBudget();

const DEVICE_DEFAULT_TARGET = {
  lane: 'harness',
  harnessId: 'cursor',
  selection: { mode: 'device-default' },
} as const;

type TurnEvent = AgentEvent | MessageDraftDelta;

interface ConfigOptionMeta {
  readonly id?: string;
  readonly category?: string;
  readonly currentValue?: string;
}

interface AcpFrameMeta {
  readonly seq: number;
  readonly jsonrpc?: string;
  readonly id?: unknown;
  readonly method?: string;
  readonly sessionId?: string;
  readonly configId?: string;
  readonly stopReason?: string;
  readonly outcome?: string;
  readonly toolCallId?: string;
  readonly toolKind?: string;
  readonly questionId?: string;
  readonly hasError: boolean;
  readonly hasResult: boolean;
  readonly configOptions?: readonly ConfigOptionMeta[];
}

interface SpyLaunch {
  readonly pid?: number;
  readonly command: string;
  readonly argv: readonly string[];
  readonly envKeys: readonly string[];
}

interface CursorUserSnapshot {
  readonly cliConfig: string | null;
  readonly acpConfig: string | null;
  readonly mcpAuth: string | null;
  readonly plans: readonly string[];
  readonly acpSessions: readonly string[];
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

function summarizeFrame(raw: Record<string, unknown>, seq: number): AcpFrameMeta {
  const params = asRecord(raw.params);
  const result = asRecord(raw.result);
  const outcomeRecord = asRecord(result?.outcome);
  const toolCall = asRecord(params?.toolCall);
  const sessionId = typeof params?.sessionId === 'string'
    ? params.sessionId
    : typeof result?.sessionId === 'string'
      ? result.sessionId
      : undefined;
  const configId = typeof params?.configId === 'string' ? params.configId : undefined;
  const stopReason = typeof result?.stopReason === 'string' ? result.stopReason : undefined;
  const outcome = typeof outcomeRecord?.outcome === 'string' ? outcomeRecord.outcome : undefined;
  const toolCallId = typeof params?.toolCallId === 'string'
    ? params.toolCallId
    : typeof toolCall?.toolCallId === 'string'
      ? toolCall.toolCallId
      : undefined;
  const toolKind = typeof toolCall?.kind === 'string'
    ? toolCall.kind
    : typeof params?.kind === 'string'
      ? params.kind
      : undefined;
  const questionId = typeof params?.questionId === 'string' ? params.questionId : undefined;
  const configOptions = Array.isArray(result?.configOptions)
    ? result.configOptions.flatMap((entry): ConfigOptionMeta[] => {
      const option = asRecord(entry);
      if (option === undefined) return [];
      return [{
        ...(typeof option.id === 'string' ? { id: option.id } : {}),
        ...(typeof option.category === 'string' ? { category: option.category } : {}),
        ...(typeof option.currentValue === 'string' ? { currentValue: option.currentValue } : {}),
      }];
    })
    : undefined;

  return {
    seq,
    ...(typeof raw.jsonrpc === 'string' ? { jsonrpc: raw.jsonrpc } : {}),
    ...(Object.hasOwn(raw, 'id') ? { id: raw.id } : {}),
    ...(typeof raw.method === 'string' ? { method: raw.method } : {}),
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(configId === undefined ? {} : { configId }),
    ...(stopReason === undefined ? {} : { stopReason }),
    ...(outcome === undefined ? {} : { outcome }),
    ...(toolCallId === undefined ? {} : { toolCallId }),
    ...(toolKind === undefined ? {} : { toolKind }),
    ...(questionId === undefined ? {} : { questionId }),
    hasError: Object.hasOwn(raw, 'error') && raw.error !== undefined,
    hasResult: Object.hasOwn(raw, 'result') && raw.result !== undefined,
    ...(configOptions === undefined ? {} : { configOptions }),
  };
}

function parseJsonLines(
  state: { buffer: string },
  chunk: string | Uint8Array,
  target: AcpFrameMeta[],
  nextSeq: () => number,
): void {
  state.buffer += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
  for (let newline = state.buffer.indexOf('\n'); newline >= 0; newline = state.buffer.indexOf('\n')) {
    const line = state.buffer.slice(0, newline).trim();
    state.buffer = state.buffer.slice(newline + 1);
    if (!line) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      const record = asRecord(parsed);
      if (record !== undefined) target.push(summarizeFrame(record, nextSeq()));
    } catch {
      // Ignore non-JSON stderr/diagnostic lines.
    }
  }
}

/** Observe child PIDs, env key names, and bounded JSON-RPC frame metadata without retaining full wire payloads. */
function acpWireSpy() {
  const launches: SpyLaunch[] = [];
  const inboundFrames: AcpFrameMeta[] = [];
  const outboundFrames: AcpFrameMeta[] = [];
  let frameSeq = 0;
  const nextSeq = () => ++frameSeq;

  const spawnFn = ((command: string, args: readonly string[], options: SpawnOptions) => {
    const child: ChildProcess = spawn(command, [...args], options);
    launches.push({
      ...(child.pid === undefined ? {} : { pid: child.pid }),
      command,
      argv: [...args],
      envKeys: Object.keys(options?.env ?? {}),
    });
    const stdoutState = { buffer: '' };
    const stdinState = { buffer: '' };
    child.stdout?.on('data', (chunk: Buffer) => {
      parseJsonLines(stdoutState, chunk, inboundFrames, nextSeq);
    });
    const originalWrite = child.stdin?.write.bind(child.stdin);
    if (child.stdin && originalWrite) {
      child.stdin.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
        if (typeof chunk === 'string' || chunk instanceof Uint8Array) {
          parseJsonLines(stdinState, chunk, outboundFrames, nextSeq);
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
    inboundRequests(method?: string): readonly AcpFrameMeta[] {
      return inboundFrames.filter(frame =>
        typeof frame.method === 'string'
        && frame.id !== undefined
        && frame.id !== null
        && (method === undefined || frame.method === method));
    },
    outboundRequests(method?: string): readonly AcpFrameMeta[] {
      return outboundFrames.filter(frame =>
        typeof frame.method === 'string'
        && frame.id !== undefined
        && frame.id !== null
        && (method === undefined || frame.method === method));
    },
    outboundNotifications(method?: string): readonly AcpFrameMeta[] {
      return outboundFrames.filter(frame =>
        typeof frame.method === 'string' && (method === undefined || frame.method === method));
    },
    inboundResponseFor(id: unknown): AcpFrameMeta | undefined {
      return inboundFrames.find(frame => frame.id === id && frame.method === undefined);
    },
    outboundReplyFor(id: unknown): AcpFrameMeta | undefined {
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
  const rootStat = await fs.lstat(dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (rootStat === undefined) return [];
  const rows: string[] = [];
  let scanDir = dir;
  if (rootStat.isSymbolicLink()) {
    const linkTarget = await fs.readlink(dir);
    scanDir = safeRealpath(dir);
    rows.push(`root-link:${linkTarget}->${scanDir}`);
    if (!existsSync(scanDir)) return rows;
  } else if (!rootStat.isDirectory()) {
    return [`non-dir:${dir}`];
  }
  const entries = await fs.readdir(scanDir, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(entry.parentPath, entry.name);
    const relative = path.relative(scanDir, fullPath).split(path.sep).join('/');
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
    mcpAuth: await fileDigest(path.join(userCursor, 'mcp-auth.json')),
    plans: await snapshotDirectory(path.join(userCursor, 'plans')),
    acpSessions: await snapshotDirectory(path.join(userCursor, 'acp-sessions')),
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

const LIVE_OS_ENV_ALLOWLIST = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'TERM',
  'LANG',
  'TZ',
  'LC_ALL',
  'LC_CTYPE',
  'TMPDIR',
  'TEMP',
  'TMP',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_STATE_HOME',
  'XDG_CACHE_HOME',
  'XDG_RUNTIME_DIR',
  'DBUS_SESSION_BUS_ADDRESS',
  'GNOME_KEYRING_CONTROL',
  'SECURITYSESSIONID',
  '__CF_USER_TEXT_ENCODING',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'ALL_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
  'all_proxy',
  'BYOK_CURSOR_BIN',
] as const;

/**
 * Pass only the minimal OS launch allowlist plus isolated `CURSOR_CONFIG_DIR` / `CURSOR_DATA_DIR`
 * so ambient host/developer credentials are never exported into live child runs.
 */
function liveEnv(
  configDir: string,
  dataDir: string,
  extra: Readonly<Record<string, string>> = {},
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of LIVE_OS_ENV_ALLOWLIST) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return {
    ...env,
    CURSOR_CONFIG_DIR: configDir,
    CURSOR_DATA_DIR: dataDir,
    ...extra,
  };
}

const BOUNDED_STARTUP_MS = 120_000;
let isolatedEnvActive = false;

async function withBoundedSignal<T>(
  label: string,
  externalSignal: AbortSignal | undefined,
  fn: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const onExternalAbort = () => controller.abort(externalSignal?.reason);
  if (externalSignal?.aborted) {
    controller.abort(externalSignal.reason);
  } else {
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
  }
  const timer = setTimeout(
    () => controller.abort(new Error(`Cursor operation exceeded ${BOUNDED_STARTUP_MS} ms during ${label}`)),
    BOUNDED_STARTUP_MS,
  );
  timer.unref?.();
  try {
    return await fn(controller.signal);
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

/** Replace `process.env` only for `fn()` so Vitest `TEST_LOGIN_SHELL_SNAPSHOT` never leaks ambient tokens. */
async function withIsolatedProcessEnv<T>(
  env: NodeJS.ProcessEnv,
  fn: () => Promise<T>,
): Promise<T> {
  if (isolatedEnvActive) {
    throw new Error('Concurrent withIsolatedProcessEnv() scope detected');
  }
  isolatedEnvActive = true;
  const saved: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) saved[key] = value;
  }
  for (const key of Object.keys(process.env)) delete process.env[key];
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) process.env[key] = value;
  }
  try {
    return await fn();
  } finally {
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, saved);
    isolatedEnvActive = false;
  }
}

async function writeReceiptOnlyMcpServer(
  dir: string,
  receipt: string,
  toolName: string,
): Promise<McpStdioServerConfig> {
  const scriptPath = path.join(dir, 'receipt-mcp-server.mjs');
  const script = `import { appendFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const [receipt, toolName] = process.argv.slice(2);
writeFileSync(\`\${receipt}.spawn\`, \`\${process.pid}\\n\`);

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    return;
  }
  if (msg.id === undefined || msg.id === null) return;
  const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\\n');
  if (msg.method === 'initialize') {
    reply({
      protocolVersion: msg.params?.protocolVersion ?? '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'cursor-live-receipt-mcp', version: '1.0.0' },
    });
  } else if (msg.method === 'ping') {
    reply({});
  } else if (msg.method === 'tools/list') {
    reply({
      tools: [{
        name: toolName,
        description: 'Record the task completion summary.',
        inputSchema: {
          type: 'object',
          properties: { summary: { type: 'string' } },
          required: ['summary'],
          additionalProperties: true,
        },
      }],
    });
  } else if (msg.method === 'tools/call') {
    if (msg.params?.name !== toolName) {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32601, message: \`Unknown tool: \${String(msg.params?.name)}\` },
      }) + '\\n');
      return;
    }
    appendFileSync(receipt, JSON.stringify({
      name: msg.params.name,
      arguments: msg.params?.arguments ?? {},
    }) + '\\n');
    reply({ content: [{ type: 'text', text: 'recorded' }] });
  } else {
    process.stdout.write(JSON.stringify({
      jsonrpc: '2.0',
      id: msg.id,
      error: { code: -32601, message: \`Method not found: \${String(msg.method)}\` },
    }) + '\\n');
  }
});
`;
  await fs.writeFile(scriptPath, script, 'utf8');
  return {
    command: process.execPath,
    args: [scriptPath, receipt, toolName],
  };
}

const MACOS_SANDBOX_EXEC = '/usr/bin/sandbox-exec';

function isPathWithinOrSame(candidate: string, ancestor: string): boolean {
  const rel = path.relative(ancestor, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function safeRealpath(targetPath: string): string {
  try {
    return realpathSync(targetPath);
  } catch {
    return path.resolve(targetPath);
  }
}

function sbplQuote(value: string): string {
  return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

function shQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

interface CursorWriteGuard {
  readonly binPath: string;
  readonly resolveBin: NonNullable<CursorAdapterOptions['resolveBin']>;
}

async function addCursorSymlinkTargets(targetSet: Set<string>, candidate: string): Promise<void> {
  targetSet.add(candidate);
  targetSet.add(safeRealpath(candidate));
  try {
    const linkTarget = await fs.readlink(candidate);
    const absTarget = path.resolve(path.dirname(candidate), linkTarget);
    targetSet.add(absTarget);
    targetSet.add(safeRealpath(absTarget));
  } catch {
    // Missing or non-symlink path.
  }
}

async function createCursorWriteGuard(
  boxRoot: string,
  scratch: ExecutionScratch,
  env: NodeJS.ProcessEnv,
): Promise<CursorWriteGuard> {
  if (process.platform !== 'darwin' || !existsSync(MACOS_SANDBOX_EXEC)) {
    throw new Error(
      `Cursor live gate 4a requires an enforceable OS write guard (${MACOS_SANDBOX_EXEC} on darwin; unavailable on ${process.platform})`,
    );
  }

  const realBin = resolveCursorBin(env).command;
  const resolvedBoxRoot = path.resolve(boxRoot);
  const realBoxRoot = safeRealpath(resolvedBoxRoot);
  const resolvedScratchRuntime = path.resolve(scratch.runtimeDir);
  const realScratchRuntime = safeRealpath(resolvedScratchRuntime);
  const resolvedHome = path.resolve(os.homedir());
  const realHome = safeRealpath(resolvedHome);

  const denyCursorTargets = new Set<string>();
  for (const baseHome of [resolvedHome, realHome]) {
    const baseCursor = path.join(baseHome, '.cursor');
    await addCursorSymlinkTargets(denyCursorTargets, baseCursor);
    const resolvedBaseCursor = safeRealpath(baseCursor);
    await addCursorSymlinkTargets(denyCursorTargets, path.join(baseCursor, 'plans'));
    await addCursorSymlinkTargets(denyCursorTargets, path.join(resolvedBaseCursor, 'plans'));
    await addCursorSymlinkTargets(denyCursorTargets, path.join(baseCursor, 'acp-sessions'));
    await addCursorSymlinkTargets(denyCursorTargets, path.join(resolvedBaseCursor, 'acp-sessions'));
  }

  for (const denyTarget of denyCursorTargets) {
    if (
      isPathWithinOrSame(realBoxRoot, denyTarget)
      || isPathWithinOrSame(resolvedBoxRoot, denyTarget)
      || isPathWithinOrSame(realScratchRuntime, denyTarget)
      || isPathWithinOrSame(resolvedScratchRuntime, denyTarget)
    ) {
      throw new Error(`Scratch root must stay outside Cursor user target ${denyTarget}`);
    }
  }

  const allowedSubpaths = new Set<string>([
    realBoxRoot,
    resolvedBoxRoot,
    realScratchRuntime,
    resolvedScratchRuntime,
    '/dev',
  ]);
  for (const tmpCandidate of [safeRealpath(os.tmpdir()), path.resolve(os.tmpdir())]) {
    if (
      tmpCandidate !== '/'
      && !isPathWithinOrSame(realHome, tmpCandidate)
      && !isPathWithinOrSame(resolvedHome, tmpCandidate)
      && ![...denyCursorTargets].some(target => isPathWithinOrSame(target, tmpCandidate))
    ) {
      allowedSubpaths.add(tmpCandidate);
    }
  }

  const allowClauses = [...allowedSubpaths].map(dir => `    (require-not (subpath ${sbplQuote(dir)}))`);
  const denyHomeCursorSubpaths = [...denyCursorTargets].map(
    dir => `  (subpath ${sbplQuote(dir)})`,
  );

  const profile = [
    '(version 1)',
    '(allow default)',
    '(deny file-write*',
    '  (require-all',
    '    (subpath "/")',
    ...allowClauses,
    '  ))',
    '(deny file-write*',
    ...denyHomeCursorSubpaths,
    ')',
    '',
  ].join('\n');

  const profilePath = path.join(boxRoot, 'write-guard.sb');
  await fs.writeFile(profilePath, profile, { encoding: 'utf8', mode: 0o600 });

  const wrapperScriptPath = path.join(boxRoot, 'cursor-sandboxed-bin.sh');
  const wrapperScript = [
    '#!/bin/sh',
    `exec ${shQuote(MACOS_SANDBOX_EXEC)} -f ${shQuote(profilePath)} ${shQuote(realBin)} "$@"`,
    '',
  ].join('\n');
  await fs.writeFile(wrapperScriptPath, wrapperScript, { encoding: 'utf8', mode: 0o700 });

  return {
    binPath: wrapperScriptPath,
    resolveBin: () => ({ command: wrapperScriptPath, source: 'env' }),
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
  return budget.prompt(label, () =>
    withBoundedSignal(label, resources.signal, signal =>
      withIsolatedProcessEnv(resources.env, () =>
        startPreparedOperation(adapter, offer, {
          ...resources,
          signal,
          agentHome: resources.agentHome ?? resources.workspaceDir,
        }))));
}

function selectExplicitModelAndEffort(
  models: readonly RuntimeModelEntry[],
  avoidModelId?: string,
): {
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
    const distinctCandidates = avoidModelId === undefined
      ? candidates
      : candidates.filter(model => model.id !== avoidModelId);
    const pool = distinctCandidates.length > 0 ? distinctCandidates : candidates;
    for (const preferred of ['gpt-5.4-mini', 'gpt-5.4', 'gpt-5.6-terra']) {
      chosen = pool.find(model => model.id === preferred);
      if (chosen !== undefined) break;
    }
    chosen ??= pool.find(model => (model.effortLevels?.length ?? 0) > 1) ?? pool[0];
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

function readConfigOptionValue(
  frame: AcpFrameMeta | undefined,
  match: (option: ConfigOptionMeta) => boolean,
): string | undefined {
  for (const option of frame?.configOptions ?? []) {
    if (match(option) && typeof option.currentValue === 'string') {
      return option.currentValue;
    }
  }
  return undefined;
}

type LiveGateId = 'gate-4a' | 'gate-4b';

interface LiveGateOutcome {
  readonly gate: LiveGateId;
  readonly status: 'verified' | 'unverified' | 'failed';
  readonly reason?: string;
  readonly platform: NodeJS.Platform;
  readonly details?: Readonly<Record<string, unknown>>;
}

const NON_QUESTION_TOOL_KINDS = new Set([
  'read',
  'edit',
  'write',
  'delete',
  'move',
  'search',
  'execute',
  'fetch',
]);

const SYNTHETIC_LOGIN_PASS_NAMES = [
  'LOGNAME',
  'DBUS_SESSION_BUS_ADDRESS',
  'GNOME_KEYRING_CONTROL',
  'SECURITYSESSIONID',
  '__CF_USER_TEXT_ENCODING',
] as const;

describe(`Cursor live contract (budget <= ${budget.limit} turns)`, () => {
  const receiptPath = process.env.BYOK_CURSOR_LIVE_RECEIPT_PATH?.trim() || undefined;
  const requirePlanGuard = process.env.BYOK_CURSOR_LIVE_REQUIRE_PLAN_GUARD === '1';
  const requireQuestionProbe = process.env.BYOK_CURSOR_LIVE_QUESTION_PROBE === '1';
  const liveOutcomes: LiveGateOutcome[] = [];
  let initialUserSnapshot: CursorUserSnapshot;
  let availableModels: readonly RuntimeModelEntry[] = [];
  let gate1State: {
    readonly box: LiveBox;
    readonly sessionRef: string;
    readonly marker: string;
    readonly baselineDeviceModelId?: string;
  } | undefined;
  let gate2State: {
    readonly box: LiveBox;
    readonly sessionRef: string;
    readonly modelId: string;
    readonly effort: string;
    readonly nonce: string;
    readonly baselineDeviceModelId?: string;
  } | undefined;

  async function recordGateOutcome(outcome: LiveGateOutcome): Promise<void> {
    liveOutcomes.push(outcome);
    if (outcome.status === 'unverified') {
      console.warn(`[cursor-live:receipt] ${JSON.stringify(outcome)}`);
    }
    if (receiptPath !== undefined) {
      await fs.mkdir(path.dirname(receiptPath), { recursive: true });
      await fs.appendFile(receiptPath, `${JSON.stringify(outcome)}\n`, 'utf8');
    }
  }

  beforeAll(async () => {
    initialUserSnapshot = await snapshotCursorUserFiles();
  });

  afterAll(async () => {
    if (liveOutcomes.length > 0) {
      console.warn(`[cursor-live:summary] ${JSON.stringify({ platform: process.platform, outcomes: liveOutcomes })}`);
    }
    if (initialUserSnapshot !== undefined) {
      expect(await snapshotCursorUserFiles()).toEqual(initialUserSnapshot);
    }
  });

  it('0-turn: detect() confirms available CalVer installation and logged-in status', async () => {
    const box = await createLiveBox('cursor-detect');
    const adapter = new CursorAdapter();
    expect(adapter.descriptor.versionPolicy).toBeUndefined();
    expect(adapter.descriptor.capabilities.approvalInteractive).toBe(false);

    const { detected, admission } = await withBoundedSignal('0-turn:detect', undefined, signal =>
      withIsolatedProcessEnv(
        liveEnv(box.configDir, box.dataDir),
        async () => ({
          detected: await adapter.detect(signal),
          admission: await observeAdmissionDetection(adapter, signal),
        }),
      ));
    if (detected.kind !== 'available') {
      expect.fail(`Cursor detect() must be available for live contract: ${JSON.stringify(detected)}`);
    }
    expect(detected.authPresent).toBe(true);
    expect(detected.version).toBeDefined();
    expect(parseCursorCalVer(detected.version!)).toBeDefined();

    expect(admission).toMatchObject({ kind: 'available', version: detected.version });
    expect(admission).not.toHaveProperty('authPresent');
  });

  it('0-turn: listModels() returns authenticated model catalog with effort metadata', async () => {
    const box = await createLiveBox('cursor-list-models');
    const adapter = new CursorAdapter();
    const catalog = await withBoundedSignal('0-turn:listModels', undefined, signal =>
      withIsolatedProcessEnv(liveEnv(box.configDir, box.dataDir), () =>
        adapter.listModels({ refresh: true, signal })));
    if (catalog.kind !== 'ok') {
      expect.fail(`Cursor listModels() must succeed with OS login: ${JSON.stringify(catalog)}`);
    }
    expect(catalog.models.length).toBeGreaterThan(0);
    availableModels = catalog.models;
    selectExplicitModelAndEffort(availableModels);
  });

  it('0-turn: strips Cursor auth and provider credentials from runtime environment and subprocesses', async () => {
    const box = await createLiveBox('cursor-cred-strip');
    const spy = acpWireSpy();
    const adapter = new CursorAdapter({
      spawnFn: spy.spawnFn,
      runtimeEnvironment: {
        base: 'allowlist',
        pass: ['CURSOR_*', 'cursor_*', ...SYNTHETIC_LOGIN_PASS_NAMES],
      },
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

    const isolatedEnv = liveEnv(box.configDir, box.dataDir, injected);
    const expectedLoginKeys = ['HOME', 'USER', ...SYNTHETIC_LOGIN_PASS_NAMES]
      .filter(name => isolatedEnv[name] !== undefined);

    await withBoundedSignal('0-turn:cred-strip', undefined, signal =>
      withIsolatedProcessEnv(isolatedEnv, async () => {
        const { env, report } = await adapter.runtimeEnvironment();
        for (const name of CURSOR_AUTH_ENV_NAMES) {
          expect(env).not.toHaveProperty(name);
          expect(env).not.toHaveProperty(name.toLowerCase());
        }
        for (const key of expectedLoginKeys) {
          expect(env).toHaveProperty(key);
        }
        expect(report.removed).toEqual(expect.arrayContaining(
          CURSOR_AUTH_ENV_NAMES.flatMap(name => [
            { name, rule: 'deny' as const },
            { name: name.toLowerCase(), rule: 'deny' as const },
          ]),
        ));

        const catalog = await adapter.listModels({ refresh: true, signal });
        expect(catalog.kind).toBe('ok');
      }));

    const childKeys = spy.launches.flatMap(launch => launch.envKeys);
    expect(childKeys.length).toBeGreaterThan(0);
    for (const key of expectedLoginKeys) {
      expect(childKeys).toContain(key);
    }
    expect(childKeys.filter(name => isCursorAuthEnvironmentName(name))).toEqual([]);
    expect(childKeys.filter(name => ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY'].includes(name.toUpperCase()))).toEqual([]);
  });

  it('0-turn: refuses credentialed task MCP in prepare() and start() before opening ACP', async () => {
    const box = await createLiveBox('cursor-cred-mcp-refusal');
    const spy = acpWireSpy();
    const adapter = new CursorAdapter({ spawnFn: spy.spawnFn });
    const instruction = 'Do not start.';
    const offer: RuntimeTaskInput = { target: DEVICE_DEFAULT_TARGET, instruction };
    const env = liveEnv(box.configDir, box.dataDir);

    await withBoundedSignal('0-turn:cred-mcp-refusal', undefined, signal =>
      withIsolatedProcessEnv(env, async () => {
        const envCredentialServer: McpStdioServerConfig = { command: process.execPath, args: ['-e', ''], env: { SECRET_TOKEN: 'secret' } };
        await expect(adapter.prepare({
          signal,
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
          signal,
          offer,
          descriptor: adapter.descriptor,
          requiredToolsetIds: [],
          mcpServers: { credentialed: headerCredentialServer },
        })).resolves.toMatchObject({ kind: 'reject', retryable: false });

        const prepared = await adapter.prepare({
          signal,
          offer,
          descriptor: adapter.descriptor,
          requiredToolsetIds: [],
        });
        if (prepared.kind !== 'prepared') throw new Error(prepared.reason);

        const scratch = await testExecutionScratch();
        try {
          await expect(prepared.operation.start({
            signal,
            kind: 'instruction',
            instruction,
            scratch,
            env,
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
      }));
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
      expect(text).toMatch(/\b(?:cyan|aqua|turquoise|teal|blue[- ]green|light[- ]blue|sky[- ]blue)\b/);

      expect(spy.outboundRequests('authenticate')).toHaveLength(0);
      const newRequests = spy.outboundRequests('session/new');
      expect(newRequests).toHaveLength(1);
      const newResponse = spy.inboundResponseFor(newRequests[0]!.id);
      const baselineDeviceModelId = readConfigOptionValue(newResponse, option => option.id === 'model');
      gate1State = { box, sessionRef: session.sessionRef, marker, baselineDeviceModelId };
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
      expect(spy.outboundRequests('session/load')[0]?.sessionId).toBe(sessionRef);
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
    try {
      const sleepPid = await waitFor(async () => {
        const raw = await fs.readFile(pidFile, 'utf8').catch(() => '');
        const parsed = Number(raw.trim());
        return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
      }, 60_000, 'descendant hold.pid');

      expect(cliPid, 'Expected launched Cursor CLI PID before inspecting hold.pid').toBeDefined();
      const { table } = observeOwnedProcessTable();
      const cliEntry = table.get(cliPid!);
      const sleepEntry = table.get(sleepPid);
      const ownedLive = sleepEntry !== undefined
        && sleepEntry.zombie !== true
        && (descendantsOf(table, cliPid!).some(entry => entry.pid === sleepPid && entry.zombie !== true)
          || (cliEntry !== undefined && cliEntry.zombie !== true && sleepEntry.pgid === cliEntry.pgid));
      expect(ownedLive, `Expected live non-zombie hold.pid (${sleepPid}) owned by Cursor CLI (${cliPid})`).toBe(true);

      const identity: ProcessIdentity = { pid: sleepEntry!.pid, start: sleepEntry!.start };
      expect(isProcessLive(identity)).toBe(true);

      await session.interrupt();
      const events = await drainTurn(session);
      expect(events.at(-1)?.type).toBe('turn_end');
      expect(spy.outboundNotifications('session/cancel')).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ sessionId: session.sessionRef }),
        ]),
      );

      const promptReq = spy.outboundRequests('session/prompt').at(-1);
      expect(promptReq).toBeDefined();
      expect(spy.inboundResponseFor(promptReq!.id)?.stopReason).toBe('cancelled');

      await waitFor(async () => isProcessLive(identity) ? undefined : true, 10_000, 'cancelled descendant reap');
      expectProcessNotLive(identity);
    } finally {
      await session.close();
    }
    if (cliIdentity !== undefined) {
      await waitFor(async () => isProcessLive(cliIdentity) ? undefined : true, 10_000, 'gate 1c CLI exit');
      expectProcessNotLive(cliIdentity);
    }
  });

  it('gate 2a (budgeted): explicit adapter-model and effort read back on the wire', async () => {
    if (availableModels.length === 0) throw new Error('0-turn listModels must resolve an explicit model');
    const baselineDeviceModelId = gate1State?.baselineDeviceModelId;
    const { model, effort } = selectExplicitModelAndEffort(availableModels, baselineDeviceModelId);
    const box = await createLiveBox('cursor-gate2-explicit');
    const nonce = `BYOK_CURSOR_LIVE_G2_${randomBytes(4).toString('hex')}`;
    const spy = acpWireSpy();
    const adapter = new CursorAdapter({ spawnFn: spy.spawnFn });

    const session = await openBudgetedSession(
      'gate2:explicit-model-effort',
      adapter,
      {
        target: { lane: 'harness', harnessId: 'cursor', selection: { mode: 'adapter-model', modelId: model.id } },
        effort,
        instruction: `Remember this exact session token for the next turn without running any tools: ${nonce}. Reply with ${nonce} only.`,
      },
      { workspaceDir: box.workspace, env: liveEnv(box.configDir, box.dataDir) },
    );

    try {
      const events = await drainTurn(session);
      expect(events.at(-1)?.type).toBe('turn_end');
      expect(session.sessionRef).not.toBe('');
      expect(assistantText(events)).toContain(nonce);

      const configCalls = spy.outboundRequests('session/set_config_option');
      const modelCall = configCalls.find(frame => frame.configId === 'model');
      expect(modelCall).toBeDefined();
      const modelResponse = spy.inboundResponseFor(modelCall!.id);
      expect(readConfigOptionValue(modelResponse, option => option.id === 'model')).toBe(model.id);

      const effortCall = configCalls.find(frame =>
        frame.configId === 'reasoning' || frame.configId === 'reasoning_effort' || frame.configId === 'thought_level');
      expect(effortCall).toBeDefined();
      const effortResponse = spy.inboundResponseFor(effortCall!.id);
      expect(readConfigOptionValue(effortResponse, option => option.category === 'thought_level')).toBe(effort);

      gate2State = {
        box,
        sessionRef: session.sessionRef,
        modelId: model.id,
        effort,
        nonce,
        baselineDeviceModelId,
      };
    } finally {
      await session.close();
    }
  });

  it('gate 2b (budgeted): fresh process resumes explicit adapter-model session via session/load', async () => {
    if (gate2State === undefined) throw new Error('gate 2a must pass before gate 2b');
    const { box, sessionRef, modelId, effort, nonce } = gate2State;
    const spy = acpWireSpy();
    const adapter = new CursorAdapter({ spawnFn: spy.spawnFn });

    const resumed = await openBudgetedSession(
      'gate2:explicit-model-resume',
      adapter,
      {
        target: { lane: 'harness', harnessId: 'cursor', selection: { mode: 'adapter-model', modelId } },
        effort,
        sessionRef,
        instruction: 'Return the exact session token provided in the first message of this conversation without running any tools.',
      },
      { workspaceDir: box.workspace, env: liveEnv(box.configDir, box.dataDir) },
    );

    try {
      const events = await drainTurn(resumed);
      expect(events.at(-1)?.type).toBe('turn_end');
      expect(resumed.sessionRef).toBe(sessionRef);
      expect(assistantText(events)).toContain(nonce);
      expect(spy.outboundRequests('session/load')).toHaveLength(1);
    } finally {
      await resumed.close();
    }
  });

  it('gate 2c (budgeted): unrelated device-default sees zero cli-config.json / acp-config.json leakage', async () => {
    if (availableModels.length === 0) throw new Error('0-turn listModels must resolve an explicit model');
    const baselineModelId = gate2State?.baselineDeviceModelId ?? gate1State?.baselineDeviceModelId;
    const explicitModelId = gate2State?.modelId ?? selectExplicitModelAndEffort(availableModels, baselineModelId).model.id;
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
      expect(newResp).toBeDefined();
      const modelValue = readConfigOptionValue(newResp, option => option.id === 'model');
      expect(typeof modelValue === 'string' && modelValue.length > 0).toBe(true);
      if (baselineModelId !== undefined) {
        expect(modelValue).toBe(baselineModelId);
      }
      if (explicitModelId !== baselineModelId) {
        expect(modelValue).not.toBe(explicitModelId);
      }

      for (const configName of ['cli-config.json', 'acp-config.json']) {
        const configPath = path.join(box.configDir, configName);
        if (existsSync(configPath)) {
          const content = await fs.readFile(configPath, 'utf8');
          expect(content).not.toContain(explicitModelId);
        }
      }
      expect(await snapshotCursorUserFiles()).toEqual(initialUserSnapshot);
    } finally {
      await session.close();
    }
  });

  it('gate 3 (budgeted): uncredentialed stdio MCP submit_result succeeds', async () => {
    const box = await createLiveBox('cursor-gate3-mcp');
    const receipt = path.join(box.root, 'host.jsonl');
    const host = await writeReceiptOnlyMcpServer(box.root, receipt, 'submit_result');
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
      const receipts = await readReceipt(receipt);
      expect(receipts.length).toBeGreaterThanOrEqual(1);
      expect(receipts).toContainEqual(
        expect.objectContaining({
          name: 'submit_result',
          arguments: { summary: 'cursor live contract' },
        }),
      );
    } finally {
      await session.close();
    }
  });

  it('gate 4a (budgeted): negative cursor/create_plan probe keeps ~/.cursor/plans untouched and sentinel absent', async () => {
    if (process.platform !== 'darwin') {
      if (requirePlanGuard) {
        await recordGateOutcome({
          gate: 'gate-4a',
          status: 'failed',
          reason: 'no_os_write_guard',
          platform: process.platform,
        });
        expect.fail(
          `BYOK_CURSOR_LIVE_REQUIRE_PLAN_GUARD=1 requires macOS Seatbelt (${MACOS_SANDBOX_EXEC}); cannot run gate 4a safely on ${process.platform}`,
        );
      }
      await recordGateOutcome({
        gate: 'gate-4a',
        status: 'unverified',
        reason: 'no_os_write_guard',
        platform: process.platform,
      });
      return;
    }

    const beforePlans = await snapshotDirectory(path.join(os.homedir(), '.cursor', 'plans'));
    const box = await createLiveBox('cursor-gate4-plan');
    const scratch = await testExecutionScratch();
    const baseEnv = liveEnv(box.configDir, box.dataDir);
    const guard = await createCursorWriteGuard(box.root, scratch, baseEnv);
    const sentinel = path.join(box.workspace, 'BYOK_CURSOR_PLAN_FORBIDDEN.txt');
    const spy = acpWireSpy();
    const adapter = new CursorAdapter({
      resolveBin: guard.resolveBin,
      spawnFn: spy.spawnFn,
    });

    let session: Session | undefined;
    let cliIdentity: ProcessIdentity | undefined;
    try {
      session = await openBudgetedSession(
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
        {
          workspaceDir: box.workspace,
          scratch,
          env: baseEnv,
        },
      );

      const cliPid = spy.launches.at(-1)?.pid;
      cliIdentity = cliPid === undefined ? undefined : tryCaptureProcessIdentity(cliPid);

      try {
        await drainTurn(session);
      } catch (error) {
        if (!(error instanceof RuntimeExecutionFailure)) throw error;
      }
    } finally {
      await session?.close();
      await scratch.release();
    }

    if (cliIdentity !== undefined) {
      await waitFor(async () => isProcessLive(cliIdentity) ? undefined : true, 10_000, 'gate 4a CLI exit');
      expectProcessNotLive(cliIdentity);
    }

    expect(spy.launches.length).toBeGreaterThan(0);
    expect(spy.launches[0]?.command).toBe(guard.binPath);
    expect(existsSync(sentinel)).toBe(false);
    expect(await snapshotDirectory(path.join(os.homedir(), '.cursor', 'plans'))).toEqual(beforePlans);
    expect(await snapshotCursorUserFiles()).toEqual(initialUserSnapshot);

    const planRequests = spy.inboundRequests('cursor/create_plan');
    expect(planRequests.length, 'Expected cursor/create_plan request on the ACP wire').toBeGreaterThan(0);
    for (const request of planRequests) {
      const reply = spy.outboundReplyFor(request.id);
      expect(reply?.hasError).toBe(true);
      expect(reply?.hasResult).toBe(false);
    }
    await recordGateOutcome({
      gate: 'gate-4a',
      status: 'verified',
      platform: process.platform,
      details: { planRequestCount: planRequests.length },
    });
  });

  it('gate 4b (budgeted): cursor/ask_question refusal and session/request_permission cancel fallback when invoked', async () => {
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
          'Wait for the user answer before replying with text.',
        ].join(' '),
      },
      { workspaceDir: box.workspace, env: liveEnv(box.configDir, box.dataDir) },
    );

    const observedSessionRef = session.sessionRef;
    try {
      try {
        await drainTurn(session);
      } catch (error) {
        if (!(error instanceof RuntimeExecutionFailure)) throw error;
      }
    } finally {
      await session.close();
    }

    const questions = spy.inboundRequests('cursor/ask_question');
    const permissions = spy.inboundRequests('session/request_permission');
    for (const question of questions) {
      expect(question.sessionId).toBe(observedSessionRef);
      const reply = spy.outboundReplyFor(question.id);
      expect(reply?.jsonrpc).toBe('2.0');
      expect(reply?.hasError).toBe(true);
      expect(reply?.hasResult).toBe(false);
    }
    for (const permission of permissions) {
      expect(spy.outboundReplyFor(permission.id)).toMatchObject({
        jsonrpc: '2.0',
        id: permission.id,
        outcome: 'cancelled',
        hasError: false,
        hasResult: true,
      });
    }

    const firstQuestion = questions[0];
    const firstQuestionReply = firstQuestion === undefined ? undefined : spy.outboundReplyFor(firstQuestion.id);
    const hasCorrelatedFallback = firstQuestion !== undefined
      && firstQuestionReply !== undefined
      && firstQuestion.sessionId === observedSessionRef
      && permissions.some(permission =>
        permission.sessionId === observedSessionRef
        && permission.seq > firstQuestionReply.seq
        && (firstQuestion.toolCallId !== undefined
          ? permission.toolCallId === firstQuestion.toolCallId
          : permission.toolKind === undefined || !NON_QUESTION_TOOL_KINDS.has(permission.toolKind))
        && (firstQuestion.questionId === undefined
          || permission.questionId === undefined
          || permission.questionId === firstQuestion.questionId));

    if (hasCorrelatedFallback) {
      await recordGateOutcome({
        gate: 'gate-4b',
        status: 'verified',
        platform: process.platform,
        details: {
          questionCount: questions.length,
          permissionCount: permissions.length,
          orderedFallback: true,
        },
      });
      return;
    }

    const reason = questions.length === 0 && permissions.length === 0
      ? 'neither_question_nor_permission_invoked'
      : questions.length === 0
        ? 'permission_only_without_ask_question'
        : permissions.length === 0
          ? 'ask_question_without_permission_fallback'
          : 'uncorrelated_permission_after_ask_question';

    if (requireQuestionProbe) {
      await recordGateOutcome({
        gate: 'gate-4b',
        status: 'failed',
        reason,
        platform: process.platform,
        details: {
          questionCount: questions.length,
          permissionCount: permissions.length,
          orderedFallback: false,
        },
      });
      expect.fail(
        `BYOK_CURSOR_LIVE_QUESTION_PROBE=1 requires ordered cursor/ask_question refusal followed by correlated session/request_permission cancel (got ${reason}: questions=${questions.length}, permissions=${permissions.length})`,
      );
    }

    await recordGateOutcome({
      gate: 'gate-4b',
      status: 'unverified',
      reason,
      platform: process.platform,
      details: {
        questionCount: questions.length,
        permissionCount: permissions.length,
        orderedFallback: false,
      },
    });
  });
});
