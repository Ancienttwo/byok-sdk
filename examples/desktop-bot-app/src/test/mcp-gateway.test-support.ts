import type { RuntimeOperationStartInput } from '@byok-sdk/client';

/** A client of the actual task-scoped gateway, for fixtures that stand in for an MCP-aware engine. */
export async function connectTestMcp(start: RuntimeOperationStartInput, server: string) {
  const endpoint = start.mcpServers?.[server];
  if (endpoint === undefined || !('url' in endpoint)) throw new Error(`Expected a gateway for ${server}`);
  let id = 0;
  const headers = new Headers({ accept: 'application/json, text/event-stream', 'content-type': 'application/json' });
  const send = (message: object) => fetch(endpoint.url, {
    method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', ...message }), signal: AbortSignal.timeout(15_000),
  });
  const protocolVersion = '2025-03-26';
  const initialized = await send({ id: ++id, method: 'initialize', params: {
    protocolVersion, capabilities: {}, clientInfo: { name: 'desktop-test', version: '1' },
  } });
  const sessionId = initialized.headers.get('mcp-session-id');
  await initialized.json();
  if (!initialized.ok || sessionId === null) throw new Error(`MCP gateway initialization failed for ${server}: ${initialized.status}`);
  headers.set('mcp-session-id', sessionId);
  headers.set('mcp-protocol-version', protocolVersion);
  const ready = await send({ method: 'notifications/initialized' });
  if (!ready.ok) throw new Error(`MCP gateway did not accept initialization for ${server}: ${ready.status}`);
  return async <T>(method: 'tools/list' | 'tools/call', params: object = {}): Promise<T> => {
    const response = await send({ id: ++id, method, params });
    if (!response.ok) throw new Error(`MCP gateway ${method} failed for ${server}: ${response.status}`);
    return await response.json() as T;
  };
}
