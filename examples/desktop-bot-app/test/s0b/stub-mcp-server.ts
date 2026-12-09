/**
 * Stub stdio MCP server serving the four ADR-068 S0b O1 (a) catalog-projected tools
 * (`create_surface`, `edit_surface`, `read_surface`, `list_surfaces`) for `measureToolsList`
 * wire measurement. Runs under plain Node 24 without Host code or network access.
 */
import { McpServerToolError, serveMcpOverStdio } from '@byok-sdk/client/mcp-server';
import { projectSurfaceToolset } from './projection.ts';

const tools = projectSurfaceToolset();

serveMcpOverStdio({
  serverInfo: { name: 'byok-desktop-widgets-s0b', version: '1' },
  tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
  callTool: async () => {
    throw new McpServerToolError(-32001, 'S0b measurement stub does not execute tool calls');
  },
  onClose: ({ kind }) => process.exit(kind === 'eof' ? 0 : 1),
});
