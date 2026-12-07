/**
 * The programs behind browser use and computer use (ADR-058 D7). The user never installs or picks them: the Host downloads
 * them itself from the npm registry into `<hostStorageRoot>/tools/<kind>`, checks each package against the registry's
 * sha512 integrity, and for the browser runs `agent-browser install` once so Chrome for Testing lands beside it.
 *
 * One install per kind runs at a time. It is built in a staging folder and renamed into place only once complete, with
 * `installed.json` written last, so a folder without that file is never used. The tools live outside `<hostStorageRoot>/host`,
 * so store snapshots and restores never copy them. A newer published version than the floor is taken as it is; the runner's
 * `tools/list` check refuses one whose tools changed.
 */
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { backendEnvironment } from '../../effects/runner/environment.ts';
import { readTarballFiles } from './tar.ts';
import type { EffectsBackend, ToolState } from './types.ts';

export interface BrowserTools {
  /** The native `agent-browser` executable. */
  readonly agentBrowser: string;
  /** The Chrome for Testing executable `agent-browser install` downloaded. */
  readonly chrome: string;
}
export interface DesktopTools {
  /** The native `agent-desktop` executable, its platform helper beside it. */
  readonly agentDesktop: string;
}
export interface InstalledTools {
  readonly browser: BrowserTools;
  readonly desktop: DesktopTools;
}

/** The oldest versions the runner was built against; a newer one is used as published. */
export const TOOL_MINIMUMS = { 'agent-browser': '0.45.0', 'agent-desktop': '1.4.0' } as const;

const REGISTRY = 'https://registry.npmjs.org';
const METADATA_TIMEOUT_MS = 30_000;
const TARBALL_TIMEOUT_MS = 10 * 60_000;
/** Chrome for Testing is about 150-200 MB. */
const BROWSER_INSTALL_TIMEOUT_MS = 20 * 60_000;
/** The largest package tarball taken; agent-desktop carries every platform's binaries (about 60 MB). */
const TARBALL_MAX_BYTES = 256 * 1024 * 1024;
/** Proxy settings `agent-browser install` needs to reach the Chrome for Testing CDN behind a proxy. */
const PROXY_VARIABLES = ['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'all_proxy', 'no_proxy'] as const;

export class ToolInstallError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ToolInstallError';
  }
}

export interface ToolsOptions {
  /** `<hostStorageRoot>/tools`. */
  readonly root: string;
  /** A tool's state changed: the Host's views changed. */
  changed(): void;
  readonly platform?: NodeJS.Platform;
  readonly arch?: string;
  /** Linux only: which C library the host uses; read from the process report by default. */
  readonly libc?: 'glibc' | 'musl';
  readonly fetch?: typeof fetch;
  /** Runs a program to completion; rejects when it fails. The tests replace it. */
  readonly run?: (file: string, args: readonly string[], options: { env: NodeJS.ProcessEnv; cwd: string; timeoutMs: number }) => Promise<void>;
  readonly env?: NodeJS.ProcessEnv;
}

interface Manifest {
  readonly schemaVersion: 1;
  readonly version: string;
  /** Each executable, relative to the kind's folder. */
  readonly files: Readonly<Record<string, string>>;
}

/** `a >= b` for plain `x.y.z` versions; a pre-release or other shape is never at the floor. */
export function atLeast(version: string, floor: string): boolean {
  const parse = (value: string) => /^\d+\.\d+\.\d+$/.test(value) ? value.split('.').map(Number) : undefined;
  const a = parse(version);
  const b = parse(floor);
  if (!a || !b) return false;
  for (let index = 0; index < 3; index += 1) {
    if (a[index]! !== b[index]!) return a[index]! > b[index]!;
  }
  return true;
}

function hostLibc(): 'glibc' | 'musl' {
  const report = process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined;
  return report?.header?.glibcVersionRuntime ? 'glibc' : 'musl';
}

const cpu = (arch: string): 'x64' | 'arm64' | undefined => arch === 'x64' || arch === 'x86_64' ? 'x64' : arch === 'arm64' || arch === 'aarch64' ? 'arm64' : undefined;

/** agent-browser's per-platform npm package and the executable in it (agent-browser `scripts/native.js`). */
export function agentBrowserPackage(platform: NodeJS.Platform, arch: string, libc: 'glibc' | 'musl'): { name: string; file: string } | undefined {
  const key = cpu(arch);
  if (!key) return undefined;
  if (platform === 'darwin') return { name: `@agent-browser/cli-darwin-${key}`, file: 'package/bin/agent-browser' };
  if (platform === 'linux') return { name: `@agent-browser/cli-linux-${key}-${libc === 'musl' ? 'musl' : 'gnu'}`, file: 'package/bin/agent-browser' };
  // Windows on ARM runs the x64 build through the system's emulation, as agent-browser itself does.
  if (platform === 'win32') return { name: '@agent-browser/cli-win32-x64-msvc', file: 'package/bin/agent-browser.exe' };
  return undefined;
}

