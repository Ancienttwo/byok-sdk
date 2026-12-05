/**
 * The private bridge between Electron main and the Host child: NDJSON over the
 * child's stdin and stdout, one JSON message per line. Shell and Host ship in one
 * app version, so the version is compared exactly and a mismatch fails closed;
 * there is no negotiation. Main sends requests; the Host sends replies and
 * `state` pushes, which carry no id.
 */
import { CUSTODY_COMMAND } from '../custody/protocol.ts';
import {
  RESTORE_COMMAND,
  SNAPSHOT_COMMAND,
  SNAPSHOT_STATUS_COMMAND,
  START_FRESH_COMMAND,
} from '../recovery/protocol.ts';
import type { Prefixed } from './domain.ts';
import { ACTIVITY_DOMAIN, type ActivityMethods } from './domains/activity.ts';
import { BOARD_DOMAIN, type BoardMethods } from './domains/board.ts';
import { BOT_DOMAIN, type BotMethods } from './domains/bot.ts';
import { EFFECTS_DOMAIN, type EffectsMethods } from './domains/effects.ts';
import { WATCH_DOMAIN, type WatchMethods } from './domains/watch.ts';
import { KEYS_DOMAIN, type KeysMethods } from './domains/keys.ts';
import { ROOM_DOMAIN, type RoomMethods } from './domains/room.ts';
import { ROUTINE_DOMAIN, type RoutineMethods } from './domains/routine.ts';
import { SETTINGS_DOMAIN, type SettingsMethods } from './domains/settings.ts';
import { SHELL_DOMAIN, type ShellMethods } from './domains/shell.ts';
import { THREAD_DOMAIN, type ThreadMethods } from './domains/thread.ts';

export const BRIDGE_VERSION = 14;

/** The ipcRenderer.invoke channel the preload forwards renderer calls on. */
export const BRIDGE_IPC_CHANNEL = 'byok:bridge';

/**
 * The channel main sends the renderer a bare "state changed" hint on. It
 * carries nothing: the renderer pulls the state with `status`.
 */
export const STATE_HINT_CHANNEL = 'byok:state-changed';

/**
 * What the Host is doing. `stopped` is final for this Host process: a store
 * refused at start or a daemon halt, with its reason; main does not restart it.
 * `storeRefused` marks stores the Host refused to open as they are: a store
 * its precheck refused, or a device enrollment the embedded server refused.
 * It is the one stop the window offers to start fresh from.
 */
export type HostState =
  | { readonly state: 'starting'; readonly pid: number }
  | { readonly state: 'running'; readonly pid: number; readonly activeWork: number }
  | { readonly state: 'stopped'; readonly pid: number; readonly reason: string; readonly storeRefused: boolean };

/** The Host's own state, or main's view while no Host answers: restarting after a crash, or failed for good. */
export type SupervisedHostState =
  | HostState
  | { readonly state: 'restarting'; readonly inMs: number; readonly reason: string }
  | { readonly state: 'failed'; readonly reason: string };

/** The one Host-to-main push: the Host's state after every change. */
export interface HostStateEvent { readonly event: 'state'; readonly state: HostState }

/** The bridge's own methods. `hello` and `shutdown` belong to main/shell alone. */
export const CORE_METHODS = ['hello', 'status', 'shutdown'] as const;

export interface CoreMethods {
  hello: { params: { bridgeVersion: number }; result: { bridgeVersion: number } };
  status: { params: undefined; result: HostState };
  shutdown: { params: undefined; result: null };
}

/**
 * Every bridge method with its params and result: the core methods and each
 * domain's (`src/bridge/domains/`). A domain method not named `<domain>.<verb>`
 * fails to compile, so no two modules can declare one name.
 */
