// The packaged Host's own checks, after nsh.mjs package: the packaged SEA Host answers the bridge
// (host-smoke.mjs) and passes the widget check (widget-check.mjs), and a smoke Host SEA
// (smoke-host.ts) run from inside resources/host/ completes a Pi dispatch with memory_recall and
// gets pi_background_unavailable for a background subagent (#1499 R2).
//
// Both keep a device credential in the OS credential store, so this runs as its own CI step only
// (CI=true); on Linux it needs the D0 Secret Service session. nsh-package-smoke.mjs checks the
// deliverables without a credential and also serves a physical baseline.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildHostExecutable, hostFile } from './bundle-host.mjs';
import { hostEnvironment } from './host-env.mjs';
import { packageLayout } from './nsh-package.mjs';

const [output] = process.argv.slice(2);
assert.ok(output, 'Usage: node nsh-package-host-smoke.mjs <package output>');
if (process.env.CI !== 'true') {
  throw new Error('nsh-package-host-smoke.mjs writes a device credential into the OS credential store: run it on CI only (CI=true)');
}
const platform = process.platform;
const config = JSON.parse(readFileSync(new URL('../../nsh-app/nsh.json', import.meta.url), 'utf8'));
const host = path.join(packageLayout(platform, config, path.resolve(output)).resources, 'host');
const run = (tool, args, options) => execFileSync(tool, args, { stdio: 'inherit', ...options });
const MARKER = 'BYOK_DESKTOP_SMOKE ';

// The packaged SEA Host through the bridge, with the widget check.
run(process.execPath, [fileURLToPath(new URL('./host-smoke.mjs', import.meta.url)), '--widget-check', path.join(host, hostFile('sea'))]);

// Pi, memory and R2 from inside resources/host/.
const smoke = path.join(host, platform === 'win32' ? 'smoke-host.exe' : 'smoke-host');
try {
  await buildHostExecutable({ entry: fileURLToPath(new URL('./smoke-host.ts', import.meta.url)), format: 'sea', executable: smoke });
  const smokeRun = spawnSync(smoke, [], { cwd: host, env: hostEnvironment(), encoding: 'utf8', timeout: 300_000, windowsHide: true });
  process.stderr.write(smokeRun.stderr ?? '');
  if (smokeRun.error) {
    process.stdout.write(smokeRun.stdout ?? '');
    const what = smokeRun.error.code === 'ETIMEDOUT' ? 'did not finish within 300 s' : `could not be run (${smokeRun.error.message})`;
    throw new Error(`the smoke Host ${smoke} ${what}`, { cause: smokeRun.error });
  }
  const line = smokeRun.stdout.split('\n').find(row => row.startsWith(MARKER));
  assert.ok(line, `no ${MARKER.trim()} report (exit ${smokeRun.status ?? smokeRun.signal}):\n${smokeRun.stdout}`);
  const report = JSON.parse(line.slice(MARKER.length));
  console.log(`[nsh-package-host-smoke] smoke Host ${JSON.stringify({ ok: report.ok, keys: report.keys, piAuth: report.piAuth, memory: report.memory,
    refused: report.refused, agentMemoryMcp: report.agentMemoryMcp, helperHost: report.helperHost, execPath: report.execPath })}`);
  assert.equal(report.ok, true, line);
  assert.equal(smokeRun.status, 0, line);
  assert.equal(report.helperHost, 'executable');
  assert.equal(report.agentMemoryMcp, 'admitted');
} finally {
  rmSync(smoke, { force: true });
}

console.log(`NSH Mixed packaged Host smoke passed on ${platform}-${process.arch}`);
