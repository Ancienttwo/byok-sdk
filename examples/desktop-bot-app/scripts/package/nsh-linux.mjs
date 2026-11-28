import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const GTK = 'libgtk-4-1 (>= 4.14)';
const GLIBC = 'libc6 (>= 2.39)';
const SECRET_SERVICE = 'libsecret-tools';
const GNOME_TRAY = 'gnome-shell-extension-appindicator';

// Only the OS may supply these libraries. Do not copy them into the bundle or AppDir.
const SYSTEM = [
  [GTK, 'LGPL-2.1-or-later', ['libgtk-4.so.1']],
  [GLIBC, 'LGPL-2.1-or-later', ['ld-linux-x86-64.so.2', 'libc.so.6', 'libdl.so.2', 'libm.so.6', 'libpthread.so.0', 'librt.so.1', 'libutil.so.1', 'libresolv.so.2']],
  ['libglib2.0-0t64', 'LGPL-2.1-or-later', ['libglib-2.0.so.0', 'libgio-2.0.so.0', 'libgmodule-2.0.so.0', 'libgobject-2.0.so.0']],
  ['libpango-1.0-0', 'LGPL-2.1-or-later', ['libpango-1.0.so.0']],
  ['libpangocairo-1.0-0', 'LGPL-2.1-or-later', ['libpangocairo-1.0.so.0']],
  ['libpangoft2-1.0-0', 'LGPL-2.1-or-later', ['libpangoft2-1.0.so.0']],
  ['libcairo2', 'LGPL-2.1-only OR MPL-1.1', ['libcairo.so.2']],
  ['libcairo-gobject2', 'LGPL-2.1-only OR MPL-1.1', ['libcairo-gobject.so.2']],
  ['libgdk-pixbuf-2.0-0', 'LGPL-2.1-or-later', ['libgdk_pixbuf-2.0.so.0']],
  ['libgraphene-1.0-0', 'MIT', ['libgraphene-1.0.so.0']],
  ['libharfbuzz0b', 'MIT', ['libharfbuzz.so.0']],
  ['libfontconfig1', 'MIT', ['libfontconfig.so.1']],
  ['libgcc-s1', 'GPL-3.0-or-later WITH GCC-exception-3.1', ['libgcc_s.so.1']],
  ['libstdc++6', 'GPL-3.0-or-later WITH GCC-exception-3.1', ['libstdc++.so.6']],
];

function systemSonames(file, run) {
  const dynamic = run('readelf', ['--wide', '--dynamic', file], { capture: true });
  const names = [...dynamic.matchAll(/\(NEEDED\)\s+Shared library: \[([^\]]+)\]/g)].map(match => match[1]);
  if (!names.length) throw new Error(`Linux license gate: expected a dynamically linked ELF at ${file}`);
  assert.doesNotMatch(dynamic, /\((?:RPATH|RUNPATH)\)/, `Linux license gate: ${file} redirects system library lookups`);
  return names;
}

/** Audit each ELF's direct DT_NEEDED entries and derive its .deb dependencies from the same review. */
export function auditLinuxLinks(binaries, run) {
  const needed = new Set(binaries.flatMap(file => systemSonames(file, run)));
  assert.ok(needed.has('libgtk-4.so.1') && needed.has('libc.so.6'), 'NSH Mixed Linux package must link system GTK 4 and glibc');
  const unknown = [...needed].filter(name => !SYSTEM.some(([, , sonames]) => sonames.includes(name)));
  if (unknown.length) throw new Error(`Linux license gate: unreviewed ELF dependencies: ${unknown.join(', ')}`);
  const libraries = SYSTEM.filter(([, , sonames]) => sonames.some(name => needed.has(name)))
    .map(([name, license]) => ({ name, license }));
  return [...libraries, { name: SECRET_SERVICE, license: 'LGPL-2.1-or-later' },
    { name: GNOME_TRAY, license: 'GPL-2.0-or-later (GNOME tray extension, optional on desktops with StatusNotifierItem support)' }];
}

export function verifyLinuxMetadata({ desktop, icon, id, executable }) {
  const entry = readFileSync(desktop, 'utf8');
  for (const value of ['[Desktop Entry]', 'Type=Application', `Icon=${id}`]) {
    assert.ok(entry.split(/\r?\n/).includes(value), `${desktop}: missing ${value}`);
  }
  const commands = [...entry.matchAll(/^Exec=(.+)$/gm)].map(([, value]) => value.trim());
  assert.ok(commands.length === 1 && [executable, `${executable} %u`, `${executable} %U`].includes(commands[0]),
    `${desktop}: Exec must launch ${executable}`);
  const png = readFileSync(icon);
  assert.ok(png.length >= 33 && png.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
    && png.readUInt32BE(8) === 13 && png.toString('ascii', 12, 16) === 'IHDR'
    && png.readUInt32BE(16) === 256 && png.readUInt32BE(20) === 256, `${icon}: expected NSH's 256 x 256 PNG icon`);
}

