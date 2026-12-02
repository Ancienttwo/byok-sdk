import { expect, test } from "nsh/test";
import type { RoleLocale } from "../../../../../src/host/conversation/catalog.ts";
import { financeMissingValues, financeTables } from "./data.ts";
import { FINANCE_FIXTURES, financeFixture } from "./goldens.ts";

const LOCALES = ["en", "zh-Hans", "zh-Hant"] as const satisfies readonly RoleLocale[];

/** One Data table as text: its title, then its header, then its rows. */
function lines(name: string, locale: RoleLocale = "en", index = 0): string[] {
  const model = financeTables(financeFixture(name), locale)[index];
  if (model === undefined) throw new Error(`${name} has no table ${index}`);
  return [model.title, ...[model.header, ...model.rows].map((row) => row.map((cell) => cell.text).join(" | "))];
}

const cell = (name: string, row: number, column: number) => lines(name)[row + 2]!.split(" | ")[column];

test("every finance fixture has a Data table in each locale, with a cell for each column", () => {
  for (const locale of LOCALES) {
    for (const name of FINANCE_FIXTURES) {
      const tables = financeTables(financeFixture(name), locale);
      expect(tables.length > 0).toBe(true);
      for (const { header, rows } of tables) {
        for (const row of rows) expect(row.length).toBe(header.length);
      }
    }
  }
});

test("each finance component's Data table holds its snapshot's numbers", () => {
  expect(lines("w01").slice(0, 2)).toEqual(["FY2025 vs FY2024 · Income statement · HKD", "Metric | FY 2025-12-31 | FY 2024-12-31 | Change"]);
  expect(lines("w01").slice(2).map((row) => row.split(" | ")[0])).toEqual(["Revenue", "Net income attributable to parents", "Gross margin"]);
  expect(lines("w01")[4]).toBe("Gross margin | 39.29% | 37.93% | ▲ +1.36 pp");
  expect(lines("new metrics in a single period").slice(1)).toEqual([
    "Metric | FY 2025-12-31 | Previous | Change", "EBITDA | 1M | — | —", "Headcount | 2 | — | —",
  ]);

  expect(lines("w02").slice(0, 2)).toEqual([
    "Statement lines, FY2025 vs FY2024 · Income statement · HKD", "Metric | FY 2025-12-31 | FY 2024-12-31",
  ]);
  expect(lines("w02")).toHaveLength(7);
  expect(lines("same date with distinct period types")[1]).toBe("Metric | FY 2025-12-31 | H1 2025-12-31");

  expect(lines("w03").slice(0, 2)).toEqual(["Revenue and net income, five years · HKD", "Period end | Revenue | Net income to parent"]);
  expect(lines("w03")[3]).toBe("2022-12-31 | 39.48B | −1.24B");
  expect(lines("financial_trend with a gap").slice(2)).toEqual(["2021-12-31 | 36.12B | —"]);

  expect(lines("w04")[1]).toBe("Date | Open | High | Low | Close | Volume | MA5 | MA20");
  expect(lines("w04")).toHaveLength(122);
  expect([cell("w04", 0, 6), cell("w04", 0, 7), cell("w04", 18, 7)]).toEqual(["—", "—", "—"]);
  expect([cell("w04", 4, 6), cell("w04", 19, 7)].includes("—")).toBe(false);
  expect(cell("price without open", 0, 1)).toBe("—");
  expect(cell("price without volume", 0, 5)).toBe("—");

  expect(lines("w05").slice(0, 2)).toEqual(["Daily close, nine months · HKD", "Date | Close"]);
  expect(lines("w05")).toHaveLength(182);
  expect(lines("w05 rev 2")).toHaveLength(183);

  expect(lines("w06")[1]).toBe("Date | HBLH | KWNE | Sample HK Composite (Benchmark)");
  expect(lines("w06")[2]!.split(" | ").slice(1)).toEqual(["• ±0%", "• ±0%", "• ±0%"]);
  expect(cell("w06", 41, 3)).toBe("—");
  expect(lines("six relative series")[3]!.split(" | ").slice(1)).toEqual(["• ±0%", "▲ +1%", "▲ +2%", "▲ +3%", "▲ +4%", "▲ +5%"]);

  expect(lines("w07").slice(1, 3)).toEqual(["Holder | Held | Shares", "Harbour Family Trust | 32.15% | 1.29B"]);
  expect(lines("w07", "en", 1)).toEqual(["Top five holders · Summary", "Item | Value", "Total holders | 18.64K", "Free float | 47.8%"]);
  expect(lines("shareholding without rows")).toHaveLength(2);

  const peerHeader = "Company | Return on equity | P/E (TTM) | Dividend yield";
  expect(lines("w08")[1]).toBe(peerHeader);
  expect(lines("w08")[2]).toBe("HBLH · Harbourline Holdings (Subject) | 14.2% | 11.4× | 4.35%");
  expect(lines("w08")[5]).toBe("TMSQ · Tamsui Quay | −2.4% | — | 0%");
  expect(lines("peers without currency")[1]).toBe(peerHeader);
  expect(lines("per-share values without a unit").slice(1)).toEqual([
    "Company | Earnings per share (HKD)", "HBLH · Harbourline Holdings (Subject) | 1.23",
  ]);

  expect(lines("w09")[1]).toBe("Metric | HBLH (HKD) | KWNE (HKD) | PRLR (HKD) | TMSQ (HKD)");
  expect(lines("mixed currencies in a table")[1]).toBe("Metric | HBLH (HKD) | TMSQ (TWD)");

  expect(lines("w11")).toHaveLength(7);
  expect(lines("w11")[2]).toBe("2026-12-12 | Dividend | Interim dividend | HK$0.42 per share; ex-date 2026-12-12, payable 2027-01-08");
  expect(lines("new event types and optional terms").slice(2).map((row) => row.split(" | ")[1])).toEqual([
    "Consolidation", "Announcement", "Other",
  ]);
  expect(lines("new event types and optional terms")[3]).toBe("2026-10-12 | Announcement | Company announcement | —");
  expect(lines("event_timeline without rows")).toHaveLength(2);

  expect(lines("w14")[2]).toBe("HBLH | Harbourline Holdings | ▲ +2.31% | Interim dividend declared");
  expect(lines("w14")[6]).toBe("LNTU | Lantau Utilities | • ±0% | No news");
  expect(cell("watchlist row without a sparkline", 0, 2)).toBe("—");
  expect(lines("change_list without rows")).toHaveLength(2);
});

