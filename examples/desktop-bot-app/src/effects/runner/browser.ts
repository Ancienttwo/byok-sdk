/**
 * The `browser_run` backend: agent-browser's stdio MCP server, designed against agent-browser v0.45.0
 * (cli/src/mcp.rs, cli/src/flags.rs, cli/src/connection.rs at tag v0.45.0; serverInfo `agent-browser` 0.45.0).
 *
 * Session isolation comes from the server's startup, never from tool arguments (ADR-058 D6): the server is started as
 * `agent-browser mcp --config <stateDir>/browser-config.json`, and that trusted config fixes `session`, `namespace`,
 * `profile`, `executablePath` and headless mode. No tool call carries `session`, `namespace`, `extraArgs`, `restore`
 * or any other shared argument except `timeoutMs`, and every argument value is built here from a validated draft.
 *
 * The browser daemon calls setsid() and outlives the MCP server (connection.rs; research P1), so a process-group kill
 * does not reach it: closing the session calls `agent_browser_close` first, and the config's `idleTimeout` ends a
 * daemon whose runner died without closing.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { McpStdioClient, McpToolResult } from './mcp-client.ts';
import { backendEnvironment, stateDirectories } from './environment.ts';
import { ensurePrivateDir } from '../private-dir.ts';
import { BROWSER_RUN, browserRunDraft, SESSION_IDLE_MS, type BrowserRunDraft, type BrowserSessionConfig, type BrowserStep } from '../protocol.ts';
import { callTool, imageOf, startBackend, StepFailure, type EffectSession, type RawShot, type StartRefusal } from './session.ts';

export const BROWSER_TOOLS = {
  open: 'agent_browser_open',
  snapshot: 'agent_browser_snapshot',
  click: 'agent_browser_click',
  fill: 'agent_browser_fill',
  press: 'agent_browser_press',
  select: 'agent_browser_select',
  scroll: 'agent_browser_scroll',
  back: 'agent_browser_back',
  screenshot: 'agent_browser_screenshot',
  getUrl: 'agent_browser_get_url',
  tabList: 'agent_browser_tab_list',
  close: 'agent_browser_close',
} as const;

/** Margin above `timeoutMs` so agent-browser stops its CLI child before the runner's MCP deadline fires. */
const CALL_TIMEOUT_MARGIN_MS = 5_000;
/**
 * Per-call limit for an already-launched browser: above agent-browser's 25 s navigation/CDP timeout
 * (`browser.rs` `default_timeout_ms`) and 30 s daemon socket read timeout (`connection.rs` `read_timeout_for`),
 * so the daemon answers with its own structured result before MCP kills the CLI child.
 */
const BACKEND_TIMEOUT_MS = 35_000;
/**
 * Cold browser launch limit (`agent_browser_get_url` before the first `open`): covers daemon startup (5 s) and
 * Chrome's `DevToolsActivePort` deadline (`chrome.rs` 30 s per attempt), separate from the first page navigation.
 */
const LAUNCH_BACKEND_TIMEOUT_MS = 60_000;
/**
 * The daemon's idle shutdown: longer than the Host's session lease (`SESSION_IDLE_MS`), so it never ends a live
 * session, and short enough to end a daemon whose runner was killed before it could close it.
 */
const DAEMON_IDLE_TIMEOUT = `${Math.ceil((SESSION_IDLE_MS + 60_000) / 60_000)}m`;
/** sun_path holds 104 bytes on macOS (108 on Linux) including the terminator; agent-browser refuses longer paths. */
const SOCKET_PATH_MAX_BYTES = 103;
const BROWSER_REF = /^e[1-9][0-9]{0,8}$/;
/** agent-browser's session-name rule (validation.rs): letters, numbers, hyphens and underscores. */
const SESSION_NAME = /^[\p{L}\p{N}_-]{1,64}$/u;
/** agent-browser's messages for a ref it cannot resolve (native/element.rs). */
const REF_ERROR = /unknown ref|ref [^ ]+ is stale|stale ref|no longer loaded|cannot be recovered/i;

