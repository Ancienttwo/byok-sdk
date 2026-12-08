import { expect, test } from "nsh/test";
import type { RoleLocale } from "../../../../../src/host/conversation/catalog.ts";
import { financeMissingValues, financeTables, rebased, relativeChange } from "./data.ts";
import { formatPercentChange } from "./format.ts";
import { FINANCE_FIXTURES, financeFixture } from "./goldens.ts";
import { LABELS } from "./labels.ts";

const LOCALES = ["en", "zh-Hans", "zh-Hant"] as const satisfies readonly RoleLocale[];

/** The chrome comes from the labels, so the expectations hold the numbers and how a cell is put together. */
const L = LABELS.en;
const C = L.columns;
const row = (...cells: string[]) => cells.join(" | ");
const title = (...parts: string[]) => parts.join(" · ");
const FY2025 = `${L.periods.FY} 2025-12-31`;
const FY2024 = `${L.periods.FY} 2024-12-31`;
const subject = (company: string) => L.qualified(company, L.subject);

/** One Data table as text: its title, then its header, then its rows. */
function lines(name: string, locale: RoleLocale = "en", index = 0): string[] {
  const model = financeTables(financeFixture(name), locale)[index];
  if (model === undefined) throw new Error(`${name} has no table ${index}`);
  return [model.title, ...[model.header, ...model.rows].map((cells) => row(...cells.map((cell) => cell.text)))];
}

const cell = (name: string, at: number, column: number) => lines(name)[at + 2]!.split(" | ")[column];

test("every finance fixture has a Data table in each locale, with a cell for each column", () => {
  for (const locale of LOCALES) {
    for (const name of FINANCE_FIXTURES) {
      const tables = financeTables(financeFixture(name), locale);
      expect(tables.length > 0).toBe(true);
      for (const { header, rows } of tables) {
        for (const cells of rows) expect(cells.length).toBe(header.length);
      }
    }
  }
});

