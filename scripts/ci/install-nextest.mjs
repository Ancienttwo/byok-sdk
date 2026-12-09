import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export const NEXTEST_VERSION = '0.9.152';
export const NEXTEST_RELEASE_TAG = `cargo-nextest-${NEXTEST_VERSION}`;
const RELEASE_BASE_URL = `https://github.com/nextest-rs/nextest/releases/download/${NEXTEST_RELEASE_TAG}`;

// nextest-rs/nextest cargo-nextest-0.9.152 release .tar.gz SHA-256 digests.
// All platforms use .tar.gz so tar -xzf works uniformly across Linux, macOS,
// Windows bsdtar, and Git Bash GNU tar.
export const NEXTEST_ASSETS = Object.freeze({
  'linux-x64': Object.freeze({
    file: `cargo-nextest-${NEXTEST_VERSION}-x86_64-unknown-linux-gnu.tar.gz`,
    sha256: 'd039b43c3e0958441b6ad0a39c8884d018b3d2e8fb9928f209074b1100b5e17a',
  }),
  'linux-arm64': Object.freeze({
    file: `cargo-nextest-${NEXTEST_VERSION}-aarch64-unknown-linux-gnu.tar.gz`,
    sha256: 'ca1f81a5b86533eb45ab97e0064aa88e925e53aab9a698ca6331a7cad1f85f07',
  }),
  'darwin-arm64': Object.freeze({
    file: `cargo-nextest-${NEXTEST_VERSION}-universal-apple-darwin.tar.gz`,
    sha256: '2fadf57df4243e691f088ee3bff4f4ab9af16da0c95a1db84b5cb1685e098a76',
  }),
  'darwin-x64': Object.freeze({
    file: `cargo-nextest-${NEXTEST_VERSION}-universal-apple-darwin.tar.gz`,
    sha256: '2fadf57df4243e691f088ee3bff4f4ab9af16da0c95a1db84b5cb1685e098a76',
  }),
  'win32-x64': Object.freeze({
    file: `cargo-nextest-${NEXTEST_VERSION}-x86_64-pc-windows-msvc.tar.gz`,
    sha256: '0384fc89a5a547d4fd5e183fcc101d31dba2837feafd8e64d5ea003a0ddb1941',
  }),
  'win32-arm64': Object.freeze({
    file: `cargo-nextest-${NEXTEST_VERSION}-aarch64-pc-windows-msvc.tar.gz`,
    sha256: 'dfdfc60a235866dbd5330102194e8f9f4fe06a2c34f6810b79c3c7e768c718e3',
  }),
});

export function resolveNextestAsset(
  platform = process.platform,
  arch = process.arch,
  assets = NEXTEST_ASSETS,
) {
  const key = `${platform}-${arch}`;
  const asset = assets[key];
  if (!asset) {
    throw new Error(`No pinned cargo-nextest archive for ${key}`);
  }
  return {
    key,
    file: asset.file,
    sha256: asset.sha256,
    url: `${RELEASE_BASE_URL}/${asset.file}`,
    binaryName: platform === 'win32' ? 'cargo-nextest.exe' : 'cargo-nextest',
  };
}

export function verifyArchiveSha256(bytes, expectedSha256, label = 'cargo-nextest archive') {
  const actual = createHash('sha256').update(bytes).digest('hex');
  const expected = expectedSha256.toLowerCase();
  if (actual !== expected) {
    throw new Error(`SHA-256 mismatch for ${label}: expected ${expected}, got ${actual}`);
  }
  return actual;
}

export function assertNextestVersion(output, expectedVersion = NEXTEST_VERSION) {
  const firstLine = String(output ?? '').trim().split(/\r?\n/, 1)[0] ?? '';
  const match = /^cargo-nextest\s+(\S+)\b/.exec(firstLine);
  if (match?.[1] !== expectedVersion) {
    throw new Error(
      `cargo-nextest version mismatch: expected ${expectedVersion}, got ${JSON.stringify(firstLine)}`,
    );
  }
  return firstLine;
}

export async function downloadWithRetry(
  url,
  {
    fetchImpl = fetch,
    maxAttempts = 4,
    baseDelayMs = 5000,
    sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms)),
  } = {},
) {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetchImpl(url);
      if (!response.ok) {
        const failure = new Error(`cargo-nextest download failed: ${response.status} (${url})`);
        failure.permanent = response.status < 500 && response.status !== 429;
        throw failure;
      }
      return Buffer.from(await response.arrayBuffer());
    } catch (error) {
      if (error?.permanent || attempt >= maxAttempts) throw error;
      await sleep(baseDelayMs * 3 ** (attempt - 1));
    }
  }
}

export function parseArgs(argv, env = process.env) {
  let destDir;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--dest') {
      const next = argv[++i];
      if (!next) throw new Error('--dest requires a directory path');
      destDir = next;
    } else if (arg.startsWith('--dest=')) {
      destDir = arg.slice('--dest='.length);
      if (!destDir) throw new Error('--dest requires a directory path');
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!destDir) {
    const cargoHome = env.CARGO_HOME?.trim();
    destDir = cargoHome ? join(cargoHome, 'bin') : join(homedir(), '.cargo', 'bin');
  }
  return { destDir: resolve(destDir) };
}

export async function installNextest({
  destDir,
  platform = process.platform,
  arch = process.arch,
  assets = NEXTEST_ASSETS,
  githubPath = process.env.GITHUB_PATH,
  tempRoot = process.env.RUNNER_TEMP || tmpdir(),
  fetchImpl = fetch,
  execFileSyncImpl = execFileSync,
  sleep,
} = {}) {
  const asset = resolveNextestAsset(platform, arch, assets);
  const bytes = await downloadWithRetry(asset.url, { fetchImpl, sleep });
  verifyArchiveSha256(bytes, asset.sha256, asset.file);

  const targetDir = resolve(destDir);
  const stage = mkdtempSync(join(tempRoot, 'verified-nextest-'));
  try {
    const archivePath = join(stage, 'archive.tar.gz');
    writeFileSync(archivePath, bytes);
    // Relative archive name avoids GNU tar mistaking Windows drive letters (`D:\...`) for a remote host.
    execFileSyncImpl('tar', ['-xzf', 'archive.tar.gz'], { cwd: stage, stdio: 'pipe' });

    const extractedBinary = join(stage, asset.binaryName);
    let stat;
    try {
      stat = lstatSync(extractedBinary);
    } catch {
      throw new Error(`Expected ${asset.binaryName} at root of ${asset.file}`);
    }
    if (!stat.isFile()) {
      throw new Error(`Expected regular file ${asset.binaryName} in ${asset.file}`);
    }

    mkdirSync(targetDir, { recursive: true });
    const installedPath = join(targetDir, asset.binaryName);
    copyFileSync(extractedBinary, installedPath);
    if (platform !== 'win32') {
      chmodSync(installedPath, 0o755);
    }

    const versionOutput = execFileSyncImpl(installedPath, ['--version'], { encoding: 'utf8' });
    const versionLine = assertNextestVersion(versionOutput, NEXTEST_VERSION);

    if (githubPath) {
      appendFileSync(githubPath, `${targetDir}\n`);
    }
    return { installedPath, versionLine, asset };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  (async () => {
    const { destDir } = parseArgs(process.argv.slice(2));
    const { installedPath, versionLine } = await installNextest({ destDir });
    console.log(`${versionLine} -> ${installedPath}`);
  })().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
