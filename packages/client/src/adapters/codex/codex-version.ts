import type { RuntimeVersionPolicy } from '../../types.js';
import { compareRuntimeSemver } from '../../runtime/compare-runtime-semver.js';

export const CODEX_TOOLSET_MINIMUM_VERSION = '0.48.0';

/**
 * Minimum Codex CLI version accepted by default (#2772). Any version >= this
 * floor is accepted without a notice; a known-bad release block is Host-only.
 */
export const MINIMUM_CODEX_VERSION = '0.175.0';

/** The adapter's default policy (#2772). A block is Host-only, so none is declared here. */
export const CODEX_VERSION_POLICY: RuntimeVersionPolicy = Object.freeze({
  minimumVersion: MINIMUM_CODEX_VERSION,
});

/**
 * The normalized token the policy matches: `codex-cli 0.175.0` -> `0.175.0`.
 * `version` on the detect result stays the raw probe text.
 */
export function codexVersionToken(output: string): string {
  return /^codex-cli\s+(\S+)/.exec(output.trim())?.[1] ?? output.trim();
}

export function supportsCodexToolsetSelection(output: string | undefined): boolean {
  if (output === undefined) return false;
  return (compareRuntimeSemver(codexVersionToken(output), CODEX_TOOLSET_MINIMUM_VERSION) ?? -1) >= 0;
}

/** Whether `codex --version` output meets the minimum Codex release (used by the warn-only team relay). */
export function meetsMinimumCodexVersion(output: string): boolean {
  return (compareRuntimeSemver(codexVersionToken(output), MINIMUM_CODEX_VERSION) ?? -1) >= 0;
}
