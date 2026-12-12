import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { appImageRuntimeNotice, checkAppImageRuntimeNotice, checkRustLicenses, licenseInventory, licenseReport, permissive,
  rustLicenseInventory, rustPermissive } from './license-gate.mjs';
import { nodeLicenseFile } from './bundle-host.mjs';
import { noticesText } from './notices.mjs';
import { embeddedRustNotices } from './rust-embedded-notices.mjs';

const { afterEach, describe, it } = await (process.env.VITEST ? import('vitest') : import('node:test'));
const roots = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function write(root, file, content) {
  const dest = path.join(root, file);
  mkdirSync(path.dirname(dest), { recursive: true });
  writeFileSync(dest, typeof content === 'string' || Buffer.isBuffer(content) ? content : JSON.stringify(content));
  return dest;
}

describe('license gate', () => {
  it('requires the reviewed static runtime source revision and complete notices', () => {
    const notice = readFileSync(appImageRuntimeNotice, 'utf8').trim();
    const [, revision] = notice.match(/^AppImage Type 2 runtime revision: ([a-f0-9]{40})\n/);
    assert.ok(notice.includes(`https://github.com/AppImage/type2-runtime/tree/${revision}`));
    assert.match(notice, /GNU LESSER GENERAL PUBLIC LICENSE\s+Version 2\.1/);
    assert.match(notice, /For Zstandard software/);
    assert.match(notice, /Jean-loup Gailly and Mark Adler/);
    checkAppImageRuntimeNotice(notice);
    assert.throws(() => checkAppImageRuntimeNotice(notice.replace('For Zstandard software', '')),
      /must match the reviewed sources and complete license texts/);
  });

  it('accepts an SPDX expression only when it grants a listed permissive license', () => {
    assert.deepEqual(['MIT', '(MIT OR GPL-3.0-only)', 'Apache-2.0 AND (BSD-3-Clause OR LGPL-2.1)', '0BSD', 'ISC', 'BlueOak-1.0.0', 'Unlicense'].map(permissive),
      [true, true, true, true, true, true, true]);
    assert.deepEqual(['MIT AND GPL-3.0-only', 'LGPL-2.1', 'Apache-2.0 WITH LLVM-exception', '(MIT', 'MIT OR )', 'SEE LICENSE IN LICENSE', undefined, { type: 'MIT' }].map(permissive),
      [false, false, false, false, false, false, false, false]);
  });

  it('refuses every GPL-family license, AGPL included (ADR-058 D9)', () => {
    const copyleft = ['AGPL-3.0', 'AGPL-3.0-only', 'AGPL-3.0-or-later', 'GPL-2.0-only', 'GPL-3.0-or-later', 'LGPL-3.0-only',
      'MIT AND AGPL-3.0-only', '(Apache-2.0 AND AGPL-3.0-only)'];
    assert.deepEqual(copyleft.map(permissive), copyleft.map(() => false));
    assert.deepEqual(copyleft.map(rustPermissive), copyleft.map(() => false));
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

  it('writes package and mapped license files and NOTICE, holds MIT text, lists first-party files, and refuses missing license texts', () => {
    const repo = mkdtempSync(path.join(tmpdir(), 'byok-notices-'));
    roots.push(repo);
    const root = path.join(repo, 'app');
    const localLicenses = new Map([['.', write(repo, 'LICENSE', 'Repository Apache text')]]);
    const app = { name: 'app', version: '1.0.0', license: 'Apache-2.0' };
    write(root, 'package.json', app);
    write(root, 'a/package.json', { name: 'a', version: '1.0.0', license: 'Apache-2.0' });
    write(root, 'a/LICENSE', 'Apache text');
    write(root, 'a/NOTICE', 'a notice');
    write(root, 'b/package.json', { name: 'b', version: '2.0.0', license: 'MIT', author: 'B Author' });
    write(root, 'c/package.json', { name: 'c', version: '3.0.0', license: 'BlueOak-1.0.0' });
    const d = { name: 'd', version: '4.0.0', license: 'Apache-2.0' };
    write(root, 'd/package.json', d);
    const node = { version: 'v24.0.0', licenseFile: write(root, 'node/LICENSE', 'Node.js license and bundled licenses') };
    const packages = [{ ...app, where: '.' }, { name: 'a', version: '1.0.0', license: 'Apache-2.0', where: 'a' },
      { name: 'b', version: '2.0.0', license: 'MIT', where: 'b' }];

    const nsh = { crates: [], systemLibraries: [], embedded: [] };
    const options = { root, packages, node, firstParty: ['host'], nsh, localLicenses };
    const text = noticesText(options);
    assert.match(text, /\napp@1\.0\.0\nLicense: Apache-2\.0\n=+\n--- LICENSE ---\nRepository Apache text\n/);
    for (const fragment of ['\na@1.0.0\n', '--- LICENSE ---\nApache text', '--- NOTICE ---\na notice', '\nb@2.0.0\n',
      'Author (package.json): B Author', 'Permission is hereby granted, free of charge', '\nNode.js v24.0.0\n', 'Node.js license and bundled licenses']) {
      assert.ok(text.includes(fragment), fragment);
    }
    assert.match(text, /First-party files in resources\/host\/.*\n=+\nhost\n/);
    assert.throws(() => noticesText({ ...options, packages: [...packages, { name: 'c', version: '3.0.0', license: 'BlueOak-1.0.0', where: 'c' }] }),
      /c@3.0.0 "BlueOak-1.0.0"/);
    assert.throws(() => noticesText({ ...options, packages: [...packages, { ...d, where: 'd' }] }),
      /d@4\.0\.0 "Apache-2\.0"/);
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
    const notices = crates => noticesText({ root, packages: [], node, firstParty: [], nsh: { crates, systemLibraries: [], embedded: [] } });
    assert.match(notices(crates), /NSH license text[\s\S]*Taffy Author[\s\S]*Unicode license text/);
    assert.throws(() => checkRustLicenses(inventory([...allowed, 'denied'])), /denied@1.0.0 "GPL-3.0-only"/);
    assert.throws(() => inventory([...allowed, 'foreign']), /absent from locked metadata: foreign/);
    assert.throws(() => notices(inventory([...allowed, 'missing'])), /no source license text for Rust crate missing/);
  });

  it('includes the WebView2 workspace LICENSE only for reviewed registry revisions', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'byok-webview2-'));
    roots.push(root);
    const node = { version: 'v24.0.0', licenseFile: write(root, 'node/LICENSE', 'Node license') };
    const crate = { name: 'webview2-com', version: '0.39.1', license: 'MIT', authors: [], where: root,
      repository: 'https://github.com/wravery/webview2-rs', source: 'registry+https://github.com/rust-lang/crates.io-index' };
    const render = entry => noticesText({ root, packages: [], node, firstParty: [],
      nsh: { crates: [entry], systemLibraries: [], embedded: [] } });
    const revision = sha1 => write(root, '.cargo_vcs_info.json', JSON.stringify({ git: { sha1 } }));
    revision('edc2caf886175ccaebe86078c9cfe1ae2a187328');
    assert.ok(render(crate).includes('Copyright (c) 2021 Bill Avery'));
    assert.ok(render({ ...crate, name: 'webview2-com-sys' }).includes('Permission is hereby granted'));
    revision('dffa41a8a46d3f5565eefbff2de57d38d399f158');
    assert.ok(render({ ...crate, name: 'webview2-com-macros', version: '0.8.1' }).includes('Copyright (c) 2021 Bill Avery'));
    assert.throws(() => render({ ...crate, source: 'registry+https://example.test' }), /no source license text/);
    revision('0'.repeat(40));
    assert.throws(() => render(crate), /no source license text/);
  });

  it('uses the source license of an NSH-retargeted crate with matching Cargo targets', () => {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'byok-retargeted-notices-')));
    roots.push(root);
    const runnerManifest = write(root, 'rust/macos-app/Cargo.toml', '');
    const manifest = write(root, 'fin-ui/Cargo.toml', '');
    const target = { src_path: write(root, 'fin-ui/src/lib.rs', '') };
    write(root, 'fin-ui/LICENSE', 'Finance module license');
    const generated = write(root, 'rust/app-crates/fin-ui/Cargo.toml', '');
    write(root, 'rust/app-crates/fin-ui/nsh-source-dir', path.dirname(manifest));
    const pkg = { id: 'fin-ui', name: 'fin-ui', version: '0.1.0', source: null,
      manifest_path: generated, targets: [target], authors: [] };
    const original = { ...pkg, manifest_path: manifest, license: 'MIT' };
    const inventory = sourcePkg => rustLicenseInventory({
      metadata: { packages: [{ id: 'runner', source: null, manifest_path: runnerManifest }, pkg] },
      artifactIds: ['runner', pkg.id], runnerManifest,
      readOrigin: file => {
        assert.equal(file, manifest);
        return { packages: [sourcePkg] };
      },
    });
    const crates = inventory(original);
    checkRustLicenses(crates);
    const node = { version: 'v24.0.0', licenseFile: write(root, 'node/LICENSE', 'Node license') };
    assert.match(noticesText({ root, packages: [], node, firstParty: [], nsh: { crates, systemLibraries: [], embedded: [] } }),
      /Finance module license/);
    assert.throws(() => inventory({ ...original, targets: [] }), /does not match its source package/);
  });

  it('ships embedded crate notices, Cargo attribution variants, and fails closed if required text disappears', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'byok-embedded-notices-'));
    roots.push(root);
    const sources = {
      cfg_aliases: ['NOTICES.md'],
      'nsh-base': ['fonts/katex.LICENSE.txt'],
      onig_sys: ['oniguruma/COPYING'],
      'quickjs-jit-sys': ['quickjs/LICENSE'],
      'regex-syntax': ['src/unicode_tables/LICENSE-UNICODE'],
      ring: ['src/polyfill/once_cell/LICENSE-MIT', 'src/polyfill/once_cell/LICENSE-APACHE', 'third_party/fiat/LICENSE'],
      'tracing-core': ['src/spin/LICENSE'],
      'zstd-sys': ['zstd/LICENSE', 'zstd/COPYING'],
    };
    const crates = Object.entries(sources).map(([name, files]) => {
      write(root, `${name}/LICENSE-MIT`, 'Crate license');
      for (const file of files) write(root, `${name}/${file}`, `Required source text for ${file}`);
      return { name, version: '1.0.0', license: 'MIT', where: path.join(root, name), authors: [] };
    });
    write(root, 'nsh-base/NOTICES.md', 'Plural notice');
    write(root, 'nsh-base/COPYRIGHTS.txt', 'Copyright attribution');
    const node = { version: 'v24.0.0', licenseFile: write(root, 'node/LICENSE', 'Node license') };
    const embedded = embeddedRustNotices(crates);
    assert.deepEqual(embedded.flatMap(({ files }) => files.map(({ file }) => file)), Object.values(sources).flat());
    const text = noticesText({ root, packages: [], node, firstParty: [], nsh: { crates, systemLibraries: [], embedded } });
    for (const source of Object.values(sources).flat()) assert.ok(text.includes(`Required source text for ${source}`));
    assert.equal(text.split('Required source text for NOTICES.md').length, 2);
    assert.match(text, /Plural notice/);
    assert.match(text, /Copyright attribution/);
    write(root, 'ring/third_party/fiat/LICENSE', ' ');
    assert.throws(() => embeddedRustNotices(crates), /empty required text.*fiat/);
    rmSync(path.join(root, 'ring/third_party/fiat/LICENSE'));
    assert.throws(() => embeddedRustNotices(crates), /ENOENT.*fiat/);
  });

  it('extracts the syntax and theme acknowledgements from the published two-face format and requires both groups', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'byok-two-face-notices-'));
    roots.push(root);
    const integer = value => {
      const bytes = Buffer.alloc(8);
      bytes.writeBigUInt64LE(BigInt(value));
      return bytes;
    };
    const string = value => Buffer.concat([integer(Buffer.byteLength(value)), Buffer.from(value)]);
    const group = (text, file) => [integer(1), Buffer.from([1, 0, 0, 0]), string(text), string(file)];
    const syntax = group('Syntax copyright and license', 'syntaxes/Example/LICENSE');
    const theme = group('Theme copyright and license', 'themes/Example/LICENSE');
    const name = 'generated/acknowledgements_full.bin';
    write(root, name, deflateSync(Buffer.concat([...syntax, ...theme])));
    const crate = { name: 'two-face', version: '0.4.5', where: root };
    const [{ files }] = embeddedRustNotices([crate]);
    assert.match(files[0].text, /syntaxes\/Example\/LICENSE.*\nSyntax copyright and license/);
    assert.match(files[0].text, /themes\/Example\/LICENSE.*\nTheme copyright and license/);
    assert.match(files[1].text, /2018-2021 bat-developers/);
    write(root, name, deflateSync(Buffer.concat([...syntax, integer(0)])));
    assert.throws(() => embeddedRustNotices([crate]), /Invalid two-face acknowledgement count/);
  });
});
