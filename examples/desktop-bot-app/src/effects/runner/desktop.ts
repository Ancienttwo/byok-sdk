/**
 * The `desktop_run` backend: agent-desktop's stdio MCP server, designed against agent-desktop v1.4.0 (src/mcp/*.rs,
 * src/cli/*.rs, src/cli_args/*.rs, crates/core/src/commands/{snapshot,find,find_live}.rs at tag v1.4.0; serverInfo
 * `agent-desktop` 1.4.0, whose tools/list was read from the released linux-x64 binary).
 *
 * Global flags are fixed when the server starts and cannot be passed per call (src/mcp/mod.rs). The runner sets them
 * and builds every tool argument. agent-desktop runs each call as a CLI child and keeps no daemon, so closing the MCP
 * process ends the backend. On Windows the server runs `--headed`, because headless agent-desktop refuses the focus and
 * type steps a confirmed desktop card authorizes; macOS and Linux stay headless. Either way the runner launches nothing
 * and touches neither the clipboard nor files.
 *
 * agent-desktop types and scrolls into an element ref (`desktop_type`, `desktop_scroll` require `ref_id`); the draft's
 * `type { text }` and `scroll { direction }` act where the owner would — on the app's focused element, which the runner
 * finds with `desktop_find --state focused=true --first`. No focused element fails the step; nothing is guessed.
 */
import { mkdirSync } from 'node:fs';
import type { McpStdioClient, McpToolResult } from './mcp-client.ts';
import { backendEnvironment, LINUX_DESKTOP_VARIABLES, stateDirectories } from './environment.ts';
import { DESKTOP_RUN, desktopRunDraft, type DesktopChord, type DesktopRunDraft, type DesktopSessionConfig, type DesktopStep } from '../protocol.ts';
import { callTool, imageOf, startBackend, StepFailure, type EffectSession, type RawShot, type StartRefusal } from './session.ts';

export const DESKTOP_TOOLS = {
  snapshot: 'desktop_snapshot',
  screenshot: 'desktop_screenshot',
  find: 'desktop_find',
  click: 'desktop_click',
  type: 'desktop_type',
  press: 'desktop_press',
  scroll: 'desktop_scroll',
  focusWindow: 'desktop_focus_window',
} as const;

/** The agent-desktop session of the Host's one desktop session (ADR-058 D6): its refs are scoped to it. */
export const DESKTOP_SESSION = 'byok-effects';
/** `@<snapshot_id>:e<N>`, as agent-desktop prints and validates it (crates/core/src/refs/ref_token.rs). */
const DESKTOP_REF = /^@[A-Za-z0-9_-]{3,64}:e[1-9][0-9]{0,9}$/;
const LOCAL_REF = /^@e[1-9][0-9]{0,9}$/;
/** A bundle id (`com.apple.TextEdit`) or executable name (`notepad.exe`); never an option-shaped value. */
const APP = /^[A-Za-z0-9][A-Za-z0-9 ._+-]*$/;
/** agent-desktop's error codes for a ref it cannot resolve (the `desktop` skill, "Refs and incomplete observations"). */
const REF_ERRORS = new Set(['STALE_REF', 'AMBIGUOUS_TARGET', 'SNAPSHOT_NOT_FOUND']);
const ERROR_CODE = /^[A-Z][A-Z_]{0,39}$/;

/** The draft's platform-neutral chords in agent-desktop's combo syntax; `select_all` and `undo` use Cmd on macOS. */
export function desktopCombo(chord: DesktopChord, platform: NodeJS.Platform): string {
  const command = platform === 'darwin' ? 'cmd' : 'ctrl';
  switch (chord) {
    case 'enter': return 'return';
    case 'page_up': return 'pageup';
    case 'page_down': return 'pagedown';
    case 'select_all': return `${command}+a`;
    case 'undo': return `${command}+z`;
    default: return chord;
  }
}

interface Envelope { readonly ok?: unknown; readonly data?: unknown; readonly error?: { readonly code?: unknown } }

function envelopeOf(result: McpToolResult): Envelope {
  const envelope = result.structuredContent;
  return typeof envelope === 'object' && envelope !== null ? envelope as Envelope : {};
}

