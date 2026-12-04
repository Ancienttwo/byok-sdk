import { expect, test } from "nsh/test";
import { formatDifference, formatFigure, formatPercentChange, type Comparison, type Figure } from "./format.ts";

const LOCALES = ["en", "zh-Hans", "zh-Hant"] as const;
const inEachLocale = (figure: Figure) => LOCALES.map((locale) => formatFigure(figure, locale));

test("an amount is multiplied by its unit and shortened with the locale's units", () => {
  expect(inEachLocale({ kind: "amount", value: 500, unit: "one" })).toEqual(["500", "500", "500"]);
  expect(inEachLocale({ kind: "amount", value: 5, unit: "thousand" })).toEqual(["5K", "5,000", "5,000"]);
  expect(inEachLocale({ kind: "amount", value: 2.5, unit: "ten_thousand" })).toEqual(["25K", "2.5万", "2.5萬"]);
  expect(inEachLocale({ kind: "amount", value: 1234, unit: "million" })).toEqual(["1.23B", "12.34亿", "12.34億"]);
  expect(inEachLocale({ kind: "amount", value: 15000, unit: "hundred_million" })).toEqual(["1.5T", "15,000亿", "15,000億"]);
  expect(inEachLocale({ kind: "amount", value: -250, unit: "million" })).toEqual(["−250M", "−2.5亿", "−2.5億"]);
  expect(inEachLocale({ kind: "amount", value: 1.005, unit: "thousand" }).slice(1)).toEqual(["1,005", "1,005"]);
});

test("a large count is shortened, and the rounded value picks the unit", () => {
  expect(inEachLocale({ kind: "count", value: 950 })).toEqual(["950", "950", "950"]);
  expect(inEachLocale({ kind: "count", value: 995000 })).toEqual(["995K", "99.5万", "99.5萬"]);
  expect(inEachLocale({ kind: "count", value: 999999 })).toEqual(["1M", "100万", "100萬"]);
  expect(inEachLocale({ kind: "count", value: 99999999 })).toEqual(["100M", "1亿", "1億"]);
});

test("the other kinds keep their digits and are never shortened", () => {
  expect(inEachLocale({ kind: "per_share", value: 0.0435 })).toEqual(["0.0435", "0.0435", "0.0435"]);
  expect(inEachLocale({ kind: "per_share", value: 1e-21 })).toEqual(Array(3).fill(`0.${"0".repeat(20)}1`));
  expect(inEachLocale({ kind: "per_share", value: 12345.678 })).toEqual(["12,345.678", "12,345.678", "12,345.678"]);
  expect(inEachLocale({ kind: "percent", value: 1.23 })).toEqual(["1.23%", "1.23%", "1.23%"]);
  expect(inEachLocale({ kind: "ratio", value: 23.456 })).toEqual(["23.456×", "23.456×", "23.456×"]);
  expect(inEachLocale({ kind: "days", value: 45 })).toEqual(["45 d", "45 天", "45 天"]);
});

test("a missing value shows as nothing and has no direction (ADR-056 O7)", () => {
  expect(inEachLocale({ kind: "amount", value: null, unit: "million" })).toEqual(["", "", ""]);
  expect(inEachLocale({ kind: "percent", value: undefined })).toEqual(["", "", ""]);
  for (const locale of LOCALES) {
    expect(formatDifference({ kind: "percent", current: null, previous: 1.1 }, locale)).toEqual({ direction: null, text: "" });
    expect(formatDifference({ kind: "percent", current: 1.2, previous: null }, locale)).toEqual({ direction: null, text: "" });
  }
  expect(formatPercentChange(undefined)).toEqual({ direction: null, text: "" });
});

test("an unknown kind is refused, also when its value is missing", () => {
  for (const value of [1, null]) {
    const unknown = { kind: "constructor", value, current: value, previous: 1 } as unknown as Figure & Comparison;
    for (const locale of LOCALES) {
      expect(() => formatFigure(unknown, locale)).toThrow("Unknown metric kind: constructor");
      expect(() => formatDifference(unknown, locale)).toThrow("Unknown metric kind: constructor");
    }
  }
});

test("every delta has a symbol and a sign, and a difference of percentages is in points", () => {
  expect(formatPercentChange(1.23)).toEqual({ direction: "up", text: "▲ +1.23%" });
  expect(formatPercentChange(-4)).toEqual({ direction: "down", text: "▼ −4%" });
  expect(formatPercentChange(-0)).toEqual({ direction: "flat", text: "• ±0%" });

  const points: Comparison = { kind: "percent", current: 10, previous: 12 };
  expect(formatDifference(points, "en")).toEqual({ direction: "down", text: "▼ −2 pp" });
  expect(formatDifference(points, "zh-Hans")).toEqual({ direction: "down", text: "▼ −2 个百分点" });
  expect(formatDifference(points, "zh-Hant")).toEqual({ direction: "down", text: "▼ −2 個百分點" });

  const amount: Comparison = { kind: "amount", current: 1250, previous: 1000, unit: "million" };
  expect(formatDifference(amount, "en")).toEqual({ direction: "up", text: "▲ +250M" });
  expect(formatDifference(amount, "zh-Hans")).toEqual({ direction: "up", text: "▲ +2.5亿" });
  expect(formatDifference(amount, "zh-Hant")).toEqual({ direction: "up", text: "▲ +2.5億" });
});

test("a difference keeps the decimals of its inputs, without binary noise", () => {
  expect(formatDifference({ kind: "percent", current: 1.2, previous: 1.1 }, "en")).toEqual({ direction: "up", text: "▲ +0.1 pp" });
  expect(formatDifference({ kind: "per_share", current: 1000.2, previous: 1000.1 }, "en")).toEqual({ direction: "up", text: "▲ +0.1" });
  expect(formatDifference({ kind: "per_share", current: 0.0002, previous: 0.0001 }, "en")).toEqual({ direction: "up", text: "▲ +0.0001" });
  expect(formatDifference({ kind: "per_share", current: 1.5e-7, previous: 1e-7 }, "en")).toEqual({ direction: "up", text: "▲ +0.00000005" });
});

test("a difference of values with more than 100 decimals is not rounded", () => {
  expect(formatDifference({ kind: "percent", current: 1e-101, previous: 0 }, "en")).toEqual({ direction: "up", text: `▲ +0.${"0".repeat(100)}1 pp` });
  expect(formatDifference({ kind: "percent", current: 1e-101, previous: 1e-101 }, "en")).toEqual({ direction: "flat", text: "• ±0 pp" });
});
