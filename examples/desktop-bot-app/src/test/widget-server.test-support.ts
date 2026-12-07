import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { RuntimeOperationStartInput } from '@byok-sdk/client';
import { WIDGET_TOOLSET_ID } from '../host/widgets/protocol.ts';
import { connectTestMcp } from './mcp-gateway.test-support.ts';

/** Record the actual upstream argv inside the isolated task scratch directory for the raw Host route tests. */
export function widgetTestServer(server = WIDGET_TOOLSET_ID) {
  const child = [
    "import { writeFile } from 'node:fs/promises';",
    "import { dirname, join } from 'node:path';",
    `import { runWidgetMcpServer } from ${JSON.stringify(new URL('../host/widgets/mcp-server.ts', import.meta.url).href)};`,
    'const [name, ...args] = process.argv.slice(1);',
    "if (args[1]) await writeFile(join(dirname(args[1]), name + '-argv.json'), JSON.stringify(args), { mode: 0o600 });",
    'process.exit(await runWidgetMcpServer(args));',
  ].join(' ');
  return { command: process.execPath, args: ['--input-type=module', '-e', child, server] };
}

export async function widgetTestLaunch(start: RuntimeOperationStartInput, server = WIDGET_TOOLSET_ID) {
  const request = await connectTestMcp(start, server);
  const [serverUrl, contextFile] = JSON.parse(await readFile(path.join(start.scratch.sdkDir, `${server}-argv.json`), 'utf8')) as [string, string];
  const config = widgetTestServer(server);
  return { ...config, args: [...config.args, serverUrl, contextFile], request };
}
