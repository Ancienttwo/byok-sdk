/**
 * Session leases (ADR-058 D5, D6): at most one browser session per Bot and one desktop session per Host. A session is one
 * runner child and the backend processes it starts, in a process group of its own. The first card opens it and later
 * cards reuse it, so a card can continue on the page the previous one observed. Cards of one session run one at a time.
 *
 * A session ends SESSION_IDLE_MS after its last card settled, when the owner closes it, when its Bot is archived, when
 * its backend's settings change, and when the Host closes; then its whole group ends. Nothing here outlives the Host.
 */
import { mkdir } from 'node:fs/promises';
import { ensurePrivateDir } from '../../effects/private-dir.ts';
import { DEVICE_CONCURRENCY } from '@byok-sdk/bot-collaboration/host-kit';
import {
  SESSION_IDLE_MS, type BrowserRunDraft, type DesktopRunDraft, type HostToRunner, type RunnerToHost, type RunReport, type SessionConfig,
} from '../../effects/protocol.ts';
import { cleanupBrowserSession } from './browser-cleanup.ts';
import { reportProblem } from './report.ts';
import { RunnerProcess, type RunnerCommand, type RunnerProcessOptions } from './runner-process.ts';
import type { EffectsSessionView } from './types.ts';

export type SessionKey = { readonly kind: 'browser'; readonly botId: string } | { readonly kind: 'desktop' };

/** One confirmed card for a session. Its run id is the card id. */
export type RunJob = { readonly runId: string; readonly signal: AbortSignal } & (
  | { readonly action: 'browser_run'; readonly draft: BrowserRunDraft }
  | { readonly action: 'desktop_run'; readonly draft: DesktopRunDraft });

/**
 * How a run ended on the Host's side. `report`: the runner reported, whatever its outcome. `not_run`: no step can have run
 * (the runner refused, the session could not open or ended first, or the card was aborted while it waited). `lost`: the
 * run had started when the runner exited, broke the wire or was ended, so some steps may have taken effect.
 */
export type RunOutcome =
  | { readonly kind: 'report'; readonly report: RunReport }
  | { readonly kind: 'not_run'; readonly message: string }
  | { readonly kind: 'lost'; readonly message: string };

/**
 * Live browser sessions at once. ADR-058 D6 lets different Bots' browser cards run in parallel up to the Host's
 * `deviceConcurrency` headroom. This Host passes K8 no `deviceConcurrency`, so K8 runs with DEVICE_CONCURRENCY and keeps
 * one of its slots for user work; the runners are not K8 tasks, so the Host bounds them by the same number less that slot.
 * A session over the bound evicts the least recently used idle one, or waits for one to settle.
 */
export const BROWSER_SESSIONS_MAX = DEVICE_CONCURRENCY - 1;
/** How long a runner may take to stop a run after `abort` before its session ends. */
export const ABORT_GRACE_MS = 5_000;
/** How long a runner may take to close its backend session after `close` before its group is killed. */
export const CLOSE_GRACE_MS = 5_000;

export interface EffectSessionsOptions {
  readonly runner: RunnerCommand;
  /** The session's fixed configuration, from the Host layout and the current settings. A throw fails the cards waiting for it. */
  config(key: SessionKey): SessionConfig;
  /** A session opened, ended or has a new latest observation. */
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

interface Job {
  readonly run: RunJob;
  /** Gives the run its outcome once; later calls do nothing. */
  readonly done: (outcome: RunOutcome) => void;
  readonly outcome: Promise<RunOutcome>;
  abortTimer?: ReturnType<typeof setTimeout>;
}

class Session {
  state: 'opening' | 'ready' | 'closing' | 'ended' = 'opening';
  process: RunnerProcess | undefined;
  config: SessionConfig | undefined;
  /** True once this session verified and took ownership of its POSIX browser `runtimeDir`. */
  runtimeReady = false;
  /** In-flight pre-open POSIX browser cleanup that `#finish` drains before `ended` resolves. */
  openingCleanup: Promise<unknown> | undefined;
  queue: Job[] = [];
  current: Job | undefined;
  latestObservation: string | null = null;
  idleTimer: ReturnType<typeof setTimeout> | undefined;
  /** Holds one of the browser bound's places, from before its runner spawns until it ended. */
  slot = false;
  pumping = false;
  /** The LRU order of idle eviction. */
  lastActive = 0;
  handshake: ((answer: { ready: true } | { ready: false; message: string }) => void) | undefined;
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
  /** The live lease of each key. A session leaves it when it starts closing; a new card then opens the next one after it ended. */
  readonly #leases = new Map<string, Session>();
  /** Every session that has not ended, closing ones included. */
  readonly #all = new Set<Session>();
  #waiters: (() => void)[] = [];
  #clock = 0;
  #closed = false;

