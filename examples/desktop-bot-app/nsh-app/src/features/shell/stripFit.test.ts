import { describe, expect, test } from "nsh/test";
import { fitClosables } from "./stripFit.ts";

const fit = (width: number, count: number, selected: number, extra: { pinnedCount?: boolean; plus?: boolean } = {}) =>
  fitClosables({ width, count, selected, pinnedCount: extra.pinnedCount ?? false, plus: extra.plus ?? false });

describe("the right panel's closable tabs fit in ADR-0073 D5's tiers (DESIGN.md §23, §35)", () => {
  test("they keep their titles while they fit, also before the first layout", () => {
    expect(fit(0, 5, 0)).toEqual({ from: 0, to: 5, compact: false });
    // Two pinned (72) + selected 116 + one other 84 = 272.
    expect(fit(272, 2, 1)).toEqual({ from: 0, to: 2, compact: false });
    expect(fit(271, 2, 1)).toEqual({ from: 0, to: 2, compact: true });
  });

  test("then the others turn into icon tabs while the selected one keeps its title, before any leaves for the menu", () => {
    // 72 + 116 + 3 × 40 = 308.
    expect(fit(308, 4, 0)).toEqual({ from: 0, to: 4, compact: true });
    // Threads' count and `+` take room too: 308 + 28 + 36.
    expect(fit(372, 4, 0, { pinnedCount: true, plus: true })).toEqual({ from: 0, to: 4, compact: true });
    expect(fit(371, 4, 0, { pinnedCount: true, plus: true })).toEqual({ from: 0, to: 2, compact: true });
  });

  test("with a pinned tab selected every closable tab can be an icon tab", () => {
    expect(fit(232, 4, -1)).toEqual({ from: 0, to: 4, compact: true });
  });

  test("the tabs that show keep the selected one in view; the oldest wait in the overflow menu", () => {
    expect(fit(320, 8, 7)).toEqual({ from: 5, to: 8, compact: true });
    expect(fit(320, 8, -1)).toEqual({ from: 0, to: 5, compact: true });
    // However narrow, the selected tab shows.
    expect(fit(120, 4, 3, { pinnedCount: true })).toEqual({ from: 3, to: 4, compact: true });
  });
});
