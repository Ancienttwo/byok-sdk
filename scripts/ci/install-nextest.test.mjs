import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import {
  NEXTEST_ASSETS,
  NEXTEST_VERSION,
  assertNextestVersion,
  downloadWithRetry,
  installNextest,
  parseArgs,
  resolveNextestAsset,
  verifyArchiveSha256,
} from './install-nextest.mjs';

test('resolveNextestAsset covers all pinned CI platforms and fails closed on unknown targets', () => {
  for (const [key, entry] of Object.entries(NEXTEST_ASSETS)) {
    const [platform, arch] = key.split('-');
    const resolved = resolveNextestAsset(platform, arch);
    assert.equal(resolved.file, entry.file);
    assert.match(resolved.sha256, /^[0-9a-f]{64}$/);
    assert.ok(resolved.file.endsWith('.tar.gz'), `${key} must use .tar.gz`);
    assert.equal(resolved.binaryName, platform === 'win32' ? 'cargo-nextest.exe' : 'cargo-nextest');
  }
  assert.throws(() => resolveNextestAsset('freebsd', 'x64'), /No pinned cargo-nextest archive/);
});

test('verifyArchiveSha256 accepts matching bytes and fails closed on tampering', () => {
  const bytes = Buffer.from('synthetic-nextest-archive');
  const digest = createHash('sha256').update(bytes).digest('hex');
  assert.equal(verifyArchiveSha256(bytes, digest), digest);
  assert.throws(() => verifyArchiveSha256(Buffer.from('tampered'), digest, 'test.tar.gz'), /SHA-256 mismatch/);
});

test('downloadWithRetry retries transient 5xx/429 failures and fails immediately on 404', async () => {
  let attempts = 0;
  const delays = [];
  const bytes = await downloadWithRetry('https://example.invalid/nextest.tar.gz', {
    fetchImpl: async () => {
      attempts += 1;
      if (attempts === 1) return { ok: false, status: 503 };
      if (attempts === 2) return { ok: false, status: 429 };
      return { ok: true, status: 200, arrayBuffer: async () => Uint8Array.from([1, 2, 3]).buffer };
    },
    baseDelayMs: 10,
    sleep: async (ms) => { delays.push(ms); },
  });
  assert.deepEqual(bytes, Buffer.from([1, 2, 3]));
  assert.deepEqual(delays, [10, 30]);

  let permanentAttempts = 0;
  await assert.rejects(
    () => downloadWithRetry('https://example.invalid/missing.tar.gz', {
      fetchImpl: async () => {
        permanentAttempts += 1;
        return { ok: false, status: 404 };
      },
      sleep: async () => { throw new Error('must not retry permanent 4xx'); },
    }),
    /404/,
  );
  assert.equal(permanentAttempts, 1);
});

test('assertNextestVersion accepts the exact pinned version and rejects drift', () => {
  const line = `cargo-nextest ${NEXTEST_VERSION} (26ebeda79 2026-11-13)`;
  assert.equal(assertNextestVersion(`${line}\nrelease: ${NEXTEST_VERSION}\n`), line);
  assert.throws(() => assertNextestVersion('cargo-nextest 0.9.1 (deadbeef 2020-01-01)'), /version mismatch/);
});

test('parseArgs handles --dest, CARGO_HOME default, and rejects unknown flags', () => {
  assert.equal(parseArgs(['--dest', 'tmp/bin'], {}).destDir, resolve('tmp/bin'));
  assert.equal(parseArgs(['--dest=tmp/bin2'], {}).destDir, resolve('tmp/bin2'));
  assert.equal(parseArgs([], { CARGO_HOME: '/custom/cargo' }).destDir, resolve('/custom/cargo/bin'));
  assert.throws(() => parseArgs(['--dest'], {}), /requires a directory path/);
  assert.throws(() => parseArgs(['--unknown'], {}), /Unknown argument/);
});

test('installNextest extracts a verified archive, checks version, appends GITHUB_PATH, and fails closed on tampering or symlinks', async (t) => {
  const work = mkdtempSync(join(tmpdir(), 'install-nextest-test-'));
  t.after(() => rmSync(work, { recursive: true, force: true }));

  const key = `${process.platform}-${process.arch}`;
  const binaryName = process.platform === 'win32' ? 'cargo-nextest.exe' : 'cargo-nextest';
  const destDir = join(work, 'dest');
  const githubPath = join(work, 'github-path');
  writeFileSync(githubPath, '');

  const buildArchive = (setup) => {
    const dir = mkdtempSync(join(work, 'tar-src-'));
    setup(dir);
    const out = join(work, `archive-${Math.random().toString(16).slice(2)}.tar.gz`);
    execFileSync('tar', ['-czf', out, binaryName], { cwd: dir });
    return readFileSync(out);
  };

  const validArchive = buildArchive((dir) => {
    writeFileSync(join(dir, binaryName), 'synthetic-binary');
  });
  const validSha = createHash('sha256').update(validArchive).digest('hex');

  // Default pinned digests reject synthetic bytes before extraction.
  await assert.rejects(
    () => installNextest({
      destDir,
      githubPath,
      tempRoot: work,
      fetchImpl: async () => ({ ok: true, status: 200, arrayBuffer: async () => validArchive }),
    }),
    /SHA-256 mismatch/,
  );
  assert.equal(readFileSync(githubPath, 'utf8'), '');

  // Matching pinned archive extracts, verifies --version, installs into destDir, and appends GITHUB_PATH.
  const execCalls = [];
  const result = await installNextest({
    destDir,
    githubPath,
    tempRoot: work,
    assets: { [key]: { file: 'synthetic.tar.gz', sha256: validSha } },
    fetchImpl: async () => ({ ok: true, status: 200, arrayBuffer: async () => validArchive }),
    execFileSyncImpl: (cmd, args, opts) => {
      execCalls.push({ cmd, args });
      if (cmd === 'tar') return execFileSync(cmd, args, opts);
      return `cargo-nextest ${NEXTEST_VERSION} (synthetic 2026-11-13)\n`;
    },
  });
  assert.equal(result.installedPath, join(resolve(destDir), binaryName));
  assert.equal(readFileSync(result.installedPath, 'utf8'), 'synthetic-binary');
  assert.equal(readFileSync(githubPath, 'utf8'), `${resolve(destDir)}\n`);
  assert.equal(execCalls.at(-1)?.cmd, result.installedPath);
  assert.deepEqual(execCalls.at(-1)?.args, ['--version']);

  // Symlink payload in archive is rejected fail-closed before copy/exec.
  if (process.platform !== 'win32') {
    const outside = join(work, 'outside');
    writeFileSync(outside, 'do-not-copy');
    const symlinkArchive = buildArchive((dir) => {
      symlinkSync(outside, join(dir, binaryName));
    });
    const symlinkSha = createHash('sha256').update(symlinkArchive).digest('hex');
    await assert.rejects(
      () => installNextest({
        destDir: join(work, 'dest-symlink'),
        tempRoot: work,
        assets: { [key]: { file: 'symlink.tar.gz', sha256: symlinkSha } },
        fetchImpl: async () => ({ ok: true, status: 200, arrayBuffer: async () => symlinkArchive }),
      }),
      /Expected regular file/,
    );
  }
});
