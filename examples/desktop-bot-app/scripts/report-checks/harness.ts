/**
 * The report checks of ADR-056 D14.4, for any composed Host: attach the fixture data toolset, run each scenario's
 * Turns in a new Bot through the k8 bridge handlers, and record what happened. The CLI (`cli.ts`) runs it on a Host
 * with the real runtime adapters; `report-checks.test.ts` runs it on a Host whose runtime is a scripted stub.
 *
 * Every fact comes from a product read: `board.view` and `thread.report` for widgets and reports, the daemon's in-process task
 * MCP observation index for the widget and data tool calls with their MCP identity (the desktop egress policy keeps
 * only the latest activity value, so `activity.card` is no call record), and `settings.device` for the engine's version
 * and login state. Nothing here reads a credential.
 */
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Daemon, DaemonTaskMcpObservation, HostMcpToolRule, McpToolsetConfig } from '@byok-sdk/client';
import { redactSecrets } from '@byok-sdk/protocol';
import type { ReportPayload } from '@byok-sdk/protocol/report-layout';
import type { ComposedDomains } from '../../src/host/domains.ts';
import type { ConversationItem } from '../../src/host/conversation/view.ts';
import type { ProductReservedToolsetSpec } from '../../src/host/permissions/types.ts';
import type { RuntimeView } from '../../src/host/settings/types.ts';
import {
  COMPOSE_REPORT_TOOL, PATCH_REPORT_TOOL, READ_REPORT_TOOL, RENDER_WIDGET_TOOL, WIDGET_TOOLSET_ID,
  type WidgetServerCommand,
} from '../../src/host/widgets/protocol.ts';
import { FIXTURE_DATASET, FIXTURE_TOOLS, FIXTURE_TOOLSET_ID } from './fixture-data.ts';
import scenarioFile from './scenarios.json' with { type: 'json' };
import type { ToolBytes, ToolsListMeasurement } from './tools-list.ts';

export type Handlers = ComposedDomains['handlers'];
export type ObservationSource = Pick<Daemon, 'readTaskMcpObservations' | 'waitForTaskMcpObservations'>;
export type Locale = 'en' | 'zh-Hans';
export const LOCALES: readonly Locale[] = ['en', 'zh-Hans'];
export type CheckMode = 'widget' | 'surface';
export const CHECK_MODES: readonly CheckMode[] = ['widget', 'surface'];
export const isCheckMode = (value: string): value is CheckMode => (CHECK_MODES as readonly string[]).includes(value);

/** Reserved toolset and server id for ADR-068 S0b surface smoke mode (replaces `byok-desktop-widgets`). */
export const SURFACE_TOOLSET_ID = 'byok-desktop-surfaces';
export const SURFACE_TOOLS = ['create_surface', 'edit_surface', 'read_surface', 'list_surfaces'] as const;
export type SurfaceToolName = (typeof SURFACE_TOOLS)[number];

export interface Section13Baseline {
  readonly source: 'docs/researches/2026-12-04-d13-real-model-checks.md#13.1';
  readonly model: string;
  readonly calls: number;
  readonly failures: number;
  /** Published 2-decimal §13 gate rate (`#2973#issuecomment-7553024297`). */
  readonly passRate: number;
}

/**
 * Authoritative D14 §13 per-call validation pass-rate baselines (`origin/main @ fb52fc6ea`,
 * recomputed in `#2973#issuecomment-7553024297` over `render_widget` + `compose_report`,
 * excluding allow-list number refusals and snapshot-reference refusals).
 */
export const SECTION_13_BASELINES: Readonly<Record<EngineId, Section13Baseline>> = {
  claude: { source: 'docs/researches/2026-12-04-d13-real-model-checks.md#13.1', model: 'opus', calls: 44, failures: 0, passRate: 1.0 },
  codex: { source: 'docs/researches/2026-12-04-d13-real-model-checks.md#13.1', model: 'gpt-6.2-sol', calls: 67, failures: 5, passRate: 0.93 },
  pi: { source: 'docs/researches/2026-12-04-d13-real-model-checks.md#13.1', model: 'magpie/group/deepseek-v4.1-flash', calls: 59, failures: 15, passRate: 0.75 },
};

/** Content and snapshot-reference refusal codes excluded from validation failure counts on both sides. */
export const EXCLUDED_VALIDATION_REFUSAL_CODES: ReadonlySet<string> = new Set([
  'REPORT_NARRATIVE_UNSUPPORTED_NUMBER',
  'SNAPSHOT_REF_UNRESOLVED',
  'SNAPSHOT_REF_AMBIGUOUS',
  'BINDING_UNRESOLVED',
  'BINDING_AMBIGUOUS',
  'NARRATIVE_UNSUPPORTED_NUMBER',
]);

export interface Scenario {
  readonly id: string;
  readonly title: string;
  readonly turns: readonly Readonly<Record<Locale, string>>[];
}
export const SCENARIOS: readonly Scenario[] = scenarioFile.scenarios;
export const SCENARIO_REVISION: number = scenarioFile.revision;

/**
 * The engines the checks run (ADR-056 D14.4): the runtimes whose MCP tool events reach the observation index in the
 * canonical shape, so their finance widgets can pin snapshots. `model` is the k8 catalog id of the engine's
 * `device-default` entry. The rest is what an operator must provide; the doc copies it.
 */
export const ENGINES = {
  claude: {
    model: 'claude', binEnv: 'BYOK_CLAUDE_BIN',
    binary: 'the claude CLI (Claude Code) on the login-shell PATH, or BYOK_CLAUDE_BIN; qualified 2.1.336',
    credential: 'a Claude Code login (claude auth login), or ANTHROPIC_API_KEY exported by the login shell',
  },
  codex: {
    model: 'codex', binEnv: 'BYOK_CODEX_BIN',
    binary: 'the codex CLI 0.48.0 or later on the login-shell PATH, or BYOK_CODEX_BIN; qualified 0.174.0',
    credential: 'a Codex login (codex login), or OPENAI_API_KEY exported by the login shell',
  },
  pi: {
    model: 'pi', binEnv: 'BYOK_PI_BIN',
    binary: '@earendil-works/pi-coding-agent 1.8.0, installed with @byok-sdk/client, or BYOK_PI_BIN',
    credential: "Pi's own provider login: ~/.pi/agent/auth.json or the provider key exported by the login shell, and defaultProvider and defaultModel in ~/.pi/agent/settings.json",
  },
} as const;
export type EngineId = keyof typeof ENGINES;
export const isEngine = (value: string): value is EngineId => Object.hasOwn(ENGINES, value);

const here = (file: string) => fileURLToPath(new URL(file, import.meta.url));