export interface BridgeMethods extends CoreMethods, Prefixed<BoardMethods, 'board'>, Prefixed<BotMethods, 'bot'>,
  Prefixed<ThreadMethods, 'thread'>, Prefixed<RoutineMethods, 'routine'>, Prefixed<RoomMethods, 'room'>, Prefixed<ActivityMethods, 'activity'>,
  Prefixed<SettingsMethods, 'settings'>, Prefixed<KeysMethods, 'keys'>, Prefixed<ShellMethods, 'shell'>,
  Prefixed<EffectsMethods, 'effects'>,
  Prefixed<WatchMethods, 'watch'> {}
export type BridgeMethod = keyof BridgeMethods;

const DOMAINS = [BOARD_DOMAIN, BOT_DOMAIN, THREAD_DOMAIN, ROUTINE_DOMAIN, ROOM_DOMAIN, ACTIVITY_DOMAIN, SETTINGS_DOMAIN, KEYS_DOMAIN, SHELL_DOMAIN, EFFECTS_DOMAIN, WATCH_DOMAIN] as const;

/** The methods the renderer may call. Main answers {@link MAIN_METHODS} itself and forwards the rest to the Host. */
export const RENDERER_METHODS = ['status', ...DOMAINS.flatMap(domain => domain.renderer), ...DOMAINS.flatMap(domain => domain.main)] as const satisfies readonly BridgeMethod[];
export type RendererMethod = 'status' | (typeof DOMAINS)[number]['renderer'][number] | MainMethod;

/** The renderer methods main answers without the Host; the Host refuses a handler for one. */
export const MAIN_METHODS: readonly MainMethod[] = DOMAINS.flatMap(domain => domain.main);
export type MainMethod = (typeof DOMAINS)[number]['main'][number];

/** The Host methods callable only by shell/main itself, never by the renderer. */
export const SHELL_TO_HOST_METHODS: readonly ShellToHostMethod[] = DOMAINS.flatMap(domain => domain.shellToHost);
export type ShellToHostMethod = (typeof DOMAINS)[number]['shellToHost'][number];

/** Compile-time guard: every non-core domain method must be classified into renderer, main, or shellToHost. */
type UndeclaredDomainMethod = Exclude<BridgeMethod, (typeof CORE_METHODS)[number] | RendererMethod | ShellToHostMethod>;
const _allDomainMethodsClassified: UndeclaredDomainMethod extends never ? true : never = true;
void _allDomainMethodsClassified;

/** The domain methods served by the Host behind the bridge (both renderer-forwarded and shell-only methods). */
export type HostDomainMethod = (typeof DOMAINS)[number]['renderer'][number] | ShellToHostMethod;
export const HOST_METHODS: readonly HostDomainMethod[] = [
  ...DOMAINS.flatMap(domain => domain.renderer),
  ...SHELL_TO_HOST_METHODS,
];

/** The methods the Host answers behind the bridge, besides `hello` and `shutdown`. */
export type HostMethods = Omit<BridgeMethods, 'hello' | 'shutdown' | MainMethod>;

export interface BridgeContract {
  readonly schemaVersion: 2;
  readonly bridgeVersion: typeof BRIDGE_VERSION;
  readonly ipcChannel: typeof BRIDGE_IPC_CHANNEL;
  readonly stateHintChannel: typeof STATE_HINT_CHANNEL;
  readonly coreMethods: readonly (typeof CORE_METHODS)[number][];
  readonly rendererMethods: readonly BridgeMethod[];
  readonly mainMethods: readonly MainMethod[];
  readonly hostMethods: readonly HostDomainMethod[];
  readonly shellToHostMethods: readonly ShellToHostMethod[];
  readonly hostCommands: {
    readonly custody: typeof CUSTODY_COMMAND;
    readonly startFresh: typeof START_FRESH_COMMAND;
    readonly snapshot: typeof SNAPSHOT_COMMAND;
    readonly snapshotStatus: typeof SNAPSHOT_STATUS_COMMAND;
    readonly restore: typeof RESTORE_COMMAND;
  };
}

