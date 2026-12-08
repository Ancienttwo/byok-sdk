/**
 * Controlled Cua Driver (`cua-driver mcp`) desktop session inside `byok-effects-runner` (ADR-058 D1, D3, D4, D6, D7).
 *
 * Cua Driver is the sole desktop backend across macOS, Windows, and Linux.
 * - Starts `cua-driver mcp` over stdio with a minimal allowlisted environment.
 * - Checks `serverInfo.name === 'cua-driver'` and verifies every required desktop tool exists in `tools/list`.
 * - Never calls or exposes AGPL `cua-perception` (`parse_visual_regions`), driver `browser_*` tools, clipboard tools,
 *   or opaque script runners.
 * - Binds `session: DESKTOP_SESSION` on the runner side; rejects model-supplied `session` / file-output overrides.
 * - Enforces per-Bot, per-app first-use grants ("will act as you in <app>") and asks every time for irreversible
 *   actions (`kill_app`, destructive menu items/buttons/shortcuts).
 * - Marks accessibility trees as untrusted data and normalizes screenshots in-runner (<= 1280x800 PNG <= 2 MiB, never SVG).
 */
import { mkdirSync } from 'node:fs';
import {
  DESKTOP_REQUIRED_BACKEND_TOOLS, DESKTOP_SESSION, DESKTOP_TOOL_SPECS, FORBIDDEN_DESKTOP_ARG_KEYS,
  OBSERVATION_MAX_BYTES, type DesktopSessionConfig, type ToolCallReport,
} from '../protocol.ts';
import { backendEnvironment, LINUX_DESKTOP_VARIABLES, stateDirectories } from './environment.ts';
import { McpTimeoutError, type McpSpawn, type McpStdioClient, type McpToolResult } from './mcp-client.ts';
import { truncateUtf8 } from './observations.ts';
import {
  detectIrreversibleAction, formatAppGrantSummary, formatAppHighRiskSummary, hasGrant, isHighRiskDesktopHotkey,
} from './permissions.ts';
import {
  failureReport, filterAllowedArgs, mapMcpError, normalizedShotOf, startBackend, TOOL_TIMEOUT_MS,
  type EffectSession, type StartRefusal, type ToolCallControl,
} from './session.ts';

const ELEMENT_CACHE_MAX = 2_000;
/** Matches Cua Driver markdown tree rows like `[11] button "Delete" ...`. */
const CUA_MARKDOWN_ROW = /^\s*\[(\d+)\]\s+(\S+)(?:\s+"((?:[^"\\]|\\.)*)")?/u;

interface CachedElement {
  readonly pid: number;
  readonly app: string;
  readonly role: string;
  readonly label?: string;
}

function parseResultPayload(result: McpToolResult): Record<string, unknown> | undefined {
  if (typeof result.structuredContent === 'object' && result.structuredContent !== null && !Array.isArray(result.structuredContent)) {
    return result.structuredContent as Record<string, unknown>;
  }
  const text = result.content.find(item => item.type === 'text' && typeof item.text === 'string')?.text;
  if (text === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch { /* non-JSON text payload */ }
  return undefined;
}

/** Strips any raw inline screenshot data from structured responses before forwarding text to the Turn. */
function stripRawImageFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripRawImageFields);
  if (typeof value !== 'object' || value === null) return value;
  const copy: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === 'screenshot_base64' || key === 'image_base64' || key === 'screenshot_png_base64') continue;
    copy[key] = stripRawImageFields(item);
  }
  return copy;
}