/** The widget MCP server as the Host tests start it: plain Node on the sources, so it proves it needs no Host code. */
export function widgetServerCommand(): WidgetServerCommand {
  const entry = pathToFileURL(here('../../src/host/widgets/mcp-server.ts')).href;
  return {
    command: process.execPath,
    args: ['--input-type=module', '-e', `import { runWidgetMcpServer } from ${JSON.stringify(entry)}; process.exit(await runWidgetMcpServer(process.argv.slice(1)));`],
  };
}

/** The S0b stub surface MCP server: plain Node on `test/s0b/stub-mcp-server.ts` (no strict mode, `validate-catalog.ts` only). */
export function surfaceServerCommand(stateFile?: string): WidgetServerCommand {
  return {
    command: process.execPath,
    args: [here('../../test/s0b/stub-mcp-server.ts'), ...(stateFile === undefined ? [] : ['--state', stateFile])],
  };
}

/** Reserved product toolset attaching the S0b surface stub server to every Bot in place of `byok-desktop-widgets`. */
export function surfaceProductToolset(stateFile?: string): ProductReservedToolsetSpec {
  return {
    id: SURFACE_TOOLSET_ID,
    label: 'Surface tools (S0b)',
    attachment: 'all_bots',
    allowWithoutAsking: true,
    config: {
      exposure: 'direct',
      mcpServers: {
        [SURFACE_TOOLSET_ID]: {
          ...surfaceServerCommand(stateFile),
          approveTools: [...SURFACE_TOOLS],
        },
      },
    },
  };
}

/** The fixture data toolset. Codex exposes only the tools that `approveTools` lists, so it lists all of them. */
export function fixtureToolset(): McpToolsetConfig {
  return {
    exposure: 'direct',
    mcpServers: { [FIXTURE_TOOLSET_ID]: { command: process.execPath, args: [here('./fixture-mcp.ts')], approveTools: FIXTURE_TOOLS.map(({ name }) => name) } },
  };
}

/** The scenario's own fixture data tools only read static data (ADR-058 D1). */
export const fixtureMcpToolRules: readonly HostMcpToolRule[] = FIXTURE_TOOLS.map(({ name }) => ({
  server: FIXTURE_TOOLSET_ID, tool: name, access: 'read', decision: 'allow',
}));

// Preflight

export interface Preflight {
  readonly ok: boolean;
  readonly runtime?: RuntimeView;
  /** What stops the run, each naming what to provide. */
  readonly problems: readonly string[];
  /** What the Host cannot check before a Turn. */
  readonly unverified: readonly string[];
}

export interface PreflightOptions {
  /** When true, treat an unprobed login (`authPresent === undefined`) as a hard failure rather than a warning. */
  readonly requireVerifiedAuth?: boolean;
}

/** The engine's detection, with its login probe (`settings.device` with `checkAuth`), and its k8 catalog entry. */
export async function preflight(handlers: Handlers, engine: EngineId, options: PreflightOptions = {}): Promise<Preflight> {
  const spec = ENGINES[engine];
  const device = await handlers['settings.device']({ checkAuth: true });
  const runtime = device.runtimes.find(({ id }) => id === engine);
  const models = (await handlers['board.view']({ botId: null, threadId: null })).models;
  const choice = models.find(({ id }) => id === spec.model);
  const problems: string[] = [];
  const unverified: string[] = [];
  if (choice === undefined) problems.push(`The Host has no ${spec.model} model entry`);
  else if (!choice.mcpToolsets) problems.push(`The ${engine} runtime does not take MCP toolsets`);
  if (runtime === undefined || !runtime.present) {
    problems.push(`Missing binary for ${engine}: ${spec.binary}${runtime?.reason === undefined ? '' : ` (detection: ${runtime.reason})`}`);
  } else {
    if (runtime.verdict === 'block') problems.push(`The ${engine} version ${runtime.version ?? 'unknown'} is blocked by the SDK version policy`);
    if (runtime.authPresent === false) problems.push(`Missing credential for ${engine}: ${spec.credential}`);
    if (runtime.authPresent === undefined) {
      const message = `The Host did not verify the ${engine} login; provide ${spec.credential}`;
      if (options.requireVerifiedAuth) problems.push(message);
      else unverified.push(`The Host does not probe the ${engine} login; a Turn fails without ${spec.credential}`);
    }
  }
  return { ok: problems.length === 0, ...(runtime === undefined ? {} : { runtime }), problems, unverified };
}

// Setup

/** Saves the fixture toolset, admitted for Bots; answers the registry revision that a Bot selection names. */
export async function attachFixtureToolset(handlers: Handlers): Promise<string> {
  const { revision } = await handlers['settings.toolsets'](undefined);
  const saved = await handlers['settings.saveToolset']({ id: FIXTURE_TOOLSET_ID, config: fixtureToolset(), expectedRevision: revision });
  if (!saved.ok) throw new Error(`The fixture toolset was refused: ${saved.code}`);
  return saved.registry.revision;
}

/** A new Bot on the engine's device-default entry, with the fixture toolset selected. */
export async function createCheckBot(handlers: Handlers, engine: EngineId, toolsetsRevision: string, label: string): Promise<string> {
  const id = `check-${randomUUID()}`;
  const refused = await handlers['bot.save']({
    id, name: `Report check ${label}`, role: 'Research analyst', persona: 'Writes concise research reports from the data tools.',
    model: ENGINES[engine].model, toolsets: [FIXTURE_TOOLSET_ID], toolsetsRevision,
  });
  if (refused !== null) throw new Error(`The check Bot was refused: ${refused.code}: ${refused.message}`);
  return id;
}

// One Turn

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>(resolve => {
  const timer = setTimeout(done, ms);
  function done() { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); }
  signal?.addEventListener('abort', done, { once: true });
});

/**
 * Copies a task's observation index while it is active. The daemon clears it at teardown, so the copy is what the
 * index held at its last wake before the end; `closed` says the follower saw that end.
 */
function followObservations(source: ObservationSource, taskId: string, stop: AbortSignal) {
  const state = { entries: [] as DaemonTaskMcpObservation[], active: false, incomplete: false, closed: false };
  const done = (async () => {
    while (!stop.aborted) {
      const read = source.readTaskMcpObservations(taskId);
      if (read.status === 'active') {
        state.active = true;
        state.entries.push(...read.entries.slice(state.entries.length).map(entry => structuredClone(entry)));
        await source.waitForTaskMcpObservations(taskId, read.revision, stop).catch(() => undefined);
        continue;
      }
      if (read.status === 'incomplete') state.incomplete = true;
      if (state.active) {
        state.closed = true;
        return;
      }
      await sleep(100, stop);
    }
  })();
  return { state, done };
}

