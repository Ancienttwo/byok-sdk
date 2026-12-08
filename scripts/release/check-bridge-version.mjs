#!/usr/bin/env node
// Desktop bridge version: at most one bump per release (#NEXT).
//
// The shell and the Host ship together and refuse a different BRIDGE_VERSION.
// Only a release puts a pair in someone's hands, so the version identifies a
// released contract, not a PR: once the contract differs from the last
// release's, the version is that release's plus one, and every later PR before
// the next release keeps it. Two PRs that both make the first bump write the
// same line, which merges without a conflict. A change that keeps the method
// lists (a parameter shape) bumps it by hand to the same number.
//
// Usage: node scripts/release/check-bridge-version.mjs [--root <dir>]
// Needs the release tags (`fetch-depth: 0` in CI).

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export const CONTRACT_PATH = 'examples/desktop-bot-app/src/bridge/bridge-contract.json';
const RELEASE_TAG = /^v\d+\.\d+\.\d+$/;

const git = (root, ...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/** The newest `vX.Y.Z` tag that HEAD contains, or null. */
export function lastReleaseTag(root) {
  let tags;
  try {
    tags = git(root, 'tag', '--merged', 'HEAD', '--list', 'v*', '--sort=-v:refname');
  } catch {
    return null;
  }
  return tags.split('\n').find((tag) => RELEASE_TAG.test(tag)) ?? null;
}

const withoutVersion = (contract) => JSON.stringify({ ...contract, bridgeVersion: null });

/** Errors for the current contract against the one the last release shipped. */
export function checkBridgeVersion(released, current) {
  const version = released.bridgeVersion;
  const allowed = withoutVersion(released) === withoutVersion(current) ? [version, version + 1] : [version + 1];
  if (allowed.includes(current.bridgeVersion)) return [];
  return [`${CONTRACT_PATH}: bridgeVersion ${current.bridgeVersion}; the last release shipped ${version}, so this tree uses ${allowed.join(' or ')}. `
    + 'Bump BRIDGE_VERSION (src/bridge/protocol.ts) and EXPECTED_BRIDGE_VERSION (native/byok-shell/src/contract.rs) at most once per release.'];
}

export function run(root) {
  const tag = lastReleaseTag(root);
  if (tag === null) return ['no vX.Y.Z release tag in this checkout; fetch the release tags'];
  let released;
  try {
    released = JSON.parse(git(root, 'show', `${tag}:${CONTRACT_PATH}`));
  } catch {
    return [`${tag} has no ${CONTRACT_PATH}`];
  }
  return checkBridgeVersion(released, JSON.parse(readFileSync(path.join(root, CONTRACT_PATH), 'utf8')));
}

if (import.meta.main) {
  const index = process.argv.indexOf('--root');
  const root = index > 0 ? path.resolve(process.argv[index + 1]) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const errors = run(root);
  for (const error of errors) console.error(`[bridge-version] ${error}`);
  if (errors.length === 0) console.log('[bridge-version] ok');
  process.exitCode = errors.length === 0 ? 0 : 1;
}
