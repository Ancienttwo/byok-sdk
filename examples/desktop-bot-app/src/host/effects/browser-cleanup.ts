/**
 * Leftover `agent-browser` daemon and Chrome cleanup on POSIX (ADR-058 D5).
 *
 * `agent-browser`'s daemon calls `setsid()` and keeps Chrome alive until `idleTimeout` (11 min), so killing the Host
 * or the runner's process group does not reach it. Every session this Host owns lives under its private `0700`
 * `runtimeRoot` (`/tmp/byok-<uid>-<8 hex>/<session>`) with its own `AGENT_BROWSER_SOCKET_DIR`, `TMPDIR`, Unix socket
 * (`s/namespaces/<session>/run/<session>.sock`), `.pid` file and Bot `profileDir`.
 *
 * This module ends leftover daemons and Chrome only when positively bound to those private paths (socket holder,
 * verified `.pid`, session env/cwd, or Chrome `--user-data-dir=<profileDir>`), never trusting a bare `.pid` (PID reuse)
 * and never signalling this process, its ancestors or its process group. On Windows the runner's kill-on-close Job
 * Object owns the whole session tree, so nothing here runs on `win32`.
 */
import { execFileSync } from 'node:child_process';
import { lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { readdir, rm, rmdir } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { BROWSER_SESSION_NAME, browserRuntimePaths, browserSessionName } from '../../effects/private-dir.ts';

/** Default grace for a live daemon to close Chrome and exit after a socket `close` before escalating to SIGKILL. */
export const BROWSER_CLEANUP_GRACE_MS = 2_000;
const KILL_GRACE_MS = 2_000;
const POLL_MS = 25;
const COMMAND_TIMEOUT_MS = 2_000;
const PID_FILE_MAX_BYTES = 32;

interface ProcessInfo {
  readonly pid: number;
  readonly ppid: number;
  readonly pgid: number;
  readonly start: string;
  readonly zombie: boolean;
  /** Full command text: macOS `ps -ww -E` argv + env (when visible), or space-joined argv on Linux. */
  readonly command: string;
  readonly argv?: readonly string[];
  readonly env?: readonly string[];
  readonly cwd?: string;
}

type ProcessTable = Map<number, ProcessInfo>;

export interface CleanupBrowserSessionOptions {
  readonly session: string;
  readonly runtimeDir: string;
  readonly profileDir?: string;
  readonly stateDir?: string;
  readonly platform?: NodeJS.Platform;
  /** Grace for socket `close` before SIGKILL; tests shorten this. */
  readonly graceMs?: number;
  /** Remove `runtimeDir` after cleanup when it is a verified private directory (default true). */
  readonly removeRuntimeDir?: boolean;
}

export interface CleanupLeftoverBrowserSessionsOptions {
  /** The Host's private short runtime root (`/tmp/byok-<uid>-<8 hex>`), or undefined on win32. */
  readonly runtimeRoot: string | undefined;
  /** `<hostStorageRoot>/host/effects/browser`, used to map `<session>` back to each Bot's `profileDir` and `stateDir`. */
  readonly browserRoot: string;
  readonly platform?: NodeJS.Platform;
  readonly graceMs?: number;
}

export interface BrowserCleanupResult {
  readonly sessions: number;
  readonly terminated: number;
}

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

function privateDirState(dir: string, uid: number): 'missing' | 'ok' | 'unsafe' {
  let stat;
  try {
    stat = lstatSync(dir);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unsafe';
  }
  if (!stat.isDirectory() || stat.isSymbolicLink()) return 'unsafe';
  if (stat.uid !== uid || (stat.mode & 0o077) !== 0) return 'unsafe';
  return 'ok';
}

function subpathChainState(base: string, segments: readonly string[], uid: number): 'missing' | 'ok' | 'unsafe' {
  let current = base;
  for (const segment of segments) {
    current = path.join(current, segment);
    let stat;
    try {
      stat = lstatSync(current);
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'unsafe';
    }
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== uid) return 'unsafe';
  }
  return 'ok';
}

