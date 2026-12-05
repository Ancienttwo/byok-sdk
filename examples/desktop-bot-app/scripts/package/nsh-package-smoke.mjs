// Verify deliverables from nsh.mjs package. On Linux, pass the staged AppImage runtime as well.
//
// Besides the installers, the packaged SEA Host answers the bridge (host-smoke.mjs)
// and passes the widget check (widget-check.mjs), and a smoke Host SEA
// (smoke-host.ts) run from inside resources/host/ completes a Pi dispatch with
// memory_recall and gets pi_background_unavailable for a background subagent
// (#1499 R2). Both keep a device credential in the OS store, so they run on CI
// only (CI=true); on Linux they need the D0 Secret Service session.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { accessSync, appendFileSync, constants, existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { sdkNativeAssetTargets } from '@byok-sdk/client';
import { buildHostExecutable, hostFile } from './bundle-host.mjs';
import { hostEnvironment } from './host-env.mjs';
import { verifyLinuxMetadata } from './nsh-linux.mjs';
import { packageLayout, updateArchiveName, verifyShellMetadata } from './nsh-package.mjs';
import { verifyKoffi } from './nsh-sign.mjs';

const [output, runtime] = process.argv.slice(2);
assert.ok(output, 'Usage: node nsh-package-smoke.mjs <package output> [Linux AppImage runtime]');
const out = path.resolve(output);
const platform = process.platform;
const config = JSON.parse(readFileSync(new URL('../../nsh-app/nsh.json', import.meta.url), 'utf8'));
const { name, id } = config;
const { app, resources, runner, stem } = packageLayout(platform, config, out);
const host = path.join(resources, 'host');
const installers = [];
const run = (tool, args, options) => execFileSync(tool, args, { stdio: 'inherit', ...options });
const MARKER = 'BYOK_DESKTOP_SMOKE ';

if (process.env.CI !== 'true') throw new Error('nsh-package-smoke.mjs writes a device credential into the OS credential store: run it on CI only (CI=true)');

accessSync(runner, constants.X_OK);
accessSync(path.join(host, hostFile('sea')), constants.X_OK);

function attachedDmgEntities() {
  const plist = run('hdiutil', ['info', '-plist'], { stdio: ['ignore', 'pipe', 'inherit'] });
  const json = run('plutil', ['-convert', 'json', '-o', '-', '--', '-'], {
    input: plist, encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'],
  });
  return JSON.parse(json).images.flatMap(image => image['system-entities']);
}

async function detachDmg(device) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      run('hdiutil', ['detach', device], { encoding: 'utf8', stdio: ['ignore', 'inherit', 'pipe'] });
      return;
    } catch (error) {
      if (!/\bResource busy\b/i.test(error.stderr ?? '')) throw error;
      console.warn(error.stderr.trim());
      await delay(250);
    }
  }
  run('hdiutil', ['detach', '-force', device]);
}

function verifyLinuxInstall(root) {
  const usr = path.join(root, 'usr');
  const desktop = path.join(usr, 'share', 'applications', `${id}.desktop`);
  const icon = path.join(usr, 'share', 'icons', 'hicolor', '256x256', 'apps', `${id}.png`);
  accessSync(path.join(usr, 'bin', stem), constants.X_OK);
  accessSync(path.join(usr, 'lib', id, 'resources', 'host', hostFile('sea')), constants.X_OK);
  verifyLinuxMetadata({ desktop, icon, id, executable: stem });
  run('desktop-file-validate', [desktop]);
}

