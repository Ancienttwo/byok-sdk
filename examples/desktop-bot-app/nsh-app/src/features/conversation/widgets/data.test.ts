import { expect, test } from "nsh/test";
import { ADDED, GOLDEN } from "../../../../../src/widgets/fixtures.ts";
import type { Block } from "../../../../../src/widgets/spec.ts";
import type { HostItem } from "../../../../../src/widgets/types.ts";
import en from "../../../../locales/en.json";
import gallery from "../../gallery/translations.json";
import { isDrawn, loadWidgetTranslations } from "./catalog.ts";
import { blockTable, dataTables, deltaText } from "./data.ts";
import { translations } from "./translations.ts";

loadWidgetTranslations();

/** `fixtures.ts` has only type imports, so it brings no zod or validator code into the test. */
const items = new Map<string, HostItem>([...GOLDEN, ...ADDED].map(({ name, item }) => [name, item]));

/** Each table as text: its title, then its header, then its rows. */
function tables(name: string) {
  const item = items.get(name)!;
  if (!isDrawn(item)) throw new Error(`${name} is not drawn`);
  return dataTables(item).map(({ title, header, rows }) => [title, ...[header, ...rows].map((row) => row.map((cell) => cell.text).join(" | "))]);
}

const text = (block: Block) => blockTable(block).rows.map((row) => row.map((cell) => cell.text));

test("each read-only component has a Data table", () => {
  expect(tables("w13")[0]![2]).toContain("[HKEXnews](https://www.hkexnews.hk)");
  expect(tables("w25")).toEqual([["Alert defaults", "Label | Value", "Quiet hours | 22:00–08:00 HKT", "Max alerts per day | 5", "Digest time | 18:00 HKT", "Status | Active"]]);
  expect(tables("w26")[0]!.slice(0, 2)).toEqual(["Tool-call log", "Time | Tool | Rows | Latency (ms) | Cache hit"]);
  expect(tables("w26")[0]).toHaveLength(14);
  expect(tables("w15")).toEqual([["Alerts triggered today", "Item | Detail | Status"]]);
  expect(text({
    component: "list",
    props: { items: [{ title: "HBLH", detail: "16:02 HKT", status: { label: "Sent", variant: "positive" } }, { title: "KWNE" }] },
  })).toEqual([["HBLH", "16:02 HKT", "Sent"], ["KWNE", "—", "—"]]);
  expect(tables("w16")[0]!.slice(1, 3)).toEqual(["Label | Tone", "HK market closed | Muted"]);
  expect(tables("w17")).toEqual([["Data connection", "Status | Detail | Tone", "findata server reachable | Last check 2026-11-27 16:10 HKT | Positive"]]);
  expect(tables("w22")).toEqual([["Backfill", "Label | Progress | Detail", "Backfilling five years of daily bars | 35% | Step 2 of 4"]]);
  expect(tables("w24")[0]!.slice(1, 4)).toEqual([
    "Label | Value | Change | Compared with",
    "Tool calls | 14 | ▲ +3 | vs yesterday",
    "Median tool latency | 820 ms | ▼ −12% | vs last week",
  ]);
  expect(tables("w12")[0]!.at(-1)).toBe("Open in app | javascript:alert(1)");
  expect(tables("tabs within the depth limit")).toEqual([
    ["Summary: Status", "Status | Detail | Tone", "In-app card, 2 sections | — | Positive"],
    ["Summary: Progress", "Label | Progress | Detail", "Building the first issue | In progress | —"],
    ["Notes: Text", "Text", "The report reuses the widgets in this chat."],
  ]);
});

test("table cells keep their digits, and a null, left-out or inherited member shows as missing", () => {
  expect(text({
    component: "table",
    props: {
      columns: [
        { key: "n", label: "N", type: "number" }, { key: "p", label: "P", type: "percent" },
        { key: "d", label: "D", type: "date" }, { key: "constructor", label: "C", type: "text" },
      ],
      rows: [{ n: 0.00012, p: 1.23, d: "2026-11-27" }, { n: null, p: -4 }, { n: 1e-21, p: 0.30000000000000004 }],
    },
  })).toEqual([["0.00012", "1.23%", "2026-11-27", "—"], ["—", "-4%", "—", "—"], ["0.000000000000000000001", "0.30000000000000004%", "—", "—"]]);
});

test("a delta takes its sign from the direction and its unit from the spec", () => {
  expect(deltaText({ value: -4, unit: "pp", direction: "down" })).toBe("▼ −4 pp");
  expect(deltaText({ value: 0, unit: "abs", direction: "flat" })).toBe("• 0");
});

test("each widget translation has the English keys and arguments, and replaces no other key", () => {
  const english: Readonly<Record<string, string>> = translations.en;
  const argumentsIn = (value: string) => [...value.matchAll(/%\{([^}]+)\}/g)].map((match) => match[1]).sort();
  const others: object[] = [translations["zh-Hans"], translations["zh-Hant"]];
  for (const dictionary of others) {
    expect(Object.keys(dictionary).sort()).toEqual(Object.keys(english).sort());
    for (const [key, value] of Object.entries(dictionary) as [string, string][]) {
      expect(value.trim().length > 0).toBe(true);
      expect(argumentsIn(value)).toEqual(argumentsIn(english[key]!));
    }
  }
  expect(Object.keys(english).filter((key) => Object.hasOwn(en, key) || Object.hasOwn(gallery.en, key))).toEqual([]);
});