/** A canonical `https://host[:port]` origin, as the URL parser serialises it. */
export function isCanonicalHttpsOrigin(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.origin === value;
  } catch {
    return false;
  }
}

function openTargetProblem(url: string, origins: readonly string[]): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 'open needs an absolute https URL';
  }
  if (parsed.protocol !== 'https:') return 'open needs an https URL';
  if (parsed.username !== '' || parsed.password !== '') return 'open URLs carry no credentials';
  if (!origins.includes(parsed.origin)) return `open goes to ${parsed.origin}, which is not in origins`;
  return undefined;
}

interface BrowserStructured {
  readonly exitCode?: unknown;
  readonly stderr?: unknown;
  readonly response?: unknown;
}

interface BrowserResponse {
  readonly success?: unknown;
  readonly data?: unknown;
  readonly error?: unknown;
  readonly code?: unknown;
}

function structuredOf(result: McpToolResult): BrowserStructured | undefined {
  return typeof result.structuredContent === 'object' && result.structuredContent !== null
    ? result.structuredContent as BrowserStructured : undefined;
}

function responseOf(result: McpToolResult): BrowserResponse | undefined {
  const response = structuredOf(result)?.response;
  return typeof response === 'object' && response !== null ? response as BrowserResponse : undefined;
}

function responseData(result: McpToolResult): Record<string, unknown> | undefined {
  const data = responseOf(result)?.data;
  return typeof data === 'object' && data !== null ? data as Record<string, unknown> : undefined;
}

function responseError(result: McpToolResult): string {
  const error = responseOf(result)?.error;
  if (typeof error === 'string') return error;
  return result.content.find(item => item.type === 'text')?.text ?? '';
}

/**
 * Classifies an error tool result from agent-browser's MCP wrapper (`mcp.rs` `tool_result_from_run`).
 * When MCP kills the CLI child on `timeoutMs` (`exitCode: null, response: null`), when `connection.rs` loses the
 * daemon reply after writing a mutating command (`response.code === 'outcome_unknown'`), or when no structured
 * daemon `response` object arrived, the detached daemon may still be executing the command so state is unknown.
 */
function failureKind(result: McpToolResult): 'timeout' | 'unknown' | 'known' {
  const structured = structuredOf(result);
  const response = responseOf(result);
  if (response?.code === 'outcome_unknown') return 'timeout';
  if (structured?.exitCode === null || response === undefined) {
    const stderr = typeof structured?.stderr === 'string' ? structured.stderr : '';
    return /timed out/i.test(stderr) ? 'timeout' : 'unknown';
  }
  return 'known';
}

