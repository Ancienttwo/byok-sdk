import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { sdkNativeAssetTargets, sdkPackagingAssetLayout } from '@byok-sdk/client';
import { auditAppImageRuntime, auditLinuxLinks, buildAppImage, buildDeb, stageLinuxInstall, verifyLinuxMetadata } from './nsh-linux.mjs';
import { packageLayout } from './nsh-package.mjs';
import { finishMac, finishWindows, injectHost, verifyKoffi } from './nsh-sign.mjs';

const { it, afterEach } = await (process.env.VITEST ? import('vitest') : import('node:test'));
const temp = [];
const appConfig = { name: 'BYOK Bots', id: 'io.byok-sdk.byok-desktop-bots', version: '0.1.0' };
const { native } = sdkPackagingAssetLayout;
const sdkPin = sdkNativeAssetTargets['win32-x64'];

function scratch() {
  const dir = mkdtempSync(path.join(tmpdir(), 'byok-nsh-package-'));
  temp.push(dir);
  return dir;
}

afterEach(() => { for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true }); });

it('uses the NSH layout and signs Mac code inside out before notarizing and retrying staple', async () => {
  const root = scratch();
  const { app, resources } = packageLayout('darwin', appConfig, root);
  const host = path.join(resources, 'host');
  const dmg = path.join(root, 'BYOK Bots.dmg');
  const calls = [], waits = [];
  const signing = { identity: 'Developer ID Application: Test (ABCDE12345)', notaryProfile: 'test-profile' };
  let stapleTries = 0;
  const run = (tool, args) => {
    calls.push([tool, ...args]);
    if (args[0] === 'notarytool') return JSON.stringify({ status: 'Accepted', id: 'fixture' });
    if (args[0] === 'stapler' && args[1] === 'staple' && ++stapleTries === 1) throw new Error('ticket is propagating');
  };
  await finishMac({ app, host, dmg, dmgRoot: path.join(root, 'dmg'), signing, run, sleep: ms => waits.push(ms) });
  const signingCommands = calls.filter(call => call[0] === 'codesign' && call.includes('--sign'));
  assert.deepEqual(signingCommands.map(call => call.at(-1)), [path.join(host, 'host'),
    ...sdkNativeAssetTargets.darwin.files.filter(file => !file.endsWith('.json')).map(file => path.join(host, native, file)), app, dmg]);
  assert.ok(signingCommands.every(call => !call.includes('--deep')));
  const plist = signingCommands[0][signingCommands[0].indexOf('--entitlements') + 1];
  assert.match(readFileSync(plist, 'utf8'), /com\.apple\.security\.cs\.allow-jit/);
  assert.deepEqual(calls[4], ['codesign', '--verify', '--deep', '--strict', app]);
  assert.deepEqual(waits, [15_000]);
  assert.deepEqual(calls.slice(8).map(call => call.slice(0, 3)), [
    ['codesign', '--sign', signing.identity], ['xcrun', 'notarytool', 'submit'],
    ['xcrun', 'stapler', 'staple'], ['xcrun', 'stapler', 'staple'], ['xcrun', 'stapler', 'validate'],
    ['codesign', '--verify', '--strict'], ['spctl', '-a', '-vv'], ['spctl', '-a', '-vv'],
  ]);
});

function koffiFixture(root) {
  const stage = path.join(root, 'host');
  const file = path.join(native, 'win32-x64', 'koffi.node');
  const data = 'pinned native module';
  const pin = { ...sdkPin, sha256: createHash('sha256').update(data).digest('hex') };
  mkdirSync(path.join(stage, path.dirname(file)), { recursive: true });
  writeFileSync(path.join(stage, file), data);
  writeFileSync(path.join(stage, native, 'manifest.json'), JSON.stringify({ version: 1, target: 'win32-x64',
    sha256: pin.sha256, archiveIntegrity: pin.integrity, package: pin.package, packageVersion: pin.version }));
  return { stage, file, data, verify: host => verifyKoffi(host, pin) };
}