export interface McpCall {
  readonly server: string;
  readonly tool: string;
  readonly toolCallId?: string;
  readonly input?: unknown;
  /** `ok` with the widget or report id, `refused` with the Host's refusal, or the data tool's plain outcome. */
  readonly outcome: 'ok' | 'refused' | 'error' | 'no_result' | 'payload_omitted';
  readonly value?: unknown;
  readonly refusal?: Refusal;
  /** For `error`: the result's text when it carries no Host refusal body, at most {@link ERROR_TEXT_MAX} characters. */
  readonly errorText?: string;
}

export const ERROR_TEXT_MAX = 500;

export interface Refusal {
  readonly tool: string;
  readonly code: string;
  /** The Host's `reason`: the L1 or `block_ref_*` rule of a report refusal, the keyword of a widget refusal. */
  readonly rule: string;
  readonly pointer?: string;
  /** The model's own number, for `REPORT_NARRATIVE_UNSUPPORTED_NUMBER`. */
  readonly token?: string;
  /** The Host's current revision, for `REPORT_REV_CONFLICT`. */
  readonly currentRev?: number;
  readonly message?: string;
}

const TOKEN = /^No cited block shows the number (.+); write only numbers that the cited blocks display$/s;

function decodeOutput(output: unknown): unknown {
  if (typeof output !== 'object' || output === null) return undefined;
  const { structuredContent, content } = output as { structuredContent?: unknown; content?: unknown };
  if (structuredContent !== undefined) return structuredContent;
  const [item] = Array.isArray(content) ? content : [];
  if (typeof item !== 'object' || item === null || typeof (item as { text?: unknown }).text !== 'string') return undefined;
  try {
    return JSON.parse((item as { text: string }).text) as unknown;
  } catch {
    return undefined;
  }
}

/** The text items of a tool result, joined: what an engine shows the model for an error that is not a Host refusal. */
function errorTextOf(output: unknown): string | undefined {
  if (typeof output !== 'object' || output === null) return undefined;
  const { content } = output as { content?: unknown };
  if (!Array.isArray(content)) return undefined;
  const text = content.flatMap(item => (typeof item === 'object' && item !== null && typeof (item as { text?: unknown }).text === 'string' ? [(item as { text: string }).text] : [])).join('\n');
  return text === '' ? undefined : text.slice(0, ERROR_TEXT_MAX);
}

function refusalOf(tool: string, body: unknown): Refusal | undefined {
  if (typeof body !== 'object' || body === null || typeof (body as { error?: unknown }).error !== 'string') return undefined;
  const { error, reason, issues, currentRev } = body as {
    error: string; reason?: unknown; issues?: { pointer?: unknown; message?: unknown }[]; currentRev?: unknown;
  };
  const issue = Array.isArray(issues) ? issues[0] : undefined;
  const message = typeof issue?.message === 'string' ? issue.message : undefined;
  const token = error === 'REPORT_NARRATIVE_UNSUPPORTED_NUMBER' && message !== undefined ? TOKEN.exec(message)?.[1] : undefined;
  return {
    tool, code: error, rule: typeof reason === 'string' ? reason : '',
    ...(typeof issue?.pointer === 'string' ? { pointer: issue.pointer } : {}),
    ...(token === undefined ? {} : { token }),
    ...(typeof currentRev === 'number' ? { currentRev } : {}),
    ...(message === undefined ? {} : { message }),
  };
}

function errorFields(output: unknown, body: unknown): Pick<McpCall, 'outcome' | 'value' | 'errorText'> {
  const errorText = body === undefined ? errorTextOf(output) : undefined;
  return { outcome: 'error', ...(body === undefined ? {} : { value: body }), ...(errorText === undefined ? {} : { errorText }) };
}

/** Pairs each `tool_use` with its `tool_result` by call id, in call order. */
export function mcpCalls(entries: readonly DaemonTaskMcpObservation[]): McpCall[] {
  const results = new Map<string, Extract<DaemonTaskMcpObservation, { type: 'tool_result' }>>();
  for (const entry of entries) if (entry.type === 'tool_result' && entry.toolCallId !== undefined) results.set(entry.toolCallId, entry);
  return entries.flatMap((use): McpCall[] => {
    if (use.type !== 'tool_use') return [];
    const { server, tool } = use.mcp;
    const base = { server, tool, ...(use.toolCallId === undefined ? {} : { toolCallId: use.toolCallId }), ...(use.input === undefined ? {} : { input: use.input }) };
    const result = use.toolCallId === undefined ? undefined : results.get(use.toolCallId);
    if (result === undefined) return [{ ...base, outcome: 'no_result' }];
    if (result.payloadOmitted) return [{ ...base, outcome: 'payload_omitted' }];
    const body = decodeOutput(result.output);
    if (server === WIDGET_TOOLSET_ID || server === SURFACE_TOOLSET_ID) {
      const refusal = result.isError === true ? refusalOf(tool, body) : undefined;
      if (refusal) return [{ ...base, outcome: 'refused', refusal }];
      if (result.isError === true) return [{ ...base, ...errorFields(result.output, body) }];
      return [{ ...base, outcome: 'ok', ...(body === undefined ? {} : { value: body }) }];
    }
    return [result.isError === true ? { ...base, ...errorFields(result.output, undefined) } : { ...base, outcome: 'ok' }];
  });
}

export interface SurfaceCallRecord {
  readonly tool: string;
  readonly toolCallId?: string;
  readonly outcome: McpCall['outcome'];
  readonly firstOfTurn: boolean;
  readonly refusal?: Pick<Refusal, 'code' | 'rule' | 'pointer' | 'message'>;
  readonly errorText?: string;
  /** Counts as a validation failure under `#2973#issuecomment-7553024297` (catalog/schema refusal or engine-side error). */
  readonly validationFailure: boolean;
  /** Excluded content or snapshot-reference refusal (not a schema/catalog validation failure). */
  readonly excludedRefusal: boolean;
}

/** Projects surface-tool MCP calls of one Turn into per-call validation records with `firstOfTurn`. */
export function extractSurfaceCalls(calls: readonly McpCall[]): SurfaceCallRecord[] {
  const surface = calls.filter(call => call.server === SURFACE_TOOLSET_ID);
  return surface.map((call, index) => {
    const excludedRefusal = call.outcome === 'refused'
      && call.refusal !== undefined
      && EXCLUDED_VALIDATION_REFUSAL_CODES.has(call.refusal.code);
    const validationFailure = call.outcome === 'error' || (call.outcome === 'refused' && !excludedRefusal);
    return {
      tool: call.tool,
      ...(call.toolCallId === undefined ? {} : { toolCallId: call.toolCallId }),
      outcome: call.outcome,
      firstOfTurn: index === 0,
      ...(call.refusal === undefined ? {} : {
        refusal: {
          code: call.refusal.code,
          rule: call.refusal.rule,
          ...(call.refusal.pointer === undefined ? {} : { pointer: call.refusal.pointer }),
          ...(call.refusal.message === undefined ? {} : { message: call.refusal.message }),
        },
      }),
      ...(call.errorText === undefined ? {} : { errorText: call.errorText }),
      validationFailure,
      excludedRefusal,
    };
  });
}

