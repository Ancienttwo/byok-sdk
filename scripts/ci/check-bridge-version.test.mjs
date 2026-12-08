// Tests for the desktop bridge version rule (#2928).

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { CONTRACT_PATH, checkBridgeVersion, lastReleaseTag, run } from './check-bridge-version.mjs';

const contract = (bridgeVersion, methods = ['status']) => ({ schemaVersion: 3, bridgeVersion, rendererMethods: methods });

test('a changed contract is the last release plus one; an unchanged one may also stay', () => {
  const released = contract(28);
  assert.deepEqual(checkBridgeVersion(released, contract(28)), []);
  assert.deepEqual(checkBridgeVersion(released, contract(29)), []);
  assert.match(checkBridgeVersion(released, contract(30)).join(), /last release shipped 28, so this tree uses 28 or 29/);
  const changed = ['status', 'tools.add'];
  assert.deepEqual(checkBridgeVersion(released, contract(29, changed)), []);
  assert.match(checkBridgeVersion(released, contract(28, changed)).join(), /uses 29\./);
  assert.match(checkBridgeVersion(released, contract(30, changed)).join(), /uses 29\./);
});

test('reads the contract of the newest release tag HEAD contains', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'byok-bridge-version-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { cwd: root, stdio: 'pipe' });
  const write = (value) => {
    mkdirSync(path.dirname(path.join(root, CONTRACT_PATH)), { recursive: true });
    writeFileSync(path.join(root, CONTRACT_PATH), `${JSON.stringify(value, null, 2)}\n`);
  };
  git('init', '-q');
  assert.match(run(root).join(), /no vX\.Y\.Z release tag/);
  for (const [tag, version] of [['v0.9.0', 27], ['v0.10.0', 28]]) {
    write(contract(version));
    git('add', '.');
    git('commit', '-q', '-m', tag);
    git('tag', tag);
  }
  git('tag', 'v0.11.0-rc.1');
  assert.equal(lastReleaseTag(root), 'v0.10.0');
  assert.deepEqual(run(root), []);
  write(contract(28, ['status', 'tools.add']));
  assert.match(run(root).join(), /shipped 28, so this tree uses 29/);
  write(contract(29, ['status', 'tools.add']));
  assert.deepEqual(run(root), []);
});