it('rejects a changed Koffi before injection and before compiling the signed installer', () => {
  const root = scratch();
  const { stage, file, data, verify } = koffiFixture(root);
  const { resources, runner } = packageLayout('win32', appConfig, root);
  writeFileSync(path.join(stage, file), 'mutated');
  assert.throws(() => injectHost({ stage, resources, notices: '', verify }), /koffi\.node SHA-256 mismatch/);
  assert.equal(existsSync(resources), false);

  writeFileSync(path.join(stage, file), data);
  const host = injectHost({ stage, resources, notices: 'notices', verify });
  assert.equal(readFileSync(path.join(host, file), 'utf8'), data);
  const installer = path.join(root, 'BYOK Bots-setup.exe');
  const recipe = path.join(root, 'BYOK Bots.iss');
  const signing = { thumbprint: 'fixture', timestamp: 'https://timestamp.example.test' };
  const calls = [];
  const run = (tool, args) => calls.push([tool, ...args]);
  finishWindows({ runner, host, installer, recipe, signing, verify, run });
  assert.deepEqual(calls.map(call => call.slice(0, 2)), [
    ['signtool.exe', 'sign'], ['signtool.exe', 'verify'], ['signtool.exe', 'sign'], ['signtool.exe', 'verify'],
    ['signtool.exe', 'sign'], ['signtool.exe', 'verify'], ['ISCC.exe', '/Q'], ['signtool.exe', 'sign'], ['signtool.exe', 'verify'],
  ]);
  assert.ok(calls.filter(call => call[1] === 'verify').every(call => call[2] === '/pa'));
  assert.ok(calls.every(call => !call.some(arg => arg.endsWith('.node'))));
  assert.throws(() => finishWindows({ runner, host, installer, recipe, signing, verify, run(tool, args) {
    assert.equal(tool, 'signtool.exe', 'Koffi drift should stop before invoking ISCC');
    if (args[0] === 'sign') writeFileSync(path.join(host, file), 'mutated while signing');
  } }), /koffi\.node SHA-256 mismatch/);
});

const neededEntries = sonames => sonames.map(name => ` 0x01 (NEEDED) Shared library: [${name}]`).join('\n');

it('checks Linux desktop/icon metadata and projects reviewed system dependencies into the deb', () => {
  const root = scratch();
  const { id } = appConfig;
  const desktop = path.join(root, `${id}.desktop`);
  const icon = path.join(root, `${id}.png`);
  const executable = 'BYOKBots';
  const entry = `[Desktop Entry]\nType=Application\nExec=${executable}\nIcon=${id}\n`;
  writeFileSync(desktop, entry);
  const png = Buffer.alloc(33);
  png.write('89504e470d0a1a0a0000000d494844520000010000000100', 'hex');
  writeFileSync(icon, png);
  verifyLinuxMetadata({ desktop, icon, id, executable });
  writeFileSync(desktop, entry.replace(`Icon=${id}`, 'Icon=other'));
  assert.throws(() => verifyLinuxMetadata({ desktop, icon, id, executable }), /missing Icon=/);
  writeFileSync(desktop, entry);
  writeFileSync(icon, 'not a PNG');
  assert.throws(() => verifyLinuxMetadata({ desktop, icon, id, executable }), /256 x 256 PNG/);

  const runAudit = names => () => neededEntries(names);
  const sonames = ['libgtk-4.so.1', 'libc.so.6', 'libglib-2.0.so.0'];
  const systemLibraries = auditLinuxLinks(['runner', 'host'], runAudit(sonames));
  assert.throws(() => auditLinuxLinks(['runner'], runAudit([...sonames, 'libunreviewed.so.1'])), /unreviewed ELF dependencies: libunreviewed/);
  const output = path.join(root, 'out.deb');
  const depField = 'libgtk-4-1 (>= 4.14), libc6 (>= 2.39), libglib2.0-0t64, libsecret-tools';
  buildDeb({ stage: root, output, app: appConfig, packageName: 'byok-desktop-bots', systemLibraries, run(tool, args) {
    assert.equal(tool, 'dpkg-deb');
    if (args[0] === '--build') {
      const control = readFileSync(path.join(root, 'DEBIAN', 'control'), 'utf8');
      assert.ok(control.includes(`\nDepends: ${depField}\n`));
      assert.match(control, /^Recommends: gnome-shell-extension-appindicator$/m);
      return '';
    }
    return args.at(-1) === 'Depends' ? depField : 'gnome-shell-extension-appindicator';
  } });
});