test("each finance component's Data table holds its snapshot's numbers", () => {
  expect(lines("w01").slice(0, 2)).toEqual([
    title("FY2025 vs FY2024", L.reports.income_statement, "HKD"), row(C.metric, FY2025, FY2024, C.change),
  ]);
  expect(lines("w01").slice(2).map((cells) => cells.split(" | ")[0])).toEqual(["Revenue", "Net income attributable to parents", "Gross margin"]);
  expect(lines("w01")[4]).toBe(row("Gross margin", "39.29%", "37.93%", `▲ +1.36${L.points}`));
  expect(lines("new metrics in a single period").slice(1)).toEqual([
    row(C.metric, FY2025, C.previous, C.change), row("EBITDA", "1M", "", ""), row("Headcount", "2", "", ""),
  ]);

  expect(lines("w02").slice(0, 2)).toEqual([
    title("Statement lines, FY2025 vs FY2024", L.reports.income_statement, "HKD"), row(C.metric, FY2025, FY2024),
  ]);
  expect(lines("w02")).toHaveLength(7);
  expect(lines("same date with distinct period types")[1]).toBe(row(C.metric, FY2025, `${L.periods.H1} 2025-12-31`));

  expect(lines("w03").slice(0, 2)).toEqual([title("Revenue and net income, five years", "HKD"), row(C.periodEnd, C.revenue, C.parentNetIncome)]);
  expect(lines("w03")[3]).toBe(row("2022-12-31", "39.48B", "−1.24B"));
  expect(lines("financial_trend with a gap").slice(2)).toEqual([row("2021-12-31", "36.12B", "")]);

  // OHLCV only: the chart computes its indicators (ADR-061 D5).
  expect(lines("w04")[1]).toBe(row(C.date, C.open, C.high, C.low, C.close, C.volume));
  expect(lines("w04")).toHaveLength(122);
  expect(cell("price without open", 0, 1)).toBe("");
  expect(cell("price without volume", 0, 5)).toBe("");

  expect(lines("w05").slice(0, 2)).toEqual([title("Daily close, nine months", "HKD"), row(C.date, C.close)]);
  expect(lines("w05")).toHaveLength(182);
  expect(lines("w05 rev 2")).toHaveLength(183);

  expect(lines("w06")[1]).toBe(row(C.date, "HBLH", "KWNE", L.qualified("Sample HK Composite", L.benchmark)));
  expect(lines("w06")[2]!.split(" | ").slice(1)).toEqual(["• ±0%", "• ±0%", "• ±0%"]);
  expect(cell("w06", 41, 3)).toBe("");
  expect(lines("six relative series")[3]!.split(" | ").slice(1)).toEqual(["• ±0%", "▲ +1%", "▲ +2%", "▲ +3%", "▲ +4%", "▲ +5%"]);

  expect(lines("w07").slice(1, 3)).toEqual([row(C.holder, C.heldPercent, C.heldShares), row("Harbour Family Trust", "32.15%", "1.29B")]);
  expect(lines("w07", "en", 1)).toEqual([
    title("Top five holders", L.summary), row(C.item, C.value), row(L.totalHolders, "18.64K"), row(L.freeFloat, "47.8%"),
  ]);
  expect(lines("shareholding without rows")).toHaveLength(2);

  const peerHeader = row(C.company, "Return on equity", "P/E (TTM)", "Dividend yield");
  expect(lines("w08")[1]).toBe(peerHeader);
  expect(lines("w08")[2]).toBe(row(subject("HBLH · Harbourline Holdings"), "14.2%", "11.4×", "4.35%"));
  expect(lines("w08")[5]).toBe(row("TMSQ · Tamsui Quay", "−2.4%", "", "0%"));
  expect(lines("peers without currency")[1]).toBe(peerHeader);
  expect(lines("per-share values without a unit").slice(1)).toEqual([
    row(C.company, L.qualified("Earnings per share", "HKD")), row(subject("HBLH · Harbourline Holdings"), "1.23"),
  ]);

  expect(lines("w09")[1]).toBe(row(C.metric, ...["HBLH", "KWNE", "PRLR", "TMSQ"].map((code) => L.qualified(code, "HKD"))));
  expect(lines("mixed currencies in a table")[1]).toBe(row(C.metric, L.qualified("HBLH", "HKD"), L.qualified("TMSQ", "TWD")));

  expect(lines("w11")).toHaveLength(7);
  expect(lines("w11")[2]).toBe(
    row("2026-12-12", L.events.dividend, "Interim dividend", "HK$0.42 per share; ex-date 2026-12-12, payable 2027-01-08"),
  );
  expect(lines("new event types and optional terms").slice(2).map((cells) => cells.split(" | ")[1])).toEqual([
    L.events.consolidation, L.events.announcement, L.events.other,
  ]);
  expect(lines("new event types and optional terms")[3]).toBe(row("2026-10-12", L.events.announcement, "Company announcement", ""));
  expect(lines("event_timeline without rows")).toHaveLength(2);

  expect(lines("w14")[2]).toBe(row("HBLH", "Harbourline Holdings", "▲ +2.31%", "Interim dividend declared"));
  expect(lines("w14")[6]).toBe(row("LNTU", "Lantau Utilities", "• ±0%", "No news"));
  expect(cell("watchlist row without a sparkline", 0, 2)).toBe("");
  expect(lines("change_list without rows")).toHaveLength(2);
});

test("a metric label stays as the data tool wrote it in every locale, and the chrome follows the locale", () => {
  const labelsOf = (locale: RoleLocale) => lines("w01", locale).slice(2).map((cells) => cells.split(" | ")[0]);
  for (const locale of ["zh-Hans", "zh-Hant"] as const) {
    expect(labelsOf(locale)).toEqual(labelsOf("en"));
    expect(lines("w01", locale)[1]).not.toBe(lines("w01", "en")[1]);
  }
});

test("a metric_table row carries its usual date, unless it is the snapshot's, and an odd cell its own", () => {
  const dated = (value: string, date: string) => L.qualified(value, L.cellAsOf(date));
  const rows = lines("w09").slice(2);
  // market_cap is on the snapshot's date except TMSQ's (2026-11-20); the statements are FY2025 except TMSQ's half year.
  expect(rows[0]).toBe(row("Market capitalization", "152.8B", "64.3B", "38.9B", dated("11.2B", "2026-11-20")));
  expect(rows[1]).toBe(row(dated("Revenue", "2025-12-31"), "48.21B", "22.65B", "17.48B", dated("6.93B", "2025-06-30")));
  expect(rows[5]).toBe(row("P/E (TTM)", "11.4×", "16.9×", "13.2×", ""));
  // For CSV: an undated cell holds its unscaled number, a dated one stays text, a missing one has none.
  const values = financeTables(financeFixture("w09"), "en")[0]!.rows.map((cells) => cells.map((cell) => cell.value));
  expect(values[5]).toEqual([undefined, 11.4, 16.9, 13.2, undefined]);
  expect(values[1]!.slice(1).map((value) => typeof value)).toEqual(["number", "number", "number", "undefined"]);
  expect(values[0]![4]).toBeUndefined();
});