/** agent-desktop's executable and helper inside its one npm package (agent-desktop `lib/platform.js`), installed as its postinstall does. */
export function agentDesktopFiles(platform: NodeJS.Platform, arch: string): { from: string; to: string }[] | undefined {
  const key = cpu(arch);
  if (!key) return undefined;
  const bin = (name: string) => `package/bin/${name}`;
  if (platform === 'darwin') {
    return [{ from: bin(`agent-desktop-darwin-${key}`), to: 'agent-desktop' }, { from: bin(`agent-desktop-macos-helper-darwin-${key}`), to: 'agent-desktop-macos-helper' }];
  }
  if (platform === 'linux') {
    return [{ from: bin(`agent-desktop-linux-${key}`), to: 'agent-desktop' }, { from: bin(`agent-desktop-linux-clipboard-owner-linux-${key}`), to: 'agent-desktop-linux-clipboard-owner' }];
  }
  if (platform === 'win32') return [{ from: bin(`agent-desktop-win32-${key}.exe`), to: 'agent-desktop.exe' }];
  return undefined;
}

/** Where `agent-browser install` put the Chrome for Testing executable, under its `~/.agent-browser/browsers`. */
async function findChrome(browsers: string, platform: NodeJS.Platform): Promise<string | undefined> {
  const matches = (dir: string, name: string) => platform === 'darwin'
    ? name === 'Google Chrome for Testing' && path.basename(dir) === 'MacOS'
    : platform === 'win32' ? name.toLowerCase() === 'chrome.exe' && path.basename(dir).startsWith('chrome-win')
    : name === 'chrome' && path.basename(dir).startsWith('chrome-linux');
  const walk = async (dir: string, depth: number): Promise<string | undefined> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries.sort((a, b) => b.name.localeCompare(a.name))) {
      const full = path.join(dir, entry.name);
      if (entry.isFile() && matches(dir, entry.name)) return full;
      if (entry.isDirectory() && depth > 0) {
        const found = await walk(full, depth - 1);
        if (found) return found;
      }
    }
    return undefined;
  };
  return walk(browsers, 6);
}

function defaultRun(file: string, args: readonly string[], options: { env: NodeJS.ProcessEnv; cwd: string; timeoutMs: number }): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(file, [...args], { env: options.env, cwd: options.cwd, timeout: options.timeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (error, _stdout, stderr) => {
      if (error) reject(new ToolInstallError(`${path.basename(file)} ${args.join(' ')} failed: ${String(stderr).trim().slice(-400) || error.message}`, { cause: error }));
      else resolve();
    });
  });
}

interface KindState {
  state: Exclude<ToolState, 'off'>;
  installed?: BrowserTools | DesktopTools;
  pending?: Promise<BrowserTools | DesktopTools>;
}

export class EffectsTools {
  readonly #options: ToolsOptions;
  readonly #platform: NodeJS.Platform;
  readonly #arch: string;
  readonly #fetch: typeof fetch;
  readonly #run: NonNullable<ToolsOptions['run']>;
  readonly #kinds: Record<EffectsBackend, KindState> = { browser: { state: 'missing' }, desktop: { state: 'missing' } };