export async function startBrowserSession(config: BrowserSessionConfig, platform: NodeJS.Platform = process.platform):
  Promise<EffectSession<BrowserRunDraft, BrowserStep> | StartRefusal> {
  if (!SESSION_NAME.test(config.session)) return { code: 'backend_failed', message: 'the session name is not one agent-browser accepts' };
  // The Host made runtimeDir private; check again before a socket goes there (POSIX: it sits under the shared /tmp).
  try { ensurePrivateDir(config.runtimeDir, { platform }); } catch (error) {
    return { code: 'backend_failed', message: `the runtime directory is unusable: ${error instanceof Error ? error.message : String(error)}` };
  }
  const socketDir = path.join(config.runtimeDir, 's');
  const tmpDir = path.join(config.runtimeDir, 't');
  // agent-browser puts the socket at <dir>/namespaces/<namespace>/run/<session>.sock; refuse up front rather than on the first open.
  const socketPath = path.join(socketDir, 'namespaces', config.session, 'run', `${config.session}.sock`);
  if (platform !== 'win32' && Buffer.byteLength(socketPath) > SOCKET_PATH_MAX_BYTES) {
    return { code: 'backend_failed', message: `the browser socket path would be ${Buffer.byteLength(socketPath)} bytes, over the ${SOCKET_PATH_MAX_BYTES}-byte limit` };
  }
  for (const dir of [config.stateDir, config.profileDir, socketDir, tmpDir, ...stateDirectories(config.stateDir, platform)]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const configFile = path.join(config.stateDir, 'browser-config.json');
  // An explicit --config is the only config agent-browser reads (flags.rs load_config): no user or project config joins it.
  writeFileSync(configFile, `${JSON.stringify({
    session: config.session,
    namespace: config.session,
    profile: config.profileDir,
    executablePath: config.chromeExecutable,
    headed: false,
    autoConnect: false,
    noWebmcp: true,
    allowFileAccess: false,
    idleTimeout: DAEMON_IDLE_TIMEOUT,
    screenshotFormat: 'png',
  }, null, 2)}\n`, { mode: 0o600 });
  const started = await startBackend({
    command: config.executable,
    args: ['mcp', '--config', configFile],
    cwd: config.stateDir,
    env: backendEnvironment({ stateDir: config.stateDir, platform, set: { AGENT_BROWSER_SOCKET_DIR: socketDir, ...(platform === 'win32' ? {} : { TMPDIR: tmpDir }) } }),
  }, { name: 'agent-browser', tools: Object.values(BROWSER_TOOLS) });
  if ('code' in started) return started;
  return new BrowserSession(started.client, started.version, path.join(config.stateDir, 'shot.png'));
}

class BrowserSession implements EffectSession<BrowserRunDraft, BrowserStep> {
  readonly action = BROWSER_RUN;
  readonly backend = 'agent-browser';
  readonly freshOp = 'open';
  /** True once the daemon and Chrome have answered an initial read-only `get_url` probe. */
  #launched = false;
  /** `about:blank` is the page of a session that has not opened anything yet, and acceptable only then. */
  #opened = false;
  #url = '';
  readonly backendVersion: string;
  private readonly client: McpStdioClient;
  private readonly shotPath: string;

  constructor(client: McpStdioClient, backendVersion: string, shotPath: string) {
    this.client = client;
    this.backendVersion = backendVersion;
    this.shotPath = shotPath;
  }

  schema(choices: readonly string[]) {
    return browserRunDraft(choices);
  }

  validate(draft: BrowserRunDraft) {
    const bad = draft.origins.find(origin => !isCanonicalHttpsOrigin(origin));
    if (bad !== undefined) return { index: 0, message: 'every origin must be a canonical https://host[:port] origin' };
    for (const [index, step] of draft.steps.entries()) {
      if (step.op === 'open') {
        const problem = openTargetProblem(step.url, draft.origins);
        if (problem !== undefined) return { index, message: problem };
      }
      const ref = this.refOf(step);
      if (ref !== undefined && !BROWSER_REF.test(ref)) return { index, message: 'a browser ref looks like e12' };
    }
    return undefined;
  }

  refOf(step: BrowserStep): string | undefined {
    return step.op === 'click' || step.op === 'fill' || step.op === 'select' ? step.ref : undefined;
  }

  async precheck(draft: BrowserRunDraft): Promise<void> {
    await this.postcheck(draft);
  }

  async execute(step: BrowserStep): Promise<void> {
    switch (step.op) {
      case 'open':
        await this.#ensureLaunched();
        this.#opened = true;
        return this.#act(step, BROWSER_TOOLS.open, { url: step.url });
      case 'click':
        return this.#act(step, BROWSER_TOOLS.click, { selector: `@${step.ref}` });
      case 'fill':
        return this.#act(step, BROWSER_TOOLS.fill, { selector: `@${step.ref}`, text: step.text });
      case 'select':
        return this.#act(step, BROWSER_TOOLS.select, { selector: `@${step.ref}`, values: [step.value] });
      case 'press':
        return this.#act(step, BROWSER_TOOLS.press, { key: step.key });
      case 'scroll':
        return this.#act(step, BROWSER_TOOLS.scroll, { direction: step.direction });
      case 'back':
        return this.#act(step, BROWSER_TOOLS.back, {});
      case 'wait':
      case 'observe':
        return;
    }
  }

  /** The current page and every tab must be on one of the card's origins; redirects and new tabs included. */
  async postcheck(draft: BrowserRunDraft): Promise<void> {
    const current = await this.#call(BROWSER_TOOLS.getUrl, {});
    const tabs = await this.#call(BROWSER_TOOLS.tabList, {});
    const url = current.isError ? undefined : responseData(current)?.url;
    const listed = tabs.isError ? undefined : responseData(tabs)?.tabs;
    if (typeof url !== 'string' || !Array.isArray(listed)) {
      this.#launched = false;
      throw new StepFailure('tool_failed', 'could not read the open pages', false);
    }
    this.#url = url;
    for (const candidate of [url, ...listed.map(tab => (tab as { url?: unknown } | null)?.url)]) {
      if (typeof candidate !== 'string') throw new StepFailure('tool_failed', 'could not read the open pages', false);
      if (candidate === 'about:blank' && !this.#opened) continue;
      const origin = originOf(candidate);
      if (origin === undefined || !draft.origins.includes(origin)) {
        throw new StepFailure('origin_not_allowed', `a page is on ${origin ?? 'a non-web URL'}, outside this card's origins`, false);
      }
    }
  }

  async observe(): Promise<string> {
    const result = await this.#call(BROWSER_TOOLS.snapshot, { interactive: true, compact: true });
    const snapshot = result.isError ? undefined : responseData(result)?.snapshot;
    if (typeof snapshot !== 'string') throw new StepFailure('tool_failed', 'could not observe the page', false);
    return `url: ${this.#url}\n${snapshot}`;
  }

  async screenshot(): Promise<RawShot | undefined> {
    const result = await this.#call(BROWSER_TOOLS.screenshot, { path: this.shotPath });
    return result.isError ? undefined : imageOf(result);
  }

  async close(): Promise<void> {
    // Closes the daemon and Chrome of this session; the MCP server's exit alone would leave them running.
    await this.#call(BROWSER_TOOLS.close, {}).catch(() => undefined);
    await this.client.close();
  }

  /**
   * Launches the daemon and Chrome onto `about:blank` via a read-only `get_url` call before the first `open`.
   * Separating launch from navigation keeps cold Chrome startup within its own timeout budget instead of sharing
   * `open`'s CLI/socket deadline, and lets Chrome's initial tab settle before `Page.navigate`.
   */
  async #ensureLaunched(): Promise<void> {
    if (this.#launched) return;
    const result = await this.#call(BROWSER_TOOLS.getUrl, {}, LAUNCH_BACKEND_TIMEOUT_MS);
    if (!result.isError && responseOf(result)?.success !== false) {
      this.#launched = true;
      return;
    }
    const kind = failureKind(result);
    throw new StepFailure('tool_failed', kind === 'timeout' ? 'open did not answer in time' : 'open failed in the browser', false);
  }

  async #act(step: BrowserStep, tool: string, args: Record<string, unknown>): Promise<void> {
    const result = await this.#call(tool, args);
    if (!result.isError && responseOf(result)?.success !== false) return;
    const kind = failureKind(result);
    if (kind !== 'known') {
      this.#launched = false;
      throw new StepFailure('tool_failed', kind === 'timeout' ? `${step.op} did not answer in time` : `${step.op} failed in the browser`, false);
    }
    const ref = this.refOf(step);
    if (ref !== undefined && REF_ERROR.test(responseError(result))) throw new StepFailure('ref_unknown', `ref ${ref} is unknown or stale on this page`);
    throw new StepFailure('tool_failed', `${step.op} failed in the browser`);
  }

  async #call(tool: string, args: Record<string, unknown>, backendTimeoutMs = BACKEND_TIMEOUT_MS): Promise<McpToolResult> {
    try {
      return await callTool(this.client, tool, { ...args, timeoutMs: backendTimeoutMs }, backendTimeoutMs + CALL_TIMEOUT_MARGIN_MS);
    } catch (error) {
      if (!(error instanceof StepFailure) || !error.stateKnown) this.#launched = false;
      throw error;
    }
  }
}

function originOf(url: string): string | undefined {
  try {
    const origin = new URL(url).origin;
    return origin === 'null' ? undefined : origin;
  } catch {
    return undefined;
  }
}