test("a metric_table cell on the snapshot's date is still dated in a row of another date", () => {
  const item = financeFixture("w09");
  if (item.component !== "metric_table") throw new Error("w09 is a metric_table");
  const revenue = item.snapshot.cells.revenue!;
  const odd = { ...item, snapshot: { ...item.snapshot, cells: { ...item.snapshot.cells, revenue: { ...revenue, TMSQ: { value: 6930, asOf: item.snapshot.asOf } } } } };
  const cells = financeTables(odd, "en")[0]!.rows[1]!;
  expect(cells[4]!.text).toBe(L.qualified("6.93B", L.cellAsOf(item.snapshot.asOf)));
});

test("the gap count of price_trend counts its null open, high, low and volume, and the other rules stay", () => {
  const counts = (names: readonly string[]) => names.map((name) => financeMissingValues(financeFixture(name)));
  expect(counts(["w04", "price without open", "price without high", "price without low", "price without volume"])).toEqual([0, 1, 1, 1, 1]);
  expect(counts(["w06", "financial_trend with a gap", "w05"])).toEqual([3, 1, 0]);
});

test("a relative_trend move too small for two decimals keeps its direction and shows as a change", () => {
  const item = financeFixture("six relative series");
  if (item.component !== "relative_trend") throw new Error("six relative series is not a relative_trend");
  const gain = [100, 100.004];
  const loss = [100, 99.996];
  const tiny = {
    ...item,
    snapshot: {
      ...item.snapshot,
      series: [{ name: "Gain", role: "subject" as const, values: gain }, { name: "Loss", role: "subject" as const, values: loss }],
    },
  };
  expect([rebased(gain, 1).value! > 0, rebased(loss, 1).value! < 0]).toEqual([true, true]);
  expect([relativeChange(gain, 1, "en").direction, relativeChange(loss, 1, "en").direction]).toEqual(["up", "down"]);
  expect(financeTables(tiny, "en")[0]!.rows[1]!.map((cell) => cell.text).slice(1)).toEqual(["▲ +0.004%", "▼ −0.004%"]);
});

test("a finite relative_trend gain stays finite in the Data table when display rounding overflows", () => {
  const item = financeFixture("six relative series");
  if (item.component !== "relative_trend") throw new Error("six relative series is not a relative_trend");
  const values = [1, 1.79769e306];
  const large = {
    ...item,
    snapshot: {
      ...item.snapshot,
      series: [{ name: "Gain", role: "subject" as const, values }],
    },
  };
  const { value: change } = rebased(values, 1);
  expect(Number.isFinite(change)).toBe(true);
  expect(financeTables(large, "en")[0]!.rows[1]![1]!.text).toBe(formatPercentChange(change).text);
});

for (const { step, values, direction, mark } of [
  { step: "the ratio", values: [1e-10, 1e300], direction: "up", mark: "▲ +" },
  { step: "multiplication by 100", values: [1, -1e307], direction: "down", mark: "▼ −" },
]) {
  test(`a relative_trend change stays out of the plot when ${step} overflows`, () => {
    const item = financeFixture("six relative series");
    if (item.component !== "relative_trend") throw new Error("six relative series is not a relative_trend");
    const overflow = {
      ...item,
      snapshot: {
        ...item.snapshot,
        series: [{ name: "Subject", role: "subject" as const, values }],
      },
    };
    expect(rebased(values, 1).value).toBe(null);
    expect(relativeChange(values, 1, "en").direction).toBe(direction);
    expect(financeTables(overflow, "en")[0]!.rows[1]![1]!.text).toBe(`${mark} ${L.outOfRange}`);
  });
}

test("a sensitivity grid's missing base value stays blank in both Data tables, so it reads as No value", () => {
  const item = financeFixture("valuation sensitivity");
  if (item.component !== "valuation_sensitivity") throw new Error("not a sensitivity grid");
  const values = item.snapshot.values.map((cells) => [...cells]);
  values[2]![1] = null;
  const tables = financeTables({ ...item, snapshot: { ...item.snapshot, values } }, "en");
  for (const table of tables) expect(table.rows[2]![2]!.text).toBe("");
  expect(financeTables(item, "en")[0]!.rows[2]![2]!.text).toBe(L.qualified("45.5", L.baseCase));
});
