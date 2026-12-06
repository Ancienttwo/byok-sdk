import os from 'node:os';
import path from 'node:path';
import type { ResolvedBin } from '../codex/resolve-bin.js';
import { findRuntimeCommandOnPath, runtimeInvocationHost } from '../runtime-invocation.js';

export { cursorVersionToken } from './cursor-version.js';

export function resolveCursorBin(env: Readonly<Record<string, string | undefined>>, host = runtimeInvocationHost(env)): ResolvedBin {
  const override = process.env.BYOK_CURSOR_BIN?.trim();
  if (override) return { command: override, source: 'env' };
  const command = findRuntimeCommandOnPath('cursor-agent', host);
  if (command !== undefined) return { command, source: 'path' };
  if (host.platform === 'win32') {
    const local = env.LOCALAPPDATA || path.win32.join(env.USERPROFILE || os.homedir(), 'AppData', 'Local');
    const installed = path.win32.join(local, 'cursor-agent', 'cursor-agent.exe');
    if (host.isFile(installed)) return { command: installed, source: 'path' };
  } else {
    const installed = path.posix.join(env.HOME || os.homedir(), '.local', 'bin', 'cursor-agent');
    if (host.isExecutable(installed)) return { command: installed, source: 'path' };
  }
  throw Object.assign(new Error('cursor-agent command not found'), { code: 'ENOENT' });
}