function isOwnedSocket(file: string, uid: number): boolean {
  try {
    const stat = lstatSync(file);
    return !stat.isSymbolicLink() && stat.isSocket() && stat.uid === uid;
  } catch {
    return false;
  }
}

function readOwnedPidFile(file: string, uid: number): number | undefined {
  try {
    const stat = lstatSync(file);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.uid !== uid || stat.size === 0 || stat.size > PID_FILE_MAX_BYTES) {
      return undefined;
    }
    const text = readFileSync(file, 'utf8').trim();
    if (!/^\d+$/.test(text)) return undefined;
    const pid = Number(text);
    return Number.isSafeInteger(pid) && pid > 1 ? pid : undefined;
  } catch {
    return undefined;
  }
}

/** Returns `target` plus its realpath (resolving symlinks like macOS `/tmp` -> `/private/tmp`), deduplicated. */
function pathVariants(target: string): string[] {
  const out = new Set<string>([target]);
  try {
    out.add(realpathSync(target));
    return [...out];
  } catch {
    // Walk upward to the deepest existing ancestor so non-existent leaf paths still resolve `/tmp` -> `/private/tmp`.
    let current = path.dirname(target);
    const tail = [path.basename(target)];
    while (current !== path.dirname(current)) {
      try {
        out.add(path.join(realpathSync(current), ...tail.reverse()));
        break;
      } catch {
        tail.push(path.basename(current));
        current = path.dirname(current);
      }
    }
    return [...out];
  }
}

/** Checks that `token` appears in `haystack` on whitespace/string boundaries (or before `/` / after `=` when allowed). */
function hasDelimitedToken(haystack: string, token: string, options: { readonly allowSubpath?: boolean; readonly allowEqualsPrefix?: boolean } = {}): boolean {
  if (token.length === 0) return false;
  let at = haystack.indexOf(token);
  while (at !== -1) {
    const prev = at > 0 ? haystack[at - 1] : undefined;
    const before = prev === undefined || /\s/.test(prev) || (options.allowEqualsPrefix === true && prev === '=');
    const end = at + token.length;
    const next = haystack[end];
    const after = next === undefined || /\s/.test(next) || (options.allowSubpath === true && next === '/');
    if (before && after) return true;
    at = haystack.indexOf(token, at + 1);
  }
  return false;
}

function startedAtOrAfter(start: string, rootStart: string): boolean {
  if (/^\d+$/.test(start) && /^\d+$/.test(rootStart)) return BigInt(start) >= BigInt(rootStart);
  const at = Date.parse(start);
  const root = Date.parse(rootStart);
  return Number.isFinite(at) && Number.isFinite(root) && at >= root;
}

function readLinuxProcessTable(uid: number): ProcessTable {
  const table: ProcessTable = new Map();
  let names: string[];
  try {
    names = readdirSync('/proc');
  } catch {
    return table;
  }
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue;
    const pid = Number(name);
    const dir = `/proc/${name}`;
    try {
      if (lstatSync(dir).uid !== uid) continue;
      const statText = readFileSync(`${dir}/stat`, 'utf8');
      const closeParen = statText.lastIndexOf(')');
      if (closeParen === -1) continue;
      const fields = statText.slice(closeParen + 2).trim().split(/\s+/);
      const state = fields[0];
      const ppid = Number(fields[1]);
      const pgid = Number(fields[2]);
      const start = fields[19];
      if (!state || !Number.isSafeInteger(ppid) || !Number.isSafeInteger(pgid) || !start || !/^\d+$/.test(start)) continue;
      let argv: string[] = [];
      try {
        const raw = readFileSync(`${dir}/cmdline`, 'utf8');
        if (raw.length > 0) {
          argv = raw.split('\0');
          if (argv.at(-1) === '') argv.pop();
        }
      } catch { /* process exited or unreadable */ }
      let env: string[] = [];
      try {
        env = readFileSync(`${dir}/environ`, 'utf8').split('\0').filter(Boolean);
      } catch { /* process exited or unreadable */ }
      let cwd: string | undefined;
      try { cwd = readlinkSync(`${dir}/cwd`); } catch { /* ignore */ }
      table.set(pid, { pid, ppid, pgid, start, zombie: state === 'Z', command: argv.join(' '), argv, env, ...(cwd ? { cwd } : {}) });
    } catch {
      // Process exited between readdir and stat/read.
    }
  }
  return table;
}