export async function startDesktopSession(
  config: DesktopSessionConfig,
  platform: NodeJS.Platform = process.platform,
): Promise<EffectSession | StartRefusal> {
  for (const dir of [config.stateDir, ...stateDirectories(config.stateDir, platform)]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const spec: McpSpawn = {
    command: config.executable,
    // Bare MCP on macOS proxies to the standalone app. Direct mode keeps the backend inside the runner's process tree.
    args: platform === 'darwin' ? ['mcp', '--direct'] : ['mcp'],
    cwd: config.stateDir,
    env: backendEnvironment({
      stateDir: config.stateDir,
      platform,
      inherit: platform === 'linux' ? LINUX_DESKTOP_VARIABLES : [],
    }),
  };
  const open = () => startBackend(spec, { name: 'cua-driver', tools: DESKTOP_REQUIRED_BACKEND_TOOLS });
  const started = await open();
  if ('code' in started) return started;
  return new DesktopSession(started.client, started.version, platform, open);
}

class DesktopSession implements EffectSession {
  readonly backend = 'cua-driver';
  readonly backendVersion: string;
  #client: McpStdioClient | undefined;
  readonly #platform: NodeJS.Platform;
  readonly #open: () => ReturnType<typeof startBackend>;
  readonly #appsByPid = new Map<number, string>();
  readonly #elementsByToken = new Map<string, CachedElement>();

  constructor(
    client: McpStdioClient,
    backendVersion: string,
    platform: NodeJS.Platform,
    open: () => ReturnType<typeof startBackend>,
  ) {
    this.#client = client;
    this.backendVersion = backendVersion;
    this.#platform = platform;
    this.#open = open;
  }

  async call(
    callId: string,
    tool: string,
    args: Readonly<Record<string, unknown>>,
    grants: readonly string[],
    control: ToolCallControl,
  ): Promise<ToolCallReport> {
    const spec = Object.hasOwn(DESKTOP_TOOL_SPECS, tool) ? DESKTOP_TOOL_SPECS[tool] : undefined;
    if (spec === undefined) {
      return failureReport(callId, 'invalid_arguments', `Unknown or disallowed desktop tool "${tool}"`);
    }
    const checked = filterAllowedArgs(tool, spec, args, FORBIDDEN_DESKTOP_ARG_KEYS, 'desktop session and host outputs are managed by the runner');
    if (!checked.ok) return failureReport(callId, 'invalid_arguments', checked.message);
    const filtered = checked.filtered;

    const validationError = this.#validateArgs(tool, filtered);
    if (validationError !== undefined) return failureReport(callId, 'invalid_arguments', validationError);
    if (control.signal.aborted) return failureReport(callId, 'aborted', `${tool} was cancelled`);

    const ready = await this.#ensureClient();
    if (!ready.ok) return failureReport(callId, ready.refusal.code, ready.refusal.message);
    const client = ready.client;
    if (control.signal.aborted) return failureReport(callId, 'aborted', `${tool} was cancelled`);

    if (this.#platform === 'darwin' && tool !== 'check_permissions') {
      try {
        const result = await client.callTool('check_permissions', { session: DESKTOP_SESSION, prompt: false }, TOOL_TIMEOUT_MS, control.signal);
        const status = parseResultPayload(result);
        if (result.isError || typeof status?.accessibility !== 'boolean' || typeof status.screen_recording !== 'boolean') {
          return failureReport(callId, 'backend_failed', 'Could not read macOS computer access permissions');
        }
        if (!status.accessibility || !status.screen_recording) {
          return failureReport(callId, 'needs_permission', 'Enable Accessibility and Screen Recording in System Settings to use the computer');
        }
      } catch (error) {
        if (client.closed) this.#resetClient();
        if (error instanceof McpTimeoutError) {
          return failureReport(callId, 'tool_failed', `Could not check macOS permissions before ${tool}`);
        }
        return mapMcpError(callId, tool, error);
      }
    }

    let targetApp: string | undefined;
    if (spec.access !== 'read') {
      try {
        targetApp = await this.#resolveTargetApp(client, tool, filtered, control.signal);
      } catch (error) {
        if (client.closed) this.#resetClient();
        if (error instanceof McpTimeoutError) {
          return failureReport(callId, 'tool_failed', `Could not resolve target app before ${tool}`);
        }
        return mapMcpError(callId, tool, error);
      }

      const risk = this.#assessRisk(tool, filtered, targetApp);
      if (risk !== undefined) {
        const verdict = await control.requestAuthorization({
          target: targetApp,
          highRisk: true,
          summary: formatAppHighRiskSummary(targetApp, tool, risk.category, risk.detail),
        });
        if (!verdict.approved) {
          return failureReport(callId, 'tool_authorization_denied', verdict.reason ?? `Authorization declined for ${tool} in ${targetApp}`, targetApp);
        }
      } else if (!hasGrant(grants, targetApp, 'app')) {
        const verdict = await control.requestAuthorization({
          grantScope: 'app',
          target: targetApp,
          highRisk: false,
          summary: formatAppGrantSummary(targetApp, tool),
        });
        if (!verdict.approved) {
          return failureReport(callId, 'tool_authorization_denied', verdict.reason ?? `Authorization declined for ${targetApp}`, targetApp);
        }
      }
    }

    if (control.signal.aborted) return failureReport(callId, 'aborted', `${tool} was cancelled`, targetApp);

    const backendArgs: Record<string, unknown> = {
      ...filtered,
      session: DESKTOP_SESSION,
      ...(tool === 'check_permissions' ? { prompt: false } : {}),
    };

    try {
      const result = await client.callTool(tool, backendArgs, TOOL_TIMEOUT_MS, control.signal);
      const payload = parseResultPayload(result);
      if (payload !== undefined) {
        this.#indexResponse(tool, filtered, payload);
      }
      const shot = normalizedShotOf(result);
      if (result.isError) {
        const rawErr = result.content.find(item => item.type === 'text' && typeof item.text === 'string')?.text ?? `${tool} failed in cua-driver`;
        return failureReport(callId, 'tool_failed', truncateUtf8(rawErr, 512).text, targetApp);
      }
      const sanitizedText = this.#formatText(result, payload, shot !== undefined);
      const bounded = truncateUtf8(sanitizedText, OBSERVATION_MAX_BYTES);
      const resolvedTarget = targetApp ?? this.#targetFromReadArgs(filtered);
      return {
        callId,
        ok: true,
        text: bounded.text,
        untrusted: spec.untrustedOutput,
        ...(bounded.truncated ? { truncated: true } : {}),
        ...(resolvedTarget ? { target: resolvedTarget } : {}),
        ...(shot === undefined ? {} : { shot }),
      };
    } catch (error) {
      if (client.closed) this.#resetClient();
      return mapMcpError(callId, tool, error, targetApp);
    }
  }

  async close(): Promise<void> {
    const client = this.#client;
    this.#resetClient();
    await client?.close();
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
    // Element tokens live in cua-driver's in-memory snapshot store and are invalid once the process exits.
    this.#elementsByToken.clear();
    this.#appsByPid.clear();
  }

  #validateArgs(tool: string, args: Record<string, unknown>): string | undefined {
    if (tool === 'launch_app') {
      const hasBundle = typeof args.bundle_id === 'string' && args.bundle_id.trim() !== '';
      const hasName = typeof args.name === 'string' && args.name.trim() !== '';
      if (!hasBundle && !hasName) return 'launch_app requires bundle_id or name';
    }
    if (tool === 'kill_app' && (typeof args.pid !== 'number' || !Number.isInteger(args.pid) || args.pid < 1)) {
      return 'kill_app requires a positive integer pid';
    }
    if (tool === 'invoke_menu' && (!Array.isArray(args.path) || args.path.length === 0 || args.path.some(item => typeof item !== 'string' || item.trim() === ''))) {
      return 'invoke_menu requires a non-empty string path array';
    }
    if (tool === 'hotkey' && (!Array.isArray(args.keys) || args.keys.length < 2 || args.keys.some(item => typeof item !== 'string' || item.trim() === ''))) {
      return 'hotkey requires at least two key strings';
    }
    if (tool === 'type_text' && typeof args.text !== 'string') return 'type_text requires text';
    if (tool === 'press_key' && (typeof args.key !== 'string' || args.key.trim() === '')) return 'press_key requires key';
    if (tool === 'set_value' && typeof args.value !== 'string') return 'set_value requires value';
    if (tool === 'scroll' && (typeof args.direction !== 'string' || !['up', 'down', 'left', 'right'].includes(args.direction))) {
      return 'scroll requires direction (up, down, left, or right)';
    }
    return undefined;
  }

  async #resolveTargetApp(client: McpStdioClient, tool: string, args: Record<string, unknown>, signal: AbortSignal): Promise<string> {
    if (tool === 'launch_app') {
      const bundleId = typeof args.bundle_id === 'string' && args.bundle_id.trim() !== '' ? args.bundle_id.trim() : undefined;
      const name = typeof args.name === 'string' && args.name.trim() !== '' ? args.name.trim() : undefined;
      return bundleId ?? name ?? 'unknown app';
    }
    if (typeof args.element_token === 'string') {
      const cached = this.#elementsByToken.get(args.element_token);
      if (cached !== undefined) return cached.app;
    }
    const pid = this.#pidOf(args);
    if (pid !== undefined) {
      const cached = this.#appsByPid.get(pid);
      if (cached !== undefined) return cached;
      await this.#lookupPid(client, pid, signal);
      return this.#appsByPid.get(pid) ?? `pid ${pid}`;
    }
    return 'the desktop';
  }

  #pidOf(args: Record<string, unknown>): number | undefined {
    if (typeof args.pid === 'number' && Number.isInteger(args.pid) && args.pid > 0) return args.pid;
    const target = args.target as { pid?: unknown } | undefined;
    if (typeof target?.pid === 'number' && Number.isInteger(target.pid) && target.pid > 0) return target.pid;
    if (typeof args.element_token === 'string') return this.#elementsByToken.get(args.element_token)?.pid;
    return undefined;
  }

  #targetFromReadArgs(args: Record<string, unknown>): string | undefined {
    const pid = this.#pidOf(args);
    if (pid !== undefined) return this.#appsByPid.get(pid);
    if (typeof args.app === 'string' && args.app.trim() !== '') return args.app.trim();
    return undefined;
  }

  async #lookupPid(client: McpStdioClient, pid: number, signal: AbortSignal): Promise<void> {
    const windows = await client.callTool('list_windows', { pid, session: DESKTOP_SESSION }, TOOL_TIMEOUT_MS, signal);
    const windowPayload = parseResultPayload(windows);
    if (windowPayload !== undefined) this.#indexWindows(windowPayload);
    if (this.#appsByPid.has(pid)) return;
    const apps = await client.callTool('list_apps', { session: DESKTOP_SESSION }, TOOL_TIMEOUT_MS, signal);
    const appPayload = parseResultPayload(apps);
    if (appPayload !== undefined) this.#indexApps(appPayload);
  }

  #assessRisk(
    tool: string,
    args: Record<string, unknown>,
    app: string,
  ): { readonly category: string; readonly detail: string } | undefined {
    if (tool === 'kill_app') {
      return { category: 'delete', detail: `terminate ${app} (pid ${String(args.pid)})` };
    }
    if (tool === 'invoke_menu' && Array.isArray(args.path)) {
      const joined = (args.path as string[]).join(' > ');
      const category = detectIrreversibleAction(joined);
      if (category !== undefined) return { category, detail: joined };
      return undefined;
    }
    if (tool === 'hotkey' && Array.isArray(args.keys)) {
      const keys = args.keys as string[];
      const category = isHighRiskDesktopHotkey(keys);
      if (category !== undefined) return { category, detail: keys.join('+') };
      return undefined;
    }
    if ((tool === 'click' || tool === 'double_click' || tool === 'right_click') && typeof args.element_token === 'string') {
      const element = this.#elementsByToken.get(args.element_token);
      if (element !== undefined) {
        const label = [element.role, element.label].filter(Boolean).join(' ');
        const category = detectIrreversibleAction(label);
        if (category !== undefined) return { category, detail: label };
      }
    }
    return undefined;
  }

  #indexResponse(tool: string, args: Record<string, unknown>, payload: Record<string, unknown>): void {
    if (tool === 'list_apps') this.#indexApps(payload);
    if (tool === 'list_windows' || tool === 'launch_app') this.#indexWindows(payload);
    if (tool === 'launch_app' && typeof payload.pid === 'number' && payload.pid > 0) {
      const name = typeof payload.name === 'string' && payload.name.trim() !== ''
        ? payload.name.trim()
        : typeof payload.bundle_id === 'string' && payload.bundle_id.trim() !== ''
          ? payload.bundle_id.trim()
          : undefined;
      if (name !== undefined) this.#appsByPid.set(payload.pid, name);
    }
    if (tool === 'get_window_state') {
      const pid = typeof payload.pid === 'number' ? payload.pid : (typeof args.pid === 'number' ? args.pid : undefined);
      if (pid !== undefined) {
        const appName = typeof payload.app_name === 'string' && payload.app_name.trim() !== ''
          ? payload.app_name.trim()
          : this.#appsByPid.get(pid) ?? `pid ${pid}`;
        if (typeof payload.app_name === 'string' && payload.app_name.trim() !== '') {
          this.#appsByPid.set(pid, appName);
        }
        this.#indexWindowElements(pid, appName, payload);
      }
    }
  }

  #indexApps(payload: Record<string, unknown>): void {
    const apps = Array.isArray(payload.apps) ? payload.apps : [];
    for (const entry of apps) {
      if (typeof entry !== 'object' || entry === null) continue;
      const app = entry as { pid?: unknown; name?: unknown; app_name?: unknown; bundle_id?: unknown };
      if (typeof app.pid !== 'number' || app.pid <= 0) continue;
      const label = [app.name, app.app_name, app.bundle_id].find((v): v is string => typeof v === 'string' && v.trim() !== '');
      if (label !== undefined) this.#appsByPid.set(app.pid, label.trim());
    }
  }

  #indexWindows(payload: Record<string, unknown>): void {
    const windows = Array.isArray(payload.windows) ? payload.windows : [];
    for (const entry of windows) {
      if (typeof entry !== 'object' || entry === null) continue;
      const win = entry as { pid?: unknown; app_name?: unknown; bundle_id?: unknown };
      if (typeof win.pid !== 'number' || win.pid <= 0) continue;
      const label = [win.app_name, win.bundle_id].find((v): v is string => typeof v === 'string' && v.trim() !== '');
      if (label !== undefined) this.#appsByPid.set(win.pid, label.trim());
    }
  }

  #indexWindowElements(pid: number, app: string, payload: Record<string, unknown>): void {
    const elements = Array.isArray(payload.elements) ? payload.elements : [];
    for (const entry of elements) {
      if (typeof entry !== 'object' || entry === null) continue;
      const item = entry as { element_token?: unknown; role?: unknown; label?: unknown; title?: unknown };
      if (typeof item.element_token !== 'string' || item.element_token === '') continue;
      const role = typeof item.role === 'string' ? item.role : 'element';
      const label = [item.label, item.title].find((v): v is string => typeof v === 'string' && v.trim() !== '');
      this.#cacheElement(item.element_token, { pid, app, role, ...(label ? { label: label.trim() } : {}) });
    }
    const snapshotId = typeof payload.snapshot_id === 'string' ? payload.snapshot_id : undefined;
    const markdown = typeof payload.tree_markdown === 'string' ? payload.tree_markdown : undefined;
    if (snapshotId !== undefined && markdown !== undefined) {
      for (const line of markdown.split('\n')) {
        const match = CUA_MARKDOWN_ROW.exec(line);
        if (!match) continue;
        const [, row, role, rawLabel] = match;
        const token = `${snapshotId}:${row}`;
        const label = rawLabel?.replace(/\\(.)/g, '$1').trim();
        this.#cacheElement(token, { pid, app, role: role!, ...(label ? { label } : {}) });
      }
    }
  }

  #cacheElement(token: string, info: CachedElement): void {
    if (this.#elementsByToken.size >= ELEMENT_CACHE_MAX) {
      const oldest = this.#elementsByToken.keys().next().value;
      if (oldest !== undefined) this.#elementsByToken.delete(oldest);
    }
    this.#elementsByToken.set(token, info);
  }

  #formatText(result: McpToolResult, payload: Record<string, unknown> | undefined, hasShot: boolean): string {
    if (payload !== undefined) {
      const cleaned = stripRawImageFields(payload) as Record<string, unknown>;
      return JSON.stringify(hasShot ? { ...cleaned, screenshotCaptured: true } : cleaned);
    }
    const text = result.content.filter(item => item.type === 'text' && typeof item.text === 'string').map(item => item.text).join('\n');
    return text || (hasShot ? JSON.stringify({ screenshotCaptured: true }) : 'ok');
  }
}
