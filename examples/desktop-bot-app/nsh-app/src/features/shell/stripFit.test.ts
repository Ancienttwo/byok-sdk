import { describe, expect, test } from "nsh/test";
import { fitClosables } from "./stripFit.ts";

describe("the right panel's closable tabs fit as a browser's (DESIGN.md §23)", () => {
  test("they keep their titles while they fit, also before the first layout", () => {
    expect(fitClosables({ width: 0, count: 5, selected: 0, pinnedCount: false })).toEqual({ from: 0, to: 5, compact: false });
    expect(fitClosables({ width: 264, count: 2, selected: 1, pinnedCount: false })).toEqual({ from: 0, to: 2, compact: false });
  });

  test("a crowded strip turns them into icon tabs before any leaves for the menu", () => {
    expect(fitClosables({ width: 264, count: 3, selected: 2, pinnedCount: false })).toEqual({ from: 0, to: 3, compact: true });
    // Threads' count takes room too.
    expect(fitClosables({ width: 264, count: 4, selected: 0, pinnedCount: true })).toEqual({ from: 0, to: 2, compact: true });
  });

  test("the tabs that show keep the selected one in view; the rest wait in the overflow menu", () => {
    expect(fitClosables({ width: 264, count: 6, selected: 5, pinnedCount: false })).toEqual({ from: 3, to: 6, compact: true });
    expect(fitClosables({ width: 264, count: 6, selected: -1, pinnedCount: false })).toEqual({ from: 0, to: 3, compact: true });
    // However narrow, the selected tab shows.
    expect(fitClosables({ width: 120, count: 4, selected: 3, pinnedCount: true })).toEqual({ from: 3, to: 4, compact: true });
  });
});
