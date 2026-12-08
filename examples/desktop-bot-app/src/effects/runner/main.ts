/**
 * The `byok-effects-runner` role (ADR-058 D3):
 * 1. With no arguments: runs one isolated browser (`agent-browser`) or desktop (`cua-driver`) session process.
 *    Speaks JSON lines on stdin/stdout: `open` -> `ready` | `refused`; `call` -> optional `authorize` / `authorization`
 *    round-trip -> `result`; `abort` cancels an in-flight call; `close` or stdin EOF closes the backend cleanly.
 *    A call that leaves the backend gone (stopped after a timeout or abort, or exited) ends with
 *    `result` + `sessionEnds: true`, and the runner exits.
 * 2. With `mcp <browser|desktop> <serverUrl> [contextFile]`: serves the controlled stdio MCP proxy mounted via
 *    `DaemonConfig.hostReservedToolsets` and `readerToolsetDefaults`.
 */
import { createInterface } from 'node:readline';
import { z } from 'zod';
import {
  EFFECTS_MCP_SUBCOMMAND, EFFECTS_RUNNER_COMMAND, runnerToHostSchema,
  type RunnerToHost, type SessionConfig,
} from '../protocol.ts';
import { startBrowserSession } from './browser.ts';
import { startDesktopSession } from './desktop.ts';
import { diagnostic, type CallAuthorizationRequest, type EffectSession, type StartRefusal } from './session.ts';

/** Longest stdin line the runner accepts from the Host. */
const HOST_LINE_MAX_BYTES = 128 * 1024;

const filePath = z.string().min(1).max(4_096);
const sessionConfigSchema = z.discriminatedUnion('backend', [
  z.strictObject({
    backend: z.literal('agent-browser'),
    executable: filePath,
    chromeExecutable: filePath,
    session: z.string().min(1).max(64),
    profileDir: filePath,
    stateDir: filePath,
    runtimeDir: filePath,
  }),
  z.strictObject({
    backend: z.literal('cua-driver'),
    executable: filePath,
    stateDir: filePath,
  }),
]) satisfies z.ZodType<SessionConfig>;

const hostToRunnerSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('open'), config: sessionConfigSchema }),
  z.strictObject({
    type: z.literal('call'),
    callId: z.string().min(1).max(128),
    tool: z.string().min(1).max(128),
    arguments: z.record(z.string(), z.unknown()),
    grants: z.array(z.string().max(256)).max(1024),
  }),
  z.strictObject({
    type: z.literal('authorization'),
    callId: z.string().min(1).max(128),
    approved: z.boolean(),
    reason: z.string().max(1000).optional(),
  }),
  z.strictObject({ type: z.literal('abort'), callId: z.string().min(1).max(128) }),
  z.strictObject({ type: z.literal('close') }),
]);
type Incoming = z.infer<typeof hostToRunnerSchema>;

export interface RunnerOptions {
  /** Replaces every backend call's deadline; tests use it to reach a timeout without waiting the production budget. */
  readonly toolTimeoutMs?: number;
}

async function openSession(config: SessionConfig, options: RunnerOptions): Promise<EffectSession | StartRefusal> {
  return config.backend === 'agent-browser'
    ? startBrowserSession(config, process.platform, options.toolTimeoutMs)
    : startDesktopSession(config, process.platform, options.toolTimeoutMs);
}

function send(message: RunnerToHost): void {
  process.stdout.write(`${JSON.stringify(runnerToHostSchema.parse(message))}\n`);
}

interface ActiveCall {
  readonly callId: string;
  readonly controller: AbortController;
  resolveAuth?: (verdict: { readonly approved: boolean; readonly reason?: string }) => void;
  done: Promise<void>;
}

/** Runs either the controlled MCP proxy (`mcp ...`) or one isolated session (no arguments). */
export async function runEffectsRunner(args: readonly string[], options: RunnerOptions = {}): Promise<number> {
  if (args[0] === EFFECTS_MCP_SUBCOMMAND) {
    // Loaded lazily so the isolated session runner never imports client-package MCP helpers.
    const { runEffectsMcpProxy } = await import('./mcp-proxy.ts');
    return runEffectsMcpProxy(args.slice(1));
  }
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

  const session = await openSession(first.config, options).catch((error: Error): StartRefusal => {
    diagnostic(`backend start failed: ${error.message}`);
    return { code: 'backend_failed', message: 'the backend could not be started' };
  });
  if ('code' in session) {
    send({ type: 'refused', code: session.code, message: session.message });
    return 1;
  }
  send({ type: 'ready', backend: session.backend, backendVersion: session.backendVersion });

  let current: ActiveCall | undefined;
  let exitCode = 0;
  let endSession!: () => void;
  const sessionEnded = new Promise<'ended'>(resolve => { endSession = () => resolve('ended'); });

  const cancelCurrent = (reason: string) => {
    if (current === undefined) return;
    current.controller.abort();
    const resolveAuth = current.resolveAuth;
    current.resolveAuth = undefined;
    resolveAuth?.({ approved: false, reason });
  };

  for (;;) {
    const message = await Promise.race([sessionEnded, next()]);
    if (message === 'ended') break;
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
    if (message.type === 'authorization') {
      if (current?.callId === message.callId && current.resolveAuth !== undefined) {
        const resolve = current.resolveAuth;
        current.resolveAuth = undefined;
        resolve({ approved: message.approved, ...(message.reason === undefined ? {} : { reason: message.reason }) });
      }
      continue;
    }
    if (message.type === 'abort') {
      if (current?.callId === message.callId) cancelCurrent('Tool call was cancelled');
      continue;
    }
    if (current !== undefined) {
      diagnostic(`call ${message.callId} arrived while ${current.callId} runs; ignored`);
      continue;
    }

    const controller = new AbortController();
    const active: ActiveCall = { callId: message.callId, controller, done: Promise.resolve() };
    const requestAuthorization = (request: CallAuthorizationRequest) => {
      if (controller.signal.aborted) return Promise.resolve({ approved: false, reason: 'Tool call was cancelled' });
      return new Promise<{ readonly approved: boolean; readonly reason?: string }>(resolve => {
        active.resolveAuth = resolve;
        send({
          type: 'authorize',
          callId: message.callId,
          ...(request.grantScope === undefined ? {} : { grantScope: request.grantScope }),
          target: request.target,
          highRisk: request.highRisk,
          summary: request.summary,
        });
      });
    };

    active.done = session.call(message.callId, message.tool, message.arguments, message.grants, {
      signal: controller.signal,
      requestAuthorization,
    })
      .then(result => {
        if (session.alive) {
          send({ type: 'result', result });
          return;
        }
        send({ type: 'result', result, sessionEnds: true });
        endSession();
      })
      .catch((error: Error) => diagnostic(`call ${active.callId} produced no result: ${error.message}`))
      .finally(() => {
        if (current === active) current = undefined;
      });
    current = active;
  }

  cancelCurrent('Session closed');
  if (current !== undefined) await current.done.catch(() => undefined);
  await session.close();
  return exitCode;
}
