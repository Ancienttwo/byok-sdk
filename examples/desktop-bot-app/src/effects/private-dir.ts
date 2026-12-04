/**
 * A directory only this user can enter (ADR-058 D6). The browser's sockets and temp files live under `/tmp` on POSIX
 * because a socket path must stay short; a shared `/tmp` is only safe when the directory is ours, private, and real.
 */
import { lstatSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';

/** The agent-browser session and namespace of a Bot: `b` and 16 hex digits of sha256(botId). */
export function browserSessionName(botId: string): string {
  return `b${createHash('sha256').update(botId).digest('hex').slice(0, 16)}`;
}

/** The short runtime root of one Host: `/tmp/byok-<uid>-<8 hex>` on POSIX; Windows has no socket path limit. */
export function runtimeRoot(hostStorageRoot: string, platform: NodeJS.Platform = process.platform): string | undefined {
  if (platform === 'win32') return undefined;
  const uid = process.getuid?.() ?? 0;
  // `/tmp` rather than os.tmpdir(): macOS's per-user temp dir is already about 50 bytes long.
  const base = platform === 'darwin' || platform === 'linux' ? '/tmp' : tmpdir();
  return path.join(base, `byok-${uid}-${createHash('sha256').update(hostStorageRoot).digest('hex').slice(0, 8)}`);
}

/**
 * Creates `dir` (and its parent, when `parentToo`) with mode 0700 and checks each is a real directory owned by this
 * user with no group or other access. Throws when someone else's directory or a symlink sits at the path.
 */
export function ensurePrivateDir(dir: string, options: { readonly parentToo?: boolean; readonly platform?: NodeJS.Platform } = {}): void {
  const platform = options.platform ?? process.platform;
  const dirs = options.parentToo ? [path.dirname(dir), dir] : [dir];
  for (const each of dirs) {
    try { mkdirSync(each, { mode: 0o700 }); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    if (platform === 'win32') continue;
    const stat = lstatSync(each);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`${each} is not a directory`);
    if (stat.uid !== process.getuid?.()) throw new Error(`${each} belongs to another user`);
    if ((stat.mode & 0o077) !== 0) throw new Error(`${each} is open to other users`);
  }
}
