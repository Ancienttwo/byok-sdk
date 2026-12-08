import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { chmod, lstat, mkdir, mkdtemp, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { backendEnvironment, stateDirectories } from '../../effects/runner/environment.ts';
import { atLeast } from '../effects/tools.ts';
import {
  catalogInstallKinds, dependencyDir, filesReceipt, installedFile, libreOfficeAsset, micromambaAsset,
  officeReceipt, readReceipt, sofficeCommand,
} from './dependency-plan.ts';
import { programResolver } from './scan.ts';
import type { CatalogInstallErrorCode, CatalogInstallItem, CatalogInstallKind } from './types.ts';

const OFFICE = 'https://download.documentfoundation.org/libreoffice/stable/';
const MICROMAMBA = 'https://github.com/mamba-org/micromamba-releases/releases/download/';
const MICROMAMBA_LATEST = 'https://api.github.com/repos/mamba-org/micromamba-releases/releases/latest';
const MICROMAMBA_MINIMUM = '2.1.0';
const SHA256 = /^[a-f0-9]{64}$/;
const INSTALL_TIMEOUT_MS = 30 * 60_000;
const DOWNLOAD_TIMEOUT_MS = 15 * 60_000;
const MAX_ARCHIVE_BYTES = 512 * 1024 * 1024;
const PROXY_NAMES = ['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'all_proxy', 'no_proxy'];

export class DependencyInstallError extends Error {
  constructor(readonly code: CatalogInstallErrorCode) { super(code); }
}

export function installErrorCode(error: unknown, signal: AbortSignal): CatalogInstallErrorCode {
  if (signal.aborted) return 'cancelled';
  if (error instanceof DependencyInstallError) return error.code;
  if ((error as NodeJS.ErrnoException | undefined)?.code === 'ENOSPC') return 'disk_full';
  return 'install_failed';
}

type Run = (file: string, args: readonly string[], options: {
  cwd: string; env: NodeJS.ProcessEnv; signal?: AbortSignal;
}) => Promise<void>;

const runCommand: Run = (file, args, { signal, ...options }) => new Promise((resolve, reject) => {
  const child = execFile(file, [...args], { ...options, timeout: INSTALL_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
    if (error === null) return resolve();
    const diagnostics = `${stdout}\n${stderr}`;
    const code = /no space left|disk (?:is )?full|not enough space|ENOSPC/i.test(diagnostics) ? 'disk_full'
      : /(?:download error|Could not resolve host|HTTP (?:[45]\d\d)|connection timed out)/i.test(diagnostics) ? 'network' : 'install_failed';
    reject(new DependencyInstallError(code));
  });
  const abort = () => { child.kill('SIGKILL'); };
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  child.once('close', () => signal?.removeEventListener('abort', abort));
});

type Progress = (state: 'downloading' | 'installing', fraction?: number) => void;

export interface DependencyOptions {
  readonly root: string;
  readonly platform?: NodeJS.Platform;
  readonly arch?: string;
  readonly fetch?: typeof fetch;
  readonly run?: Run;
}

async function bytesOnDisk(dir: string): Promise<number> {
  const seen = new Set<string>();
  async function size(file: string): Promise<number> {
    const info = await lstat(file);
    if (info.isDirectory()) {
      let total = 0;
      for (const child of await readdir(file)) total += await size(path.join(file, child));
      return total;
    }
    const inode = `${info.dev}:${info.ino}`;
    if (info.nlink > 1 && info.ino !== 0) {
      if (seen.has(inode)) return 0;
      seen.add(inode);
    }
    return info.blocks > 0 ? info.blocks * 512 : info.size;
  }
  return size(dir);
}

async function writeReceipt(dir: string, value: object, signal: AbortSignal): Promise<void> {
  const staging = path.join(dir, `.installed-${randomUUID()}`);
  try {
    await writeFile(staging, JSON.stringify(value));
    signal.throwIfAborted();
    await rename(staging, installedFile(dir));
  } finally {
    await rm(staging, { force: true });
  }
}

export class CatalogDependencies {
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly #fetch: typeof fetch;
  readonly #run: Run;

  constructor(private readonly options: DependencyOptions) {
    this.platform = options.platform ?? process.platform;
    this.arch = options.arch ?? process.arch;
    this.#fetch = options.fetch ?? fetch;
    this.#run = options.run ?? runCommand;
  }

  async installed(): Promise<CatalogInstallItem[]> {
    const result: CatalogInstallItem[] = [];
    for (const kind of catalogInstallKinds) {
      const dir = dependencyDir(this.options.root, kind);
      const receipt = kind === 'files' ? await readReceipt(dir, filesReceipt) : await readReceipt(dir, officeReceipt);
      if (receipt === undefined) continue;
      try {
        result.push({ kind, bytes: await bytesOnDisk(dir) });
      } catch (error) {
        // Settings can refresh while an uninstall is removing files.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    return result;
  }

  async uninstall(kind: CatalogInstallKind): Promise<void> {
    const dir = dependencyDir(this.options.root, kind);
    // Stop advertising the directory before the recursive removal starts.
    await rm(installedFile(dir), { force: true });
    await rm(dir, { recursive: true, force: true });
  }

  async install(kind: CatalogInstallKind, specs: readonly string[], progress: Progress, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    await mkdir(this.options.root, { recursive: true });
    const staging = await mkdtemp(path.join(this.options.root, '.catalog-install-'));
    try {
      const env = backendEnvironment({ stateDir: staging, platform: this.platform, inherit: PROXY_NAMES });
      await Promise.all(stateDirectories(staging, this.platform).map(dir => mkdir(dir, { recursive: true })));
      const run = (file: string, args: readonly string[], cancel = true) => this.#run(file, args, {
        cwd: staging, env, ...(cancel ? { signal } : {}),
      });
      if (kind === 'files') await this.#installFiles(staging, specs, progress, signal, run);
      else await this.#installOffice(staging, env, progress, signal, run);
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }

  async #request(url: string, signal: AbortSignal, timeout: number, redirect: 'error' | 'follow'): Promise<Response> {
    try {
      const response = await this.#fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]), redirect });
      if (response.ok) return response;
    } catch {
      signal.throwIfAborted();
    }
    throw new DependencyInstallError('network');
  }

  async #metadata(url: string, signal: AbortSignal): Promise<string> {
    try {
      return await (await this.#request(url, signal, 30_000, 'error')).text();
    } catch {
      signal.throwIfAborted();
      throw new DependencyInstallError('network');
    }
  }

  async #download(url: string, digest: string, file: string, progress: Progress, signal: AbortSignal): Promise<void> {
    progress('downloading');
    const response = await this.#request(url, signal, DOWNLOAD_TIMEOUT_MS, 'follow');
    if (response.body === null) throw new DependencyInstallError('network');
    const body = response.body.getReader();
    const expected = Number(response.headers.get('content-length'));
    const hash = createHash('sha256');
    let bytes = 0;
    async function* chunks() {
      try {
        for (;;) {
          const { value, done } = await body.read().catch(() => { throw new DependencyInstallError('network'); });
          if (done) break;
          bytes += value.byteLength;
          if (bytes > MAX_ARCHIVE_BYTES) throw new DependencyInstallError('checksum');
          hash.update(value);
          if (expected > 0) progress('downloading', Math.min(1, bytes / expected));
          yield value;
        }
      } finally {
        await body.cancel().catch(() => {});
      }
    }
    await pipeline(chunks(), createWriteStream(file, { flags: 'wx' }), { signal });
    if (hash.digest('hex') !== digest) throw new DependencyInstallError('checksum');
  }

  async #micromamba(staging: string, asset: string, progress: Progress, signal: AbortSignal): Promise<string> {
    progress('downloading');
    const release = JSON.parse(await this.#metadata(MICROMAMBA_LATEST, signal)) as {
      tag_name?: string; assets?: { name: string; digest?: string }[];
    };
    const tag = release.tag_name ?? '';
    const version = /^(\d+\.\d+\.\d+)-\d+$/.exec(tag)?.[1];
    if (version === undefined || !atLeast(version, MICROMAMBA_MINIMUM)) throw new DependencyInstallError('install_failed');
    const digest = release.assets?.find(item => item.name === asset)?.digest?.match(/^sha256:([a-f0-9]{64})$/)?.[1];
    if (digest === undefined) throw new DependencyInstallError('checksum');
    const binary = path.join(staging, asset);
    await this.#download(`${MICROMAMBA}${tag}/${asset}`, digest, binary, progress, signal);
    await chmod(binary, 0o755);
    return binary;
  }

  async #installFiles(
    staging: string, requested: readonly string[], progress: Progress, signal: AbortSignal,
    run: (file: string, args: readonly string[]) => Promise<void>,
  ): Promise<void> {
    const asset = micromambaAsset(this.platform, this.arch);
    if (asset === undefined) throw new DependencyInstallError('unsupported_platform');
    const dir = dependencyDir(this.options.root, 'files');
    const previous = await readReceipt(dir, filesReceipt);
    const prefix = `prefix-${randomUUID()}`;
    const target = path.join(dir, prefix);
    const specs = [...new Set([...(previous?.specs ?? []), ...requested])];
    const savedBinary = path.join(dir, asset);
    const binary = previous !== undefined && programResolver({}, this.platform)(savedBinary) !== undefined
      ? savedBinary : await this.#micromamba(staging, asset, progress, signal);
    progress('installing');
    try {
      await mkdir(dir, { recursive: true });
      // Conda embeds its absolute prefix. Publish a receipt instead of relocating the prefix; in-flight runs keep theirs.
      await run(binary, ['create', '--yes', '--quiet', '--no-rc', '--no-env', '--root-prefix', path.join(dir, 'cache'),
        '--prefix', target, '--override-channels', '--channel', 'https://conda.anaconda.org/conda-forge', ...specs]);
      signal.throwIfAborted();
      if (binary !== savedBinary) await rename(binary, savedBinary);
      await writeReceipt(dir, { prefix, specs }, signal);
    } catch (error) {
      await rm(previous === undefined ? dir : target, { recursive: true, force: true });
      throw error;
    }
  }

  async #installOffice(
    staging: string, env: NodeJS.ProcessEnv, progress: Progress, signal: AbortSignal,
    run: (file: string, args: readonly string[], cancel?: boolean) => Promise<void>,
  ): Promise<void> {
    if (libreOfficeAsset(this.platform, this.arch, '') === undefined) throw new DependencyInstallError('unsupported_platform');
    progress('downloading');
    const index = await this.#metadata(OFFICE, signal);
    const versions = [...index.matchAll(/href="(\d+\.\d+\.\d+)\/"/g)].map(match => match[1]!);
    const version = versions.reduce((latest, next) => atLeast(next, latest) ? next : latest, '0.0.0');
    if (version === '0.0.0') throw new DependencyInstallError('network');
    const archive = `${OFFICE}${libreOfficeAsset(this.platform, this.arch, version)!}`;
    const digest = (await this.#metadata(`${archive}.sha256`, signal)).trim().split(/\s+/, 1)[0]!;
    if (!SHA256.test(digest)) throw new DependencyInstallError('checksum');
    const file = path.join(staging, path.basename(archive));
    await this.#download(archive, digest, file, progress, signal);
    progress('installing');
    signal.throwIfAborted();
    const payload = path.join(staging, 'payload');
    await mkdir(payload);
    let bin: string | undefined;
    if (this.platform === 'darwin') {
      const mount = path.join(staging, 'mount');
      await mkdir(mount);
      await run('/usr/bin/hdiutil', ['attach', '-readonly', '-nobrowse', '-mountpoint', mount, file], false);
      try {
        await run('/usr/bin/ditto', [path.join(mount, 'LibreOffice.app'), path.join(payload, 'LibreOffice.app')]);
      } finally {
        await run('/usr/bin/hdiutil', ['detach', mount], false)
          .catch(() => run('/usr/bin/hdiutil', ['detach', '-force', mount], false));
      }
      bin = 'LibreOffice.app/Contents/MacOS';
    } else {
      const system = env.SystemRoot ?? env.windir;
      if (system === undefined || !path.win32.isAbsolute(system)) throw new DependencyInstallError('install_failed');
      // The Windows Installer service owns extraction after launch. Let it close before discarding a cancelled payload.
      await run(path.win32.join(system, 'System32', 'msiexec.exe'), ['/a', file, '/qn', '/norestart', `TARGETDIR=${payload}`], false);
      bin = await findOfficeBin(payload);
    }
    signal.throwIfAborted();
    if (bin === undefined || programResolver({}, this.platform)(path.join(payload, ...bin.split('/'), sofficeCommand(this.platform))) === undefined) {
      throw new DependencyInstallError('install_failed');
    }
    const dir = dependencyDir(this.options.root, 'libreoffice');
    await rm(dir, { recursive: true, force: true });
    await rename(payload, dir);
    try {
      await writeReceipt(dir, { bin }, signal);
    } catch (error) {
      await rm(dir, { recursive: true, force: true });
      throw error;
    }
  }
}

async function findOfficeBin(root: string, parts: readonly string[] = []): Promise<string | undefined> {
  const entries = await readdir(path.join(root, ...parts), { withFileTypes: true });
  if (parts.at(-1)?.toLowerCase() === 'program' && entries.some(entry => entry.isFile() && entry.name.toLowerCase() === 'soffice.exe')) {
    return parts.join('/');
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const found = await findOfficeBin(root, [...parts, entry.name]);
    if (found !== undefined) return found;
  }
  return undefined;
}
