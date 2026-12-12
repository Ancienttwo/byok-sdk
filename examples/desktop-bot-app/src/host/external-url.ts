import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

/** The Host admits only links that the renderer's HTTPS openUrl gate can open. */
export function parseHostExternalUrl(target: string, allowedOrigins: readonly string[]): string | null {
  if (!URL.canParse(target)) return null;
  const url = new URL(target);
  return url.protocol === 'https:' && !url.username && !url.password && allowedOrigins.includes(url.origin)
    ? url.href : null;
}

const run = promisify(execFile);

export async function openHostExternalUrl(target: string, allowedOrigins: readonly string[]): Promise<void> {
  const url = parseHostExternalUrl(target, allowedOrigins);
  if (url === null) throw new Error('The service returned an invalid authorization URL');
  const command = process.platform === 'darwin' ? ['/usr/bin/open', url]
    : process.platform === 'win32' ? ['rundll32.exe', 'url.dll,FileProtocolHandler', url]
      : ['xdg-open', url];
  await run(command[0]!, command.slice(1), { timeout: 10_000, windowsHide: true });
}
