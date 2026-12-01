import { addTranslations } from "nsh/i18n";
import { expect, test } from "nsh/test";
import { ADDED, GOLDEN } from "../../../../../src/widgets/fixtures.ts";
import type { BasePropsMap, Block } from "../../../../../src/widgets/spec.ts";
import type { HostItem } from "../../../../../src/widgets/types.ts";
import en from "../../../../locales/en.json";
import gallery from "../../gallery/translations.json";
import { needsConfirmation, submittedValues, withValue, type WidgetDraft } from "./actions.ts";
import { isDrawn, loadWidgetTranslations, type ActionItem } from "./catalog.ts";
import { blockTable, dataTables, deltaText } from "./data.ts";
import { translations } from "./translations.ts";

addTranslations({ en });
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

test("each action component has a Data table of what it asks", () => {
  expect(tables("w18")).toEqual([[
    "Watchlist",
    "Action | Description",
    "Remove HBLH | Removes Harbourline Holdings (HBLH) from your default watchlist and deletes its 2 price alerts.",
  ]]);
  expect(tables("w20")[0]!.slice(0, 3)).toEqual([
    "Report frequency", "Question | Option", "How often should the report arrive? | Weekly, Monday morning",
  ]);
  const form = tables("w19")[0]!;
  expect(form[1]).toBe("Field | Options | Required | Default");
  expect(form[4]).toBe("Notify by | In-app\nDaily digest | Yes | In-app");
  expect(form[5]).toBe("Include weekend digests | Yes\nNo | — | No");
});

const ITEM = { kind: "widget", specVersion: 1, id: "w96", rev: 1, snapshot: null, state: "ready" } as const;
const SEND = { actionId: "send", label: "Send" };
const OPTIONS = ["a", "b", "c"].map((id) => ({ id, label: id }));
const VALUES = OPTIONS.map(({ id, label }) => ({ value: id, label }));
const choice = (props: Partial<BasePropsMap["choice"]>): ActionItem =>
  ({ ...ITEM, component: "choice", props: { prompt: "Pick", mode: "multi", options: OPTIONS, submit: SEND, ...props } });
const form = (fields: BasePropsMap["form"]["fields"]): ActionItem => ({ ...ITEM, component: "form", props: { fields, submit: SEND } });

test("choice values are options of the current rev, in option order and in range", () => {
  const cases: readonly [item: ActionItem, draft: WidgetDraft, values: object | null][] = [
    [choice({ mode: "single" }), {}, null],
    [choice({ mode: "single" }), { removed: true }, null],
    [choice({ mode: "single" }), { b: true, removed: true }, { choice: "b" }],
    [choice({}), {}, null],
    [choice({}), { c: true, b: false, a: true }, { choices: ["a", "c"] }],
    [choice({ min: 2 }), { a: true }, null],
    [choice({ min: 2 }), { a: true, b: true, c: true }, { choices: ["a", "b", "c"] }],
    [choice({ max: 1 }), { a: true, b: true }, null],
  ];
  for (const [item, draft, values] of cases) expect(submittedValues(item, draft)).toEqual(values);
});

test("form values hold every toggle and each select with a value, and nothing else", () => {
  const required = form([{ id: "s", type: "select", label: "S", options: VALUES, required: true }]);
  expect(submittedValues(required, {})).toBe(null);
  expect(submittedValues(required, { s: "" })).toBe(null);
  expect(submittedValues(required, { s: "removed" })).toBe(null);
  expect(submittedValues(required, { s: "b", other: "a" })).toEqual({ s: "b" });

  const optional = form([
    { id: "s", type: "select", label: "S", options: VALUES, default: "a" },
    { id: "t", type: "toggle", label: "T" },
  ]);
  expect(submittedValues(optional, {})).toEqual({ s: "a", t: false });
  expect(submittedValues(optional, { s: "removed", t: "b" })).toEqual({ s: "a", t: false });
  expect(submittedValues(optional, { s: "", t: true })).toEqual({ t: true });
});

test("a field id such as __proto__ stays an own key of the draft and of the values", () => {
  const item = form([
    { id: "__proto__", type: "select", label: "P", options: VALUES, required: true },
    { id: "constructor", type: "toggle", label: "C" },
  ]);
  expect(submittedValues(item, {})).toBe(null);
  expect(JSON.stringify(submittedValues(item, withValue({}, "__proto__", "b")))).toBe('{"__proto__":"b","constructor":false}');
});

test("confirm_action always needs a confirmation, and any other action when it is destructive or has confirm", () => {
  const action: ActionItem = { ...ITEM, component: "confirm_action", props: { description: "Runs it", action: SEND } };
  expect(submittedValues(action, {})).toEqual({});
  expect(needsConfirmation(action)).toBe(true);
  expect(needsConfirmation(choice({}))).toBe(false);
  expect(needsConfirmation(choice({ submit: { ...SEND, destructive: true } }))).toBe(true);
  expect(needsConfirmation(choice({ submit: { ...SEND, confirm: { title: "Sure?", body: "It runs now.", confirmLabel: "Run" } } }))).toBe(true);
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
