import type { RuntimeVersionPolicy } from '../../types.js';

/**
 * Minimum Claude Code version accepted by default (#2772). PR CI runs the
 * runtime contract suite against this floor; nightly checks `latest`.
 */
export const MINIMUM_CLAUDE_VERSION = '2.1.336';

/** The adapter's default policy (#2772): accept any version >= the minimum; block is Host-only. */
export const CLAUDE_VERSION_POLICY: RuntimeVersionPolicy = Object.freeze({
  minimumVersion: MINIMUM_CLAUDE_VERSION,
});

/** The normalized token the policy matches: `2.1.336 (Claude Code)` -> `2.1.336`. */
export function claudeVersionToken(output: string): string {
  return /^(\S+)/.exec(output.trim())?.[1] ?? output.trim();
}
