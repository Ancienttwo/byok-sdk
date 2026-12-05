/**
 * The `byok-effects-runner` role (ADR-058 D5): one process is one browser or desktop session. The Host spawns
 * `<host executable> [entry] byok-effects-runner` with no further argument and talks JSON lines: its messages on
 * stdin, the runner's on stdout, diagnostics on stderr. The first line is `open`; the runner starts the backend and
 * answers `ready` or `refused`. Then `run` cards arrive one at a time, `abort` stops the current run before its next
 * step, and `close` or stdin EOF (the Host is gone) closes the backend session explicitly before the runner exits.
 */
import { createInterface } from 'node:readline';
import { z } from 'zod';
import { EFFECTS_RUNNER_COMMAND, runnerToHostSchema, type RunnerToHost, type SessionConfig } from '../protocol.ts';
import { startBrowserSession } from './browser.ts';
import { startDesktopSession } from './desktop.ts';
import { RunEngine, type SessionRunner } from './run.ts';
import { diagnostic, type StartRefusal } from './session.ts';

/** The longest line the Host sends: a run carries one draft of at most 16 KiB. */
const HOST_LINE_MAX_BYTES = 64 * 1024;

const path = z.string().min(1).max(4_096);
const sessionConfigSchema = z.discriminatedUnion('backend', [
  z.strictObject({
    backend: z.literal('agent-browser'), executable: path, chromeExecutable: path, session: z.string().min(1).max(64),
    profileDir: path, stateDir: path, runtimeDir: path,
  }),
  z.strictObject({ backend: z.literal('agent-desktop'), executable: path, stateDir: path }),
]) satisfies z.ZodType<SessionConfig>;
/** The wire envelope of `HostToRunner`; a draft is checked against its closed JSON schema by the run engine. */
const hostToRunnerSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('open'), config: sessionConfigSchema }),
  z.strictObject({ type: z.literal('run'), runId: z.string().min(1).max(128), action: z.enum(['browser_run', 'desktop_run']), draft: z.unknown() }),
  z.strictObject({ type: z.literal('abort'), runId: z.string().min(1).max(128) }),
  z.strictObject({ type: z.literal('close') }),
]);
type Incoming = z.infer<typeof hostToRunnerSchema>;

async function openSession(config: SessionConfig): Promise<SessionRunner | StartRefusal> {
  if (config.backend === 'agent-browser') {
    const browser = await startBrowserSession(config);
    return 'code' in browser ? browser : new RunEngine(browser);
  }
  const desktop = await startDesktopSession(config);
  return 'code' in desktop ? desktop : new RunEngine(desktop);
}

function send(message: RunnerToHost): void {
  // The runner's own output is held to the Host's schema, so a bound it misses fails here and not in the Host.
  process.stdout.write(`${JSON.stringify(runnerToHostSchema.parse(message))}\n`);
}

/** Runs the role on the arguments after the command; resolves to the exit code once the session is closed. */
export async function runEffectsRunner(args: readonly string[]): Promise<number> {
  // Everything travels on stdin, so an argument can only be a mistake or an attempt to steer the session.
  if (args.length !== 0) {
    diagnostic(`${EFFECTS_RUNNER_COMMAND} takes no arguments`);
    return 2;
  }
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })[Symbol.asyncIterator]();
  const next = async (): Promise<Incoming | 'eof' | 'invalid'> => {
    const line = await lines.next();
    if (line.done) return 'eof';
    if (Buffer.byteLength(line.value) > HOST_LINE_MAX_BYTES) return 'invalid';
    try {
      const parsed = hostToRunnerSchema.safeParse(JSON.parse(line.value));
      return parsed.success ? parsed.data : 'invalid';
    } catch {
      return 'invalid';
    }
  };

  const first = await next();
  if (first === 'eof') return 0;
  if (first === 'invalid' || first.type !== 'open') {
    diagnostic('the first message must be open');
    return 1;
  }
  const session = await openSession(first.config).catch((error: Error): StartRefusal => {
    diagnostic(`backend start failed: ${error.message}`);
    return { code: 'backend_failed', message: 'the backend could not be started' };
  });
  if ('code' in session) {
    send({ type: 'refused', code: session.code, message: session.message });
    return 1;
  }
  send({ type: 'ready', backend: session.backend, backendVersion: session.backendVersion });

  let current: { readonly runId: string; aborted: boolean; done: Promise<void> } | undefined;
  let exitCode = 0;
  for (;;) {
    const message = await next();
    if (message === 'eof' || message === 'invalid' || message.type === 'close') {
      if (message === 'invalid') {
        diagnostic('the Host sent an invalid message; closing the session');
        exitCode = 1;
      }
      break;
    }
    if (message.type === 'open') {
      diagnostic('the session is already open');
      continue;
    }
    if (message.type === 'abort') {
      if (current?.runId === message.runId) current.aborted = true;
      continue;
    }
    if (current !== undefined) {
      // The Host serialises cards per session; a second card while one runs is a Host bug, not something to queue.
      diagnostic(`run ${message.runId} arrived while ${current.runId} runs; ignored`);
      continue;
    }
    // A draft of the other action fails its closed schema in the engine, as `invalid_draft`.
    const run: { readonly runId: string; aborted: boolean; done: Promise<void> } = { runId: message.runId, aborted: false, done: Promise.resolve() };
    run.done = session.run(message.runId, message.draft, { aborted: () => run.aborted })
      .then(report => send({ type: 'report', report }))
      .catch((error: Error) => diagnostic(`run ${run.runId} produced no report: ${error.message}`))
      .finally(() => { current = undefined; });
    current = run;
  }
  // Closing (or a Host that went away) stops the current run before its next step; then the backend session closes.
  if (current !== undefined) {
    current.aborted = true;
    await current.done.catch(() => undefined);
  }
  await session.close();
  return exitCode;
}
