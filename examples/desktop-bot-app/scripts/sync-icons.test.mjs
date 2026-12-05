import { describe, expect, it } from "vitest";
import { iconCopies } from "./sync-icons.mjs";

describe("vendored Lucide icons", () => {
  it("match the pinned lucide-static", () => {
    const copies = iconCopies();
    expect(copies.length).toBeGreaterThan(1);
    expect(copies.filter((copy) => copy.vendored !== copy.upstream).map((copy) => copy.file)).toEqual([]);
  });
});