/** Deterministic machine-readable bridge contract (S2), projected from `src/bridge/protocol.ts` and `src/bridge/domains/*.ts`. */
export function buildBridgeContract(): BridgeContract {
  return {
    schemaVersion: 2,
    bridgeVersion: BRIDGE_VERSION,
    ipcChannel: BRIDGE_IPC_CHANNEL,
    stateHintChannel: STATE_HINT_CHANNEL,
    coreMethods: [...CORE_METHODS],
    rendererMethods: [...RENDERER_METHODS],
    mainMethods: [...MAIN_METHODS],
    hostMethods: [...HOST_METHODS],
    shellToHostMethods: [...SHELL_TO_HOST_METHODS],
    hostCommands: {
      custody: CUSTODY_COMMAND,
      startFresh: START_FRESH_COMMAND,
      snapshot: SNAPSHOT_COMMAND,
      snapshotStatus: SNAPSHOT_STATUS_COMMAND,
      restore: RESTORE_COMMAND,
    },
  };
}

/**
 * One renderer call's result across IPC. `ipcRenderer.invoke` keeps only a thrown error's message, and the context
 * bridge copies an error with its message only, so main never throws a refusal across them: it resolves this, and the
 * renderer root turns a refusal back into an error with its `code`.
 */
export type BridgeOutcome =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly code: string; readonly message: string };

/** What the preload exposes as `window.byokIpc`: the raw IPC, resolving every call to a {@link BridgeOutcome}. */
export interface BridgeIpc {
  invoke(method: string, params: unknown): Promise<BridgeOutcome>;
  onStateChanged(listener: () => void): () => void;
}

/** What the renderer calls as `window.byok` (built from {@link BridgeIpc} by `src/renderer/bridge.ts`). */
export interface ByokBridge {
  call<M extends RendererMethod>(method: M, params: BridgeMethods[M]['params']): Promise<BridgeMethods[M]['result']>;
  /** Calls `listener` after the Host's state changed, at most once per burst; returns the unsubscribe. */
  onStateChanged(listener: () => void): () => void;
}

/**
 * `invalid_params`: a handler refused the params. `method_failed`: a handler
 * threw something other than an `invalid_params` `BridgeError`. Both answer one
 * call; the bridge keeps serving.
 */
export type BridgeErrorCode = 'bridge_version_mismatch' | 'hello_required' | 'unknown_method' | 'invalid_message' | 'host_exited'
  | 'invalid_params' | 'method_failed';

export class BridgeError extends Error {
  readonly code: BridgeErrorCode;
  constructor(code: BridgeErrorCode, message: string) {
    super(message);
    this.name = 'BridgeError';
    this.code = code;
  }
}

export interface BridgeRequest { readonly id: number; readonly method: string; readonly params?: unknown }
export type BridgeResponse =
  | { readonly id: number; readonly result: unknown }
  | { readonly id: number; readonly error: { readonly code: BridgeErrorCode; readonly message: string } };

export const encodeMessage = (message: BridgeRequest | BridgeResponse | HostStateEvent): string => `${JSON.stringify(message)}\n`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parseLine = (line: string): Record<string, unknown> => {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    throw new BridgeError('invalid_message', 'Bridge line is not JSON');
  }
  if (!isRecord(value)) throw new BridgeError('invalid_message', 'Bridge line is not an object');
  return value;
};

const withId = (value: Record<string, unknown>): Record<string, unknown> & { id: number } => {
  if (!Number.isSafeInteger(value.id)) throw new BridgeError('invalid_message', 'Bridge message has no integer id');
  return value as Record<string, unknown> & { id: number };
};

/** Parses one line from the peer. A malformed line is a broken pipe, never skipped. */
export const decodeMessage = (line: string): Record<string, unknown> & { id: number } => withId(parseLine(line));

/** Main's read of a Host line: a state push, or a reply carrying its request id. */
export function decodeHostMessage(line: string): HostStateEvent | (Record<string, unknown> & { id: number }) {
  const value = parseLine(line);
  if (!('event' in value)) return withId(value);
  if (value.event !== 'state' || !isRecord(value.state)) throw new BridgeError('invalid_message', 'Bridge event is not a Host state');
  return value as unknown as HostStateEvent;
}
