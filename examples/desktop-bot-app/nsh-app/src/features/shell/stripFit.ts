/**
 * Widths in the right panel's tab strip, each with its `gap-1` (DESIGN.md §23, §35, ADR-0073 D5). A titled tab other than
 * the selected one runs from 80 pt (`min-w-20`, about 4 Chinese characters) to 120 pt (`max-w-30`, about 7); the
 * selected one from 112 pt (`min-w-28`: icon, at least 4 characters and ✕) to 160 pt (`max-w-40`). As icon tabs the
 * others are `w-9`. Then a pinned tab (`size-8`), Threads' count badge, `+` (a new web page) and the overflow menu.
 */
export const STRIP_SLOTS = { titled: 84, selected: 116, compact: 40, pinned: 36, count: 28, plus: 36, more: 44 } as const;

export interface StripFitInput {
  /** The strip's laid-out width; 0 before its first layout. */
  readonly width: number;
  /** The closable tabs (the Bot's settings and memory, documents, Preview, web pages). */
  readonly count: number;
  /** The selected closable tab's index, or -1 while a pinned tab shows. */
  readonly selected: number;
  /** Whether Threads shows its count badge. */
  readonly pinnedCount: boolean;
  /** Whether the strip ends with `+` (the browser is on). */
  readonly plus: boolean;
}

/** Which closable tabs show (`from`..`to`, the rest in the overflow menu), and whether the others are icon tabs. */
export interface StripFit {
  readonly from: number;
  readonly to: number;
  readonly compact: boolean;
}

/**
 * How the closable tabs fit, in ADR-0073 D5's tiers: titled, the others narrowing from 120 to 80 pt as tabs are added
 * (the layout's flex does that between the two); then the others as icon tabs while the selected one keeps its title
 * and ✕; then the oldest move into the overflow menu, keeping the selected one in view. The pinned tabs and `+` never
 * narrow.
 */
export function fitClosables(input: StripFitInput): StripFit {
  const { count, selected } = input;
  const room = input.width - 2 * STRIP_SLOTS.pinned - (input.pinnedCount ? STRIP_SLOTS.count : 0) - (input.plus ? STRIP_SLOTS.plus : 0);
  const titledHead = selected >= 0 ? STRIP_SLOTS.selected : STRIP_SLOTS.titled;
  if (input.width === 0 || count === 0 || titledHead + (count - 1) * STRIP_SLOTS.titled <= room) return { from: 0, to: count, compact: false };
  const head = selected >= 0 ? STRIP_SLOTS.selected : STRIP_SLOTS.compact;
  if (head + (count - 1) * STRIP_SLOTS.compact <= room) return { from: 0, to: count, compact: true };
  const fit = 1 + Math.max(0, Math.floor((room - STRIP_SLOTS.more - head) / STRIP_SLOTS.compact));
  const to = Math.max(fit, selected + 1);
  return { from: to - fit, to, compact: true };
}