function dataOf(result: McpToolResult): Record<string, unknown> | undefined {
  const envelope = envelopeOf(result);
  return !result.isError && envelope.ok === true && typeof envelope.data === 'object' && envelope.data !== null
    ? envelope.data as Record<string, unknown> : undefined;
}

/** The backend's error code, when it is code-shaped; never its message, which stays out of the report. */
function errorCodeOf(result: McpToolResult): string | undefined {
  const code = envelopeOf(result).error?.code;
  return typeof code === 'string' && ERROR_CODE.test(code) ? code : undefined;
}

/**
 * Throws `device_denied` when the device's own policy refused a call (`POLICY_DENIED`): every call a step makes goes
 * through this, the focus lookup and the snapshot too, so a refusal never reads as a missing element or a tool failure.
 */
function throwIfDenied(result: McpToolResult, what: string, stateKnown = true): void {
  if (!result.isError && envelopeOf(result).ok === true) return;
  if (errorCodeOf(result) === 'POLICY_DENIED') throw new StepFailure('device_denied', `the device refused ${what} in the app`, stateKnown);
}

/** A single-line, quoted rendering of an app-provided label. */
function quoted(text: string): string {
  return `"${text.replace(/[\r\n\t]+/g, ' ').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/**
 * The snapshot tree as indented text, one node per line, in agent-browser's shape (`- role "name" [ref=…]`), so both
 * backends read alike to the model and refs are found the same way in the bounded text.
 */
export function renderTree(node: unknown, depth = 0, lines: string[] = []): string[] {
  if (typeof node !== 'object' || node === null || depth > 64) return lines;
  const item = node as { role?: unknown; name?: unknown; value?: unknown; states?: unknown; ref_id?: unknown; children?: unknown };
  const parts = [typeof item.role === 'string' ? item.role : 'node'];
  if (typeof item.name === 'string' && item.name !== '') parts.push(quoted(item.name));
  if (typeof item.value === 'string' && item.value !== '') parts.push(`value=${quoted(item.value)}`);
  const attributes = Array.isArray(item.states) ? item.states.filter((state): state is string => typeof state === 'string') : [];
  if (typeof item.ref_id === 'string' && DESKTOP_REF.test(item.ref_id)) attributes.push(`ref=${item.ref_id}`);
  if (attributes.length > 0) parts.push(`[${attributes.join(', ')}]`);
  lines.push(`${'  '.repeat(depth)}- ${parts.join(' ')}`);
  if (Array.isArray(item.children)) for (const child of item.children) renderTree(child, depth + 1, lines);
  return lines;
}

export async function startDesktopSession(config: DesktopSessionConfig, platform: NodeJS.Platform = process.platform):
  Promise<EffectSession<DesktopRunDraft, DesktopStep> | StartRefusal> {
  for (const dir of [config.stateDir, ...stateDirectories(config.stateDir, platform)]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const args = ['mcp', `--session=${DESKTOP_SESSION}`];
  // Windows needs headed mode for the focus and type steps authorized by a desktop card.
  if (platform === 'win32') args.push('--headed');
  const started = await startBackend({
    command: config.executable,
    args,
    cwd: config.stateDir,
    env: backendEnvironment({ stateDir: config.stateDir, platform, inherit: platform === 'linux' ? LINUX_DESKTOP_VARIABLES : [] }),
  }, { name: 'agent-desktop', tools: Object.values(DESKTOP_TOOLS) });
  if ('code' in started) return started;
  return new DesktopSession(started.client, started.version, platform);
}

class DesktopSession implements EffectSession<DesktopRunDraft, DesktopStep> {
  readonly action = DESKTOP_RUN;
  readonly backend = 'agent-desktop';
  readonly freshOp = 'observe';
  readonly backendVersion: string;
  private readonly client: McpStdioClient;
  private readonly platform: NodeJS.Platform;

  constructor(client: McpStdioClient, backendVersion: string, platform: NodeJS.Platform) {
    this.client = client;
    this.backendVersion = backendVersion;
    this.platform = platform;
  }

  schema(choices: readonly string[]) {
    return desktopRunDraft(choices);
  }

  validate(draft: DesktopRunDraft) {
    if (!APP.test(draft.app)) return { index: 0, message: 'app must be a bundle id or an executable name' };
    for (const [index, step] of draft.steps.entries()) {
      const ref = this.refOf(step);
      if (ref !== undefined && !DESKTOP_REF.test(ref)) return { index, message: 'a desktop ref looks like @s8f3k2p9:e1' };
    }
    return undefined;
  }

  refOf(step: DesktopStep): string | undefined {
    return step.op === 'click' ? step.ref : undefined;
  }

  async precheck(): Promise<void> {}

  async execute(step: DesktopStep, draft: DesktopRunDraft): Promise<void> {
    switch (step.op) {
      case 'focus':
        return this.#act(step, DESKTOP_TOOLS.focusWindow, { app: draft.app });
      case 'click':
        return this.#act(step, DESKTOP_TOOLS.click, { ref_id: step.ref });
      case 'type':
        return this.#act(step, DESKTOP_TOOLS.type, { ref_id: await this.#focused(step, draft.app), text: step.text });
      case 'press':
        return this.#act(step, DESKTOP_TOOLS.press, { combo: desktopCombo(step.chord, this.platform), app: draft.app });
      case 'scroll':
        return this.#act(step, DESKTOP_TOOLS.scroll, { ref_id: await this.#focused(step, draft.app), direction: step.direction });
      case 'wait':
      case 'observe':
        return;
    }
  }

  async postcheck(): Promise<void> {}

  async observe(draft: DesktopRunDraft): Promise<string> {
    const result = await callTool(this.client, DESKTOP_TOOLS.snapshot, { app: draft.app, interactive_only: true, compact: true });
    throwIfDenied(result, 'observing', false);
    const data = dataOf(result);
    if (data === undefined || typeof data.tree !== 'object' || data.tree === null) {
      throw new StepFailure('tool_failed', `could not observe ${draft.app}`, false);
    }
    const window = data.window as { title?: unknown } | undefined;
    const header = `app: ${typeof data.app === 'string' ? data.app : draft.app}${typeof window?.title === 'string' ? ` window: ${quoted(window.title)}` : ''}`;
    return [header, ...renderTree(data.tree)].join('\n');
  }

  async screenshot(draft: DesktopRunDraft): Promise<RawShot | undefined> {
    const result = await callTool(this.client, DESKTOP_TOOLS.screenshot, { app: draft.app });
    return result.isError ? undefined : imageOf(result);
  }

  async close(): Promise<void> {
    await this.client.close();
  }

  /** The ref of the app's focused element, from agent-desktop's own focus state. */
  async #focused(step: DesktopStep, app: string): Promise<string> {
    const result = await callTool(this.client, DESKTOP_TOOLS.find, { app, states: ['focused=true'], first: true });
    throwIfDenied(result, `${step.op}`);
    const data = dataOf(result);
    const match = data?.match as { ref_id?: unknown } | null | undefined;
    const ref = match?.ref_id;
    const snapshotId = data?.snapshot_id;
    if (typeof ref === 'string' && DESKTOP_REF.test(ref)) return ref;
    // find may report the local form; agent-desktop qualifies it with the snapshot id it saved (qualify_ref_id).
    if (typeof ref === 'string' && LOCAL_REF.test(ref) && typeof snapshotId === 'string') return `@${snapshotId}:${ref.slice(1)}`;
    throw new StepFailure('tool_failed', `${step.op} needs a focused element in ${app}, and there is none`);
  }

  async #act(step: DesktopStep, tool: string, args: Record<string, unknown>): Promise<void> {
    const result = await callTool(this.client, tool, args);
    if (!result.isError && envelopeOf(result).ok === true) return;
    throwIfDenied(result, step.op);
    const code = errorCodeOf(result);
    const ref = this.refOf(step);
    if (ref !== undefined && code !== undefined && REF_ERRORS.has(code)) throw new StepFailure('ref_unknown', `ref ${ref} is unknown or stale in this app`);
    throw new StepFailure('tool_failed', `${step.op} failed in the app${code === undefined ? '' : ` (${code})`}`);
  }
}
