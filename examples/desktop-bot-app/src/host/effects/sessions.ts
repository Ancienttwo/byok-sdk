/**
 * Session leases (ADR-058 D3, D4): at most one browser session per Bot and one desktop session per Host. Each session
 * is one isolated `byok-effects-runner` child in its own process group (POSIX) or kill-on-close Job Object (Windows).
 * The first tool call opens it and later calls reuse it. Browser calls serialize per Bot (different Bots run in
 * parallel); desktop calls serialize Host-wide with a visible queue reason for waiting threads.
 *
 * A session ends SESSION_IDLE_MS after its last call finished, when the owner closes it, when its Bot is archived,
 * when its backend settings change, when the runner reports its backend gone, or when the Host closes. Nothing here
 * outlives the Host.
 */
import { mkdir } from 'node:fs/promises';
import { ensurePrivateDir } from '../../effects/private-dir.ts';
import {
  SESSION_IDLE_MS, type EffectErrorCode, type HostToRunner, type RunnerToHost, type SessionConfig, type ToolCallReport,
} from '../../effects/protocol.ts';
import { cleanupBrowserSession } from './browser-cleanup.ts';
import { toolCallReportProblem } from './report.ts';
import { RunnerProcess, type RunnerCommand, type RunnerProcessOptions } from './runner-process.ts';
import type { EffectsSessionView } from './types.ts';

export type SessionKey = { readonly kind: 'browser'; readonly botId: string } | { readonly kind: 'desktop' };

export interface CallAuthorizationPrompt {
  readonly grantScope?: 'site' | 'app';
  readonly target: string;
  readonly highRisk: boolean;
  readonly summary: string;
}

/** One controlled MCP tool call dispatched to an isolated session runner. */
export interface CallJob {
  readonly callId: string;
  readonly taskId: string;
  readonly botId: string;
  readonly threadId?: string;
  readonly tool: string;
  readonly arguments: Readonly<Record<string, unknown>>;
  /** Evaluated right before dispatch so grants approved by an earlier queued call apply immediately. */
  grants(): readonly string[];
  readonly signal: AbortSignal;
  /** Called when the runner requests owner authorization before touching the backend. */
  authorize(
    request: CallAuthorizationPrompt,
    signal: AbortSignal,
  ): Promise<{ readonly approved: boolean; readonly reason?: string }>;
}

/**
 * How a tool call ended on the Host side.
 * - `result`: the runner answered with a validated `ToolCallReport`.
 * - `not_run`: nothing ran on the backend (runner refused with `tools_mismatch`/`backend_failed`, cancelled while queued,
 *   or Host closing).
 * - `lost`: the call had started when the runner crashed, broke the wire, or was forcibly ended.
 */
export type CallOutcome =
  | { readonly kind: 'result'; readonly report: ToolCallReport }
  | { readonly kind: 'not_run'; readonly code: EffectErrorCode; readonly message: string }
  | { readonly kind: 'lost'; readonly message: string };

/** Live browser sessions at once (matches device task concurrency minus the reserved `main` slot). */
export const BROWSER_SESSIONS_MAX = 15;
/** How long a runner may take to abort an in-flight call before its session is ended. */
export const ABORT_GRACE_MS = 5_000;
/** How long a runner may take to close its backend session after `close` before its group is killed. */
export const CLOSE_GRACE_MS = 5_000;

export const DESKTOP_QUEUE_REASON = 'Waiting for another desktop action to finish';
export const BROWSER_QUEUE_REASON = 'Waiting for another browser action for this Bot to finish';

export interface EffectSessionsOptions {
  readonly runner: RunnerCommand;
  /** The session's fixed configuration, derived from Bot id, Host layout, and registered paths. */
  config(key: SessionKey): SessionConfig;
  /** A session opened, ended, or changed running/queued state. */
  changed(): void;
  readonly idleMs?: number;
  readonly abortGraceMs?: number;
  readonly closeGraceMs?: number;
  readonly browserSessionsMax?: number;
  readonly lineMaxBytes?: number;
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  /** Bounded wait for `agent-browser` CLI `close` and socket removal on POSIX; tests shorten this. */
  readonly cleanupGraceMs?: number;
  /** Windows: SDK native asset root holding koffi.node (`resolveSdkHosting().daemon.nativeAssetRoot`). */
  readonly nativeAssetRoot?: string;
  /** Windows DI seam for the kill-on-close Job Object. */
  readonly jobObject?: RunnerProcessOptions['jobObject'];
}

