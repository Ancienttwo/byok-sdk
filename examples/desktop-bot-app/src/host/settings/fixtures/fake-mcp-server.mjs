// A fake stdio MCP server for the Settings › MCP identification tests.
// argv: <serverInfo name> | --exit (exits without answering) | --silent (never answers).
import { createInterface } from 'node:readline';

const [mode] = process.argv.slice(2);
if (mode === '--exit') process.exit(0);
createInterface({ input: process.stdin }).on('line', line => {
  const request = JSON.parse(line);
  if (mode === '--silent' || request.method !== 'initialize') return;
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/message', params: { level: 'info', data: 'starting' } })}\n`);
  process.stdout.write(`${JSON.stringify({
    jsonrpc: '2.0', id: request.id,
    result: { protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: mode, version: '1.0.0' } },
  })}\n`);
});
