import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { Readable, Writable } from 'node:stream';
import { AGENT_SIGN_IN_ORIGINS } from '../../bridge/domains/agents.ts';
import { parseHostExternalUrl } from '../external-url.ts';
import type { SignInChange, SignInView } from './types.ts';

/**
 * Each AI's own login program, run by the Host so the person never types a command (owner 2026-12-07). The program
 * opens the browser itself where it can, prints its link (and a one-time code for device sign-in), stores the
 * sign-in where the AI keeps it, and exits 0. The Host never reads or stores the sign-in (it only watches the output).
 */
export const SIGN_IN_ARGS: Readonly<Record<string, readonly string[]>> = {
  // Claude Code 2.x: opens claude.ai, takes the browser's callback, and asks for a pasted code when it cannot.
  claude: ['auth', 'login', '--claudeai'],
  // Codex: opens auth.openai.com with a localhost callback.
  codex: ['login'],
  // agy 1.5.x: its only sign-in flag; Google sign-in, then it exits.
  agy: ['acp', '--login'],
};

export const SIGN_IN_TIMEOUT_MS = 10 * 60_000;
/** Enough for a login program's banner, link and prompts; later output is not read. */
const OUTPUT_MAX = 64 * 1024;
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07]*(?:\x07|\x1b\\)/g;
// Only a link the program has finished printing (whitespace or a quote after it): output arrives in chunks.
const URL_PATTERN = /https:\/\/[^\s"'<>`]+(?=[\s"'<>`])/g;
const USER_CODE = /\b([A-Z0-9]{4,5}-[A-Z0-9]{4,5})\b/;
const ASKS_FOR_CODE = /paste\s+(?:the\s+)?(?:auth(?:orization)?\s+)?code|enter\s+(?:the\s+)?(?:auth(?:orization)?\s+)?code/i;

/** The part of a child process a sign-in uses; tests pass a fake. */
export interface SignInProcess {
  readonly stdout: Readable | null;
  readonly stderr: Readable | null;
  readonly stdin: Writable | null;
  once(event: 'exit', listener: (code: number | null) => void): unknown;
  once(event: 'error', listener: (error: Error) => void): unknown;
  kill(signal?: NodeJS.Signals): boolean;
}

export type SignInSpawn = (command: string, args: readonly string[], env: Readonly<Record<string, string>>) => SignInProcess;

const spawnLogin: SignInSpawn = (command, args, env) =>
  spawn(command, [...args], { env: { ...env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });

interface Session {
  view: SignInView;
  readonly child: SignInProcess;
  readonly timer: ReturnType<typeof setTimeout>;
  output: string;
  ended: boolean;
}

export interface SignInOptions {
  /** The AI's login program, from the Host's last runtime read; undefined when it is not on this computer. */
  executable(runtime: string): string | undefined;
  /**
   * The environment the daemon runs `runtime` under (the adapters' login-shell policy), so signing in writes the
   * credentials where the runtime check and its tasks read them (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, PATH for node).
   */
  environment(runtime: string): Promise<Readonly<Record<string, string>>>;
  changed(): void;
  spawn?: SignInSpawn;
  timeoutMs?: number;
  now?: () => number;
}

/** The Host's sign-ins: at most one per AI at a time, the latest kept per AI for the view. */
export class SignInSessions {
  readonly #options: SignInOptions;
  readonly #latest = new Map<string, Session>();

  constructor(options: SignInOptions) {
    this.#options = options;
  }

  /** The latest sign-in of `runtime` this Host run, or null. */
  latest(runtime: string): SignInView | null {
    return this.#latest.get(runtime)?.view ?? null;
  }

  async start(runtime: string): Promise<SignInChange> {
    const args = SIGN_IN_ARGS[runtime];
    if (args === undefined) return { ok: false, code: 'unsupported', message: `${runtime} has no sign-in the app can run` };
    const active = this.#latest.get(runtime);
    if (active !== undefined && !active.ended) return { ok: true, ...active.view };
    const executable = this.#options.executable(runtime);
    if (executable === undefined) return { ok: false, code: 'not_installed', message: `${runtime} is not on this computer` };
    let env: Readonly<Record<string, string>>;
    try {
      env = await this.#options.environment(runtime);
    } catch {
      return { ok: false, code: 'not_installed', message: `${runtime} could not start: its environment could not be read` };
    }
    // A second press while the environment was read finds the first sign-in.
    const raced = this.#latest.get(runtime);
    if (raced !== undefined && !raced.ended) return { ok: true, ...raced.view };
    const now = this.#options.now?.() ?? Date.now();
    const timeoutMs = this.#options.timeoutMs ?? SIGN_IN_TIMEOUT_MS;
    const sessionId = randomUUID();
    let child: SignInProcess;
    try {
      child = (this.#options.spawn ?? spawnLogin)(executable, args, env);
    } catch {
      return { ok: false, code: 'not_installed', message: `${runtime} could not start` };
    }
    const session: Session = {
      view: { sessionId, runtime, phase: 'starting', expiresAt: new Date(now + timeoutMs).toISOString() },
      child,
      timer: setTimeout(() => this.#end(session, 'failed', 'timeout'), timeoutMs),
      output: '',
      ended: false,
    };
    session.timer.unref?.();
    this.#latest.set(runtime, session);
    const read = (chunk: Buffer | string) => this.#read(session, String(chunk));
    child.stdout?.on('data', read);
    child.stderr?.on('data', read);
    // A login program that exits before reading a pasted code must not crash the Host on EPIPE.
    child.stdin?.on('error', () => {});
    child.once('error', () => this.#end(session, 'failed', 'not_installed'));
    child.once('exit', code => {
      if (code === 0) this.#end(session, 'signedIn');
      else this.#end(session, 'failed', session.view.url === undefined ? 'no_link' : 'exited');
    });
    this.#options.changed();
    return { ok: true, ...session.view };
  }

  cancel(sessionId: string): SignInChange {
    const session = this.#find(sessionId);
    if (session === undefined) return { ok: false, code: 'no_session', message: 'No sign-in with that id is running' };
    this.#end(session, 'cancelled');
    return { ok: true, ...session.view };
  }

  /** Hands the code the browser showed to the login program, which then finishes the sign-in. */
  submitCode(sessionId: string, code: string): SignInChange {
    const session = this.#find(sessionId);
    if (session === undefined) return { ok: false, code: 'no_session', message: 'No sign-in with that id is running' };
    if (session.view.phase !== 'waiting') return { ok: false, code: 'busy', message: 'The sign-in is not waiting for a code' };
    session.child.stdin?.write(`${code.trim()}\n`);
    session.view = { ...session.view, phase: 'verifying' };
    this.#options.changed();
    return { ok: true, ...session.view };
  }

  /** Stops every running login program (Host shutdown). */
  close(): void {
    for (const session of this.#latest.values()) this.#end(session, 'cancelled');
  }

  #find(sessionId: string): Session | undefined {
    for (const session of this.#latest.values()) {
      if (session.view.sessionId === sessionId && !session.ended) return session;
    }
    return undefined;
  }

  #read(session: Session, chunk: string): void {
    if (session.ended || session.output.length >= OUTPUT_MAX) return;
    session.output = (session.output + chunk.replace(ANSI, '')).slice(0, OUTPUT_MAX);
    const origins = AGENT_SIGN_IN_ORIGINS[session.view.runtime] ?? [];
    const url = session.view.url ?? [...session.output.matchAll(URL_PATTERN)]
      .map(match => parseHostExternalUrl(match[0].replace(/[.,;:)\]]+$/, ''), origins))
      .find((href): href is string => href !== null);
    const userCode = session.view.userCode ?? (url === undefined ? undefined : USER_CODE.exec(session.output)?.[1]);
    const needsCode = session.view.needsCode === true || ASKS_FOR_CODE.test(session.output);
    const next: SignInView = {
      ...session.view,
      ...(url === undefined ? {} : { url }),
      ...(userCode === undefined ? {} : { userCode }),
      ...(needsCode ? { needsCode: true } : {}),
      phase: session.view.phase === 'starting' && url !== undefined ? 'waiting' : session.view.phase,
    };
    if (JSON.stringify(next) === JSON.stringify(session.view)) return;
    session.view = next;
    this.#options.changed();
  }

  #end(session: Session, phase: 'signedIn' | 'failed' | 'cancelled', error?: string): void {
    if (session.ended) return;
    session.ended = true;
    clearTimeout(session.timer);
    if (phase !== 'signedIn') session.child.kill();
    const { error: _previous, ...view } = session.view;
    session.view = { ...view, phase, ...(phase === 'failed' && error !== undefined ? { error } : {}) };
    this.#options.changed();
  }
}
