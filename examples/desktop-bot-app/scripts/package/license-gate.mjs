// The license gate of the packaged app (#1499 3.1): every npm package the app
// ships declares a permissive license. What ships is every package esbuild
// bundled into the Host and every package copied into resources/host/ (the Pi
// asset root). A copied file outside those packages fails
// the gate unless the caller names it as a reviewed file without a package
// manifest. A reviewed file that carries third-party code names the package it
// comes from, which joins the inventory; the others are first-party.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';

// #1499 3.1's list, plus BlueOak-1.0.0 and Unlicense for the packages Pi ships (joint decision on #1916).
// A further permissive OSI-approved id enters by joint decision on the PR that needs it; anything else goes to the owner.
// Being an allowlist, the gate is also ADR-058 D9's license scan: an AGPL or any other GPL-family package fails the package build.
const PERMISSIVE = new Set(['MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', 'ISC', 'BlueOak-1.0.0', 'Unlicense']);
const OPERATORS = new Set(['AND', 'OR', 'WITH', ')']);

/** Whether an SPDX expression grants a permissive license: `OR` needs one permissive side, `AND` needs both. A malformed expression is not permissive. */
export function permissive(expression) {
  if (typeof expression !== 'string') return false;
  const tokens = expression.replaceAll('(', ' ( ').replaceAll(')', ' ) ').trim().split(/\s+/);
  let at = 0;
  const atom = () => {
    const token = tokens[at++];
    if (token === undefined || OPERATORS.has(token)) throw new SyntaxError(expression);
    if (token !== '(') return PERMISSIVE.has(token);
    const inner = either();
    if (tokens[at++] !== ')') throw new SyntaxError(expression);
    return inner;
  };
  const both = () => { let value = atom(); while (tokens[at] === 'AND') { at++; value = atom() && value; } return value; };
  const either = () => { let value = both(); while (tokens[at] === 'OR') { at++; value = both() || value; } return value; };
  try {
    const value = either();
    return at === tokens.length && value;
  } catch (error) {
    if (error instanceof SyntaxError) return false;
    throw error;
  }
}

const readJson = file => JSON.parse(readFileSync(file, 'utf8'));
const RUST_PERMISSIVE = new Set([...PERMISSIVE, 'Unicode-3.0', 'Zlib']);
const RUST_EXCEPTION = 'Apache-2.0 WITH LLVM-exception';
const CARGO_SLASH_OR = /^[A-Za-z0-9.-]+(?: ?\/ ?[A-Za-z0-9.-]+)+$/;
const WEBPKI_ROOTS_VERSIONS = new Set(['0.26.11', '1.0.12']);
const WEBPKI_ROOTS_LICENSE_SHA256 = 'e271993808fec50ab29350b39539cdec611a9103f827e0aa26d61da70e2d33f8';
const SPDX_ID = /^[A-Za-z0-9.-]+\+?$/;

/** #2462's Rust-only SPDX policy. A malformed term invalidates the entire expression. */
export function rustPermissive(expression) {
  if (typeof expression !== 'string') return false;
  if (expression.includes('/') && !CARGO_SLASH_OR.test(expression)) return false;
  const tokens = expression.replaceAll('/', ' OR ').match(/[^\s()]+|[()]/g) ?? [];
  let at = 0;
  function atom() {
    const token = tokens[at++];
    if (token === '(') {
      const value = either();
      if (tokens[at++] !== ')') throw new SyntaxError(expression);
      return value;
    }
    if (!token || OPERATORS.has(token) || !SPDX_ID.test(token)) throw new SyntaxError(expression);
    if (tokens[at] === 'WITH') {
      at++;
      if (`${token} WITH ${tokens[at++]}` !== RUST_EXCEPTION) throw new SyntaxError(expression);
      return true;
    }
    return RUST_PERMISSIVE.has(token);
  }
  function both() {
    let value = atom();
    while (tokens[at] === 'AND') {
      at++;
      value = atom() && value;
    }
    return value;
  }
  function either() {
    let value = both();
    while (tokens[at] === 'OR') {
      at++;
      value = both() || value;
    }
    return value;
  }
  try {
    const value = either();
    return at === tokens.length && value;
  } catch (error) {
    if (error instanceof SyntaxError) return false;
    throw error;
  }
}