  constructor(options: EffectSessionsOptions) {
    this.#options = options;
  }

  /**
   * Queues one card on its session and resolves when the run ended. The desktop key is one queue for the whole Host. A
   * card aborted while it waits never reaches the runner; one aborted while it runs gets `abort`, and its session ends
   * if the runner has not stopped within the grace.
   */
  run(key: SessionKey, run: RunJob): Promise<RunOutcome> {
    if (this.#closed) return Promise.resolve({ kind: 'not_run', message: 'The Host is closing' });
    if (run.signal.aborted) return Promise.resolve({ kind: 'not_run', message: 'The card was cancelled before it ran' });
    const session = this.#lease(key);
    let resolve!: (outcome: RunOutcome) => void;
    const outcome = new Promise<RunOutcome>(settle => { resolve = settle; });
    let settled = false;
    const onAbort = () => this.#abort(session, job);
    const job: Job = {
      run, outcome,
      done: result => {
        if (settled) return;
        settled = true;
        if (job.abortTimer) clearTimeout(job.abortTimer);
        run.signal.removeEventListener('abort', onAbort);
        resolve(result);
      },
    };
    run.signal.addEventListener('abort', onAbort, { once: true });
    session.queue.push(job);
    if (session.idleTimer) { clearTimeout(session.idleTimer); session.idleTimer = undefined; }
    this.#options.changed();
    void this.#pump(session);
    return outcome;
  }

  /** The latest observation of a key's live session, or null when there is none: the next card must start `fresh`. */
  latestObservation(key: SessionKey): string | null {
    const session = this.#leases.get(nameOf(key));
    return session && session.state === 'ready' ? session.latestObservation : null;
  }

  view(): { browser: Record<string, EffectsSessionView>; desktop: EffectsSessionView | null } {
    const browser: Record<string, EffectsSessionView> = {};
    let desktop: EffectsSessionView | null = null;
    for (const session of this.#leases.values()) {
      const view: EffectsSessionView = {
        state: session.state === 'ready' ? 'ready' : 'opening', running: session.current?.run.runId ?? null,
        queued: session.queue.map(job => job.run.runId), latestObservation: session.state === 'ready' ? session.latestObservation : null,
      };
      if (session.key.kind === 'browser') browser[session.key.botId] = view; else desktop = view;
    }
    return { browser, desktop };
  }

  /** Ends a key's session, if one is live, and resolves once its group ended. */
  async end(key: SessionKey, reason: string): Promise<void> {
    const session = this.#leases.get(nameOf(key));
    if (session) await this.#close(session, reason);
  }

  /** Ends every session of one backend kind, as when its settings changed. */
  async endKind(kind: SessionKey['kind'], reason: string): Promise<void> {
    await Promise.all([...this.#leases.values()].filter(session => session.key.kind === kind).map(session => this.#close(session, reason)));
  }

  /** Host close: ends every session and awaits every runner's exit. No card can start after it. */
  async close(): Promise<void> {
    this.#closed = true;
    await Promise.all([...this.#all].map(session => this.#close(session, 'The Host closed')));
  }

  #lease(key: SessionKey): Session {
    const name = nameOf(key);
    const live = this.#leases.get(name);
    if (live) return live;
    // A closing session of the same key still holds the profile, so the next one opens after it ended.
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
        // The owner may cancel the last waiting card while the runner opens: the session then idles with nothing to run.
        const job = session.queue.shift();
        if (!job) break;
        session.current = job;
        session.lastActive = ++this.#clock;
        session.process!.send({ type: 'run', runId: job.run.runId, ...(job.run.action === 'browser_run'
          ? { action: 'browser_run', draft: job.run.draft } : { action: 'desktop_run', draft: job.run.draft }) } as HostToRunner);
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

  /** Spawns the runner and waits for `ready`. False when the session ended instead; its cards then have their outcome. */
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
      await this.#finish(session, error instanceof Error ? error.message : String(error));
      return false;
    }
    const answer = new Promise<{ ready: true } | { ready: false; message: string }>(resolve => { session.handshake = resolve; });
    session.process = new RunnerProcess(this.#options.runner, {
      onMessage: message => this.#receive(session, message),
      onMalformed: reason => void this.#finish(session, reason),
      onExit: reason => {
        session.handshake?.({ ready: false, message: reason });
        // A closing session's own close finishes it, with the close's reason.
        if (session.state === 'opening' || session.state === 'ready') void this.#finish(session, reason);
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
      await this.#finish(session, error instanceof Error ? error.message : String(error));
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
      await this.#finish(session, opened.message);
      return false;
    }
    if (session.state !== 'opening') return false;
    session.state = 'ready';
    this.#options.changed();
    return true;
  }

  /** Takes a place under the browser bound: a free one, an idle session's place, or the next one freed. */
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
      else if (message.type === 'refused') session.handshake({ ready: false, message: `The runner refused the session (${message.code}): ${message.message}` });
      else void this.#finish(session, 'The runner reported a run before it was ready');
      return;
    }
    const job = session.current;
    if (message.type !== 'report' || !job || message.report.runId !== job.run.runId) {
      void this.#finish(session, `The runner wrote an unexpected ${message.type} message`);
      return;
    }
    const problem = reportProblem(message.report);
    if (problem) {
      void this.#finish(session, problem);
      return;
    }
    session.latestObservation = message.report.latestObservation;
    session.current = undefined;
    job.done({ kind: 'report', report: message.report });
  }

  #abort(session: Session, job: Job): void {
    const queued = session.queue.indexOf(job);
    if (queued !== -1) {
      session.queue.splice(queued, 1);
      job.done({ kind: 'not_run', message: 'The card was cancelled before it ran' });
      this.#options.changed();
      return;
    }
    if (session.current !== job) return;
    session.process?.send({ type: 'abort', runId: job.run.runId });
    job.abortTimer = setTimeout(() => {
      if (session.current === job) void this.#finish(session, 'The run did not stop after it was cancelled');
    }, this.#options.abortGraceMs ?? ABORT_GRACE_MS);
  }

  /** Graceful end: `close`, a grace for the runner to close its backend session, then the group ends. */
  async #close(session: Session, reason: string): Promise<void> {
    if (session.state === 'ended') return session.ended;
    if (session.state === 'closing') return session.ended;
    const wasOpen = session.process?.alive === true && session.state === 'ready';
    session.state = 'closing';
    if (this.#leases.get(session.name) === session) this.#leases.delete(session.name);
    if (session.idleTimer) { clearTimeout(session.idleTimer); session.idleTimer = undefined; }
    this.#options.changed();
    if (wasOpen) {
      session.process!.send({ type: 'close' });
      await Promise.race([session.process!.exited, delay(this.#options.closeGraceMs ?? CLOSE_GRACE_MS)]);
    }
    await this.#finish(session, reason);
  }

  /**
   * Ends a session now: its running card is lost, its waiting cards never ran, its observation is gone, and its process
   * group is killed. Resolves once the runner exited.
   */
  async #finish(session: Session, reason: string): Promise<void> {
    if (session.state === 'ended') return session.ended;
    session.state = 'ended';
    if (this.#leases.get(session.name) === session) this.#leases.delete(session.name);
    if (session.idleTimer) { clearTimeout(session.idleTimer); session.idleTimer = undefined; }
    session.latestObservation = null;
    const current = session.current, queue = session.queue;
    session.current = undefined;
    session.queue = [];
    current?.done({ kind: 'lost', message: reason });
    for (const job of queue) job.done({ kind: 'not_run', message: reason });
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