test("a metric label stays as the data tool wrote it in every locale, and the chrome follows the locale", () => {
  const labelsOf = (locale: RoleLocale) => lines("w01", locale).slice(2).map((row) => row.split(" | ")[0]);
  for (const locale of ["zh-Hans", "zh-Hant"] as const) {
    expect(labelsOf(locale)).toEqual(labelsOf("en"));
    expect(lines("w01", locale)[1]).not.toBe(lines("w01", "en")[1]);
  }
});

test("a metric_table cell shows its own as-of date only when it differs from its company's latest", () => {
  const rows = lines("w09").slice(2);
  // HBLH's latest date is 2026-11-27 and TMSQ's is 2026-11-20, both on market_cap.
  expect(rows[0]).toBe("Market capitalization | 152.8B | 64.3B | 38.9B | 11.2B");
  expect(rows[1]).toBe(
    "Revenue | 48.21B (as of 2025-12-31) | 22.65B (as of 2025-12-31) | 17.48B (as of 2025-12-31) | 6.93B (as of 2025-06-30)",
  );
  expect(rows[5]).toBe("P/E (TTM) | 11.4× | 16.9× | 13.2× | —");
});

test("the gap count of price_trend leaves out the moving averages' warm-up, and the other rules stay", () => {
  const counts = (names: readonly string[]) => names.map((name) => financeMissingValues(financeFixture(name)));
  expect(counts(["w04", "price without open", "price without high", "price without low", "price without volume"])).toEqual([0, 1, 1, 1, 1]);
  expect(counts(["w06", "financial_trend with a gap", "w05"])).toEqual([3, 1, 0]);
});