/** Join the actual Cargo build's package IDs to its locked source metadata. */
function originalRustPackage(pkg, runner, readOrigin) {
  const generated = path.join(path.dirname(path.dirname(runner)), 'app-crates', pkg.name, 'Cargo.toml');
  if (pkg.source !== null || realpathSync(pkg.manifest_path) !== generated) return pkg;

  // NSH retargets dependencies into generated manifests without their license metadata.
  const sourceDir = readFileSync(path.join(path.dirname(generated), 'nsh-source-dir'), 'utf8');
  const manifest = realpathSync(path.join(sourceDir, 'Cargo.toml'));
  const original = readOrigin(manifest).packages.find(candidate => candidate.manifest_path === manifest);
  if (original?.name !== pkg.name || original.version !== pkg.version
    || !pkg.targets.every(target => original.targets.some(source => source.src_path === target.src_path))) {
    throw new Error(`License gate: retargeted crate does not match its source package: ${generated}`);
  }
  return original;
}

export function rustLicenseInventory({ metadata, artifactIds, runnerManifest, localLicenses = new Map(), readOrigin }) {
  const runner = realpathSync(runnerManifest);
  const packages = new Map(metadata.packages.map(pkg => [pkg.id, pkg]));
  const built = [...new Set(artifactIds)].map(id => {
    const pkg = packages.get(id);
    if (!pkg) throw new Error(`License gate: Cargo artifact is absent from locked metadata: ${id}`);
    return pkg;
  });
  const generatedRunner = built.find(pkg => pkg.source === null && realpathSync(pkg.manifest_path) === runner);
  if (!generatedRunner || built.length < 2) throw new Error(`License gate: no Mixed release artifacts for ${runner}`);
  return built.filter(pkg => pkg !== generatedRunner).map(pkg => {
    const original = originalRustPackage(pkg, runner, readOrigin);
    return {
      name: pkg.name,
      version: pkg.version,
      license: original.license,
      where: path.dirname(original.manifest_path),
      source: pkg.source,
      repository: original.repository,
      licenseFile: original.source === null ? localLicenses.get(original.manifest_path) ?? original.license_file : original.license_file,
      authors: cargoAuthors(original, metadata.packages),
    };
  }).sort((a, b) => compare(a.name, b.name) || compare(a.version, b.version) || compare(a.source ?? '', b.source ?? ''));
}

function cargoAuthors(pkg, packages) {
  if (pkg.authors.length > 0 || !['rust-i18n-macro', 'rust-i18n-support'].includes(pkg.name)) return pkg.authors;
  // These published subcrates omit the authors declared by their same-version workspace root crate.
  return packages.find(candidate => candidate.name === 'rust-i18n' && candidate.version === pkg.version
    && candidate.source === pkg.source && candidate.repository === pkg.repository)?.authors ?? [];
}

// Read metadata against the generated workspace's Cargo.lock. The runner build uses --locked too.
export function readCargoMetadata(manifestPath, { cargoBin, env, locked, noDeps }) {
  const args = ['metadata', '--format-version', '1', '--manifest-path', manifestPath];
  if (locked) args.push('--locked');
  if (noDeps) args.push('--no-deps');
  return JSON.parse(execFileSync(cargoBin, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, env }));
}

function approvedTrustAnchorLicense(crate) {
  if (crate.source !== 'registry+https://github.com/rust-lang/crates.io-index' || crate.name !== 'webpki-roots'
    || !WEBPKI_ROOTS_VERSIONS.has(crate.version) || crate.license !== 'CDLA-Permissive-2.0') return false;
  // #2462 approves the Mozilla trust-anchor data in these two locked crates and their exact LICENSE text.
  const file = path.join(crate.where, 'LICENSE');
  const actual = createHash('sha256').update(readFileSync(file)).digest('hex');
  if (actual !== WEBPKI_ROOTS_LICENSE_SHA256) throw new Error(`License gate: unverified CDLA-Permissive-2.0 text at ${file}`);
  return true;
}

export function checkRustLicenses(crates) {
  const refused = crates.filter(crate => !rustPermissive(crate.license) && !approvedTrustAnchorLicense(crate));
  if (refused.length > 0) {
    throw new Error(`License gate: refused Rust crates: ${refused.map(crate => `${crate.name}@${crate.version} ${JSON.stringify(crate.license)}`).join(', ')}`);
  }
}

// Review source revisions and complete license texts together when changing the static runtime.
export const appImageRuntimeNotice = new URL('./appimage-runtime-notice.txt', import.meta.url);