interface QueuedCall {
  readonly call: CallJob;
  /** The session the call waits on; a call queued on a session whose backend is gone moves to its successor. */
  session: Session;
  readonly done: (outcome: CallOutcome) => void;
  readonly outcome: Promise<CallOutcome>;
  authController?: AbortController;
  abortTimer?: ReturnType<typeof setTimeout>;
}

class Session {
  state: 'opening' | 'ready' | 'closing' | 'ended' = 'opening';
  process: RunnerProcess | undefined;
  config: SessionConfig | undefined;
  runtimeReady = false;
  openingCleanup: Promise<unknown> | undefined;
  queue: QueuedCall[] = [];
  current: QueuedCall | undefined;
  idleTimer: ReturnType<typeof setTimeout> | undefined;
  slot = false;
  pumping = false;
  lastActive = 0;
  handshake: ((answer: { ready: true } | { ready: false; code: EffectErrorCode; message: string }) => void) | undefined;
  readonly ended: Promise<void>;
  markEnded!: () => void;
  constructor(readonly key: SessionKey, readonly name: string, readonly predecessor: Promise<void> | undefined) {
    this.ended = new Promise(resolve => { this.markEnded = resolve; });
  }
}

const nameOf = (key: SessionKey): string => key.kind === 'desktop' ? 'desktop' : `browser:${key.botId}`;
const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

export class EffectSessions {
  readonly #options: EffectSessionsOptions;
  readonly #leases = new Map<string, Session>();
  readonly #all = new Set<Session>();
  #waiters: (() => void)[] = [];
  #clock = 0;
  #closed = false;

  constructor(options: EffectSessionsOptions) {
    this.#options = options;
  }