export interface PatchReportCounts {
  readonly calls: number;
  readonly ok: number;
  /** `REPORT_PATCH_INVALID` counts grouped by `refusal.rule`. */
  readonly patchInvalid: Readonly<Record<string, number>>;
  readonly revConflict: number;
  /** Other refusals (by refusal code) and non-refusal non-ok outcomes (`error`, `no_result`, `payload_omitted`). */
  readonly other: Readonly<Record<string, number>>;
}

export interface ReadReportCounts {
  readonly calls: number;
  readonly ok: number;
  /** Refusals (by refusal code) and non-refusal non-ok outcomes (`error`, `no_result`, `payload_omitted`). */
  readonly other: Readonly<Record<string, number>>;
}

function increment(counts: Record<string, number>, key: string, by = 1): void {
  counts[key] = (counts[key] ?? 0) + by;
}

const otherOutcomeKey = (call: McpCall) => call.outcome === 'refused' ? (call.refusal?.code ?? 'refused') : call.outcome;

export function countPatchReportCalls(list: readonly McpCall[]): PatchReportCounts {
  let ok = 0;
  let revConflict = 0;
  const patchInvalid: Record<string, number> = {};
  const other: Record<string, number> = {};
  for (const call of list) {
    if (call.outcome === 'ok') ok += 1;
    else if (call.outcome === 'refused' && call.refusal?.code === 'REPORT_PATCH_INVALID') increment(patchInvalid, call.refusal.rule || 'unknown');
    else if (call.outcome === 'refused' && call.refusal?.code === 'REPORT_REV_CONFLICT') revConflict += 1;
    else increment(other, otherOutcomeKey(call));
  }
  return { calls: list.length, ok, patchInvalid, revConflict, other };
}

export function countReadReportCalls(list: readonly McpCall[]): ReadReportCounts {
  let ok = 0;
  const other: Record<string, number> = {};
  for (const call of list) {
    if (call.outcome === 'ok') ok += 1;
    else increment(other, otherOutcomeKey(call));
  }
  return { calls: list.length, ok, other };
}

export interface ReportRecordSummary {
  readonly key: string;
  readonly rev: number;
  readonly title: string;
  readonly layout: string;
  readonly subjects: readonly string[];
  readonly blockCount: number;
  readonly readyBlockCount: number;
  readonly degradedBlockCount: number;
  readonly blocks: readonly { readonly blockId: string; readonly kind: string; readonly status: string }[];
  readonly elementTypes: Readonly<Record<string, number>>;
  readonly narrativeChars: number;
}

export interface TurnRecord {
  readonly turn: number;
  readonly prompt: string;
  readonly turnId: string;
  readonly taskIds: readonly string[];
  readonly elapsedMs: number;
  /** `replied`, `timeout`, or K8's conclusion of a Turn that ended without a reply (`failed`, `cancelled`, `no_reply`, ...). */
  readonly conclusion: string;
  readonly reason?: string;
  readonly reply?: string;
  /** Whether a follower saw each task's index active and then closed, without an overflow. */
  readonly observationComplete: boolean;
  readonly mcpCalls: readonly McpCall[];
  /** Per-call surface-tool records in surface mode (tool, outcome, refusal code/pointer or errorText, firstOfTurn). */
  readonly surfaceCalls?: readonly SurfaceCallRecord[];
  readonly counts: {
    readonly dataCalls: number;
    readonly renderWidget: { readonly calls: number; readonly accepted: number; readonly refused: number };
    readonly composeReport: { readonly calls: number; readonly accepted: number; readonly refused: number };
    readonly patchReport: PatchReportCounts;
    readonly readReport: ReadReportCounts;
  };
  readonly refusals: readonly Refusal[];
  readonly widgets: readonly { readonly key: string; readonly component: string; readonly rev: number; readonly state: string }[];
  readonly reports: readonly ReportRecordSummary[];
}

function summarizeReport(key: string, rev: number, payload: ReportPayload, subjects: readonly string[]): ReportRecordSummary {
  const elementTypes: Record<string, number> = {};
  let narrativeChars = 0;
  for (const element of payload.spec.elements) {
    elementTypes[element.type] = (elementTypes[element.type] ?? 0) + 1;
    if (element.type === 'narrative') narrativeChars += element.props.markdown.length;
  }
  const kinds = new Map(payload.spec.blocks.map(block => [block.blockId, block.kind]));
  const blocks = payload.blocks.map(block => ({ blockId: block.blockId, kind: kinds.get(block.blockId) ?? '', status: block.attempts.at(-1)?.status ?? 'none' }));
  const root = payload.spec.elements.find(element => element.type === 'report_root');
  return {
    key, rev, title: root?.props.title ?? '', layout: root?.props.layout ?? '', subjects,
    blockCount: blocks.length, readyBlockCount: blocks.filter(({ status }) => status === 'ready').length,
    degradedBlockCount: blocks.filter(({ status }) => status !== 'ready').length, blocks, elementTypes, narrativeChars,
  };
}

export interface TurnOptions {
  readonly handlers: Handlers;
  readonly daemon: ObservationSource;
  readonly botId: string;
  readonly threadId: string;
  readonly turn: number;
  readonly prompt: string;
  readonly timeoutMs: number;
  readonly mode?: CheckMode;
  /** How often to read `board.view` while the Turn runs. */
  readonly pollMs?: number;
}

const workingOf = (items: readonly ConversationItem[], turnId: string) =>
  items.find((item): item is Extract<ConversationItem, { kind: 'working' }> => item.kind === 'working' && item.turnId === turnId);