  constructor(options: ToolsOptions) {
    this.#options = options;
    this.#platform = options.platform ?? process.platform;
    this.#arch = options.arch ?? process.arch;
    this.#fetch = options.fetch ?? fetch;
    this.#run = options.run ?? defaultRun;
    if (!this.#supported('browser')) this.#kinds.browser.state = 'unsupported';
    if (!this.#supported('desktop')) this.#kinds.desktop.state = 'unsupported';
  }

  /** Reads what an earlier start installed. A folder without a complete `installed.json` counts as not installed. */
  async load(): Promise<void> {
    for (const kind of ['browser', 'desktop'] as const) {
      if (this.#kinds[kind].state === 'unsupported') continue;
      const installed = await this.#read(kind);
      if (installed) this.#kinds[kind] = { state: 'ready', installed };
    }
  }

  state(kind: EffectsBackend): Exclude<ToolState, 'off'> {
    return this.#kinds[kind].state;
  }

  /** The installed programs, or undefined while they are not ready. */
  installed(kind: 'browser'): BrowserTools | undefined;
  installed(kind: 'desktop'): DesktopTools | undefined;
  installed(kind: EffectsBackend): BrowserTools | DesktopTools | undefined {
    return this.#kinds[kind].state === 'ready' ? this.#kinds[kind].installed : undefined;
  }

  /** The installed programs, installing them first when they are missing or the last install failed. */
  ensure(kind: 'browser'): Promise<BrowserTools>;
  ensure(kind: 'desktop'): Promise<DesktopTools>;
  ensure(kind: EffectsBackend): Promise<BrowserTools | DesktopTools> {
    const current = this.#kinds[kind];
    if (current.state === 'ready' && current.installed) return Promise.resolve(current.installed);
    if (current.state === 'unsupported') return Promise.reject(new ToolInstallError(`${kind === 'browser' ? 'Browser' : 'Computer'} use is not available on ${this.#platform}-${this.#arch}`));
    if (current.pending) return current.pending;
    const pending = this.#install(kind).then(installed => {
      this.#kinds[kind] = { state: 'ready', installed };
      this.#options.changed();
      return installed;
    }, (error: unknown) => {
      this.#kinds[kind] = { state: 'failed' };
      this.#options.changed();
      throw error;
    });
    this.#kinds[kind] = { state: 'installing', pending };
    this.#options.changed();
    return pending;
  }

  /** Starts an install in the background when one is needed; its failure only shows as the `failed` state. */
  prepare(kind: EffectsBackend): void {
    const state = this.#kinds[kind].state;
    if (state === 'missing' || state === 'failed') {
      this.ensure(kind as 'browser').catch((error: unknown) => console.error(`Could not set up ${kind} use:`, error));
    }
  }

  #supported(kind: EffectsBackend): boolean {
    return kind === 'browser'
      ? agentBrowserPackage(this.#platform, this.#arch, 'glibc') !== undefined
      : agentDesktopFiles(this.#platform, this.#arch) !== undefined;
  }

  #dir(kind: EffectsBackend): string {
    return path.join(this.#options.root, kind);
  }

  async #read(kind: EffectsBackend): Promise<BrowserTools | DesktopTools | undefined> {
    const dir = this.#dir(kind);
    let manifest: Manifest;
    try {
      manifest = JSON.parse(await readFile(path.join(dir, 'installed.json'), 'utf8')) as Manifest;
    } catch {
      return undefined;
    }
    if (manifest?.schemaVersion !== 1 || typeof manifest.files !== 'object' || manifest.files === null) return undefined;
    const names = kind === 'browser' ? ['agentBrowser', 'chrome'] : ['agentDesktop'];
    const files: Record<string, string> = {};
    for (const name of names) {
      const relative = manifest.files[name];
      if (typeof relative !== 'string' || relative === '' || path.isAbsolute(relative) || relative.split(/[\\/]/).includes('..')) return undefined;
      const file = path.join(dir, relative);
      const info = await stat(file).catch(() => undefined);
      if (!info?.isFile()) return undefined;
      files[name] = file;
    }
    return files as unknown as BrowserTools | DesktopTools;
  }

  async #install(kind: EffectsBackend): Promise<BrowserTools | DesktopTools> {
    const final = this.#dir(kind);
    const staging = path.join(this.#options.root, `.${kind}-${randomUUID()}`);
    await mkdir(staging, { recursive: true, mode: 0o700 });
    try {
      const manifest = kind === 'browser' ? await this.#installBrowser(staging) : await this.#installDesktop(staging);
      await writeFile(path.join(staging, 'installed.json'), JSON.stringify(manifest), { mode: 0o600 });
      await rm(final, { recursive: true, force: true });
      await rename(staging, final);
    } catch (error) {
      await rm(staging, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
    const installed = await this.#read(kind);
    if (!installed) throw new ToolInstallError(`The ${kind} tools were installed but could not be read back`);
    return installed;
  }

  async #installBrowser(staging: string): Promise<Manifest> {
    const pkg = agentBrowserPackage(this.#platform, this.#arch, this.#options.libc ?? (this.#platform === 'linux' ? hostLibc() : 'glibc'))!;
    const { version, files } = await this.#fetchPackage(pkg.name, TOOL_MINIMUMS['agent-browser'], [pkg.file]);
    const executable = this.#platform === 'win32' ? 'agent-browser.exe' : 'agent-browser';
    await this.#writeExecutable(path.join(staging, executable), files.get(pkg.file)!);
    // `agent-browser install` downloads Chrome for Testing into `$HOME/.agent-browser/browsers`; HOME is the staging folder.
    const env = backendEnvironment({ stateDir: staging, platform: this.#platform, inherit: PROXY_VARIABLES, ...(this.#options.env ? { source: this.#options.env } : {}) });
    await mkdir(path.join(staging, 'home'), { recursive: true, mode: 0o700 });
    await mkdir(path.join(staging, 'tmp'), { recursive: true, mode: 0o700 });
    await this.#run(path.join(staging, executable), ['install'], { env, cwd: staging, timeoutMs: BROWSER_INSTALL_TIMEOUT_MS });
    const chrome = await findChrome(path.join(staging, 'home', '.agent-browser', 'browsers'), this.#platform);
    if (!chrome) throw new ToolInstallError('agent-browser install finished but no Chrome for Testing was found');
    await rm(path.join(staging, 'tmp'), { recursive: true, force: true });
    return { schemaVersion: 1, version, files: { agentBrowser: executable, chrome: path.relative(staging, chrome) } };
  }

  async #installDesktop(staging: string): Promise<Manifest> {
    const wanted = agentDesktopFiles(this.#platform, this.#arch)!;
    const { version, files } = await this.#fetchPackage('agent-desktop', TOOL_MINIMUMS['agent-desktop'], wanted.map(file => file.from));
    for (const file of wanted) await this.#writeExecutable(path.join(staging, file.to), files.get(file.from)!);
    return { schemaVersion: 1, version, files: { agentDesktop: wanted[0]!.to } };
  }

  async #writeExecutable(file: string, bytes: Buffer): Promise<void> {
    await writeFile(file, bytes, { mode: 0o755 });
    if (this.#platform !== 'win32') await chmod(file, 0o755);
  }

  /** The `latest` version of a package, at or above the floor, checked against its integrity, with the wanted files. */
  async #fetchPackage(name: string, minimum: string, wanted: readonly string[]): Promise<{ version: string; files: Map<string, Buffer> }> {
    const metadata = await this.#get(`${REGISTRY}/${name.replace('/', '%2f')}/latest`, METADATA_TIMEOUT_MS);
    let latest: { version?: unknown; dist?: { tarball?: unknown; integrity?: unknown } };
    try {
      latest = JSON.parse(Buffer.from(metadata).toString('utf8')) as typeof latest;
    } catch (error) {
      throw new ToolInstallError(`The registry answered ${name} with something that is not JSON`, { cause: error });
    }
    const { version, dist } = latest;
    if (typeof version !== 'string' || typeof dist?.tarball !== 'string' || typeof dist.integrity !== 'string') {
      throw new ToolInstallError(`The registry has no usable latest version of ${name}`);
    }
    if (!atLeast(version, minimum)) throw new ToolInstallError(`${name} ${version} is older than the ${minimum} this app needs`);
    const tarball = new URL(dist.tarball);
    if (tarball.protocol !== 'https:' || tarball.hostname !== new URL(REGISTRY).hostname) {
      throw new ToolInstallError(`${name} ${version} is not served by the npm registry`);
    }
    const integrity = /^sha512-([A-Za-z0-9+/]+={0,2})$/.exec(dist.integrity.split(/\s+/).find(entry => entry.startsWith('sha512-')) ?? '');
    if (!integrity) throw new ToolInstallError(`${name} ${version} has no sha512 integrity`);
    const bytes = await this.#get(tarball.href, TARBALL_TIMEOUT_MS);
    if (createHash('sha512').update(bytes).digest('base64') !== integrity[1]) {
      throw new ToolInstallError(`${name} ${version} does not match its registry integrity`);
    }
    const files = readTarballFiles(bytes, new Set(wanted));
    const missing = wanted.find(file => !files.has(file) || files.get(file)!.length === 0);
    if (missing) throw new ToolInstallError(`${name} ${version} has no ${missing}`);
    return { version, files };
  }

  async #get(url: string, timeoutMs: number): Promise<Uint8Array> {
    let response: Response;
    try {
      response = await this.#fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'follow' });
    } catch (error) {
      throw new ToolInstallError(`Could not reach ${new URL(url).hostname}`, { cause: error });
    }
    if (!response.ok) throw new ToolInstallError(`${new URL(url).hostname} answered ${response.status}`);
    const length = Number(response.headers.get('content-length') ?? '0');
    if (length > TARBALL_MAX_BYTES) throw new ToolInstallError(`${url} is larger than ${TARBALL_MAX_BYTES} bytes`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length > TARBALL_MAX_BYTES) throw new ToolInstallError(`${url} is larger than ${TARBALL_MAX_BYTES} bytes`);
    return bytes;
  }
}