if (platform === 'darwin') {
  const dmg = path.join(out, `${name}.dmg`);
  run('codesign', ['--verify', '--deep', '--strict', app]);
  run('codesign', ['--sign', '-', dmg]);
  run('codesign', ['--verify', '--strict', dmg]);
  run('hdiutil', ['verify', dmg]);

  const mount = realpathSync(mkdtempSync(path.join(tmpdir(), 'byok-nsh-dmg-')));
  const mountedDevice = () => attachedDmgEntities().find(entity => entity['mount-point'] === mount)?.['dev-entry'];
  let device;
  try {
    run('hdiutil', ['attach', '-readonly', '-nobrowse', '-mountpoint', mount, dmg]);
    device = mountedDevice();
    assert.ok(device, `Could not identify the DMG device mounted at ${mount}`);
    run('codesign', ['--verify', '--deep', '--strict', path.join(mount, `${name}.app`)]);
  } finally {
    device ??= mountedDevice();
    if (device) {
      await detachDmg(device);
      assert.ok(!attachedDmgEntities().some(entity => entity['dev-entry'] === device || entity['mount-point'] === mount),
        `DMG device ${device} was not detached from ${mount}`);
    }
    rmdirSync(mount);
  }
  installers.push(dmg);
} else if (platform === 'win32') {
  const installer = path.join(out, `${name}-setup.exe`);
  run('signtool.exe', ['verify', '/pa', installer]);
  verifyKoffi(host);

  const install = mkdtempSync(path.join(tmpdir(), 'byok-nsh-installer-'));
  const uninstaller = path.join(install, 'unins000.exe');
  const silent = ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART'];
  try {
    run(installer, [...silent, '/NOCLOSEAPPLICATIONS', '/NOICONS', `/DIR=${install}`]);
    accessSync(uninstaller, constants.X_OK);
    verifyKoffi(path.join(install, 'resources', 'host'));
  } finally {
    try {
      if (existsSync(uninstaller)) {
        // Inno's uninstaller copies itself to a temp directory. Wait for its process tree.
        run('pwsh', ['-NoProfile', '-NonInteractive', '-Command',
          '$p = Start-Process -FilePath $env:BYOK_NSH_SMOKE_UNINSTALLER -ArgumentList /VERYSILENT,/SUPPRESSMSGBOXES,/NORESTART -Wait -PassThru; exit $p.ExitCode'],
        { env: { ...process.env, BYOK_NSH_SMOKE_UNINSTALLER: uninstaller } });
      }
    } finally {
      rmSync(install, { recursive: true, force: true });
    }
  }
  console.log(`Installer koffi.node SHA-256 matches the SDK pin (${sdkNativeAssetTargets['win32-x64'].sha256})`);
  installers.push(installer);
} else if (platform === 'linux') {
  assert.ok(runtime, 'Linux package smoke requires the AppImage runtime passed to nsh.mjs package');
  const debs = readdirSync(out).filter(file => file.endsWith('.deb'));
  assert.equal(debs.length, 1, `Expected one .deb in ${out}`);
  const deb = path.join(out, debs[0]);
  const appImage = path.join(out, `${name}-x86_64.AppImage`);
  const work = mkdtempSync(path.join(tmpdir(), 'byok-nsh-package-smoke-'));
  try {
    const debRoot = path.join(work, 'deb');
    run('dpkg-deb', ['--extract', deb, debRoot]);
    verifyLinuxInstall(debRoot);

    // The packager verifies the embedded runtime prefix. Read the payload at its end
    // without loading the minimum supported distro's FUSE ABI on a newer runner.
    const appDir = path.join(work, 'appimage');
    run('unsquashfs', ['-no-progress', '-dest', appDir, '-offset', String(statSync(runtime).size), appImage]);
    accessSync(path.join(appDir, 'AppRun'), constants.X_OK);
    accessSync(path.join(appDir, '.DirIcon'), constants.R_OK);
    verifyLinuxInstall(appDir);
    const desktop = path.join(appDir, `${id}.desktop`);
    verifyLinuxMetadata({ desktop, icon: path.join(appDir, `${id}.png`), id, executable: stem });
    run('desktop-file-validate', [desktop]);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  installers.push(deb, appImage);
} else {
  throw new Error(`Unsupported NSH smoke platform: ${platform}`);
}

if (platform !== 'win32') {
  const archive = path.join(out, updateArchiveName(config));
  const root = path.basename(app);
  const entries = run('tar', ['-tzf', archive], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trimEnd().split('\n');
  assert.ok(entries.every(entry => entry === root || entry.startsWith(`${root}/`)),
    `Expected ${root} as the single top-level directory in ${archive}`);

  const work = mkdtempSync(path.join(tmpdir(), 'byok-nsh-archive-smoke-'));
  try {
    const extracted = packageLayout(platform, config, work);
    const relativeProgram = path.relative(work, extracted.runner);
    const relativeHost = path.relative(work, path.join(extracted.resources, 'host', hostFile('sea')));
    for (const executable of [relativeProgram, relativeHost]) {
      assert.equal(entries.filter(entry => entry === executable).length, 1,
        `Expected one ${executable} in ${archive}`);
    }
    run('tar', ['-xzpf', archive, '-C', work]);
    assert.ok(lstatSync(extracted.app).isDirectory(), `Expected an app directory at ${extracted.app}`);
    for (const executable of [relativeProgram, relativeHost]) {
      const file = path.join(work, executable);
      assert.ok(lstatSync(file).isFile(), `Expected a regular executable at ${file}`);
      accessSync(file, constants.X_OK);
    }
    verifyShellMetadata(extracted.nsh, config);
    if (platform === 'darwin') run('codesign', ['--verify', '--deep', '--strict', extracted.app]);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  installers.push(archive);
}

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
  console.log(`[nsh-package-smoke] smoke Host ${JSON.stringify({ ok: report.ok, keys: report.keys, piAuth: report.piAuth, memory: report.memory,
    refused: report.refused, agentMemoryMcp: report.agentMemoryMcp, helperHost: report.helperHost, execPath: report.execPath })}`);
  assert.equal(report.ok, true, line);
  assert.equal(smokeRun.status, 0, line);
  assert.equal(report.helperHost, 'executable');
  assert.equal(report.agentMemoryMcp, 'admitted');
} finally {
  rmSync(smoke, { force: true });
}

console.log(`NSH Mixed package smoke passed on ${platform}-${process.arch}`);

function directoryBytes(directory) {
  let bytes = 0;
  for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) bytes += statSync(path.join(entry.parentPath, entry.name)).size;
  }
  return bytes;
}

// Size reporting is informational and must leave the smoke verdict intact.
try {
  const sizes = [
    ['Unpacked app', directoryBytes(app)],
    ['Host directory', directoryBytes(host)],
    ...installers.map(file => [path.basename(file), statSync(file).size]),
  ];
  for (const [label, bytes] of sizes) {
    console.log(`NSH Mixed package size: ${label} = ${bytes} bytes`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    const rows = sizes.map(([label, bytes]) => `| ${label} | ${bytes} |`);
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, [
      '', `### NSH Mixed package sizes (${platform}-${process.arch})`, '',
      '| Deliverable | Bytes |', '| --- | ---: |', ...rows, '', '',
    ].join('\n'));
  }
} catch (error) {
  console.warn(`Could not report NSH Mixed package sizes: ${error.message}`);
}
