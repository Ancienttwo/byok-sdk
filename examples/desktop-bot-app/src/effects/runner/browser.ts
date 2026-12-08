/**
 * Controlled `agent-browser` MCP session inside `byok-effects-runner` (ADR-058 D1, D3, D4, D6).
 *
 * Isolation comes from startup, never from model tool arguments:
 * - Started as `agent-browser mcp --config <stateDir>/browser-config.json`, fixing `session`, `namespace`, `profile`,
 *   `executablePath`, `headed: false`, `autoConnect: false`, `noWebmcp: true`, `allowFileAccess: false`, `idleTimeout`.
 * - Model-supplied `session`, `namespace`, `profile`, `config`, `path`, `extraArgs`, etc. are rejected outright.
 * - Permissions: read tools pass; first write on a new origin asks once; granted origins pass routine writes;
 *   payment, submit, publish, delete and other irreversible actions ask every time.
 * - Page snapshots and responses are bounded and marked `untrusted: true`; screenshots are normalized in-runner to
 *   canonical PNG (<= 1280x800, <= 2 MiB, SVG never).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  BROWSER_REQUIRED_BACKEND_TOOLS, BROWSER_TOOL_SPECS, FORBIDDEN_BROWSER_ARG_KEYS, OBSERVATION_MAX_BYTES,
  SESSION_IDLE_MS, type BrowserSessionConfig, type ToolCallReport,
} from '../protocol.ts';
import { browserRuntimePaths, ensurePrivateDir } from '../private-dir.ts';
import { backendEnvironment, stateDirectories } from './environment.ts';
import {
  McpAbortedError, McpBackendGoneError, McpTimeoutError,
  type McpSpawn, type McpStdioClient, type McpToolResult,
} from './mcp-client.ts';
import { findBrowserSnapshotTarget, truncateUtf8 } from './observations.ts';
import {
  canonicalOrigin, detectIrreversibleAction, formatSiteGrantSummary, formatSiteHighRiskSummary, hasGrant,
} from './permissions.ts';
import {
  diagnostic, failureReport, filterAllowedArgs, mapMcpError, normalizedShotOf, startBackend,
  type EffectSession, type StartRefusal, type ToolCallControl,
} from './session.ts';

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

const CALL_TIMEOUT_MARGIN_MS = 5_000;
const BACKEND_TIMEOUT_MS = 35_000;
const LAUNCH_BACKEND_TIMEOUT_MS = 60_000;
const DAEMON_IDLE_TIMEOUT = `${Math.ceil((SESSION_IDLE_MS + 60_000) / 60_000)}m`;
const SOCKET_PATH_MAX_BYTES = 103;
const SESSION_NAME = /^[\p{L}\p{N}_-]{1,64}$/u;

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
  if (typeof error === 'string' && error !== '') return error;
  return result.content.find(item => item.type === 'text')?.text ?? 'browser tool failed';
}

function isUnknownOutcome(result: McpToolResult): boolean {
  const structured = structuredOf(result);
  const response = responseOf(result);
  return response?.code === 'outcome_unknown' || structured?.exitCode === null || response === undefined;
}

export async function startBrowserSession(
  config: BrowserSessionConfig,
  platform: NodeJS.Platform = process.platform,
): Promise<EffectSession | StartRefusal> {
  if (!SESSION_NAME.test(config.session)) return { code: 'backend_failed', message: 'the session name is not one agent-browser accepts' };
  try { ensurePrivateDir(config.runtimeDir, { platform }); } catch (error) {
    return { code: 'backend_failed', message: `the runtime directory is unusable: ${error instanceof Error ? error.message : String(error)}` };
  }
  const { socketDir, tmpDir, socketPath } = browserRuntimePaths(config.runtimeDir, config.session);
  if (platform !== 'win32' && Buffer.byteLength(socketPath) > SOCKET_PATH_MAX_BYTES) {
    return { code: 'backend_failed', message: `the browser socket path would be ${Buffer.byteLength(socketPath)} bytes, over the ${SOCKET_PATH_MAX_BYTES}-byte limit` };
  }
  for (const dir of [config.stateDir, config.profileDir, socketDir, tmpDir, ...stateDirectories(config.stateDir, platform)]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const configFile = path.join(config.stateDir, 'browser-config.json');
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
  const spec: McpSpawn = {
    command: config.executable,
    args: ['mcp', '--config', configFile],
    cwd: config.stateDir,
    env: backendEnvironment({
      stateDir: config.stateDir,
      platform,
      set: { AGENT_BROWSER_SOCKET_DIR: socketDir, ...(platform === 'win32' ? {} : { TMPDIR: tmpDir }) },
    }),
  };
  const open = () => startBackend(spec, { name: 'agent-browser', tools: BROWSER_REQUIRED_BACKEND_TOOLS });
  const started = await open();
  if ('code' in started) return started;
  return new BrowserSession(started.client, started.version, path.join(config.stateDir, 'shot.png'), open);
}

class BrowserSession implements EffectSession {
  readonly backend = 'agent-browser';
  readonly backendVersion: string;
  #client: McpStdioClient | undefined;
  readonly #shotPath: string;
  readonly #open: () => ReturnType<typeof startBackend>;
  #launched = false;
  #currentUrl = '';
  #currentOrigin: string | undefined;
  #latestSnapshot = '';
  #lastFillHighRisk = false;

  constructor(
    client: McpStdioClient,
    backendVersion: string,
    shotPath: string,
    open: () => ReturnType<typeof startBackend>,
  ) {
    this.#client = client;
    this.backendVersion = backendVersion;
    this.#shotPath = shotPath;
    this.#open = open;
  }

  async call(
    callId: string,
    tool: string,
    args: Readonly<Record<string, unknown>>,
    grants: readonly string[],
    control: ToolCallControl,
  ): Promise<ToolCallReport> {
    const spec = Object.hasOwn(BROWSER_TOOL_SPECS, tool) ? BROWSER_TOOL_SPECS[tool] : undefined;
    if (spec === undefined) {
      return failureReport(callId, 'invalid_arguments', `Unknown or disallowed browser tool "${tool}"`);
    }
    const checked = filterAllowedArgs(tool, spec, args, FORBIDDEN_BROWSER_ARG_KEYS, 'browser session and profile are bound by the Host');
    if (!checked.ok) return failureReport(callId, 'invalid_arguments', checked.message);
    const filtered = checked.filtered;

    const validated = this.#validateToolArgs(tool, filtered);
    if (validated !== undefined) return failureReport(callId, 'invalid_arguments', validated);
    if (control.signal.aborted) return failureReport(callId, 'aborted', `${tool} was cancelled`);

    const ready = await this.#ensureClient();
    if (!ready.ok) return failureReport(callId, ready.refusal.code, ready.refusal.message);
    const client = ready.client;
    if (control.signal.aborted) return failureReport(callId, 'aborted', `${tool} was cancelled`);

    // Resolve target origin and enforce per-site first-use + irreversible high-risk authorization before write calls.
    let targetOrigin: string | undefined;
    if (spec.access !== 'read') {
      const resolved = await this.#resolveWriteOrigin(client, callId, tool, filtered, control.signal);
      if ('report' in resolved) return resolved.report;
      targetOrigin = resolved.origin;

      const risk = this.#assessRisk(tool, filtered);
      const needsSiteGrant = !hasGrant(grants, targetOrigin, 'site');
      if (risk !== undefined) {
        const verdict = await control.requestAuthorization({
          target: targetOrigin,
          highRisk: true,
          summary: formatSiteHighRiskSummary(targetOrigin, tool, risk.category, risk.detail),
        });
        if (!verdict.approved) {
          return failureReport(callId, 'tool_authorization_denied', verdict.reason ?? `Authorization declined for ${tool} on ${targetOrigin}`, targetOrigin);
        }
      } else if (needsSiteGrant) {
        const verdict = await control.requestAuthorization({
          grantScope: 'site',
          target: targetOrigin,
          highRisk: false,
          summary: formatSiteGrantSummary(targetOrigin, tool),
        });
        if (!verdict.approved) {
          return failureReport(callId, 'tool_authorization_denied', verdict.reason ?? `Authorization declined for ${targetOrigin}`, targetOrigin);
        }
      }
    }

    if (control.signal.aborted) return failureReport(callId, 'aborted', `${tool} was cancelled`, targetOrigin);

    try {
      return await this.#dispatch(client, callId, tool, filtered, targetOrigin, spec.untrustedOutput, control.signal);
    } catch (error) {
      if (client.closed || error instanceof McpAbortedError || error instanceof McpTimeoutError || error instanceof McpBackendGoneError) {
        this.#launched = false;
        if (client.closed) this.#resetClient();
      }
      return mapMcpError(callId, tool, error, targetOrigin ?? this.#currentOrigin);
    }
  }

  async close(): Promise<void> {
    const client = this.#client;
    this.#resetClient();
    if (client === undefined) return;
    if (!client.closed) {
      await this.#callBackend(client, BROWSER_TOOLS.close, {}, BACKEND_TIMEOUT_MS).catch(() => undefined);
    }
    await client.close();
  }

  async #ensureClient(): Promise<{ readonly ok: true; readonly client: McpStdioClient } | { readonly ok: false; readonly refusal: StartRefusal }> {
    if (this.#client !== undefined && !this.#client.closed) {
      return { ok: true, client: this.#client };
    }
    this.#resetClient();
    const started = await this.#open();
    if ('code' in started) return { ok: false, refusal: started };
    this.#client = started.client;
    return { ok: true, client: started.client };
  }

  #resetClient(): void {
    this.#client = undefined;
    this.#launched = false;
  }

  #validateToolArgs(tool: string, args: Record<string, unknown>): string | undefined {
    switch (tool) {
      case BROWSER_TOOLS.open:
        if (typeof args.url !== 'string' || canonicalOrigin(args.url) === undefined) {
          return 'agent_browser_open requires an http:// or https:// URL without embedded credentials';
        }
        return undefined;
      case BROWSER_TOOLS.click:
        if (typeof args.selector !== 'string' || args.selector.trim() === '') return 'agent_browser_click requires a non-empty selector';
        return undefined;
      case BROWSER_TOOLS.fill:
        if (typeof args.selector !== 'string' || args.selector.trim() === '' || typeof args.text !== 'string') {
          return 'agent_browser_fill requires selector and text';
        }
        return undefined;
      case BROWSER_TOOLS.press:
        if (typeof args.key !== 'string' || args.key.trim() === '') return 'agent_browser_press requires a key';
        return undefined;
      case BROWSER_TOOLS.select:
        if (typeof args.selector !== 'string' || args.selector.trim() === ''
          || !Array.isArray(args.values) || args.values.length === 0 || args.values.some(item => typeof item !== 'string')) {
          return 'agent_browser_select requires selector and non-empty string values';
        }
        return undefined;
      case BROWSER_TOOLS.scroll:
        if (typeof args.direction !== 'string' || !['up', 'down', 'left', 'right'].includes(args.direction)) {
          return 'agent_browser_scroll direction must be up, down, left, or right';
        }
        return undefined;
      case BROWSER_TOOLS.snapshot:
        if ((args.interactive !== undefined && typeof args.interactive !== 'boolean')
          || (args.compact !== undefined && typeof args.compact !== 'boolean')) {
          return 'agent_browser_snapshot expects boolean interactive and compact options';
        }
        return undefined;
      default:
        return undefined;
    }
  }

  async #resolveWriteOrigin(
    client: McpStdioClient,
    callId: string,
    tool: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<{ readonly origin: string } | { readonly report: ToolCallReport }> {
    if (tool === BROWSER_TOOLS.open) {
      const origin = canonicalOrigin(args.url as string);
      if (origin === undefined) {
        return { report: failureReport(callId, 'invalid_arguments', 'agent_browser_open requires an http:// or https:// URL without embedded credentials') };
      }
      return { origin };
    }
    // Re-read live URL before every non-open write so a page redirect cannot sneak past a per-site grant.
    try {
      const current = await this.#callBackend(client, BROWSER_TOOLS.getUrl, {}, BACKEND_TIMEOUT_MS, signal);
      const url = !current.isError && responseOf(current)?.success !== false ? responseData(current)?.url : undefined;
      if (typeof url !== 'string') {
        return { report: failureReport(callId, 'tool_failed', `Could not read the live page URL before ${tool}`) };
      }
      this.#noteUrl(url);
    } catch (error) {
      if (client.closed) this.#resetClient();
      if (error instanceof McpTimeoutError) {
        this.#launched = false;
        return { report: failureReport(callId, 'tool_failed', `Could not read the live page URL before ${tool}`) };
      }
      return { report: mapMcpError(callId, tool, error, this.#currentOrigin) };
    }
    if (this.#currentOrigin === undefined) {
      return { report: failureReport(callId, 'invalid_arguments', 'No web page is open; call agent_browser_open first') };
    }
    return { origin: this.#currentOrigin };
  }

  #assessRisk(tool: string, args: Record<string, unknown>): { readonly category: string; readonly detail: string } | undefined {
    if (tool === BROWSER_TOOLS.click || tool === BROWSER_TOOLS.fill || tool === BROWSER_TOOLS.select) {
      const selector = String(args.selector);
      const target = findBrowserSnapshotTarget(this.#latestSnapshot, selector);
      const label = target ? [target.role, target.name].filter(Boolean).join(' ') : selector;
      const category = detectIrreversibleAction(label) ?? detectIrreversibleAction(selector);
      if (category !== undefined) return { category, detail: label };
      return undefined;
    }
    if (tool === BROWSER_TOOLS.press) {
      const key = String(args.key).trim().toLowerCase();
      if ((key === 'enter' || key === 'return') && this.#lastFillHighRisk) {
        return { category: 'submit', detail: `press ${String(args.key)}` };
      }
    }
    return undefined;
  }

  async #dispatch(
    client: McpStdioClient,
    callId: string,
    tool: string,
    args: Record<string, unknown>,
    targetOrigin: string | undefined,
    untrusted: boolean,
    signal: AbortSignal,
  ): Promise<ToolCallReport> {
    if (tool === BROWSER_TOOLS.open) await this.#ensureLaunched(client, signal);

    const backendArgs: Record<string, unknown> = tool === BROWSER_TOOLS.screenshot
      ? { path: this.#shotPath }
      : tool === BROWSER_TOOLS.snapshot
        ? { interactive: args.interactive ?? true, compact: args.compact ?? true }
        : { ...args };

    const result = await this.#callBackend(client, tool, backendArgs, BACKEND_TIMEOUT_MS, signal);
    if (result.isError || responseOf(result)?.success === false) {
      const message = truncateUtf8(responseError(result), 512).text;
      if (isUnknownOutcome(result)) {
        this.#launched = false;
        return failureReport(
          callId,
          'outcome_unknown',
          `${tool} outcome is unknown (${message}); the action may have partly applied. Inspect the target before retrying.`,
          targetOrigin ?? this.#currentOrigin,
        );
      }
      return failureReport(callId, 'tool_failed', message, targetOrigin ?? this.#currentOrigin);
    }

    const data = responseData(result);
    if (typeof data?.url === 'string') this.#noteUrl(data.url);
    else if (tool === BROWSER_TOOLS.open && typeof args.url === 'string') this.#noteUrl(args.url);

    if (tool === BROWSER_TOOLS.fill) {
      const target = findBrowserSnapshotTarget(this.#latestSnapshot, String(args.selector));
      const hint = [target?.role, target?.name, String(args.selector)].filter(Boolean).join(' ');
      this.#lastFillHighRisk = detectIrreversibleAction(hint) !== undefined || /card|cvv|cvc|iban|routing|account|password|pin/i.test(hint);
    } else if (tool === BROWSER_TOOLS.open || tool === BROWSER_TOOLS.back || tool === BROWSER_TOOLS.click) {
      this.#lastFillHighRisk = false;
    }

    if (tool === BROWSER_TOOLS.screenshot) {
      const shot = normalizedShotOf(result);
      const payload = shot === undefined
        ? { captured: false, reason: 'screenshot unavailable or rejected by normalization' }
        : { captured: true, width: shot.width, height: shot.height };
      return {
        callId,
        ok: true,
        text: JSON.stringify(payload),
        untrusted: false,
        ...(this.#currentOrigin ? { target: this.#currentOrigin } : {}),
        ...(shot === undefined ? {} : { shot }),
      };
    }

    if (tool === BROWSER_TOOLS.snapshot) {
      const rawSnapshot = typeof data?.snapshot === 'string' ? data.snapshot : '';
      const rawUrl = typeof data?.origin === 'string' ? data.origin : this.#currentUrl;
      if (typeof data?.origin === 'string') this.#noteUrl(data.origin);
      const combined = rawUrl ? `url: ${rawUrl}\n${rawSnapshot}` : rawSnapshot;
      const bounded = truncateUtf8(combined, OBSERVATION_MAX_BYTES);
      this.#latestSnapshot = bounded.text;
      return {
        callId,
        ok: true,
        text: bounded.text,
        untrusted: true,
        ...(bounded.truncated ? { truncated: true } : {}),
        ...(this.#currentOrigin ? { target: this.#currentOrigin } : {}),
      };
    }

    const serialized = data !== undefined
      ? JSON.stringify(data)
      : result.content.filter(item => item.type === 'text' && typeof item.text === 'string').map(item => item.text).join('\n') || 'ok';
    const bounded = truncateUtf8(serialized, OBSERVATION_MAX_BYTES);
    return {
      callId,
      ok: true,
      text: bounded.text,
      untrusted,
      ...(bounded.truncated ? { truncated: true } : {}),
      ...(targetOrigin ?? this.#currentOrigin ? { target: targetOrigin ?? this.#currentOrigin } : {}),
    };
  }

  /**
   * Separates cold daemon + Chrome startup from the first page navigation so slow launches keep their own timeout
   * budget without colliding with `open`.
   */
  async #ensureLaunched(client: McpStdioClient, signal: AbortSignal): Promise<void> {
    if (this.#launched) return;
    let result: McpToolResult;
    try {
      result = await this.#callBackend(client, BROWSER_TOOLS.getUrl, {}, LAUNCH_BACKEND_TIMEOUT_MS, signal);
    } catch (error) {
      if (error instanceof McpTimeoutError) {
        diagnostic('browser cold launch get_url timed out');
        throw new Error('browser failed to launch in time');
      }
      throw error;
    }
    if (!result.isError && responseOf(result)?.success !== false) {
      const url = responseData(result)?.url;
      if (typeof url === 'string') this.#noteUrl(url);
      this.#launched = true;
      return;
    }
    diagnostic('browser cold launch get_url failed');
    throw new Error('browser failed to launch');
  }

  #noteUrl(url: string): void {
    this.#currentUrl = url;
    this.#currentOrigin = canonicalOrigin(url);
  }

  #callBackend(
    client: McpStdioClient,
    tool: string,
    args: Record<string, unknown>,
    backendTimeoutMs: number,
    signal?: AbortSignal,
  ): Promise<McpToolResult> {
    return client.callTool(tool, { ...args, timeoutMs: backendTimeoutMs }, backendTimeoutMs + CALL_TIMEOUT_MARGIN_MS, signal);
  }
}