/** Sends one prompt and waits until K8 ends its Turn, or cancels it at the deadline; then records it. */
export async function runTurn({ handlers, daemon, botId, threadId, turn, prompt, timeoutMs, mode, pollMs = 250 }: TurnOptions): Promise<TurnRecord> {
  const initialView = await handlers['board.view']({ botId, threadId });
  // On an executor thread, a model may emit `resolve_thread` after Turn 1 thinking the task is done;
  // reopen the same thread before sending a follow-up Turn so multi-Turn scenarios stay on one thread.
  if (initialView.thread?.thread?.state === 'closed') {
    await handlers['thread.reopen']({ threadId });
  }
  const itemsOf = async () => (await handlers['board.view']({ botId, threadId })).thread?.items ?? [];
  const before = new Map((initialView.thread?.items ?? []).map(item => [item.key, item]));
  const started = Date.now();
  let turnId: string;
  try {
    ({ turnId } = await handlers['thread.send']({ actionId: randomUUID(), botId, threadId, text: prompt }));
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('thread_closed')) {
      await handlers['thread.reopen']({ threadId });
      ({ turnId } = await handlers['thread.send']({ actionId: randomUUID(), botId, threadId, text: prompt }));
    } else {
      throw error;
    }
  }
  const stop = new AbortController();
  const followers = new Map<string, ReturnType<typeof followObservations>>();
  let items: readonly ConversationItem[] = [];
  let timedOut = false;
  try {
    for (let cancelAt = started + timeoutMs, giveUpAt = cancelAt + 60_000; ;) {
      items = await itemsOf();
      const working = workingOf(items, turnId);
      if (working?.taskId !== undefined && !followers.has(working.taskId)) followers.set(working.taskId, followObservations(daemon, working.taskId, stop.signal));
      // K8 records the Turn before `thread.send` returns it, and the view keeps a `working` row for every Turn K8 has not
      // concluded. So no row for this Turn means it ended, even one that finished before the first read: a succeeded
      // Turn shows its reply, not an `ended` row (`showsEnd`).
      if (working === undefined) break;
      if (!timedOut && Date.now() > cancelAt) {
        timedOut = true;
        await handlers['thread.cancel']({ turnId });
      }
      if (Date.now() > giveUpAt) throw new Error(`Turn ${turnId} did not end within 60 s of its cancel`);
      await sleep(pollMs);
    }
  } finally {
    // A follower wakes on its task's teardown; the stop only ends one that never saw the task active.
    await Promise.race([Promise.all([...followers.values()].map(({ done }) => done)), sleep(2_000)]);
    stop.abort();
    await Promise.all([...followers.values()].map(({ done }) => done));
  }
  const elapsedMs = Date.now() - started;

  const fresh = items.filter(item => !before.has(item.key));
  const end = fresh.find((item): item is Extract<ConversationItem, { kind: 'ended' }> => item.kind === 'ended' && item.end.turnId === turnId);
  const replies = fresh.filter((item): item is Extract<ConversationItem, { kind: 'reply' }> => item.kind === 'reply');
  const reply = replies.map(({ text }) => text).join('\n\n');
  const conclusion = timedOut ? 'timeout' : end !== undefined ? end.end.conclusion : replies.length > 0 ? 'replied' : 'unknown';

  const entries = [...followers.values()].flatMap(({ state }) => state.entries);
  const calls = mcpCalls(entries);
  const surfaceCalls = extractSurfaceCalls(calls);
  const of = (tool: string) => calls.filter(call => call.server === WIDGET_TOOLSET_ID && call.tool === tool);
  const tally = (list: readonly McpCall[]) => ({
    calls: list.length, accepted: list.filter(({ outcome }) => outcome === 'ok').length, refused: list.filter(({ outcome }) => outcome === 'refused').length,
  });

  // A new widget, or a new rev of an earlier one (`replaces`).
  const widgets = items.flatMap(item => item.kind === 'widget' && (before.get(item.key) as { rev?: number } | undefined)?.rev !== item.rev
    ? [{ key: item.key, component: item.component, rev: item.rev, state: item.state }] : []);
  // A new report, or a new rev of an earlier one (`patch_report`).
  const reports: ReportRecordSummary[] = [];
  for (const item of items) {
    if (item.kind !== 'report' || (before.get(item.key) as { rev?: number } | undefined)?.rev === item.rev) continue;
    // Compose and patch refuse an envelope over L1's limit, so a stored report without one is a Host defect, not a model result.
    if (item.envelope === null) throw new Error(`Report ${item.key} has no envelope (ADR-056 D5): a Host defect`);
    const read = await handlers['thread.report']({ botId, itemKey: item.key });
    reports.push(summarizeReport(item.key, read.rev, read.payload, item.envelope.summary.subjects));
  }
  return {
    turn, prompt, turnId, taskIds: [...followers.keys()], elapsedMs, conclusion,
    ...(end?.end.reason === undefined ? {} : { reason: end.end.reason }),
    ...(reply === '' ? {} : { reply }),
    observationComplete: followers.size > 0 && [...followers.values()].every(({ state }) => state.active && state.closed && !state.incomplete),
    mcpCalls: calls,
    ...(mode === 'surface' || surfaceCalls.length > 0 ? { surfaceCalls } : {}),
    counts: {
      dataCalls: calls.filter(call => call.server === FIXTURE_TOOLSET_ID).length,
      renderWidget: tally(of(RENDER_WIDGET_TOOL)),
      composeReport: tally(of(COMPOSE_REPORT_TOOL)),
      patchReport: countPatchReportCalls(of(PATCH_REPORT_TOOL)),
      readReport: countReadReportCalls(of(READ_REPORT_TOOL)),
    },
    refusals: calls.flatMap(call => call.refusal === undefined ? [] : [call.refusal]),
    widgets, reports,
  };
}

// One scenario, and the summary of many

