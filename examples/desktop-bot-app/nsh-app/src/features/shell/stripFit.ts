/**
 * Widths in the right panel's tab strip, each with its `gap-1` (DESIGN.md §23): a closable tab at its narrowest with
 * its title (`min-w-16`); as an icon tab, the selected one with its ✕ (`w-14`) and any other (`w-9`); a pinned tab
 * (`size-8`), Threads' count badge, and the overflow menu's button.
 */
export const STRIP_SLOTS = { titled: 68, compactSelected: 60, compact: 40, pinned: 36, count: 28, more: 44 } as const;

export interface StripFitInput {
  /** The strip's laid-out width; 0 before its first layout. */
  readonly width: number;
  /** The closable tabs (documents, then Preview). */
  readonly count: number;
  /** The selected closable tab's index, or -1 while a pinned tab shows. */
  readonly selected: number;
  /** Whether Threads shows its count badge. */
  readonly pinnedCount: boolean;
}

/** Which closable tabs show (`from`..`to`, the rest in the overflow menu), and whether as icon tabs. */
export interface StripFit {
  readonly from: number;
  readonly to: number;
  readonly compact: boolean;
}

/**
 * How the closable tabs fit, as a browser's do: with their titles while they fit; then as icon tabs (the title in the
 * tooltip, ✕ on the selected one only); then as many icon tabs as fit beside the overflow menu, keeping the selected
 * one in view.
 */
export function fitClosables(input: StripFitInput): StripFit {
  const { count, selected } = input;
  const room = input.width - 2 * STRIP_SLOTS.pinned - (input.pinnedCount ? STRIP_SLOTS.count : 0);
  if (input.width === 0 || count * STRIP_SLOTS.titled <= room) return { from: 0, to: count, compact: false };
  if (STRIP_SLOTS.compactSelected + (count - 1) * STRIP_SLOTS.compact <= room) return { from: 0, to: count, compact: true };
  const fit = 1 + Math.max(0, Math.floor((room - STRIP_SLOTS.more - STRIP_SLOTS.compactSelected) / STRIP_SLOTS.compact));
  const to = Math.max(fit, selected + 1);
  return { from: to - fit, to, compact: true };
}
