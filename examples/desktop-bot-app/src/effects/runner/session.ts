/**
 * Shared runner session contract and backend startup check (ADR-058 D1, D3, D6).
 * Each backend (`browser.ts`, `desktop.ts`) owns its stdio MCP client, enforces its argument allowlist and
 * per-site/per-app/high-risk permission policy, and normalizes screenshots in-process.
 */
import type { EffectErrorCode, EffectToolAccess, EffectToolSpec, NormalizedShotPayload, ToolCallReport } from '../protocol.ts';
import { normalizeShot } from './image/normalize.ts';
import {
  McpAbortedError, McpBackendGoneError, McpProtocolError, McpStdioClient, McpTimeoutError,
  type McpSpawn, type McpToolResult,
} from './mcp-client.ts';

/** Per tool call timeout. */
export const TOOL_TIMEOUT_MS = 30_000;
/** `initialize` and `tools/list`, which run no tool. */
export const HANDSHAKE_TIMEOUT_MS = 15_000;

export interface RawShot { readonly bytes: Uint8Array; readonly mimeType: string }

export interface CallAuthorizationRequest {
  /** Present for first-use grants that should be persisted if approved; omitted for high-risk actions. */
  readonly grantScope?: 'site' | 'app';
  readonly target: string;
  readonly highRisk: boolean;
  readonly summary: string;
}

export interface ToolCallControl {
  readonly signal: AbortSignal;
  requestAuthorization(request: CallAuthorizationRequest): Promise<{ readonly approved: boolean; readonly reason?: string }>;
}

/** One open isolated backend session as the runner loop drives it. */
export interface EffectSession {
  readonly backend: string;
  readonly backendVersion: string;
  /**
   * False once the backend process is gone: stopped after a call it did not finish (timeout or abort), or exited on
   * its own. The runner then ends the session, and the Host opens a fresh one for the next call.
   */
  readonly alive: boolean;
  call(
    callId: string,
    tool: string,
    args: Readonly<Record<string, unknown>>,
    grants: readonly string[],
    control: ToolCallControl,
  ): Promise<ToolCallReport>;
  close(): Promise<void>;
}

export interface StartRefusal { readonly code: 'backend_failed' | 'tools_mismatch'; readonly message: string }

/**
 * Spawns the backend's stdio MCP server and verifies `serverInfo.name` and every tool the runner requires in
 * `tools/list`. The tool-surface check replaces a hard-coded version allowlist (ADR-058 D3).
 */
export async function startBackend(
  spec: McpSpawn,
  expected: { readonly name: string; readonly tools: readonly string[] },
): Promise<{ readonly client: McpStdioClient; readonly version: string } | StartRefusal> {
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
      return {
        code: 'tools_mismatch',
        message: `${expected.name} ${serverInfo.version.slice(0, 32)} lacks ${missing.join(', ')}`.slice(0, 1_000),
      };
    }
    return { client, version: serverInfo.version.slice(0, 64) };
  } catch {
    await client.close();
    return { code: 'backend_failed', message: `${expected.name} did not start as an MCP server` };
  }
}

/** Strict top-level argument filter: refuses forbidden overrides and any key not declared on the tool spec. */
export function filterAllowedArgs(
  tool: string,
  spec: EffectToolSpec,
  args: Readonly<Record<string, unknown>>,
  forbidden: ReadonlySet<string>,
  forbiddenReason: string,
): { readonly ok: true; readonly filtered: Record<string, unknown> } | { readonly ok: false; readonly message: string } {
  const allowed = new Set(spec.allowedArgs);
  const filtered: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (forbidden.has(key)) {
      return { ok: false, message: `Forbidden argument "${key}" for ${tool}: ${forbiddenReason}` };
    }
    if (!allowed.has(key)) {
      return { ok: false, message: `Unsupported argument "${key}" for ${tool}` };
    }
    if (value !== undefined) filtered[key] = value;
  }
  return { ok: true, filtered };
}

/** Convenience failure report builder. */
export function failureReport(
  callId: string,
  code: EffectErrorCode,
  text: string,
  target?: string,
): ToolCallReport {
  return {
    callId,
    ok: false,
    code,
    text: text.slice(0, 1_000),
    untrusted: false,
    ...(target ? { target } : {}),
  };
}

/** Maps a low-level MCP client error into a structured `ToolCallReport` failure. */
export function mapMcpError(callId: string, tool: string, error: unknown, target?: string): ToolCallReport {
  if (error instanceof McpAbortedError) return failureReport(callId, 'aborted', `${tool} was cancelled`, target);
  if (error instanceof McpBackendGoneError) return failureReport(callId, 'backend_failed', 'the backend process exited', target);
  if (error instanceof McpTimeoutError) return failureReport(callId, 'tool_failed', `${tool} did not answer in time`, target);
  if (error instanceof McpProtocolError) return failureReport(callId, 'tool_failed', `${tool} was refused by the backend`, target);
  diagnostic(`${tool}: unexpected failure: ${error instanceof Error ? error.message : String(error)}`);
  return failureReport(callId, 'tool_failed', `${tool} failed in the runner`, target);
}

/**
 * Maps a failure of the action's own backend call. A write that timed out had reached the backend, which may have
 * applied part of it before it was stopped, so the model must look before acting again.
 */
export function mapActionError(
  callId: string,
  tool: string,
  access: EffectToolAccess,
  error: unknown,
  target?: string,
): ToolCallReport {
  if (error instanceof McpTimeoutError && access !== 'read') {
    return failureReport(callId, 'outcome_unknown', `${tool} timed out after starting; the outcome is unknown and partial changes may already have been applied. Do not retry blindly — inspect the current state or confirm with the user first.`, target);
  }
  return mapMcpError(callId, tool, error, target);
}

/** Extracts the first inline image block from a tool result. */
export function imageOf(result: McpToolResult): RawShot | undefined {
  const image = result.content.find(item => item.type === 'image' && typeof item.data === 'string' && typeof item.mimeType === 'string');
  if (image === undefined) return undefined;
  return { bytes: new Uint8Array(Buffer.from(image.data!, 'base64')), mimeType: image.mimeType! };
}

/** Normalizes an inline screenshot inside the runner process (ADR-058 D6: <= 1280x800 canonical PNG <= 2 MiB, never SVG). */
export function normalizedShotOf(result: McpToolResult): NormalizedShotPayload | undefined {
  const raw = imageOf(result);
  if (raw === undefined) return undefined;
  try {
    const shot = normalizeShot(raw.bytes, raw.mimeType);
    return shot === undefined ? undefined : { png: Buffer.from(shot.png).toString('base64'), width: shot.width, height: shot.height };
  } catch {
    return undefined;
  }
}

/** Runner-written diagnostics on stderr (stdout carries the JSON-lines wire); never raw backend output. */
export function diagnostic(text: string): void {
  process.stderr.write(`byok-effects-runner: ${text.slice(0, 2_000)}\n`);
}