  /**
   * Queues one controlled tool call on its session and resolves when the call ends.
   * Browser calls serialize per Bot; desktop calls serialize Host-wide.
   */
  call(key: SessionKey, call: CallJob): Promise<CallOutcome> {
    if (this.#closed) return Promise.resolve({ kind: 'not_run', code: 'aborted', message: 'The Host is closing' });
    if (call.signal.aborted) return Promise.resolve({ kind: 'not_run', code: 'aborted', message: 'The tool call was cancelled before it ran' });
    const session = this.#lease(key);
    let resolve!: (outcome: CallOutcome) => void;
    const outcome = new Promise<CallOutcome>(settle => { resolve = settle; });
    let settled = false;
    const onAbort = () => this.#abort(job.session, job);
    const job: QueuedCall = {
      call,
      session,
      outcome,
      done: result => {
        if (settled) return;
        settled = true;
        if (job.abortTimer) clearTimeout(job.abortTimer);
        if (job.authController) { job.authController.abort(); job.authController = undefined; }
        call.signal.removeEventListener('abort', onAbort);
        resolve(result);
      },
    };
    call.signal.addEventListener('abort', onAbort, { once: true });
    session.queue.push(job);
    if (session.idleTimer) { clearTimeout(session.idleTimer); session.idleTimer = undefined; }
    this.#options.changed();
    void this.#pump(session);
    return outcome;
  }

  /** Queue reason for a waiting desktop call matching `taskId` or `threadId`, or undefined when not queued. */
  desktopQueueReason(filter?: { readonly taskId?: string; readonly threadId?: string }): string | undefined {
    const desktop = this.#leases.get('desktop');
    if (!desktop || desktop.current === undefined || desktop.queue.length === 0) return undefined;
    if (filter === undefined) return DESKTOP_QUEUE_REASON;
    const queued = desktop.queue.some(job =>
      (filter.taskId !== undefined && job.call.taskId === filter.taskId)
      || (filter.threadId !== undefined && job.call.threadId === filter.threadId));
    return queued ? DESKTOP_QUEUE_REASON : undefined;
  }

  view(): { browser: Record<string, EffectsSessionView>; desktop: EffectsSessionView | null } {
    const browser: Record<string, EffectsSessionView> = {};
    let desktop: EffectsSessionView | null = null;
    for (const session of this.#leases.values()) {
      const queued = session.queue.map(job => job.call.callId);
      const running = session.current?.call.callId ?? null;
      const queueReason = running !== null && queued.length > 0
        ? (session.key.kind === 'desktop' ? DESKTOP_QUEUE_REASON : BROWSER_QUEUE_REASON)
        : null;
      const view: EffectsSessionView = {
        state: session.state === 'ready' ? 'ready' : 'opening',
        running,
        queued,
        queueReason,
      };
      if (session.key.kind === 'browser') browser[session.key.botId] = view; else desktop = view;
    }
    return { browser, desktop };
  }

  /** Ends a key's session, if live, and resolves once its process group / Job Object ended. */
  async end(key: SessionKey, reason: string): Promise<void> {
    const session = this.#leases.get(nameOf(key));
    if (session) await this.#close(session, reason);
  }

  /** Ends every session of one backend kind, as when its settings changed. */
  async endKind(kind: SessionKey['kind'], reason: string): Promise<void> {
    await Promise.all([...this.#leases.values()].filter(session => session.key.kind === kind).map(session => this.#close(session, reason)));
  }

  /** Host close: ends every session and awaits every runner's exit. */
  async close(): Promise<void> {
    this.#closed = true;
    await Promise.all([...this.#all].map(session => this.#close(session, 'The Host closed')));
  }

  #lease(key: SessionKey): Session {
    const name = nameOf(key);
    const live = this.#leases.get(name);
    if (live) return live;
    const closing = [...this.#all].find(session => session.name === name);
    const session = new Session(key, name, closing?.ended);
    this.#leases.set(name, session);
    this.#all.add(session);
    return session;
  }

  async #pump(session: Session): Promise<void> {
    if (session.pumping) return;
    session.pumping = true;
    try {
      while (session.state !== 'ended' && session.state !== 'closing' && session.queue.length) {
        if (!session.process && !(await this.#open(session))) return;
        const job = session.queue.shift();
        if (!job) break;
        session.current = job;
        session.lastActive = ++this.#clock;
        const message: HostToRunner = {
          type: 'call',
          callId: job.call.callId,
          tool: job.call.tool,
          arguments: job.call.arguments,
          grants: [...job.call.grants()],
        };
        session.process!.send(message);
        this.#options.changed();
        await job.outcome;
        if (session.current === job) session.current = undefined;
        this.#options.changed();
      }
      if (session.state === 'ready' && !session.queue.length && !session.current) {
        session.lastActive = ++this.#clock;
        session.idleTimer = setTimeout(() => void this.#close(session, 'The session was idle'), this.#options.idleMs ?? SESSION_IDLE_MS);
        this.#wake();
      }
    } finally {
      session.pumping = false;
    }
  }

  async #open(session: Session): Promise<boolean> {
    await session.predecessor;
    if (session.key.kind === 'browser' && !(await this.#admit(session))) return false;
    if (session.state !== 'opening') return false;
    let config: SessionConfig;
    const platform = this.#options.platform ?? process.platform;
    try {
      config = this.#options.config(session.key);
      await mkdir(config.stateDir, { recursive: true, mode: 0o700 });
      if (session.state !== 'opening') return false;
      if (config.backend === 'agent-browser') {
        await mkdir(config.profileDir, { recursive: true, mode: 0o700 });
        if (session.state !== 'opening') return false;
        if (platform !== 'win32') {
          const cleanup = cleanupBrowserSession({
            session: config.session,
            runtimeDir: config.runtimeDir,
            executable: config.executable,
            stateDir: config.stateDir,
            platform,
            ...(this.#options.env === undefined ? {} : { env: this.#options.env }),
            ...(this.#options.cleanupGraceMs === undefined ? {} : { graceMs: this.#options.cleanupGraceMs }),
          });
          session.openingCleanup = cleanup;
          try {
            await cleanup;
          } finally {
            if (session.openingCleanup === cleanup) session.openingCleanup = undefined;
          }
          if (session.state !== 'opening') return false;
        }
        ensurePrivateDir(config.runtimeDir, { parentToo: true, platform });
        session.runtimeReady = true;
      }
      session.config = config;
    } catch (error) {
      await this.#finish(session, 'backend_failed', error instanceof Error ? error.message : String(error));
      return false;
    }

    const answer = new Promise<{ ready: true } | { ready: false; code: EffectErrorCode; message: string }>(resolve => {
      session.handshake = resolve;
    });
    session.process = new RunnerProcess(this.#options.runner, {
      onMessage: message => this.#receive(session, message),
      onMalformed: reason => void this.#finish(session, 'backend_failed', reason),
      onExit: reason => {
        session.handshake?.({ ready: false, code: 'backend_failed', message: reason });
        if (session.state === 'opening' || session.state === 'ready') void this.#finish(session, 'backend_failed', reason);
      },
      ...(this.#options.lineMaxBytes === undefined ? {} : { lineMaxBytes: this.#options.lineMaxBytes }),
      ...(this.#options.platform === undefined ? {} : { platform: this.#options.platform }),
      ...(this.#options.env === undefined ? {} : { env: this.#options.env }),
      ...(this.#options.nativeAssetRoot === undefined ? {} : { nativeAssetRoot: this.#options.nativeAssetRoot }),
      ...(this.#options.jobObject === undefined ? {} : { jobObject: this.#options.jobObject }),
    });

    try {
      // On Windows, place the runner in its kill-on-close Job Object before `open` lets it spawn any backend process.
      await session.process.adopt();
    } catch (error) {
      session.handshake = undefined;
      await this.#finish(session, 'backend_failed', error instanceof Error ? error.message : String(error));
      return false;
    }
    if (session.state !== 'opening') {
      await session.ended;
      return false;
    }
    session.process.send({ type: 'open', config });
    const opened = await answer;
    session.handshake = undefined;
    if (!opened.ready) {
      await this.#finish(session, opened.code, opened.message);
      return false;
    }
    if (session.state !== 'opening') return false;
    session.state = 'ready';
    this.#options.changed();
    return true;
  }

  async #admit(session: Session): Promise<boolean> {
    const max = this.#options.browserSessionsMax ?? BROWSER_SESSIONS_MAX;
    for (;;) {
      if (session.state !== 'opening') return false;
      const holders = [...this.#all].filter(other => other.slot);
      if (holders.length < max) {
        session.slot = true;
        return true;
      }
      const idle = holders.filter(other => other.state === 'ready' && !other.current && !other.queue.length)
        .sort((a, b) => a.lastActive - b.lastActive)[0];
      if (idle) await this.#close(idle, 'Another Bot needed a browser session');
      else await new Promise<void>(resolve => this.#waiters.push(resolve));
    }
  }

  #wake(): void {
    const waiters = this.#waiters;
    this.#waiters = [];
    for (const wake of waiters) wake();
  }

  #receive(session: Session, message: RunnerToHost): void {
    if (session.state === 'opening' && session.handshake) {
      if (message.type === 'ready') session.handshake({ ready: true });
      else if (message.type === 'refused') {
        session.handshake({
          ready: false,
          code: message.code,
          message: `The runner refused the session (${message.code}): ${message.message}`,
        });
      } else {
        void this.#finish(session, 'backend_failed', 'The runner wrote a message before it was ready');
      }
      return;
    }
    const job = session.current;
    if (message.type === 'authorize') {
      if (!job || message.callId !== job.call.callId || job.authController !== undefined) {
        void this.#finish(session, 'backend_failed', 'The runner sent an unexpected authorize request');
        return;
      }
      const controller = new AbortController();
      job.authController = controller;
      void job.call.authorize({
        ...(message.grantScope === undefined ? {} : { grantScope: message.grantScope }),
        target: message.target,
        highRisk: message.highRisk,
        summary: message.summary,
      }, controller.signal).then(
        verdict => {
          if (job.authController === controller) job.authController = undefined;
          if (session.state !== 'ready' || session.current !== job || controller.signal.aborted) return;
          session.process?.send({
            type: 'authorization',
            callId: message.callId,
            approved: verdict.approved,
            ...(verdict.reason === undefined ? {} : { reason: verdict.reason }),
          });
        },
        () => {
          if (job.authController === controller) job.authController = undefined;
          if (session.state !== 'ready' || session.current !== job || controller.signal.aborted) return;
          session.process?.send({
            type: 'authorization',
            callId: message.callId,
            approved: false,
            reason: 'Tool authorization is unavailable',
          });
        },
      );
      return;
    }

    if (message.type !== 'result' || !job || message.result.callId !== job.call.callId) {
      void this.#finish(session, 'backend_failed', `The runner wrote an unexpected ${message.type} message`);
      return;
    }
    const problem = toolCallReportProblem(message.result);
    if (problem) {
      void this.#finish(session, 'backend_failed', problem);
      return;
    }
    session.current = undefined;
    // Closing before `done` keeps the pump from sending the next queued call to a runner that is exiting.
    if (message.sessionEnds) this.#replace(session, 'The runner ended its session because its backend stopped');
    job.done({ kind: 'result', report: message.result });
  }

  /**
   * Ends a session whose backend is gone and moves its queued calls, none of which ran, to a fresh session. A session
   * already closing for another reason keeps its queue, which that close refuses.
   */
  #replace(session: Session, reason: string): void {
    const queued = session.state === 'ready' && !this.#closed ? session.queue.splice(0) : [];
    void this.#close(session, reason);
    if (!queued.length) return;
    const successor = this.#lease(session.key);
    for (const job of queued) job.session = successor;
    successor.queue.push(...queued);
    void this.#pump(successor);
  }

  #abort(session: Session, job: QueuedCall): void {
    const queued = session.queue.indexOf(job);
    if (queued !== -1) {
      session.queue.splice(queued, 1);
      job.done({ kind: 'not_run', code: 'aborted', message: 'The tool call was cancelled before it ran' });
      this.#options.changed();
      return;
    }
    if (session.current !== job) return;
    job.authController?.abort();
    job.authController = undefined;
    session.process?.send({ type: 'abort', callId: job.call.callId });
    job.abortTimer = setTimeout(() => {
      if (session.current === job) void this.#finish(session, 'aborted', 'The tool call did not stop after it was cancelled');
    }, this.#options.abortGraceMs ?? ABORT_GRACE_MS);
  }

  async #close(session: Session, reason: string): Promise<void> {
    if (session.state === 'ended' || session.state === 'closing') return session.ended;
    const wasOpen = session.process?.alive === true && session.state === 'ready';
    session.state = 'closing';
    if (this.#leases.get(session.name) === session) this.#leases.delete(session.name);
    if (session.idleTimer) { clearTimeout(session.idleTimer); session.idleTimer = undefined; }
    this.#options.changed();
    if (wasOpen) {
      session.process!.send({ type: 'close' });
      await Promise.race([session.process!.exited, delay(this.#options.closeGraceMs ?? CLOSE_GRACE_MS)]);
    }
    await this.#finish(session, 'aborted', reason);
  }

  async #finish(session: Session, code: EffectErrorCode, reason: string): Promise<void> {
    if (session.state === 'ended') return session.ended;
    session.state = 'ended';
    if (this.#leases.get(session.name) === session) this.#leases.delete(session.name);
    if (session.idleTimer) { clearTimeout(session.idleTimer); session.idleTimer = undefined; }
    const current = session.current;
    const queue = session.queue;
    session.current = undefined;
    session.queue = [];
    current?.authController?.abort();
    current?.done({ kind: 'lost', message: reason });
    for (const job of queue) job.done({ kind: 'not_run', code, message: reason });
    try {
      await session.openingCleanup?.catch(() => undefined);
      await session.process?.kill();
      if (session.runtimeReady && session.config?.backend === 'agent-browser') {
        session.runtimeReady = false;
        const platform = this.#options.platform ?? process.platform;
        if (platform !== 'win32') {
          const browser = session.config;
          await cleanupBrowserSession({
            session: browser.session,
            runtimeDir: browser.runtimeDir,
            executable: browser.executable,
            stateDir: browser.stateDir,
            platform,
            ...(this.#options.env === undefined ? {} : { env: this.#options.env }),
            ...(this.#options.cleanupGraceMs === undefined ? {} : { graceMs: this.#options.cleanupGraceMs }),
          }).catch((error: unknown) => {
            console.error(`Could not clean up leftover browser session ${browser.session}:`, error);
          });
        }
      }
    } finally {
      session.slot = false;
      this.#all.delete(session);
      session.markEnded();
      this.#wake();
      this.#options.changed();
    }
  }
}