it('refuses missing, statically linked, relocated, and unreviewed AppImage runtimes', () => {
  const run = () => { throw new Error('missing runtime must stop before running tools'); };
  assert.throws(() => buildAppImage({ run }), /requires an explicit --runtime-file/);
  const audit = (sonames, extra = '') => auditAppImageRuntime('/fixture/runtime-x86_64', () => `${neededEntries(sonames)}\n${extra}`);
  const linked = ['libc.so.6', 'libfuse3.so.3'];
  assert.deepEqual(audit(linked), linked);
  assert.deepEqual(audit(['libc.so.6', 'libfuse.so.2']), ['libc.so.6', 'libfuse.so.2']);
  assert.throws(() => audit([]), /expected a dynamically linked ELF/);
  assert.throws(() => audit(['libc.so.6']), /must dynamically link system libfuse/);
  assert.throws(() => audit(linked, ' (RUNPATH) Library runpath: [/opt/foreign]'), /redirects system library lookups/);
  assert.throws(() => audit([...linked, 'libforeign.so.1']), /unreviewed system libraries: libforeign/);
});

const posixTest = process.platform === 'win32' ? it.skip : it;
posixTest('retains the Linux Host and desktop integration when assembling an AppImage from an explicit runtime', () => {
  const root = scratch();
  const { app, resources, runner, stem } = packageLayout('linux', appConfig, root);
  const { id } = appConfig;
  const host = path.join(resources, 'host');
  mkdirSync(host, { recursive: true });
  writeFileSync(path.join(host, 'host'), 'SEA bytes');
  writeFileSync(runner, 'NSH runner');
  const desktop = `[Desktop Entry]\nType=Application\nExec=${stem}\nIcon=${id}\n`;
  writeFileSync(path.join(app, `${id}.desktop`), desktop);
  writeFileSync(path.join(app, `${id}.metainfo.xml`), '<component/>');
  const png = Buffer.alloc(33);
  png.write('89504e470d0a1a0a0000000d494844520000010000000100', 'hex');
  writeFileSync(path.join(app, `${id}.png`), png);
  const stage = path.join(root, 'deb-root');
  const appDir = path.join(root, 'BYOK.AppDir');
  const output = path.join(root, 'BYOK.AppImage');
  const runtime = path.join(root, 'runtime-x86_64');
  const systemLibraries = [{ name: 'libgtk-4-1 (>= 4.14)' }];
  const run = (tool, args) => {
    if (tool === 'desktop-file-validate') return;
    if (tool === 'readelf') {
      assert.deepEqual(args, ['--wide', '--dynamic', runtime]);
      return neededEntries(['libc.so.6', 'libfuse3.so.3']);
    }
    assert.deepEqual([tool, ...args], ['appimagetool', '--no-appstream', '--runtime-file', runtime, appDir, output]);
    assert.equal(readFileSync(path.join(appDir, 'usr', 'lib', id, 'resources', 'host', 'host'), 'utf8'), 'SEA bytes');
    assert.equal(readFileSync(path.join(appDir, `${id}.desktop`), 'utf8'), desktop);
    assert.deepEqual(readFileSync(path.join(appDir, `${id}.png`)), png);
    assert.equal(readlinkSync(path.join(appDir, '.DirIcon')), `${id}.png`);
    const requirements = readFileSync(path.join(appDir, 'SYSTEM-REQUIREMENTS.txt'), 'utf8');
    assert.match(requirements, /libgtk-4-1 \(>= 4\.14\)/);
    assert.match(requirements, /dynamic system libraries, including libfuse.*libfuse3\.so\.3/);
  };
  stageLinuxInstall({ app, stage, id, executable: stem, run });
  buildAppImage({ stage, appDir, output, runtime, app: appConfig, executable: stem, systemLibraries, run });
});
