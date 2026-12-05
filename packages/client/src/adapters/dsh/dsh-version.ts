import type { RuntimeVersionPolicy } from '../../types.js';

/**
 * Minimum DeepSeek Harness version accepted by default (#1258, #2772).
 * PR CI tests this floor; any version >= this is accepted without a notice,
 * and a known-bad release block is Host-only.
 */
export const MINIMUM_DSH_VERSION = '0.2.2-rc.1';

/** The adapter's default policy (#2772). */
export const DSH_VERSION_POLICY: RuntimeVersionPolicy = Object.freeze({
  minimumVersion: MINIMUM_DSH_VERSION,
});

/** `dsh --version` prints the bare version, for example `0.2.2-rc.1`: the token is its first line. */
export function dshVersionToken(output: string): string {
  return output.trim().split('\n')[0]?.trim() ?? '';
}
