/**
 * What the run engine (`run.ts`) needs from one backend session, and the failure a step reports. A backend module
 * (`browser.ts`, `desktop.ts`) owns its MCP client and translates closed draft steps into tool calls; it never sees a
 * raw draft field it did not validate.
 */
import type { ResultSchema } from '@byok-sdk/protocol';
import type { EffectAction, RunFailureCode } from '../protocol.ts';
import { McpBackendGoneError, McpProtocolError, McpStdioClient, McpTimeoutError, type McpSpawn, type McpToolResult } from './mcp-client.ts';

/** Per tool call. A backend that does not answer in time leaves the session's state unknown. */
export const TOOL_TIMEOUT_MS = 30_000;
/** `initialize` and `tools/list`, which run no tool. */
export const HANDSHAKE_TIMEOUT_MS = 15_000;

/**
 * A step that failed. `stateKnown` is false when the backend's state after it cannot be trusted (no answer in time,
 * a page outside the card's origins): the run then takes no observation and the session's latest observation is
 * cleared, so the next card must start `fresh`. The message is runner-written and never carries tool output.
 */
export class StepFailure extends Error {
  readonly code: RunFailureCode;
  readonly stateKnown: boolean;

  constructor(code: RunFailureCode, message: string, stateKnown = true) {
    super(message);
    this.code = code;
    this.stateKnown = stateKnown;
  }
}

export interface RawShot { readonly bytes: Uint8Array; readonly mimeType: string }

export interface EffectSession<Draft extends { readonly steps: readonly Step[] }, Step extends { readonly op: string }> {
  readonly action: EffectAction;
  /** serverInfo of the backend, for `ready`. */
  readonly backend: string;
  readonly backendVersion: string;
  /** The closed draft schema with `basedOn` limited to `choices`. */
  schema(choices: readonly string[]): ResultSchema;
  /** The op a `fresh` card must start with. */
  readonly freshOp: Step['op'];
  /** Checks beyond the schema, before any step: the failing step index (0 when it is the draft as a whole) and why. */
  validate(draft: Draft): { readonly index: number; readonly message: string } | undefined;
  /** The ref a step acts on, if any. */
  refOf(step: Step): string | undefined;
  /** Before a card's first step when that step is not `freshOp`: the session must already satisfy the card. */
  precheck(draft: Draft): Promise<void>;
  execute(step: Step, draft: Draft): Promise<void>;
  /** After every step that reached the backend. */
  postcheck(draft: Draft): Promise<void>;
  /** The observation text, before bounding. */
  observe(draft: Draft): Promise<string>;
  /** A screenshot, or undefined when the backend gave none. */
  screenshot(draft: Draft): Promise<RawShot | undefined>;
  /** Closes the backend session explicitly, then the MCP process. Never throws. */
  close(): Promise<void>;
}

/** One tool call mapped to the runner's terms: a JSON-RPC error or timeout becomes a {@link StepFailure}. */
export async function callTool(client: McpStdioClient, tool: string, args: Readonly<Record<string, unknown>>, timeoutMs = TOOL_TIMEOUT_MS): Promise<McpToolResult> {
  try {
    return await client.callTool(tool, args, timeoutMs);
  } catch (error) {
    diagnostic(`${tool}: ${error instanceof McpTimeoutError ? 'timed out' : 'failed'}`);
    if (error instanceof McpBackendGoneError) throw new StepFailure('tool_failed', 'the backend exited', false);
    if (error instanceof McpTimeoutError) throw new StepFailure('tool_failed', `${tool} did not answer in time`, false);
    if (error instanceof McpProtocolError) throw new StepFailure('tool_failed', `${tool} was refused by the backend`);
    throw error;
  }
}

/** The first image block of a tool result. */
export function imageOf(result: McpToolResult): RawShot | undefined {
  const image = result.content.find(item => item.type === 'image' && typeof item.data === 'string' && typeof item.mimeType === 'string');
  if (image === undefined) return undefined;
  return { bytes: new Uint8Array(Buffer.from(image.data!, 'base64')), mimeType: image.mimeType! };
}

/** Runner-written diagnostics on stderr (stdout carries the wire); never backend output. */
export function diagnostic(text: string): void {
  process.stderr.write(`byok-effects-runner: ${text.slice(0, 2_000)}\n`);
}

export interface StartRefusal { readonly code: 'backend_failed' | 'tools_mismatch'; readonly message: string }

/**
 * Spawns the backend's MCP server and checks it is the expected server with every tool the runner calls. The tool
 * check replaces a version allowlist (ADR-058 D5): a backend that renamed or dropped a tool is refused before any card.
 */
export async function startBackend(spec: McpSpawn, expected: { readonly name: string; readonly tools: readonly string[] }):
  Promise<{ readonly client: McpStdioClient; readonly version: string } | StartRefusal> {
  const client = new McpStdioClient(spec);
  try {
    const { serverInfo, tools } = await client.initialize(HANDSHAKE_TIMEOUT_MS);
    if (serverInfo.name !== expected.name) {
      await client.close();
      return { code: 'tools_mismatch', message: `the registered executable is not ${expected.name}` };
    }
    const listed = new Set(tools.map(tool => tool.name));
    const missing = expected.tools.filter(tool => !listed.has(tool));
    if (missing.length > 0) {
      await client.close();
      return { code: 'tools_mismatch', message: `${expected.name} ${serverInfo.version.slice(0, 32)} lacks ${missing.join(', ')}`.slice(0, 1_000) };
    }
    return { client, version: serverInfo.version.slice(0, 64) };
  } catch {
    await client.close();
    return { code: 'backend_failed', message: `${expected.name} did not start as an MCP server` };
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}