const PS_LINE = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d+\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s*(.*)$/;

function readPsProcessTable(uid: number): ProcessTable {
  const table: ProcessTable = new Map();
  let output: string;
  try {
    output = execFileSync('/bin/ps', ['-ww', '-E', '-u', String(uid), '-o', 'pid=,ppid=,pgid=,stat=,lstart=,command='], {
      encoding: 'utf8',
      env: { LC_ALL: 'C' },
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: COMMAND_TIMEOUT_MS,
      killSignal: 'SIGKILL',
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch {
    return table;
  }
  for (const line of output.split('\n')) {
    const match = PS_LINE.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    const ppid = Number(match[2]);
    const pgid = Number(match[3]);
    const stat = match[4]!;
    const start = match[5]!.replace(/\s+/g, ' ');
    const command = match[6] ?? '';
    if (!Number.isSafeInteger(pid) || !Number.isSafeInteger(ppid) || !Number.isSafeInteger(pgid)) continue;
    table.set(pid, { pid, ppid, pgid, start, zombie: stat.includes('Z'), command });
  }
  return table;
}

function readUserProcessTable(platform: NodeJS.Platform, uid: number): ProcessTable {
  return platform === 'linux' ? readLinuxProcessTable(uid) : readPsProcessTable(uid);
}

/** Kernel-exact PIDs currently holding `socketPath` open. */
function socketHolderPids(socketPath: string, platform: NodeJS.Platform, uid: number): Set<number> {
  const holders = new Set<number>();
  const variants = pathVariants(socketPath);
  if (platform === 'linux') {
    let unixTable: string;
    try {
      unixTable = readFileSync('/proc/net/unix', 'utf8');
    } catch {
      return holders;
    }
    const variantSet = new Set(variants);
    const inodes = new Set<string>();
    for (const line of unixTable.split('\n').slice(1)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      // Num RefCount Protocol Flags Type St Inode [Path]
      const match = /^\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+(\d+)\s+(.+)$/.exec(trimmed);
      if (match && variantSet.has(match[2]!.trim())) inodes.add(`socket:[${match[1]}]`);
    }
    if (inodes.size === 0) return holders;
    let names: string[];
    try { names = readdirSync('/proc'); } catch { return holders; }
    for (const name of names) {
      if (!/^\d+$/.test(name)) continue;
      const dir = `/proc/${name}`;
      try {
        if (lstatSync(dir).uid !== uid) continue;
        for (const fd of readdirSync(`${dir}/fd`)) {
          try {
            if (inodes.has(readlinkSync(`${dir}/fd/${fd}`))) {
              holders.add(Number(name));
              break;
            }
          } catch { /* fd closed */ }
        }
      } catch { /* process exited */ }
    }
    return holders;
  }

  for (const variant of variants) {
    let stdout = '';
    try {
      stdout = execFileSync('/usr/sbin/lsof', ['-n', '-P', '-F', 'p', '--', variant], {
        encoding: 'utf8',
        env: { LC_ALL: 'C' },
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: COMMAND_TIMEOUT_MS,
        killSignal: 'SIGKILL',
      });
    } catch (error) {
      // lsof exits 1 when no process holds the socket, or partial output may still be on stdout.
      stdout = typeof (error as { stdout?: unknown }).stdout === 'string' ? (error as { stdout: string }).stdout : '';
    }
    for (const line of stdout.split('\n')) {
      const match = /^p(\d+)$/.exec(line.trim());
      if (match) holders.add(Number(match[1]));
    }
    if (holders.size > 0) break;
  }
  return holders;
}

/** Reads `cwd` of one candidate process on macOS (`lsof` works even on hardened-runtime binaries). */
function readProcessCwd(entry: ProcessInfo, platform: NodeJS.Platform): string | undefined {
  if (platform === 'linux') return entry.cwd;
  let stdout = '';
  try {
    stdout = execFileSync('/usr/sbin/lsof', ['-n', '-P', '-a', '-p', String(entry.pid), '-d', 'cwd', '-F', 'pn'], {
      encoding: 'utf8',
      env: { LC_ALL: 'C' },
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: COMMAND_TIMEOUT_MS,
      killSignal: 'SIGKILL',
    });
  } catch (error) {
    stdout = typeof (error as { stdout?: unknown }).stdout === 'string' ? (error as { stdout: string }).stdout : '';
  }
  for (const line of stdout.split('\n')) {
    if (line.startsWith('n/')) return line.slice(1).trim();
  }
  return undefined;
}

/** Self plus every ancestor up to init: never signalled under any circumstance. */
function protectedSetOf(table: ProcessTable): Set<number> {
  const protectedPids = new Set<number>([process.pid]);
  let current = table.get(process.pid);
  while (current !== undefined && current.ppid > 1 && !protectedPids.has(current.ppid)) {
    protectedPids.add(current.ppid);
    current = table.get(current.ppid);
  }
  return protectedPids;
}

function isSafeTarget(entry: ProcessInfo, protectedPids: ReadonlySet<number>, hostPgid: number | undefined): boolean {
  return entry.pid > 1 && !entry.zombie && !protectedPids.has(entry.pid) && (hostPgid === undefined || entry.pgid !== hostPgid);
}

function descendantsOf(table: ProcessTable, rootPid: number): ProcessInfo[] {
  const childrenByParent = new Map<number, ProcessInfo[]>();
  for (const entry of table.values()) {
    const list = childrenByParent.get(entry.ppid);
    if (list) list.push(entry); else childrenByParent.set(entry.ppid, [entry]);
  }
  const seen = new Set<number>([rootPid]);
  const out: ProcessInfo[] = [];
  const queue = [rootPid];
  while (queue.length > 0) {
    const parent = queue.shift()!;
    for (const child of childrenByParent.get(parent) ?? []) {
      if (seen.has(child.pid)) continue;
      seen.add(child.pid);
      out.push(child);
      queue.push(child.pid);
    }
  }
  return out;
}

function matchesSessionEnv(entry: ProcessInfo, socketDirVariants: readonly string[], tmpDirVariants: readonly string[]): boolean {
  if (entry.env !== undefined) {
    return socketDirVariants.some(v => entry.env!.includes(`AGENT_BROWSER_SOCKET_DIR=${v}`))
      || tmpDirVariants.some(v => entry.env!.includes(`TMPDIR=${v}`));
  }
  return socketDirVariants.some(v => hasDelimitedToken(entry.command, `AGENT_BROWSER_SOCKET_DIR=${v}`))
    || tmpDirVariants.some(v => hasDelimitedToken(entry.command, `TMPDIR=${v}`));
}

function matchesSessionChrome(entry: ProcessInfo, profileVariants: readonly string[]): boolean {
  if (profileVariants.length === 0) return false;
  if (entry.argv !== undefined) {
    return profileVariants.some(v =>
      entry.argv!.some(arg => arg === `--user-data-dir=${v}` || arg === `--database=${v}` || arg.startsWith(`--database=${v}/`)));
  }
  return profileVariants.some(v =>
    hasDelimitedToken(entry.command, `--user-data-dir=${v}`) || hasDelimitedToken(entry.command, `--database=${v}`, { allowSubpath: true }));
}

function matchesSessionPathArg(entry: ProcessInfo, dirs: readonly string[]): boolean {
  if (dirs.length === 0) return false;
  if (entry.argv !== undefined) {
    return dirs.some(v => entry.argv!.some(arg => arg === v || arg.startsWith(`${v}/`) || arg.endsWith(`=${v}`) || arg.includes(`=${v}/`)));
  }
  return dirs.some(v => hasDelimitedToken(entry.command, v, { allowSubpath: true, allowEqualsPrefix: true }));
}

function pathWithin(candidate: string | undefined, dirs: readonly string[]): boolean {
  if (!candidate) return false;
  return dirs.some(v => candidate === v || candidate.startsWith(`${v}/`));
}

/** Sends agent-browser's newline-delimited JSON `close` action over the verified Unix socket. Resolves true if connected. */
function requestSocketClose(socketPath: string, graceMs: number): Promise<boolean> {
  return new Promise(resolve => {
    let settled = false;
    let connected = false;
    const done = (value: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(value);
    };
    const socket = net.createConnection(socketPath);
    const timer = setTimeout(() => done(connected), graceMs);
    timer.unref();
    socket.once('connect', () => {
      connected = true;
      socket.write(`${JSON.stringify({ id: 'byok-cleanup', action: 'close' })}\n`);
    });
    socket.once('error', () => done(connected));
    socket.once('close', () => done(connected));
    socket.on('data', chunk => {
      if (chunk.includes(0x0a)) done(true);
    });
  });
}

function collectVerifiedTargets(
  table: ProcessTable,
  socketHolders: ReadonlySet<number>,
  pidFilePid: number | undefined,
  platform: NodeJS.Platform,
  paths: {
    readonly runtimeVariants: readonly string[];
    readonly socketDirVariants: readonly string[];
    readonly tmpDirVariants: readonly string[];
    readonly profileVariants: readonly string[];
    readonly stateVariants: readonly string[];
  },
): { readonly targets: Map<number, ProcessInfo>; readonly daemonGroups: Map<number, ProcessInfo> } {
  const protectedPids = protectedSetOf(table);
  const hostPgid = table.get(process.pid)?.pgid;
  const daemonRoots = new Map<number, ProcessInfo>();
  for (const pid of socketHolders) {
    const entry = table.get(pid);
    if (entry && isSafeTarget(entry, protectedPids, hostPgid)) daemonRoots.set(pid, entry);
  }
  if (pidFilePid !== undefined && !daemonRoots.has(pidFilePid)) {
    const candidate = table.get(pidFilePid);
    if (candidate && isSafeTarget(candidate, protectedPids, hostPgid)) {
      const bound = matchesSessionEnv(candidate, paths.socketDirVariants, paths.tmpDirVariants)
        || matchesSessionChrome(candidate, paths.profileVariants)
        || matchesSessionPathArg(candidate, [...paths.runtimeVariants, ...paths.stateVariants, ...paths.profileVariants])
        || pathWithin(readProcessCwd(candidate, platform), [...paths.stateVariants, ...paths.runtimeVariants]);
      if (bound) daemonRoots.set(candidate.pid, candidate);
    }
  }

  const otherRoots: ProcessInfo[] = [];
  for (const entry of table.values()) {
    if (daemonRoots.has(entry.pid) || !isSafeTarget(entry, protectedPids, hostPgid)) continue;
    if (matchesSessionChrome(entry, paths.profileVariants) || matchesSessionEnv(entry, paths.socketDirVariants, paths.tmpDirVariants)) {
      otherRoots.push(entry);
    }
  }

  const targets = new Map<number, ProcessInfo>();
  const daemonGroups = new Map<number, ProcessInfo>();
  const addWithDescendants = (root: ProcessInfo) => {
    targets.set(root.pid, root);
    for (const child of descendantsOf(table, root.pid)) {
      if (isSafeTarget(child, protectedPids, hostPgid)) targets.set(child.pid, child);
    }
  };
  for (const daemon of daemonRoots.values()) {
    addWithDescendants(daemon);
    if (daemon.pgid === daemon.pid && daemon.pgid !== hostPgid) {
      const members = [...table.values()].filter(entry => entry.pgid === daemon.pgid);
      const groupSafe = members.every(member => !protectedPids.has(member.pid) && startedAtOrAfter(member.start, daemon.start));
      if (groupSafe) {
        daemonGroups.set(daemon.pid, daemon);
        for (const member of members) {
          if (isSafeTarget(member, protectedPids, hostPgid)) addWithDescendants(member);
        }
      }
    }
  }
  for (const root of otherRoots) addWithDescendants(root);
  return { targets, daemonGroups };
}

function survivingTargets(current: ProcessTable, recorded: ReadonlyMap<number, ProcessInfo>): Map<number, ProcessInfo> {
  const protectedPids = protectedSetOf(current);
  const hostPgid = current.get(process.pid)?.pgid;
  const live = new Map<number, ProcessInfo>();
  for (const [pid, prior] of recorded) {
    const now = current.get(pid);
    if (!now || now.start !== prior.start || !isSafeTarget(now, protectedPids, hostPgid)) continue;
    live.set(pid, now);
    for (const child of descendantsOf(current, pid)) {
      if (isSafeTarget(child, protectedPids, hostPgid)) live.set(child.pid, child);
    }
  }
  return live;
}

function anyPidPresent(pids: Iterable<number>): boolean {
  for (const pid of pids) {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') return true;
    }
  }
  return false;
}

function signalKill(pid: number): void {
  try {
    process.kill(pid, 'SIGKILL');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ESRCH' && code !== 'EPERM') throw error;
  }
}

/**
 * Ends any leftover `agent-browser` daemon and Chrome belonging to one session of this Host on POSIX, then removes its
 * private `runtimeDir`. Does nothing on Windows (Job Object owns the tree) or when `runtimeDir` does not exist or is
 * not a verified private directory owned by this user.
 */
export async function cleanupBrowserSession(options: CleanupBrowserSessionOptions): Promise<{ readonly terminated: number }> {
  const platform = options.platform ?? process.platform;
  if (platform === 'win32') return { terminated: 0 };
  if (!BROWSER_SESSION_NAME.test(options.session)) return { terminated: 0 };
  const uid = process.getuid?.();
  if (uid === undefined) return { terminated: 0 };

  const dirState = privateDirState(options.runtimeDir, uid);
  if (dirState !== 'ok') return { terminated: 0 };

  const paths = browserRuntimePaths(options.runtimeDir, options.session);
  const socketDirState = subpathChainState(options.runtimeDir, ['s'], uid);
  if (socketDirState === 'unsafe') return { terminated: 0 };

  let terminated = 0;
  // `browser.ts` always creates `<runtimeDir>/s` before spawning agent-browser; when absent, no daemon or Chrome ran.
  if (socketDirState === 'ok') {
    const runState = subpathChainState(paths.socketDir, ['namespaces', options.session, 'run'], uid);
    if (runState === 'unsafe') return { terminated: 0 };
    const hasSocket = runState === 'ok' && isOwnedSocket(paths.socketPath, uid);
    const pidFilePid = runState === 'ok' ? readOwnedPidFile(paths.pidPath, uid) : undefined;
    const socketHolders = hasSocket ? socketHolderPids(paths.socketPath, platform, uid) : new Set<number>();
    const initialTable = readUserProcessTable(platform, uid);
    const pathSet = {
      runtimeVariants: pathVariants(options.runtimeDir),
      socketDirVariants: pathVariants(paths.socketDir),
      tmpDirVariants: pathVariants(paths.tmpDir),
      profileVariants: options.profileDir ? pathVariants(options.profileDir) : [],
      stateVariants: options.stateDir ? pathVariants(options.stateDir) : [],
    };
    const { targets, daemonGroups } = collectVerifiedTargets(initialTable, socketHolders, pidFilePid, platform, pathSet);

    const graceMs = options.graceMs ?? BROWSER_CLEANUP_GRACE_MS;
    const initialCount = targets.size;
    let current = initialTable;
    let live = new Map(targets);

    if (hasSocket) {
      const deadline = Date.now() + graceMs;
      const connected = await requestSocketClose(paths.socketPath, graceMs);
      if (connected && targets.size > 0) {
        while (Date.now() < deadline && anyPidPresent(targets.keys())) {
          await delay(Math.min(POLL_MS, Math.max(1, deadline - Date.now())));
        }
      }
      if (targets.size > 0 || connected) {
        current = readUserProcessTable(platform, uid);
        live = survivingTargets(current, targets);
        if (initialCount === 0) {
          // If socket holders could not be queried before close, check for any remaining session-bound process now.
          const rechecked = collectVerifiedTargets(current, new Set(), pidFilePid, platform, pathSet);
          for (const [pid, entry] of rechecked.targets) live.set(pid, entry);
        }
      }
    }

    const killedPids = new Set<number>();
    if (live.size > 0) {
      const killDeadline = Date.now() + KILL_GRACE_MS;
      for (;;) {
        const protectedPids = protectedSetOf(current);
        const hostPgid = current.get(process.pid)?.pgid;
        for (const entry of live.values()) {
          killedPids.add(entry.pid);
          signalKill(entry.pid);
        }
        for (const daemon of daemonGroups.values()) {
          const members = [...current.values()].filter(entry => entry.pgid === daemon.pgid);
          if (members.length > 0 && daemon.pgid !== hostPgid
            && members.every(member => !protectedPids.has(member.pid) && startedAtOrAfter(member.start, daemon.start))) {
            signalKill(-daemon.pgid);
          }
        }
        if (Date.now() >= killDeadline) break;
        await delay(Math.min(POLL_MS, Math.max(1, killDeadline - Date.now())));
        if (!anyPidPresent(live.keys())) break;
        current = readUserProcessTable(platform, uid);
        live = survivingTargets(current, live);
        if (live.size === 0) break;
      }
    }
    terminated = initialCount > 0 ? initialCount : killedPids.size;
  }

  if (options.removeRuntimeDir !== false && privateDirState(options.runtimeDir, uid) === 'ok') {
    await rm(options.runtimeDir, { recursive: true, force: true });
  }
  return { terminated };
}

/** Maps `<session>` (`b` + 16 hex) to `{ profileDir, stateDir }` from existing `<browserRoot>/bot-*` directories. */
async function knownBotDirs(browserRoot: string): Promise<Map<string, { readonly profileDir: string; readonly stateDir: string }>> {
  const map = new Map<string, { readonly profileDir: string; readonly stateDir: string }>();
  let entries;
  try {
    entries = await readdir(browserRoot, { withFileTypes: true });
  } catch {
    return map;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith('bot-')) continue;
    const botId = entry.name.slice(4);
    if (!botId) continue;
    const dir = path.join(browserRoot, entry.name);
    map.set(browserSessionName(botId), { profileDir: path.join(dir, 'profile'), stateDir: path.join(dir, 'run') });
  }
  return map;
}

/**
 * Host startup cleanup (POSIX): scans this Host's private `runtimeRoot` (`/tmp/byok-<uid>-<8 hex>`) for sessions left
 * behind by a killed Host, ends their verified `agent-browser` daemons and Chrome processes, and removes the stale
 * session directories. Never touches processes outside this Host's sessions.
 */
export async function cleanupLeftoverBrowserSessions(options: CleanupLeftoverBrowserSessionsOptions): Promise<BrowserCleanupResult> {
  const platform = options.platform ?? process.platform;
  if (platform === 'win32' || options.runtimeRoot === undefined) return { sessions: 0, terminated: 0 };
  const uid = process.getuid?.();
  if (uid === undefined) return { sessions: 0, terminated: 0 };
  if (privateDirState(options.runtimeRoot, uid) !== 'ok') return { sessions: 0, terminated: 0 };

  let entries;
  try {
    entries = await readdir(options.runtimeRoot, { withFileTypes: true });
  } catch {
    return { sessions: 0, terminated: 0 };
  }
  const sessions = entries.filter(entry => entry.isDirectory() && !entry.isSymbolicLink() && BROWSER_SESSION_NAME.test(entry.name));
  if (sessions.length === 0) return { sessions: 0, terminated: 0 };

  const bots = await knownBotDirs(options.browserRoot);
  let terminated = 0;
  for (const entry of sessions) {
    const bot = bots.get(entry.name);
    const result = await cleanupBrowserSession({
      session: entry.name,
      runtimeDir: path.join(options.runtimeRoot, entry.name),
      ...(bot ? { profileDir: bot.profileDir, stateDir: bot.stateDir } : {}),
      platform,
      ...(options.graceMs === undefined ? {} : { graceMs: options.graceMs }),
    });
    terminated += result.terminated;
  }
  // Remove the Host's runtimeRoot once empty (ignoring ENOTEMPTY if any non-session entry was left untouched).
  await rmdir(options.runtimeRoot).catch(() => undefined);
  return { sessions: sessions.length, terminated };
}
