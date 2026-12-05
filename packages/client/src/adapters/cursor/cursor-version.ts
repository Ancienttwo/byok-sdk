import { CURSOR_CALVER_BODY, parseCursorCalVer } from '../../runtime-version-order.js';

const CURSOR_CALVER_SEARCH = new RegExp(
  `(?<![0-9A-Za-z._+-])(${CURSOR_CALVER_BODY})(?![0-9A-Za-z_+-]|\\.[0-9A-Za-z])`,
  'gi',
);

/** Extract the first valid Cursor CalVer token from `cursor-agent --version` output. */
export function cursorVersionToken(output: string): string | undefined {
  CURSOR_CALVER_SEARCH.lastIndex = 0;
  for (;;) {
    const match = CURSOR_CALVER_SEARCH.exec(output);
    if (match === null) return undefined;
    const candidate = match[1];
    if (candidate !== undefined && parseCursorCalVer(candidate) !== undefined) return candidate;
  }
}
