export interface CursorCalVer {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly sha: string;
  readonly token: string;
}

export type CursorCalVerComparison = -1 | 0 | 1 | 'same-day-different-build';

const CURSOR_CALVER_BODY = '(\\d{4})\\.(\\d{2})\\.(\\d{2})-([0-9a-f]{7,})';
const CURSOR_CALVER_EXACT = new RegExp(`^${CURSOR_CALVER_BODY}$`, 'i');
const CURSOR_CALVER_SEARCH = new RegExp(
  `(?<![0-9A-Za-z._+-])(${CURSOR_CALVER_BODY})(?![0-9A-Za-z_+-]|\\.[0-9A-Za-z])`,
  'gi',
);

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

/** Parse and validate a Cursor CalVer token (`YYYY.MM.DD-<7+ hex sha>`). */
export function parseCursorCalVer(token: string): CursorCalVer | undefined {
  const match = CURSOR_CALVER_EXACT.exec(token);
  if (match === null) return undefined;
  const [, rawYear, rawMonth, rawDay, rawSha] = match;
  if (rawYear === undefined || rawMonth === undefined || rawDay === undefined || rawSha === undefined) {
    return undefined;
  }
  const year = Number(rawYear);
  const month = Number(rawMonth);
  const day = Number(rawDay);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
    return undefined;
  }
  return { year, month, day, sha: rawSha.toLowerCase(), token };
}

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

/**
 * Compare two Cursor CalVer tokens by calendar date tuple; equal dates with
 * differing build SHAs have no chronological order and return `'same-day-different-build'`.
 */
export function compareCursorCalVer(a: string, b: string): CursorCalVerComparison | undefined {
  const left = parseCursorCalVer(a);
  const right = parseCursorCalVer(b);
  if (left === undefined || right === undefined) return undefined;
  if (left.year !== right.year) return left.year < right.year ? -1 : 1;
  if (left.month !== right.month) return left.month < right.month ? -1 : 1;
  if (left.day !== right.day) return left.day < right.day ? -1 : 1;
  return left.sha === right.sha ? 0 : 'same-day-different-build';
}
