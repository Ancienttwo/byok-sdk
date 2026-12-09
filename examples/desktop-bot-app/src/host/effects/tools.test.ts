import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, expect, it, vi } from 'vitest';
import { readTarballFiles } from './tar.ts';
import { agentBrowserPackage, cuaDriverArchive, atLeast, EffectsTools, type ToolsOptions } from './tools.ts';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/** A ustar archive of `files`, gzipped as npm serves it; a name over 100 bytes goes in a pax `path` record. */
function tarball(files: Record<string, string | Buffer>): Buffer {
  const blocks: Buffer[] = [];
  const header = (name: string, size: number, type: string) => {
    const block = Buffer.alloc(512);
    block.write(name.slice(0, 100), 0, 'utf8');
    block.write('0000644\0', 100);
    block.write(`${size.toString(8).padStart(11, '0')}\0`, 124);
    block.write(type, 156);
    block.write('ustar\0', 257);
    block.write('00', 263);
    block.fill(0x20, 148, 156);
    const sum = block.reduce((total, byte) => total + byte, 0);
    block.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
    return block;
  };
  const pad = (body: Buffer) => Buffer.concat([body, Buffer.alloc((512 - (body.length % 512)) % 512)]);
  for (const [name, contents] of Object.entries(files)) {
    const body = Buffer.from(contents);
    if (name.length > 100) {
      const record = ` path=${name}\n`;
      let length = record.length + 2;
      length = `${length}${record}`.length;
      const pax = Buffer.from(`${length}${record}`);
      blocks.push(header('PaxHeader', pax.length, 'x'), pad(pax));
    }
    blocks.push(header(name, body.length, '0'), pad(body));
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}

interface Published { readonly version: string; readonly files: Record<string, string | Buffer>; readonly integrity?: string }

/** A registry that serves each package's `latest` metadata and tarball, and counts what it served. */
function registry(packages: Record<string, Published>) {
  const tarballs = new Map<string, Buffer>();
  const requests: string[] = [];
  const fetch: typeof globalThis.fetch = async input => {
    const url = String(input);
    requests.push(url);
    const latest = /^https:\/\/registry\.npmjs\.org\/(.+)\/latest$/.exec(url);
    if (latest) {
      const name = decodeURIComponent(latest[1]!);
      const published = packages[name];
      if (!published) return new Response('not found', { status: 404 });
      const bytes = tarball(published.files);
      const href = `https://registry.npmjs.org/${name}/-/${name.split('/').pop()}-${published.version}.tgz`;
      tarballs.set(href, bytes);
      const integrity = published.integrity ?? `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
      return Response.json({ name, version: published.version, dist: { tarball: href, integrity } });
    }
    const bytes = tarballs.get(url);
    return bytes ? new Response(bytes) : new Response('not found', { status: 404 });
  };
  return { fetch, requests };
}

const BROWSER_PACKAGE: Record<string, Published> = {
  '@agent-browser/cli-darwin-arm64': { version: '0.46.1', files: { 'package/package.json': '{}', 'package/bin/agent-browser': 'native agent-browser' } },
};
function driverRelease(published: Published) {
  const { version } = published;
  const archive = cuaDriverArchive('darwin', 'arm64', version)!;
  const tag = `cua-driver-rs-v${version}`;
  const bytes = tarball(published.files);
  const digest = published.integrity ?? `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  const download = `https://github.com/trycua/cua/releases/download/${tag}/${archive.name}`;
  const requests: string[] = [];
  const fetch: typeof globalThis.fetch = async input => {
    const url = String(input);
    requests.push(url);
    if (url === 'https://api.github.com/repos/trycua/cua/releases?per_page=100') {
      return Response.json([
        { draft: false, tag_name: 'nightly-cua-driver-rs-v0.99.0', assets: [] },
        { draft: false, prerelease: true, tag_name: tag, assets: [{ name: archive.name, digest }] },
      ]);
    }
    return url === download ? new Response(bytes) : new Response('not found', { status: 404 });
  };
  return { fetch, requests };
}

const DESKTOP_RELEASE: Published = { version: '0.73.0', files: { 'cua-driver': 'native Cua Driver', 'other': 'ignored' } };

/** `agent-browser install` as the Host runs it: Chrome for Testing lands under `$HOME/.agent-browser/browsers`. */
const fakeInstall: NonNullable<ToolsOptions['run']> = async (file, args, options) => {
  expect(path.basename(file)).toBe('agent-browser');
  expect(args).toEqual(['install']);
  expect(options.env.HOME).toBe(path.join(options.cwd, 'home'));
  expect(options.env).not.toHaveProperty('BYOK_SECRET');
  const macos = path.join(options.env.HOME!, '.agent-browser', 'browsers', 'chrome-147.0.7727.0', 'chrome-mac-arm64',
    'Google Chrome for Testing.app', 'Contents', 'MacOS');
  await mkdir(macos, { recursive: true });
  await writeFile(path.join(macos, 'Google Chrome for Testing'), 'chrome');
};

async function tools(packages: Record<string, Published>, options: Partial<ToolsOptions> = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'effects-tools-'));
  roots.push(root);
  const served = registry(packages);
  const changed = vi.fn();
  const instance = new EffectsTools({
    root, changed, platform: 'darwin', arch: 'arm64', fetch: served.fetch, run: fakeInstall,
    env: { PATH: '/usr/bin', BYOK_SECRET: 'never' }, ...options,
  });
  await instance.load();
  return { root, instance, changed, requests: served.requests };
}

it('installs the browser programs: the platform package checked against its integrity, then Chrome for Testing beside it', async () => {
  const { root, instance, changed, requests } = await tools(BROWSER_PACKAGE);
  expect(instance.state('browser')).toBe('missing');
  const pending = instance.ensure('browser');
  expect(instance.state('browser')).toBe('installing');
  // A second caller shares the one install.
  expect(instance.ensure('browser')).toBe(pending);
  const installed = await pending;
  expect(instance.state('browser')).toBe('ready');
  expect(installed.agentBrowser).toBe(path.join(root, 'browser', 'agent-browser'));
  expect(installed.chrome).toMatch(/browser\/home\/\.agent-browser\/browsers\/.*\/Contents\/MacOS\/Google Chrome for Testing$/);
  expect(await readFile(installed.agentBrowser, 'utf8')).toBe('native agent-browser');
  expect((await stat(installed.agentBrowser)).mode & 0o111).not.toBe(0);
  expect(JSON.parse(await readFile(path.join(root, 'browser', 'installed.json'), 'utf8'))).toMatchObject({ schemaVersion: 1, version: '0.46.1' });
  expect(requests[0]).toBe('https://registry.npmjs.org/@agent-browser%2fcli-darwin-arm64/latest');
  expect(changed).toHaveBeenCalledTimes(2);
  // Nothing of the staging folder is left; a new Host reads the install back without the network.
  expect(await readdir(root)).toEqual(['browser']);
  const again = new EffectsTools({ root, changed: () => {}, platform: 'darwin', arch: 'arm64', fetch: () => { throw new Error('offline'); } });
  await again.load();
  expect(again.installed('browser')).toEqual(installed);
});

it('installs only the Cua Driver executable from a verified stable release', async () => {
  const release = driverRelease(DESKTOP_RELEASE);
  const { root, instance } = await tools({}, { fetch: release.fetch });
  const installed = await instance.ensure('desktop');
  expect(installed.cuaDriver).toBe(path.join(root, 'desktop', 'cua-driver'));
  expect(await readFile(installed.cuaDriver, 'utf8')).toBe('native Cua Driver');
  expect((await readdir(path.join(root, 'desktop'))).sort()).toEqual(['cua-driver', 'installed.json']);
});

it.each([
  { name: 'an integrity mismatch', published: { ...DESKTOP_RELEASE, integrity: `sha256:${'0'.repeat(64)}` }, error: 'does not match its release digest' },
  { name: 'a missing digest', published: { ...DESKTOP_RELEASE, integrity: '' }, error: 'has no SHA-256' },
  { name: 'a version under the floor', published: { ...DESKTOP_RELEASE, version: '0.72.9' }, error: 'older than the 0.73.0' },
  { name: 'an archive without the executable', published: { ...DESKTOP_RELEASE, files: { other: 'x' } }, error: 'has no cua-driver' },
])('fails the install on $name and leaves nothing behind; the next ensure tries again', async ({ published, error }) => {
  const release = driverRelease(published);
  const { root, instance } = await tools({}, { fetch: release.fetch });
  await expect(instance.ensure('desktop')).rejects.toThrow(error);
  expect(instance.state('desktop')).toBe('failed');
  expect(instance.installed('desktop')).toBeUndefined();
  expect(await readdir(root)).toEqual([]);
  const before = release.requests.length;
  await expect(instance.ensure('desktop')).rejects.toThrow(error);
  expect(release.requests.length).toBeGreaterThan(before);
});

it('fails the browser install when Chrome for Testing did not arrive, and prepare only logs it', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  const { instance, changed } = await tools(BROWSER_PACKAGE, { run: async () => {} });
  instance.prepare('browser');
  await vi.waitFor(() => expect(instance.state('browser')).toBe('failed'));
  expect(logged).toHaveBeenCalledWith('Could not set up browser use:', expect.objectContaining({ message: expect.stringContaining('no Chrome for Testing') }));
  expect(changed).toHaveBeenCalledTimes(2);
  logged.mockRestore();
});