/** Project the package to a Linux installation tree. current_exe resolves the launcher symlink to the Host's sibling. */
export function stageLinuxInstall({ app, stage, id, executable, run }) {
  const prefix = path.join(stage, 'usr');
  const install = path.join(prefix, 'lib', id);
  const desktop = path.join(app, `${id}.desktop`);
  const icon = path.join(app, `${id}.png`);
  verifyLinuxMetadata({ desktop, icon, id, executable });
  run('desktop-file-validate', [desktop]);

  const relaunch = `${id}/${executable}`;
  const bundledLibraries = readdirSync(app, { recursive: true }).filter(file => /\.so(?:\.|$)/.test(file));
  assert.deepEqual(bundledLibraries, [], 'Linux license gate: package includes shared libraries');
  mkdirSync(path.dirname(install), { recursive: true });
  cpSync(app, install, { recursive: true, verbatimSymlinks: true });
  const bin = path.join(prefix, 'bin');
  mkdirSync(bin, { recursive: true });
  symlinkSync(`../lib/${relaunch}`, path.join(bin, executable));
  const projections = [
    [desktop, path.join(prefix, 'share', 'applications', `${id}.desktop`)],
    [icon, path.join(prefix, 'share', 'icons', 'hicolor', '256x256', 'apps', `${id}.png`)],
    [path.join(app, `${id}.metainfo.xml`), path.join(prefix, 'share', 'metainfo', `${id}.metainfo.xml`)],
  ];
  for (const [from, to] of projections) {
    mkdirSync(path.dirname(to), { recursive: true });
    cpSync(from, to);
  }
}

const FUSE_SONAMES = ['libfuse3.so.3', 'libfuse.so.2'];
const APPIMAGE_SYSTEM_SONAMES = new Set([
  ...FUSE_SONAMES, ...SYSTEM.find(([name]) => name === GLIBC)[2], 'libgcc_s.so.1',
  'libsquashfuse.so.0', 'libsquashfuse_ll.so.0', 'libzstd.so.1', 'libz.so.1', 'libmimalloc.so.2',
]);

export function auditAppImageRuntime(runtime, run) {
  if (!runtime?.trim()) throw new Error('AppImage packaging requires an explicit --runtime-file with dynamically linked libfuse');
  const names = systemSonames(runtime, run);
  assert.ok(FUSE_SONAMES.some(name => names.includes(name)), `AppImage runtime ${runtime} must dynamically link system libfuse`);
  const unknown = names.filter(name => !APPIMAGE_SYSTEM_SONAMES.has(name));
  assert.deepEqual(unknown, [], `AppImage runtime ${runtime} has unreviewed system libraries: ${unknown.join(', ')}`);
  return names.sort();
}

export function buildAppImage({ stage, appDir, output, runtime, app, executable, systemLibraries, run }) {
  const runtimeLibraries = auditAppImageRuntime(runtime, run);
  cpSync(stage, appDir, { recursive: true, verbatimSymlinks: true });
  const icon = `${app.id}.png`;
  const desktop = `${app.id}.desktop`;
  cpSync(path.join(appDir, 'usr', 'share', 'applications', desktop), path.join(appDir, desktop));
  cpSync(path.join(appDir, 'usr', 'share', 'icons', 'hicolor', '256x256', 'apps', icon), path.join(appDir, icon));
  symlinkSync(icon, path.join(appDir, '.DirIcon'));
  writeFileSync(path.join(appDir, 'AppRun'), `#!/bin/sh\nHERE="$(dirname "$(readlink -f "$0")")"\nexec "$HERE/usr/lib/${app.id}/${executable}" "$@"\n`, { flag: 'wx', mode: 0o755 });
  writeFileSync(path.join(appDir, 'SYSTEM-REQUIREMENTS.txt'), [
    'This AppImage uses libraries and desktop services installed on the host.',
    ...systemLibraries.map(entry => entry.name),
    `AppImage runtime (dynamic system libraries, including libfuse): ${runtimeLibraries.join(', ')}`,
    '',
  ].join('\n'), { flag: 'wx' });
  run('appimagetool', ['--no-appstream', '--runtime-file', runtime, appDir, output], { env: { ARCH: 'x86_64', APPIMAGE_EXTRACT_AND_RUN: '1' } });
}

export function buildDeb({ stage, output, app, packageName, systemLibraries, run }) {
  const depends = systemLibraries.map(({ name }) => name).filter(name => name !== GNOME_TRAY).join(', ');
  const control = [
    `Package: ${packageName}`,
    `Version: ${app.version}`,
    'Architecture: amd64',
    'Maintainer: BYOK SDK',
    'Section: utils',
    'Priority: optional',
    `Depends: ${depends}`,
    `Recommends: ${GNOME_TRAY}`,
    `Description: ${app.name} desktop app`,
    '',
  ].join('\n');
  const controlDir = path.join(stage, 'DEBIAN');
  mkdirSync(controlDir);
  writeFileSync(path.join(controlDir, 'control'), control, { flag: 'wx' });
  run('dpkg-deb', ['--build', '--root-owner-group', stage, output]);
  const actual = run('dpkg-deb', ['--field', output, 'Depends'], { capture: true }).trim();
  assert.equal(actual, depends, 'Built .deb dependency metadata drift');
  const recommends = run('dpkg-deb', ['--field', output, 'Recommends'], { capture: true }).trim();
  assert.equal(recommends, GNOME_TRAY, 'Built .deb tray metadata drift');
}
