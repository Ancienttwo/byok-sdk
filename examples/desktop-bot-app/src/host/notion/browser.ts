import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { NOTION_ORIGINS } from '../../bridge/domains/notion.ts';
import { parseHostExternalUrl } from '../external-url.ts';

const run = promisify(execFile);

export async function openNotionUrl(target: string): Promise<void> {
  const url = parseHostExternalUrl(target, NOTION_ORIGINS);
  if (url === null) throw new Error('Notion returned an invalid authorization URL');
  const command = process.platform === 'darwin' ? ['/usr/bin/open', url]
    : process.platform === 'win32' ? ['rundll32.exe', 'url.dll,FileProtocolHandler', url]
      : ['xdg-open', url];
  await run(command[0]!, command.slice(1), { timeout: 10_000, windowsHide: true });
}