it('ignores an install without a complete installed.json, and reports a platform the programs are not published for', async () => {
  const { root, instance } = await tools({});
  await mkdir(path.join(root, 'desktop'), { recursive: true });
  await writeFile(path.join(root, 'desktop', 'cua-driver'), 'half');
  await writeFile(path.join(root, 'desktop', 'installed.json'), JSON.stringify({ schemaVersion: 1, version: '0.73.0', files: { cuaDriver: '../escape' } }));
  await instance.load();
  expect(instance.state('desktop')).toBe('missing');

  const freebsd = new EffectsTools({ root, changed: () => {}, platform: 'freebsd', arch: 'x64', fetch: () => { throw new Error('offline'); } });
  expect(freebsd.state('browser')).toBe('unsupported');
  await expect(freebsd.ensure('desktop')).rejects.toThrow('not available on freebsd-x64');
});

it('names each platform package and compares versions as a floor', () => {
  expect(agentBrowserPackage('linux', 'x64', 'musl')).toEqual({ name: '@agent-browser/cli-linux-x64-musl', file: 'package/bin/agent-browser' });
  expect(agentBrowserPackage('win32', 'arm64', 'glibc')).toEqual({ name: '@agent-browser/cli-win32-x64-msvc', file: 'package/bin/agent-browser.exe' });
  expect(cuaDriverArchive('win32', 'arm64', '0.73.0')).toEqual({
    name: 'cua-driver-rs-0.73.0-windows-arm64-binary.zip', files: ['cua-driver.exe', 'cua-driver-uia.exe'],
  });
  expect(agentBrowserPackage('linux', 'ia32', 'glibc')).toBeUndefined();
  expect(atLeast('0.45.0', '0.45.0')).toBe(true);
  expect(atLeast('0.100.0', '0.45.0')).toBe(true);
  expect(atLeast('1.0.0-beta.1', '0.45.0')).toBe(false);
  expect(atLeast('0.44.9', '0.45.0')).toBe(false);
});

it('reads long names from pax records and skips everything not asked for', () => {
  const long = `package/${'d'.repeat(120)}/agent-browser`;
  const files = readTarballFiles(tarball({ [long]: 'deep', 'package/other': 'no' }), new Set([long, 'package/missing']));
  expect([...files.keys()]).toEqual([long]);
  expect(files.get(long)!.toString()).toBe('deep');
});
