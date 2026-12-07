import path from 'node:path';
import { INBOUND_MCP_PATH } from './types.ts';

export const inboundMcpPortFile = (hostStorageRoot: string): string => path.join(hostStorageRoot, 'host', 'inbound-mcp-port');
export const inboundMcpEndpoint = (origin: string): string => new URL(INBOUND_MCP_PATH, origin).href;

/** The Host and stdio role use the same fixed endpoint framing. */
export function inboundMcpPost(key: string, body: string, signal: AbortSignal, sessionId?: string): RequestInit {
  return { method: 'POST', body, signal, redirect: 'error', headers: {
    authorization: `Bearer ${key}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json',
    ...(sessionId === undefined ? {} : { 'mcp-session-id': sessionId }),
  } };
}