export function checkAppImageRuntimeNotice(text) {
  const reviewed = readFileSync(appImageRuntimeNotice, 'utf8').trim();
  assert.ok(text === reviewed, 'License gate: AppImage runtime notice must match the reviewed sources and complete license texts');
}

/** The nearest package.json above `file` that names a package (a bare `{ "type": "module" }` marker belongs to its enclosing package). */
function owningPackage(file) {
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    const manifest = path.join(dir, 'package.json');
    const pkg = (() => { try { return readJson(manifest); } catch (error) { if (error.code === 'ENOENT') return undefined; throw error; } })();
    if (typeof pkg?.name === 'string') return { pkg, dir };
    if (path.dirname(dir) === dir) throw new Error(`No package owns the bundled file ${file}`);
  }
}

function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? files(path.join(dir, entry.name)) : [path.join(dir, entry.name)]);
}

const slashed = file => file.split(path.sep).join('/');
// Code-point order, so the inventory and the notices read the same on every machine.
function compare(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/**
 * The shipped packages, by `name@version`: the owner of each input of the esbuild
 * metafiles (paths relative to `root`, the builds' working directory), each of
 * `manifests`, and each named package.json under `copiedRoots`. Every other file
 * under `copiedRoots` must lie in one of those copied packages or be a key of
 * `unpackaged` (`/`-separated, relative to `root`, mapped to `{ provenance, source? }`);
 * an `unpackaged` key wins over the package around it. `source`, the package.json
 * of the package a reviewed file comes from, adds that package to the inventory.
 */
export function licenseInventory({ root, metafiles, manifests, copiedRoots, unpackaged }) {
  const inventory = new Map();
  const add = (pkg, where) => inventory.set(`${pkg.name}@${pkg.version}`, { name: pkg.name, version: pkg.version, license: pkg.license, where });
  for (const input of metafiles.flatMap(metafile => Object.keys(metafile.inputs))) {
    // esbuild lists a module that a package's `browser` field maps to false as `(disabled):<path>`; nothing of it ships.
    if (input.startsWith('(disabled):')) continue;
    const { pkg, dir } = owningPackage(path.resolve(root, input));
    add(pkg, slashed(path.relative(root, dir)) || '.');
  }
  for (const manifest of manifests) add(readJson(manifest), slashed(path.relative(root, path.dirname(manifest))));
  const reviewed = [];
  for (const copied of copiedRoots) {
    const copiedFiles = files(copied).map(file => slashed(path.relative(root, file)));
    const packageDirs = copiedFiles.filter(file => file.endsWith('/package.json')).flatMap(file => {
      const pkg = readJson(path.join(root, file));
      if (typeof pkg.name !== 'string') return [];
      add(pkg, path.posix.dirname(file));
      return [`${path.posix.dirname(file)}/`];
    });
    for (const file of copiedFiles) {
      if (Object.hasOwn(unpackaged, file)) {
        const { provenance, source } = unpackaged[file];
        const pkg = source === undefined ? undefined : readJson(source);
        if (pkg) add(pkg, slashed(path.relative(root, path.dirname(source))));
        reviewed.push({ file, provenance, package: pkg && `${pkg.name}@${pkg.version}` });
      }
      else if (!packageDirs.some(dir => file.startsWith(dir))) throw new Error(`License gate: ${file} ships in no package and is not a reviewed file`);
    }
  }
  return { packages: [...inventory.values()].sort((a, b) => compare(a.name, b.name) || compare(String(a.version), String(b.version))), reviewed };
}

/** The inventory as Markdown, and the packages whose declared license is not permissive. */
export function licenseReport({ packages, reviewed }) {
  const refused = packages.filter(entry => !permissive(entry.license));
  const table = ['| Package | Version | License | Shipped from |', '| --- | --- | --- | --- |',
    ...packages.map(entry => `| ${entry.name} | ${entry.version} | ${JSON.stringify(entry.license ?? null)}${refused.includes(entry) ? ' **refused**' : ''} | ${entry.where} |`),
    '', 'Shipped without a package manifest:', '', '| File | Provenance | Licensed as |', '| --- | --- | --- |',
    ...reviewed.map(entry => `| ${entry.file} | ${entry.provenance} | ${entry.package ?? 'first-party, not checked'} |`)].join('\n');
  return { table, refused };
}