export interface RunRecord {
  readonly format: 'byok-report-check/v1';
  readonly mode?: CheckMode;
  readonly round?: number;
  readonly dataset: typeof FIXTURE_DATASET;
  readonly engine: { readonly id: string; readonly version?: string; readonly verdict?: string; readonly executableSource?: string };
  readonly labels: Readonly<Record<string, string>>;
  readonly scenario: { readonly id: string; readonly revision: number };
  readonly locale: Locale;
  readonly botId: string;
  readonly startedAt: string;
  readonly elapsedMs: number;
  /** Present when an exception aborted setup or a Turn during this run. */
  readonly error?: string;
  readonly turns: readonly TurnRecord[];
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

function failedTurnRecord(turn: number, prompt: string, mode: CheckMode | undefined, elapsedMs: number, error: unknown): TurnRecord {
  return {
    turn,
    prompt,
    turnId: '',
    taskIds: [],
    elapsedMs,
    conclusion: 'error',
    reason: errorMessageOf(error),
    observationComplete: false,
    mcpCalls: [],
    ...(mode === 'surface' ? { surfaceCalls: [] } : {}),
    counts: {
      dataCalls: 0,
      renderWidget: { calls: 0, accepted: 0, refused: 0 },
      composeReport: { calls: 0, accepted: 0, refused: 0 },
      patchReport: { calls: 0, ok: 0, patchInvalid: {}, revConflict: 0, other: {} },
      readReport: { calls: 0, ok: 0, other: {} },
    },
    refusals: [],
    widgets: [],
    reports: [],
  };
}

/** Builds a recorded failed `RunRecord` when scenario setup throws before any Turn starts. */
export function failedRunRecord(options: {
  readonly engine: EngineId;
  readonly runtime?: RuntimeView;
  readonly scenario: Scenario;
  readonly locale: Locale;
  readonly mode?: CheckMode;
  readonly round?: number;
  readonly labels?: Readonly<Record<string, string>>;
  readonly startedAt: Date;
  readonly error: unknown;
}): RunRecord {
  const { engine, runtime, scenario, locale, mode, round, startedAt, error } = options;
  const elapsedMs = Date.now() - startedAt.getTime();
  const reason = errorMessageOf(error);
  return {
    format: 'byok-report-check/v1',
    ...(mode === undefined ? {} : { mode }),
    ...(round === undefined ? {} : { round }),
    dataset: FIXTURE_DATASET,
    engine: {
      id: engine,
      ...(runtime?.version === undefined ? {} : { version: runtime.version }),
      ...(runtime?.verdict === undefined ? {} : { verdict: runtime.verdict }),
      ...(runtime?.executableSource === undefined ? {} : { executableSource: runtime.executableSource }),
    },
    labels: options.labels ?? {},
    scenario: { id: scenario.id, revision: SCENARIO_REVISION },
    locale,
    botId: '',
    startedAt: startedAt.toISOString(),
    elapsedMs,
    error: reason,
    turns: [failedTurnRecord(1, scenario.turns[0]?.[locale] ?? '', mode, elapsedMs, error)],
  };
}

export interface ScenarioOptions {
  readonly handlers: Handlers;
  readonly daemon: ObservationSource;
  readonly engine: EngineId;
  readonly runtime?: RuntimeView;
  readonly toolsetsRevision: string;
  readonly scenario: Scenario;
  readonly locale: Locale;
  readonly timeoutMs: number;
  readonly mode?: CheckMode;
  readonly round?: number;
  /** Optional throwaway state file shared across Turns of one scenario in surface mode; cleared before Turn 1. */
  readonly surfaceStateFile?: string;
  readonly labels?: Readonly<Record<string, string>>;
  readonly pollMs?: number;
  /** Called with each Turn's record as soon as it ends. */
  readonly onTurn?: (record: TurnRecord) => void;
}

/** Runs one scenario's Turns, in order, in a new Bot. A Turn that ends without any MCP call stops the scenario. */
export async function runScenario(options: ScenarioOptions): Promise<RunRecord> {
  const { handlers, daemon, engine, runtime, scenario, locale, timeoutMs, mode, round } = options;
  if (options.surfaceStateFile !== undefined) await rm(options.surfaceStateFile, { force: true });
  const startedAt = new Date();
  const botId = await createCheckBot(handlers, engine, options.toolsetsRevision, `${scenario.id} ${locale}`);
  const provider = ENGINES[engine].model;
  // Report creation and patching belong to one executor thread (ADR-057 D2/D4).
  const { configuration } = await handlers['settings.providers'](undefined);
  await handlers['settings.setProviders']({ configuration: { ...configuration, bots: {
    ...configuration.bots,
    [botId]: { overlays: { [provider]: { classification: { tier: 'deep', capabilities: ['reasoning'] } } } },
  } } });
  const { threadId } = await handlers['thread.open']({ requestId: randomUUID(), botId, title: 'Report checks', provider });
  const turns: TurnRecord[] = [];
  let runError: string | undefined;
  for (const [index, prompts] of scenario.turns.entries()) {
    const prompt = prompts[locale];
    const turnStarted = Date.now();
    let record: TurnRecord;
    try {
      record = await runTurn({
        handlers, daemon, botId, threadId, turn: index + 1, prompt, timeoutMs,
        ...(mode === undefined ? {} : { mode }),
        ...(options.pollMs === undefined ? {} : { pollMs: options.pollMs }),
      });
    } catch (error) {
      record = failedTurnRecord(index + 1, prompt, mode, Date.now() - turnStarted, error);
      runError = record.reason;
      turns.push(record);
      options.onTurn?.(record);
      break;
    }
    turns.push(record);
    options.onTurn?.(record);
    if (record.mcpCalls.length === 0 && record.conclusion !== 'replied') break;
  }
  return {
    format: 'byok-report-check/v1',
    ...(mode === undefined ? {} : { mode }),
    ...(round === undefined ? {} : { round }),
    dataset: FIXTURE_DATASET,
    engine: {
      id: engine, ...(runtime?.version === undefined ? {} : { version: runtime.version }), ...(runtime?.verdict === undefined ? {} : { verdict: runtime.verdict }),
      ...(runtime?.executableSource === undefined ? {} : { executableSource: runtime.executableSource }),
    },
    labels: options.labels ?? {}, scenario: { id: scenario.id, revision: SCENARIO_REVISION }, locale, botId,
    startedAt: startedAt.toISOString(), elapsedMs: Date.now() - startedAt.getTime(),
    ...(runError === undefined ? {} : { error: runError }),
    turns,
  };
}

export interface ToolsListSummary {
  readonly responseBytes: number;
  readonly tools: Readonly<Record<string, Omit<ToolBytes, 'name'>>>;
}

export interface RunSummary {
  readonly engine: string;
  readonly runs: number;
  readonly turns: number;
  /** Turns that formed or patched a report. */
  readonly reports: number;
  /** Over the Turns that formed or patched a report: MCP calls (data, render_widget, compose_report, patch_report, read_report) per report. */
  readonly callsPerReport: {
    readonly all: number | null;
    readonly data: number | null;
    readonly renderWidget: number | null;
    readonly composeReport: number | null;
    readonly patchReport: number | null;
    readonly readReport: number | null;
  };
  readonly renderWidget: { readonly calls: number; readonly refused: number };
  readonly composeReport: { readonly calls: number; readonly refused: number };
  readonly patchReport: PatchReportCounts;
  readonly readReport: ReadReportCounts;
  /** Each refusal code with its count and its rate over the calls of its tool; rules and tokens listed. */
  readonly refusals: readonly { readonly tool: string; readonly code: string; readonly count: number; readonly rate: number; readonly rules: Readonly<Record<string, number>>; readonly tokens: readonly string[] }[];
  readonly conclusions: Readonly<Record<string, number>>;
  readonly incompleteObservations: number;
  /** Measured `tools/list` wire bytes, including `patch_report` and `read_report`. */
  readonly toolsList?: ToolsListSummary;
}

const ratio = (part: number, whole: number) => whole === 0 ? null : Math.round(part / whole * 100) / 100;

function mergeCounts(records: readonly Readonly<Record<string, number>>[]): Record<string, number> {
  const merged: Record<string, number> = {};
  for (const record of records) for (const [key, count] of Object.entries(record)) increment(merged, key, count);
  return merged;
}

export function summarizeRuns(engine: string, runs: readonly RunRecord[], toolsList?: ToolsListMeasurement): RunSummary {
  const turns = runs.flatMap(run => run.turns);
  const reported = turns.filter(turn => turn.reports.length > 0);
  const sum = (list: readonly TurnRecord[], count: (turn: TurnRecord) => number) => list.reduce((total, turn) => total + count(turn), 0);
  const calls = {
    render: sum(turns, turn => turn.counts.renderWidget.calls),
    compose: sum(turns, turn => turn.counts.composeReport.calls),
    patch: sum(turns, turn => turn.counts.patchReport.calls),
    read: sum(turns, turn => turn.counts.readReport.calls),
  };
  const toolCalls: Readonly<Record<string, number>> = {
    [RENDER_WIDGET_TOOL]: calls.render,
    [COMPOSE_REPORT_TOOL]: calls.compose,
    [PATCH_REPORT_TOOL]: calls.patch,
    [READ_REPORT_TOOL]: calls.read,
  };
  const groups = new Map<string, { tool: string; code: string; count: number; rules: Record<string, number>; tokens: string[] }>();
  for (const refusal of turns.flatMap(turn => turn.refusals)) {
    const key = `${refusal.tool}\u0000${refusal.code}`;
    const group = groups.get(key) ?? { tool: refusal.tool, code: refusal.code, count: 0, rules: {}, tokens: [] };
    group.count += 1;
    group.rules[refusal.rule] = (group.rules[refusal.rule] ?? 0) + 1;
    if (refusal.token !== undefined) group.tokens.push(refusal.token);
    groups.set(key, group);
  }
  const conclusions: Record<string, number> = {};
  for (const turn of turns) conclusions[turn.conclusion] = (conclusions[turn.conclusion] ?? 0) + 1;
  return {
    engine, runs: runs.length, turns: turns.length, reports: reported.length,
    callsPerReport: {
      all: ratio(sum(reported, turn => turn.mcpCalls.length), reported.length),
      data: ratio(sum(reported, turn => turn.counts.dataCalls), reported.length),
      renderWidget: ratio(sum(reported, turn => turn.counts.renderWidget.calls), reported.length),
      composeReport: ratio(sum(reported, turn => turn.counts.composeReport.calls), reported.length),
      patchReport: ratio(sum(reported, turn => turn.counts.patchReport.calls), reported.length),
      readReport: ratio(sum(reported, turn => turn.counts.readReport.calls), reported.length),
    },
    renderWidget: { calls: calls.render, refused: sum(turns, turn => turn.counts.renderWidget.refused) },
    composeReport: { calls: calls.compose, refused: sum(turns, turn => turn.counts.composeReport.refused) },
    patchReport: {
      calls: calls.patch,
      ok: sum(turns, turn => turn.counts.patchReport.ok),
      patchInvalid: mergeCounts(turns.map(turn => turn.counts.patchReport.patchInvalid)),
      revConflict: sum(turns, turn => turn.counts.patchReport.revConflict),
      other: mergeCounts(turns.map(turn => turn.counts.patchReport.other)),
    },
    readReport: {
      calls: calls.read,
      ok: sum(turns, turn => turn.counts.readReport.ok),
      other: mergeCounts(turns.map(turn => turn.counts.readReport.other)),
    },
    refusals: [...groups.values()].map(group => ({ ...group, rate: ratio(group.count, toolCalls[group.tool] ?? 0) ?? 0 })),
    conclusions, incompleteObservations: turns.filter(turn => !turn.observationComplete).length,
    ...(toolsList === undefined ? {} : {
      toolsList: {
        responseBytes: toolsList.responseBytes,
        tools: Object.fromEntries(toolsList.tools.map(({ name, toolBytes, inputSchemaBytes, descriptionBytes }) => [name, { toolBytes, inputSchemaBytes, descriptionBytes }])),
      },
    }),
  };
}

export interface SurfaceToolCounts {
  readonly calls: number;
  readonly ok: number;
  readonly refused: number;
  readonly error: number;
  readonly validationFailures: number;
}

export interface SurfaceFirstCallTurn {
  readonly round: number;
  readonly scenario: string;
  readonly locale: Locale;
  readonly turn: number;
  readonly tool: string | null;
  readonly outcome: McpCall['outcome'] | 'none';
  readonly passed: boolean;
  readonly refusalCode?: string;
  readonly pointer?: string;
  readonly errorText?: string;
}

export interface SurfaceEngineSummary {
  readonly format: 'byok-surface-smoke-summary/v1';
  readonly mode: 'surface';
  readonly engine: EngineId;
  readonly model: string;
  readonly engineVersions: readonly string[];
  readonly rounds: number;
  readonly runs: number;
  readonly turns: number;
  readonly calls: {
    readonly total: number;
    readonly ok: number;
    readonly refused: number;
    readonly catalogRefusals: number;
    readonly excludedRefusals: number;
    readonly engineErrors: number;
    readonly incomplete: number;
    readonly validationFailures: number;
  };
  readonly byTool: Readonly<Record<SurfaceToolName, SurfaceToolCounts>>;
  /** `(total - validationFailures - incomplete) / total` rounded to 4 decimals; `null` when `total === 0`. */
  readonly validationPassRate: number | null;
  readonly baseline: Section13Baseline & { readonly exactPassRate: number };
  readonly verdict: 'PASS' | 'FAIL';
  readonly firstCall: {
    readonly turns: number;
    readonly turnsWithSurfaceCall: number;
    readonly passed: number;
    readonly passRate: number | null;
    readonly perTurn: readonly SurfaceFirstCallTurn[];
  };
  readonly refusals: readonly {
    readonly tool: string;
    readonly code: string;
    readonly count: number;
    readonly rate: number;
    readonly rules: Readonly<Record<string, number>>;
    readonly pointers: Readonly<Record<string, number>>;
  }[];
  readonly conclusions: Readonly<Record<string, number>>;
  readonly runErrors: number;
  readonly incompleteObservations: number;
  readonly toolsList?: ToolsListSummary;
}

const round4 = (part: number, whole: number) => whole === 0 ? null : Math.round((part / whole) * 10_000) / 10_000;

/**
 * Summarizes one engine's surface-mode runs against its ADR-068 D14 §13 validation baseline
 * (`#2973#issuecomment-7553024297`). Allow-list and snapshot-reference refusals are excluded from
 * validation failures; engine-side `inputSchema` errors and catalog/schema refusals count as failures.
 */
export function summarizeSurfaceRuns(
  engine: EngineId,
  runs: readonly RunRecord[],
  toolsList?: ToolsListMeasurement,
): SurfaceEngineSummary {
  const baseline = SECTION_13_BASELINES[engine];
  const baselineExact = (baseline.calls - baseline.failures) / baseline.calls;
  const model = runs.find(run => typeof run.labels.model === 'string' && run.labels.model.length > 0)?.labels.model ?? baseline.model;
  const engineVersions = [...new Set(runs.flatMap(run => run.engine.version === undefined || run.engine.version === '' ? [] : [run.engine.version]))].sort();
  const roundNumbers = new Set(runs.map(run => run.round ?? 1));
  const rounds = runs.length === 0 ? 0 : roundNumbers.size;

  const byToolMutable: Record<SurfaceToolName, { calls: number; ok: number; refused: number; error: number; validationFailures: number }> = {
    create_surface: { calls: 0, ok: 0, refused: 0, error: 0, validationFailures: 0 },
    edit_surface: { calls: 0, ok: 0, refused: 0, error: 0, validationFailures: 0 },
    read_surface: { calls: 0, ok: 0, refused: 0, error: 0, validationFailures: 0 },
    list_surfaces: { calls: 0, ok: 0, refused: 0, error: 0, validationFailures: 0 },
  };
  const toolTotals: Record<string, number> = {};
  const refusalGroups = new Map<string, { tool: string; code: string; count: number; rules: Record<string, number>; pointers: Record<string, number> }>();
  const conclusions: Record<string, number> = {};
  const firstCallPerTurn: SurfaceFirstCallTurn[] = [];

  let turnsCount = 0;
  let runErrors = 0;
  let incompleteObservations = 0;
  let total = 0;
  let ok = 0;
  let refused = 0;
  let catalogRefusals = 0;
  let excludedRefusals = 0;
  let engineErrors = 0;
  let incomplete = 0;
  let validationFailures = 0;

  for (const run of runs) {
    const round = run.round ?? 1;
    if (run.error !== undefined) runErrors += 1;
    for (const turn of run.turns) {
      turnsCount += 1;
      increment(conclusions, turn.conclusion);
      if (!turn.observationComplete) incompleteObservations += 1;

      const surfaceCalls = turn.surfaceCalls ?? extractSurfaceCalls(turn.mcpCalls);
      const first = surfaceCalls[0];
      if (first === undefined) {
        firstCallPerTurn.push({
          round, scenario: run.scenario.id, locale: run.locale, turn: turn.turn,
          tool: null, outcome: 'none', passed: false,
        });
      } else {
        const firstIncomplete = first.outcome === 'no_result' || first.outcome === 'payload_omitted';
        firstCallPerTurn.push({
          round, scenario: run.scenario.id, locale: run.locale, turn: turn.turn,
          tool: first.tool, outcome: first.outcome,
          passed: !first.validationFailure && !firstIncomplete,
          ...(first.refusal === undefined ? {} : {
            refusalCode: first.refusal.code,
            ...(first.refusal.pointer === undefined ? {} : { pointer: first.refusal.pointer }),
          }),
          ...(first.errorText === undefined ? {} : { errorText: first.errorText }),
        });
      }

      for (const call of surfaceCalls) {
        total += 1;
        increment(toolTotals, call.tool);
        const bucket = (SURFACE_TOOLS as readonly string[]).includes(call.tool)
          ? byToolMutable[call.tool as SurfaceToolName]
          : undefined;
        if (bucket !== undefined) bucket.calls += 1;

        if (call.outcome === 'ok') {
          ok += 1;
          if (bucket !== undefined) bucket.ok += 1;
        } else if (call.outcome === 'refused') {
          refused += 1;
          if (bucket !== undefined) bucket.refused += 1;
          if (call.excludedRefusal) excludedRefusals += 1;
          else catalogRefusals += 1;
          if (call.refusal !== undefined) {
            const key = `${call.tool}\u0000${call.refusal.code}`;
            const group = refusalGroups.get(key) ?? { tool: call.tool, code: call.refusal.code, count: 0, rules: {}, pointers: {} };
            group.count += 1;
            increment(group.rules, call.refusal.rule || 'unknown');
            if (call.refusal.pointer !== undefined) increment(group.pointers, call.refusal.pointer);
            refusalGroups.set(key, group);
          }
        } else if (call.outcome === 'error') {
          engineErrors += 1;
          if (bucket !== undefined) bucket.error += 1;
        } else {
          incomplete += 1;
        }

        if (call.validationFailure) {
          validationFailures += 1;
          if (bucket !== undefined) bucket.validationFailures += 1;
        }
      }
    }
  }

  const passedCalls = total - validationFailures - incomplete;
  const rawRate = total === 0 ? null : passedCalls / total;
  const validationPassRate = round4(passedCalls, total);
  const verdict: 'PASS' | 'FAIL' = rawRate !== null && rawRate >= baselineExact ? 'PASS' : 'FAIL';

  const turnsWithSurfaceCall = firstCallPerTurn.filter(entry => entry.tool !== null).length;
  const firstCallPassed = firstCallPerTurn.filter(entry => entry.passed).length;

  return {
    format: 'byok-surface-smoke-summary/v1',
    mode: 'surface',
    engine,
    model,
    engineVersions,
    rounds,
    runs: runs.length,
    turns: turnsCount,
    calls: { total, ok, refused, catalogRefusals, excludedRefusals, engineErrors, incomplete, validationFailures },
    byTool: byToolMutable,
    validationPassRate,
    baseline: { ...baseline, exactPassRate: Math.round(baselineExact * 10_000) / 10_000 },
    verdict,
    firstCall: {
      turns: turnsCount,
      turnsWithSurfaceCall,
      passed: firstCallPassed,
      passRate: round4(firstCallPassed, turnsWithSurfaceCall),
      perTurn: firstCallPerTurn,
    },
    refusals: [...refusalGroups.values()].map(group => ({
      ...group,
      rate: round4(group.count, toolTotals[group.tool] ?? 0) ?? 0,
    })),
    conclusions,
    runErrors,
    incompleteObservations,
    ...(toolsList === undefined ? {} : {
      toolsList: {
        responseBytes: toolsList.responseBytes,
        tools: Object.fromEntries(toolsList.tools.map(({ name, toolBytes, inputSchemaBytes, descriptionBytes }) => [name, { toolBytes, inputSchemaBytes, descriptionBytes }])),
      },
    }),
  };
}

/** Recursively redacts credential shapes (via `@byok-sdk/protocol`'s `redactSecrets`) and local home paths before archiving. */
export function redactArchive<T>(value: T, homeDir = os.homedir()): T {
  const replaceHome = (text: string) => homeDir.length > 1 ? text.replaceAll(homeDir, '~') : text;
  const walk = (node: unknown): unknown => {
    if (typeof node === 'string') return replaceHome(redactSecrets(node));
    if (Array.isArray(node)) return node.map(walk);
    if (typeof node === 'object' && node !== null) {
      const out: Record<string, unknown> = {};
      for (const [key, val] of Object.entries(node)) out[key] = walk(val);
      return out;
    }
    return node;
  };
  return walk(value) as T;
}
