import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { rustPermissive } from '../../examples/desktop-bot-app/scripts/package/license-gate.mjs';

const root = new URL('../../', import.meta.url);
const readText = relative => readFileSync(new URL(relative, root), 'utf8');

const FORBIDDEN_CRATE_PATTERN = /(?:^|[-_])(?:hpke|p256|ecdsa|elliptic|hkdf|aes|chacha|ring|openssl|rustls|byok-shell|byok-nsh-adapter|nsh-updater)(?:$|[-_])/i;

test('byok-keychain pins NSH 0.9 version, Rust toolchain, permissive license, and zero crypto protocol crates', () => {
  const nshPin = JSON.parse(readText('examples/desktop-bot-app/scripts/nsh-pin.json'));
  const cargoToml = readText('examples/mobile-remote-app/ext/byok-keychain/Cargo.toml');
  const cargoLock = readText('examples/mobile-remote-app/ext/byok-keychain/Cargo.lock');
  const mobileToolchain = readText('examples/mobile-remote-app/ext/byok-keychain/rust-toolchain.toml');
  const desktopToolchain = readText('examples/desktop-bot-app/nsh-app/ext/byok-nsh-adapter/rust-toolchain.toml');

  assert.equal(mobileToolchain.trim(), desktopToolchain.trim());
  assert.match(cargoToml, /^edition = "2024"$/m);
  assert.match(cargoToml, /^publish = false$/m);
  const licenseMatch = /^license = "([^"]+)"$/m.exec(cargoToml);
  assert.ok(licenseMatch, 'byok-keychain Cargo.toml must declare an SPDX license');
  assert.equal(rustPermissive(licenseMatch[1]), true, `license ${licenseMatch[1]} must satisfy Rust license gate`);

  assert.match(cargoToml, new RegExp(`^nsh-core = "=${nshPin.version.replaceAll('.', '\\.')}"$`, 'm'));
  assert.match(cargoToml, new RegExp(`^nsh-platform-android = \\{ version = "=${nshPin.version.replaceAll('.', '\\.')}", default-features = false \\}$`, 'm'));

  const lockNames = [...cargoLock.matchAll(/^name = "([^"]+)"$/gm)].map(match => match[1]);
  assert.ok(lockNames.includes('byok-keychain'));
  assert.ok(lockNames.includes('nsh-core'));
  assert.ok(lockNames.includes('zeroize'));
  const forbidden = lockNames.filter(name => FORBIDDEN_CRATE_PATTERN.test(name));
  assert.deepEqual(forbidden, [], `forbidden crypto or desktop crates found in Cargo.lock: ${forbidden.join(', ')}`);
});

test('mobile-remote-app manifest stays isolated from desktop crates and forbidden capabilities', () => {
  const manifest = JSON.parse(readText('examples/mobile-remote-app/nsh.json'));
  assert.deepEqual(manifest.dependencies, {
    'byok-keychain': { path: 'ext/byok-keychain' },
  });
  for (const forbiddenCap of ['process', 'fs', 'host', 'updater']) {
    assert.equal(Object.hasOwn(manifest.capabilities ?? {}, forbiddenCap), false, forbiddenCap);
  }
});

test('iOS, Android, and host backends preserve device-only, non-synced, and fail-closed invariants', () => {
  const libRs = readText('examples/mobile-remote-app/ext/byok-keychain/src/lib.rs');
  const iosRs = readText('examples/mobile-remote-app/ext/byok-keychain/src/ios.rs');
  const androidRs = readText('examples/mobile-remote-app/ext/byok-keychain/src/android.rs');

  assert.match(iosRs, /kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly/);
  assert.match(iosRs, /kSecAttrSynchronizable\.cast\(\), kCFBooleanFalse\.cast\(\)/);

  assert.match(androidRs, /"AndroidKeyStore"/);
  assert.match(androidRs, /"AES\/GCM\/NoPadding"/);
  assert.match(androidRs, /"setRandomizedEncryptionRequired"/);
  assert.match(androidRs, /"updateAAD"/);
  assert.match(androidRs, /"getNoBackupFilesDir"/);

  // Mobile targets must never compile the headless fake or memory backend fallback.
  assert.match(libRs, /#\[cfg\(not\(any\(target_os = "ios", target_os = "android"\)\)\)\]\s*pub\(crate\) mod fake;/);
});
