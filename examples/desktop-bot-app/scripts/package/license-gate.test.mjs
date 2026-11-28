import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { checkRustLicenses, licenseInventory, licenseReport, permissive, rustLicenseInventory, rustPermissive } from './license-gate.mjs';
import { nodeLicenseFile } from './bundle-host.mjs';
import { noticesText } from './notices.mjs';

const { afterEach, describe, it } = await (process.env.VITEST ? import('vitest') : import('node:test'));
const roots = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function write(root, file, content) {
  const dest = path.join(root, file);
  mkdirSync(path.dirname(dest), { recursive: true });
  writeFileSync(dest, typeof content === 'string' ? content : JSON.stringify(content));
  return dest;
}

describe('license gate', () => {
  it('accepts an SPDX expression only when it grants a listed permissive license', () => {
    assert.deepEqual(['MIT', '(MIT OR GPL-3.0-only)', 'Apache-2.0 AND (BSD-3-Clause OR LGPL-2.1)', '0BSD', 'ISC', 'BlueOak-1.0.0', 'Unlicense'].map(permissive),
      [true, true, true, true, true, true, true]);
    assert.deepEqual(['MIT AND GPL-3.0-only', 'LGPL-2.1', 'Apache-2.0 WITH LLVM-exception', '(MIT', 'MIT OR )', 'SEE LICENSE IN LICENSE', undefined, { type: 'MIT' }].map(permissive),
      [false, false, false, false, false, false, false, false]);
  });

  it('inventories bundled owners, manifests and copied packages, refuses what is not permissive, and fails on an unreviewed copied file', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'byok-license-gate-'));
    roots.push(root);
    write(root, 'package.json', { name: 'app', version: '1.0.0', license: 'MIT' });
    write(root, 'src/main.ts', '');
    write(root, 'node_modules/lib/package.json', { name: 'lib', version: '2.0.0', license: 'ISC' });
    // A bare type marker inside a package belongs to that package.
    write(root, 'node_modules/lib/esm/package.json', { type: 'module' });
    write(root, 'node_modules/lib/esm/index.js', '');
    write(root, 'node_modules/shell/package.json', { name: 'shell', version: '5.0.0', license: 'MIT' });
    write(root, 'stage/host/pi/package.json', { name: 'pi', version: '3.0.0', license: 'MIT' });
    write(root, 'stage/host/pi/image.wasm', '');
    write(root, 'stage/host/pi/node_modules/copyleft/package.json', { name: 'copyleft', version: '4.0.0', license: 'GPL-3.0-only' });
    write(root, 'stage/host/host', '');
    write(root, 'node_modules/img/package.json', { name: 'img', version: '6.0.0', license: 'Apache-2.0' });
    const options = { root, metafiles: [{ inputs: { 'src/main.ts': {}, 'node_modules/lib/esm/index.js': {}, '(disabled):fs': {} } }],
      manifests: [path.join(root, 'node_modules/shell/package.json')], copiedRoots: [path.join(root, 'stage/host')],
      unpackaged: { 'stage/host/host': { provenance: 'the Host' }, 'stage/host/pi/image.wasm': { provenance: 'from img', source: path.join(root, 'node_modules/img/package.json') } } };

    const inventory = licenseInventory(options);
    assert.deepEqual(inventory.packages.map(entry => `${entry.name}@${entry.version} ${entry.license} ${entry.where}`), [
      'app@1.0.0 MIT .', 'copyleft@4.0.0 GPL-3.0-only stage/host/pi/node_modules/copyleft', 'img@6.0.0 Apache-2.0 node_modules/img',
      'lib@2.0.0 ISC node_modules/lib', 'pi@3.0.0 MIT stage/host/pi', 'shell@5.0.0 MIT node_modules/shell',
    ]);
    assert.deepEqual(inventory.reviewed.map(entry => `${entry.file} ${entry.package}`).sort(), ['stage/host/host undefined', 'stage/host/pi/image.wasm img@6.0.0']);
    assert.deepEqual(licenseReport(inventory).refused.map(entry => entry.name), ['copyleft']);
    write(root, 'stage/host/native/addon.node', '');
    assert.throws(() => licenseInventory(options), /stage\/host\/native\/addon.node ships in no package/);
  });

  it('writes package license files and NOTICE, holds MIT text, lists first-party files, and refuses missing license texts', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'byok-notices-'));
    roots.push(root);
    write(root, 'a/package.json', { name: 'a', version: '1.0.0', license: 'Apache-2.0' });
    write(root, 'a/LICENSE', 'Apache text');
    write(root, 'a/NOTICE', 'a notice');
    write(root, 'b/package.json', { name: 'b', version: '2.0.0', license: 'MIT', author: 'B Author' });
    write(root, 'c/package.json', { name: 'c', version: '3.0.0', license: 'BlueOak-1.0.0' });
    const node = { version: 'v24.0.0', licenseFile: write(root, 'node/LICENSE', 'Node.js license and bundled licenses') };
    const packages = [{ name: 'a', version: '1.0.0', license: 'Apache-2.0', where: 'a' }, { name: 'b', version: '2.0.0', license: 'MIT', where: 'b' }];

    const text = noticesText({ root, packages, node, firstParty: ['host'] });
    for (const fragment of ['\na@1.0.0\n', '--- LICENSE ---\nApache text', '--- NOTICE ---\na notice', '\nb@2.0.0\n',
      'Author (package.json): B Author', 'Permission is hereby granted, free of charge', '\nNode.js v24.0.0\n', 'Node.js license and bundled licenses']) {
      assert.ok(text.includes(fragment), fragment);
    }
    assert.match(text, /First-party files in resources\/host\/.*\n=+\nhost\n/);
    assert.throws(() => noticesText({ root, node, firstParty: [], packages: [...packages, { name: 'c', version: '3.0.0', license: 'BlueOak-1.0.0', where: 'c' }] }),
      /c@3.0.0 "BlueOak-1.0.0"/);
  });

  it('takes Node’s LICENSE from the release layout of the real binary and refuses a missing or foreign one', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'byok-node-license-'));
    roots.push(root);
    write(root, 'node-v24/bin/node', '');
    assert.throws(() => nodeLicenseFile(path.join(root, 'node-v24/bin/node')), /No LICENSE beside/);
    write(root, 'node-v24/LICENSE', 'MIT License');
    assert.throws(() => nodeLicenseFile(path.join(root, 'node-v24/bin/node')), /is not Node's LICENSE/);
    write(root, 'node-v24/LICENSE', 'Node.js is licensed for use as follows:\n...');
    symlinkSync(path.join(root, 'node-v24/bin/node'), path.join(root, 'node'));
    assert.equal(nodeLicenseFile(path.join(root, 'node')), realpathSync(path.join(root, 'node-v24/LICENSE')));
  });

  it('admits the joint Rust expressions while rejecting unsupported WITH, mixed slash syntax, and copyleft', () => {
    for (const license of ['Unicode-3.0', 'Zlib', '(MIT OR Apache-2.0) AND Unicode-3.0', 'MIT/Apache-2.0',
      'Apache-2.0 / MIT', 'MIT / Apache-2.0', 'Apache-2.0 WITH LLVM-exception', 'Apache-2.0 WITH LLVM-exception OR GPL-3.0-only']) {
      assert.ok(rustPermissive(license), license);
      assert.equal(permissive(license), false, license);
    }
    for (const license of ['MIT OR Apache-2.0 WITH invalid', 'MIT WITH LLVM-exception', 'MIT OR Apache-2.0 WITH',
      '(Apache-2.0) WITH LLVM-exception', 'MIT/Apache-2.0 OR MIT', '(MIT/Apache-2.0)', 'MIT//Apache-2.0',
      'MIT /\tApache-2.0', 'MIT\n/Apache-2.0', 'MIT  / Apache-2.0', 'CDLA-Permissive-2.0', 'CC0-1.0',
      'MIT AND GPL-3.0-only', 'LGPL-2.1-or-later', 'MIT OR', null]) {
      assert.equal(rustPermissive(license), false, String(license));
    }
  });

  it('requires the exact crates.io trust-anchor tuple and verified license bytes', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'byok-trust-license-'));
    roots.push(root);
    write(root, 'LICENSE', 'Unverified CDLA-Permissive-2.0 text');
    const crate = { name: 'webpki-roots', version: '1.0.12', source: 'registry+https://github.com/rust-lang/crates.io-index',
      license: 'CDLA-Permissive-2.0', where: root };
    assert.throws(() => checkRustLicenses([crate]), /unverified CDLA-Permissive-2.0 text/);
    for (const different of [{ name: 'webpki-root-certs' }, { version: '1.0.13' }, { source: 'registry+https://example.test' }]) {
      assert.throws(() => checkRustLicenses([{ ...crate, ...different }]), /refused Rust crates/);
    }
  });

  it('joins only built IDs to locked crate metadata and publishes source notices for accepted crates', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'byok-rust-license-'));
    roots.push(root);
    const runnerManifest = write(root, 'runner/Cargo.toml', '');
    const pkg = (name, license, dir, extra = {}) => ({ id: name, name, license, version: '1.0.0', source: 'registry+test', authors: [],
      manifest_path: write(root, `${dir}/Cargo.toml`, ''), ...extra });
    const metadata = { packages: [
      pkg('runner', null, 'runner', { source: null }),
      pkg('nsh-core', 'Apache-2.0', 'nsh/crates/nsh-core', { source: 'git+https://github.com/longbridge/nsh?rev=test#test' }),
      pkg('unicode', 'Unicode-3.0', 'unicode'),
      pkg('taffy', 'MIT', 'taffy', { authors: ['Taffy Author'] }),
      pkg('denied', 'GPL-3.0-only', 'denied'),
      pkg('missing', 'Zlib', 'missing'),
    ] };
    write(root, 'nsh/LICENSE-APACHE', 'NSH license text');
    write(root, 'unicode/COPYING', 'Unicode license text');
    const allowed = ['runner', 'nsh-core', 'unicode', 'taffy'];
    const inventory = ids => rustLicenseInventory({ metadata, artifactIds: ids, runnerManifest });
    const crates = inventory(allowed);
    checkRustLicenses(crates);
    const node = { version: 'v24.0.0', licenseFile: write(root, 'node/LICENSE', 'Node license') };
    const notices = crates => noticesText({ root, packages: [], node, firstParty: [], nsh: { crates, systemLibraries: [] } });
    assert.match(notices(crates), /NSH license text[\s\S]*Taffy Author[\s\S]*Unicode license text/);
    assert.throws(() => checkRustLicenses(inventory([...allowed, 'denied'])), /denied@1.0.0 "GPL-3.0-only"/);
    assert.throws(() => inventory([...allowed, 'foreign']), /absent from locked metadata: foreign/);
    assert.throws(() => notices(inventory([...allowed, 'missing'])), /no source license text for Rust crate missing/);
  });
});
