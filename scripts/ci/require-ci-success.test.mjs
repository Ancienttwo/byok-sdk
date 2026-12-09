import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { requireCiSuccess } from './require-ci-success.mjs';
import { helperArtifactConsumers, helperArtifactJobs } from './select-impact.mjs';

const families = ['build-test', 'macos-client', 'agent-memory-export-linux', 'agent-memory-helper-non-darwin', 'agent-memory-helper',
  'execution-recovery-native', 'adapter-lifecycle-smoke', 'dataplane',
  'windows-client', 'packageability-smoke', 'packaging-consistency', 'npm-release-pack',
  'release-pack-migrate', 'service-upgrade-smoke', 'linux-systemd-smoke', 'windows-service-smoke', 'ipc-smoke', 'credential-isolation-audit', 'agy-real-windows', 'opencode-real-windows', 'runtime-contract', 'desktop'];
const successful = () => Object.fromEntries(families.map(id => [id, { result: 'success' }]));

test('aggregate accepts exactly the complete successful matrix', () => {
  assert.doesNotThrow(() => requireCiSuccess(successful(), families));
});
for (const result of ['failure', 'cancelled', 'skipped', undefined, 'unknown']) {
  test(`aggregate rejects ${String(result)} in any job family`, () => {
    for (const id of families) {
      const needs = successful(); needs[id] = { result };
      assert.throws(() => requireCiSuccess(needs, families), /did not succeed/);
    }
  });
}
test('aggregate rejects missing, unexpected and malformed inventories', () => {
  const missing = successful(); delete missing['build-test'];
  assert.throws(() => requireCiSuccess(missing, families), /inventory mismatch/);
  assert.throws(() => requireCiSuccess({ ...successful(), surprise: { result: 'success' } }, families), /inventory mismatch/);
  for (const expected of [[], null, ['x', 'x'], [0]]) assert.throws(() => requireCiSuccess({}, expected), /inventory/);
  for (const needs of [null, [], 'success']) assert.throws(() => requireCiSuccess(needs, families), /needs/);
});
test('CLI fails closed when result JSON is absent or malformed', () => {
  const script = fileURLToPath(new URL('./require-ci-success.mjs', import.meta.url));
  for (const value of ['', '{', '{}']) {
    const run = spawnSync(process.execPath, [script], { env: { ...process.env, CI_NEEDS: value, CI_REQUIRED_JOBS: JSON.stringify(families) }, encoding: 'utf8' });
    assert.equal(run.status, 1, run.stdout);
  }
});
test('release bookkeeping runs independently of affected workspace checks', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const job = id => workflow.split(`\n  ${id}:\n`)[1].split(/\n  [a-z][a-z0-9-]+:/)[0];
  const bookkeeping = job('release-bookkeeping'), targeted = job('targeted');
  for (const block of [bookkeeping, targeted]) {
    assert.match(block, /^    needs: select$/m);
    assert.match(block, /^    if: needs\.select\.outputs\.mode == 'targeted'$/m);
  }
  for (const check of ['check-upgrade-manifest', 'check-version-authority', 'check-retired-identities']) {
    assert.ok(bookkeeping.includes(`/${check}.mjs`));
    assert.ok(!targeted.includes(check));
  }
  assert.doesNotMatch(bookkeeping, /continue-on-error/);
  assert.match(targeted, /run-targeted\.mjs[\s\S]*outcome == 'success'[^\n]*\n        run: bun run check:api-surface[\s\S]*outcome == 'success'[^\n]*\n        run: bun run check:release-graph/);
});

test('main pushes cannot cancel the scheduled full matrix', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
  assert.match(workflow, /^  group: ci-\$\{\{ github\.workflow \}\}-\$\{\{ github\.event_name \}\}-/m);
});
test('workflow separates targeted, nightly and approved release validation', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
  assert.match(workflow, /push:\n    branches: \[main\]/);
  assert.match(workflow, /pull_request:/);
  assert.match(workflow, /schedule:\n    - cron: '[^']+'/);
  assert.ok(workflow.includes("if: needs.select.outputs.mode == 'targeted'"));
  assert.match(workflow, /workflow_dispatch:[\s\S]*release_sha:/);
  assert.doesNotMatch(workflow, /pull_request_target:/);
  const jobs = workflow.split('\njobs:\n')[1];
  const ids = [...jobs.matchAll(/^  ([a-z][a-z0-9-]+):$/gm)].map(match => match[1]);
  const firstHelper = families.indexOf('agent-memory-helper-non-darwin');
  const inventory = ['select', 'release-bookkeeping', 'targeted',
    ...families.slice(0, firstHelper), ...helperArtifactJobs, ...families.slice(firstHelper)];
  assert.deepEqual(ids, [...inventory, 'ci-required']);
  const build = jobs.split('\n  agent-memory-helper-artifacts:\n')[1].split('\n  agent-memory-helper-pin:\n')[0];
  const consumers = [...build.matchAll(/contains\(fromJSON\(needs\.select\.outputs\.families\), '([^']+)'\)/g)].map(match => match[1]);
  assert.deepEqual(consumers.sort(), [...helperArtifactConsumers].sort());
  assert.match(jobs.split('\n  agent-memory-helper-pin:\n')[1], /^    needs: agent-memory-helper-artifacts$/m);
  for (const family of families) {
    const block = jobs.slice(jobs.indexOf(`  ${family}:`)).split(/\n  [a-z][a-z0-9-]+:/)[0];
    const dependency = helperArtifactConsumers.includes(family) ? '[select, agent-memory-helper-pin]' : 'select';
    assert.ok(block.split('\n').includes(`    needs: ${dependency}`), family);
    assert.ok(block.includes(`contains(fromJSON(needs.select.outputs.families), '${family}')`));
  }
  const aggregate = jobs.slice(jobs.indexOf('  ci-required:'));
  assert.match(aggregate, /^    name: CI required$/m);
  assert.match(aggregate, /^    if: \$\{\{ always\(\) \}\}$/m);
  assert.deepEqual(JSON.parse(aggregate.match(/^    needs: (\[[^\]]*\])$/m)[1]), inventory);
  const macos = jobs.slice(jobs.indexOf('  macos-client:')).split(/\n  [a-z][a-z0-9-]+:/)[0];
  assert.match(macos, /runs-on: macos-latest/);
  assert.match(macos, /run: bun run --filter @byok-sdk\/client test\n/);
  assert.match(macos, /BYOK_REQUIRE_BUN: '1'/);
  assert.match(macos, /BYOK_REQUIRE_SQLITE: '1'/);
  assert.match(macos, /BYOK_TEST_BUN_BIN=/);
  const artifact = workflow.slice(workflow.indexOf('      - name: Retain the accepted release tarballs'));
  assert.match(artifact, /if: matrix.os == 'ubuntu-latest' && needs.select.outputs.release == 'true'/);
  assert.match(aggregate, /^          CI_NEEDS: \$\{\{ toJSON\(needs\) \}\}$/m);
  assert.match(aggregate, /^        run: node scripts\/ci\/require-ci-plan.mjs$/m);
  assert.match(workflow, /if: matrix.os == 'ubuntu-latest' && needs.select.outputs.release == 'true'\n        uses: actions\/upload-artifact/);
  const verifier = readFileSync(new URL('./release-artifact.mjs', import.meta.url), 'utf8');
  assert.match(verifier, /run.event !== 'workflow_dispatch'/);
  assert.match(verifier, /run.head_sha !== request.sourceSha/);
});
