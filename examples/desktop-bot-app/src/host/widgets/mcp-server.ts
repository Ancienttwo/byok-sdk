import { requestTaskAssertion } from '@byok-sdk/client/assertion-client';
import { McpServerToolError, serveMcpOverStdio, type McpServerToolCall } from '@byok-sdk/client/mcp-server';
import type { RenderWidgetResult, WidgetOutcome } from '../../widgets/types.ts';
import { encodeJson, RENDER_WIDGET_TOOL, WIDGET_CATALOG, WIDGET_ROUTE, WIDGET_TOOLSET_AUDIENCE, WIDGET_TOOLSET_ID } from './protocol.ts';

// Fixed texts: an error message reaches the engine, so it must not carry an assertion, a path or an argument.
const unauthorized = () => new McpServerToolError(-32001, 'This task is not authorized to render widgets');
const unavailable = () => new McpServerToolError(-32002, 'The widget Host is unavailable');

/** Every call takes a new single-use assertion and sends one POST. Nothing is retried. */
async function renderWidget(call: McpServerToolCall, serverUrl: string, contextFile: string | undefined): Promise<WidgetOutcome<RenderWidgetResult>> {
  if (contextFile === undefined) throw unauthorized();
  const issued = await requestTaskAssertion({ contextFile, audience: WIDGET_TOOLSET_AUDIENCE }).catch(() => undefined);
  if (!issued?.ok) throw unauthorized();
  let response: Response;
  try {
    response = await fetch(new URL(WIDGET_ROUTE, serverUrl), {
      method: 'POST', redirect: 'error', signal: call.signal, headers: { 'content-type': 'application/json' },
      body: `{"assertion":${JSON.stringify(issued.assertion)},"arguments":${encodeJson(call.arguments ?? null)}}`,
    });
    if (response.ok) return await response.json() as WidgetOutcome<RenderWidgetResult>;
  } catch {
    throw unavailable();
  }
  throw response.status === 401 ? unauthorized() : unavailable();
}

/**
 * The stdio MCP server of `render_widget`. `args` is the Host's URL, then the context path that the daemon appends in
 * a task. A `tools/list` probe has no context path. Resolves with the exit code once the session closes.
 */
export async function runWidgetMcpServer(args: readonly string[]): Promise<number> {
  const [serverUrl, contextFile] = args;
  if (serverUrl === undefined || args.length > 2) return 1;
  return new Promise(resolve => {
    serveMcpOverStdio({
      serverInfo: { name: WIDGET_TOOLSET_ID, version: '1' },
      tools: [{
        name: RENDER_WIDGET_TOOL,
        description: 'Shows a widget to the user in this conversation. Returns its id and rev; pass the id as replaces to update that widget in place.',
        inputSchema: WIDGET_CATALOG.inputSchema,
      }],
      callTool: async call => {
        if (call.name !== RENDER_WIDGET_TOOL) throw new McpServerToolError(-32602, 'Unknown tool');
        const outcome = await renderWidget(call, serverUrl, contextFile);
        return outcome.ok
          ? { content: [{ type: 'text', text: JSON.stringify(outcome.value) }], structuredContent: outcome.value }
          : { content: [{ type: 'text', text: JSON.stringify(outcome.failure) }], isError: true };
      },
      onClose: ({ kind }) => resolve(kind === 'eof' ? 0 : 1),
    });
  });
}
