/**
 * Golden fixtures for `dynamic_report.v1` (L1), published as
 * `@byok-sdk/protocol/report-layout/testing`. Every host that implements L1
 * runs these unchanged: one valid report, one invalid sample per spec rule,
 * the number allow-list cases, and the single-block retry scenario (one block
 * ready, one failed on its first attempt, retry only the failed one).
 *
 * TEST USE ONLY. Import this entry from test code, never from runtime code.
 * It is a separate entry point that no runtime entry imports, so it never
 * reaches a runtime bundle. This module is the single copy of the fixtures:
 * hosts import it rather than keeping their own.
 */
import type {
  ReportBlockAttempt,
  ReportEvidenceNumber,
  ReportLayoutError,
  ReportLayoutSpec,
  ReportPatchError,
  ReportPatchOp,
  ReportPayload,
  ReportRetryRule,
  ReportRevConflict,
} from "./report-layout.js";

const DIGEST_A = "a".repeat(64);
const DIGEST_B = "b".repeat(64);

/** Two blocks under one grid, with a narrative citing both. */
export const VALID_SPEC: ReportLayoutSpec = {
  schemaVersion: "dynamic_report.v1",
  root: "root",
  elements: [
    { id: "root", type: "report_root", props: { title: "腾讯控股 FY25 盈利概览", layout: "report" }, children: ["profit"] },
    // A count of periods in text that cites no block is exempt.
    { id: "profit", type: "section", props: { heading: "盈利", description: "近 60 个交易日与 FY25 年报" }, children: ["blocks", "reading"] },
    { id: "blocks", type: "grid", props: { columns: 2 }, children: ["revenue", "margin"] },
    { id: "revenue", type: "data_block", props: { blockId: "b_revenue", emphasis: "primary" } },
    { id: "margin", type: "data_block", props: { blockId: "b_margin", emphasis: "compact" } },
    {
      id: "reading",
      type: "narrative",
      props: {
        markdown: "腾讯控股（00700）2025年营业额按年增长 12.3%，毛利率 45.7%，营业额约 6,603亿。",
        citations: ["b_revenue", "b_margin"],
      },
    },
  ],
  blocks: [
    { blockId: "b_revenue", kind: "statement_chart", binding: { opaque: "host binding for revenue" } },
    { blockId: "b_margin", kind: "metric_compare", binding: { opaque: "host binding for margin" } },
  ],
};

/**
 * The golden spec with a filter bar under the root: the margin block shows only for the full year. Elements 0 to 5 are
 * those of `VALID_SPEC`, so its cases keep their fields; the bar is element 6.
 */
export const FILTERED_SPEC: ReportLayoutSpec = {
  ...VALID_SPEC,
  elements: [
    { ...VALID_SPEC.elements[0]!, children: ["filters", "profit"] } as ReportLayoutSpec["elements"][number],
    ...VALID_SPEC.elements.slice(1, 4),
    { ...VALID_SPEC.elements[4]!, visibleWhen: { filter: "period", in: ["fy"] } } as ReportLayoutSpec["elements"][number],
    VALID_SPEC.elements[5]!,
    {
      id: "filters",
      type: "filter_bar",
      props: { filters: [{ id: "period", label: "期间", options: [{ value: "fy", label: "全年" }, { value: "h1", label: "上半年" }], defaultValue: "fy" }] },
    },
  ],
};

export const SUBJECT_CODES = ["00700"] as const;

/** What the model saw for each block. */
export const EVIDENCE: Readonly<Record<string, readonly ReportEvidenceNumber[]>> = {
  b_revenue: [
    { value: 12.34, unit: "percent" },
    { value: 660_257_000_000, unit: "plain" },
  ],
  b_margin: [{ value: 0.4567, unit: "ratio" }],
};

type Mutate = (spec: ReportLayoutSpec) => unknown;

const clone = (spec: ReportLayoutSpec): ReportLayoutSpec => structuredClone(spec);
const withElements = (mutate: (elements: any[]) => void): Mutate => (spec) => {
  const next = clone(spec) as any;
  mutate(next.elements);
  return next;
};
/** A case on `FILTERED_SPEC`, whatever spec the runner passes. */
const withFilters = (mutate: (elements: any[]) => void): Mutate => () => withElements(mutate)(FILTERED_SPEC);

export interface InvalidCase {
  name: string;
  build: Mutate;
  expected: ReportLayoutError;
  /** Forbidden-term hook for this case only. */
  forbidden?: readonly string[];
  /** Evidence override for this case only. */
  evidence?: Readonly<Record<string, readonly ReportEvidenceNumber[]>>;
}

export const INVALID_CASES: readonly InvalidCase[] = [
  { name: "schema: unknown prop", build: withElements((e) => (e[1].props.color = "red")), expected: { code: "REPORT_SPEC_INVALID", rule: "schema", issues: [{ pointer: "/elements/1/props/color", problem: "unknown" }] } },
  { name: "schema: leaf with children", build: withElements((e) => (e[3].children = ["margin"])), expected: { code: "REPORT_SPEC_INVALID", rule: "schema", issues: [{ pointer: "/elements/3/children", problem: "unknown" }] } },
  {
    // A literal key keeps its dots and slashes: the pointer names the key to remove, not a nested field.
    name: "schema: literal key with a dot",
    build: withElements((e) => (e[5]["props.citations/x"] = e[5].props.citations)),
    expected: { code: "REPORT_SPEC_INVALID", rule: "schema", issues: [{ pointer: "/elements/5/props.citations~1x", problem: "unknown" }] },
  },
  {
    // Every field the schema refuses comes back at once: props fields written on the element, a wrong type, a value outside the enum.
    name: "schema: every refused field",
    build: withElements((e) => {
      e[3].emphasis = e[3].props.emphasis;
      delete e[3].props.emphasis;
      e[5].citations = e[5].props.citations;
      delete e[5].props.citations;
      e[2].props.columns = "2";
      e[4].props.emphasis = "large";
    }),
    expected: {
      code: "REPORT_SPEC_INVALID",
      rule: "schema",
      issues: [
        { pointer: "/elements/2/props/columns", problem: "value", expected: "2 | 3" },
        { pointer: "/elements/3/props/emphasis", problem: "missing", expected: '"primary" | "compact"' },
        { pointer: "/elements/3/emphasis", problem: "unknown" },
        { pointer: "/elements/4/props/emphasis", problem: "value", expected: '"primary" | "compact"' },
        { pointer: "/elements/5/props/citations", problem: "missing", expected: "array" },
        { pointer: "/elements/5/citations", problem: "unknown" },
      ],
    },
  },
  { name: "spec_bytes", build: withElements((e) => { for (let i = 0; i < 30; i += 1) e.push({ id: `pad_${i}`, type: "narrative", props: { markdown: "填".repeat(2000), citations: ["b_revenue"] } }); }), expected: { code: "REPORT_SPEC_INVALID", field: "", rule: "spec_bytes" } },
  { name: "duplicate_id", build: withElements((e) => (e[4].id = "revenue")), expected: { code: "REPORT_SPEC_INVALID", field: "elements[4].id", rule: "duplicate_id" } },
  { name: "root_not_report_root", build: (s) => ({ ...clone(s), root: "profit" }), expected: { code: "REPORT_SPEC_INVALID", field: "root", rule: "root_not_report_root" } },
  { name: "multiple_report_root", build: withElements((e) => e.push({ id: "root2", type: "report_root", props: { title: "另一个", layout: "report" }, children: ["profit"] })), expected: { code: "REPORT_SPEC_INVALID", field: "elements[6].type", rule: "multiple_report_root" } },
  { name: "unknown_child", build: withElements((e) => e[1].children.push("ghost")), expected: { code: "REPORT_SPEC_INVALID", field: "elements[1].children[2]", rule: "unknown_child" } },
  { name: "multiple_parents", build: withElements((e) => e[1].children.push("revenue")), expected: { code: "REPORT_SPEC_INVALID", field: "elements[2].children[0]", rule: "multiple_parents" } },
  { name: "cycle: child is root", build: withElements((e) => e[1].children.push("root")), expected: { code: "REPORT_SPEC_INVALID", field: "elements[1].children[2]", rule: "cycle" } },
  {
    name: "cycle: detached loop",
    build: withElements((e) => {
      e.push({ id: "loop_a", type: "section", props: { heading: "甲" }, children: ["loop_b"] });
      e.push({ id: "loop_b", type: "section", props: { heading: "乙" }, children: ["loop_a"] });
    }),
    expected: { code: "REPORT_SPEC_INVALID", field: "elements[6]", rule: "cycle" },
  },
  {
    name: "orphan",
    build: withElements((e) => {
      e.push({ id: "lost", type: "section", props: { heading: "孤儿" }, children: ["solo"] });
      e.push({ id: "solo", type: "data_block", props: { blockId: "b_revenue", emphasis: "compact" } });
    }),
    expected: { code: "REPORT_SPEC_INVALID", field: "elements[6]", rule: "orphan" },
  },
  {
    name: "depth",
    build: withElements((e) => {
      e[0].children = ["outer"];
      e.push({ id: "outer", type: "section", props: { heading: "外层" }, children: ["profit"] });
    }),
    expected: { code: "REPORT_SPEC_INVALID", field: "elements[3]", rule: "depth" },
  },
  {
    name: "tabs_child_not_tab_panel",
    build: withElements((e) => {
      e[0].children = ["profit", "switch"];
      e.push({ id: "switch", type: "tabs", props: { defaultTabId: "tab_a" }, children: ["tab_a", "solo"] });
      e.push({ id: "tab_a", type: "tab_panel", props: { label: "甲" }, children: ["solo_a"] });
      e.push({ id: "solo", type: "data_block", props: { blockId: "b_margin", emphasis: "compact" } });
      e.push({ id: "solo_a", type: "data_block", props: { blockId: "b_revenue", emphasis: "compact" } });
    }),
    expected: { code: "REPORT_SPEC_INVALID", field: "elements[6].children[1]", rule: "tabs_child_not_tab_panel" },
  },
  {
    name: "tab_panel_outside_tabs",
    build: withElements((e) => {
      e[0].children = ["profit", "panel"];
      e.push({ id: "panel", type: "tab_panel", props: { label: "甲" }, children: ["solo"] });
      e.push({ id: "solo", type: "data_block", props: { blockId: "b_revenue", emphasis: "compact" } });
    }),
    expected: { code: "REPORT_SPEC_INVALID", field: "elements[6]", rule: "tab_panel_outside_tabs" },
  },
  {
    name: "default_tab_missing",
    build: withElements((e) => {
      e[0].children = ["profit", "switch"];
      e.push({ id: "switch", type: "tabs", props: { defaultTabId: "tab_c" }, children: ["tab_a", "tab_b"] });
      e.push({ id: "tab_a", type: "tab_panel", props: { label: "甲" }, children: ["solo_a"] });
      e.push({ id: "tab_b", type: "tab_panel", props: { label: "乙" }, children: ["solo_b"] });
      e.push({ id: "solo_a", type: "data_block", props: { blockId: "b_revenue", emphasis: "compact" } });
      e.push({ id: "solo_b", type: "data_block", props: { blockId: "b_margin", emphasis: "compact" } });
    }),
    expected: { code: "REPORT_SPEC_INVALID", field: "elements[6].props.defaultTabId", rule: "default_tab_missing" },
  },
  {
    name: "grid_nested_container",
    build: withElements((e) => {
      e[0].children = ["profit", "outer_grid"];
      e.push({ id: "outer_grid", type: "grid", props: { columns: 2 }, children: ["solo", "inner"] });
      e.push({ id: "inner", type: "grid", props: { columns: 2 }, children: ["solo_a", "solo_b"] });
      e.push({ id: "solo", type: "data_block", props: { blockId: "b_revenue", emphasis: "compact" } });
      e.push({ id: "solo_a", type: "data_block", props: { blockId: "b_revenue", emphasis: "compact" } });
      e.push({ id: "solo_b", type: "data_block", props: { blockId: "b_margin", emphasis: "compact" } });
    }),
    expected: { code: "REPORT_SPEC_INVALID", field: "elements[6].children[1]", rule: "grid_nested_container" },
  },
  { name: "duplicate_block_id", build: (s) => { const n = clone(s); n.blocks.push({ ...n.blocks[0]! }); return n; }, expected: { code: "REPORT_SPEC_INVALID", field: "blocks[2].blockId", rule: "duplicate_block_id" } },
  { name: "unknown_block: data_block", build: withElements((e) => (e[4].props.blockId = "b_ghost")), expected: { code: "REPORT_SPEC_INVALID", field: "elements[4].props.blockId", rule: "unknown_block" } },
  { name: "unknown_block: citation", build: withElements((e) => (e[5].props.citations = ["b_revenue", "b_ghost"])), expected: { code: "REPORT_SPEC_INVALID", field: "elements[5].props.citations[1]", rule: "unknown_block" } },
  { name: "block_not_mounted", build: (s) => { const n = clone(s); n.blocks.push({ blockId: "b_spare", kind: "price_chart", binding: null }); return n; }, expected: { code: "REPORT_SPEC_INVALID", field: "blocks[2]", rule: "block_not_mounted" } },
  { name: "raw_html", build: withElements((e) => (e[5].props.markdown = "营业额按年增长 12.3%<script>x</script>")), expected: { code: "REPORT_SPEC_INVALID", field: "elements[5].props.markdown", rule: "raw_html" } },
  { name: "forbidden_term", build: withElements((e) => (e[5].props.markdown = "建议买入，营业额按年增长 12.3%。")), forbidden: ["建议买入"], expected: { code: "REPORT_SPEC_INVALID", field: "elements[5].props.markdown", rule: "forbidden_term" } },
  { name: "schema: visibleWhen on the root", build: withFilters((e) => (e[0].visibleWhen = { filter: "period", in: ["fy"] })), expected: { code: "REPORT_SPEC_INVALID", rule: "schema", issues: [{ pointer: "/elements/0/visibleWhen", problem: "unknown" }] } },
  { name: "filter_bar_placement", build: withFilters((e) => { e[0].children = ["profit"]; e[1].children.push("filters"); }), expected: { code: "REPORT_SPEC_INVALID", field: "elements[6]", rule: "filter_bar_placement" } },
  { name: "multiple_filter_bar", build: withFilters((e) => { e.push({ ...structuredClone(e[6]), id: "filters_2" }); e[0].children.push("filters_2"); }), expected: { code: "REPORT_SPEC_INVALID", field: "elements[7]", rule: "multiple_filter_bar" } },
  { name: "duplicate_filter_id", build: withFilters((e) => e[6].props.filters.push(structuredClone(e[6].props.filters[0]))), expected: { code: "REPORT_SPEC_INVALID", field: "elements[6].props.filters[1].id", rule: "duplicate_filter_id" } },
  { name: "duplicate_filter_value", build: withFilters((e) => (e[6].props.filters[0].options[1].value = "fy")), expected: { code: "REPORT_SPEC_INVALID", field: "elements[6].props.filters[0].options[1].value", rule: "duplicate_filter_value" } },
  { name: "default_filter_value_missing", build: withFilters((e) => (e[6].props.filters[0].defaultValue = "q3")), expected: { code: "REPORT_SPEC_INVALID", field: "elements[6].props.filters[0].defaultValue", rule: "default_filter_value_missing" } },
  { name: "visible_when_unknown_filter", build: withFilters((e) => (e[4].visibleWhen.filter = "market")), expected: { code: "REPORT_SPEC_INVALID", field: "elements[4].visibleWhen.filter", rule: "visible_when_unknown_filter" } },
  { name: "visible_when_unknown_value", build: withFilters((e) => (e[4].visibleWhen.in = ["fy", "q3"])), expected: { code: "REPORT_SPEC_INVALID", field: "elements[4].visibleWhen.in[1]", rule: "visible_when_unknown_value" } },
  { name: "visibleWhen without a filter bar", build: withElements((e) => (e[4].visibleWhen = { filter: "period", in: ["fy"] })), expected: { code: "REPORT_SPEC_INVALID", field: "elements[4].visibleWhen.filter", rule: "visible_when_unknown_filter" } },
  { name: "filter_empty_container: the root", build: withFilters((e) => (e[1].visibleWhen = { filter: "period", in: ["fy"] })), expected: { code: "REPORT_SPEC_INVALID", field: "elements[0]", rule: "filter_empty_container" } },
  { name: "filter_empty_container: a grid", build: withFilters((e) => (e[3].visibleWhen = { filter: "period", in: ["h1"] }, e[4].visibleWhen.in = ["h1"])), expected: { code: "REPORT_SPEC_INVALID", field: "elements[2]", rule: "filter_empty_container" } },
  { name: "number: filter option label", build: withFilters((e) => (e[6].props.filters[0].options[1].label = "增长 20%")), expected: { code: "REPORT_NARRATIVE_UNSUPPORTED_NUMBER", field: "elements[6].props.filters[0].options[1].label", token: "20%" } },
  { name: "number: wrong rounding", build: withElements((e) => (e[5].props.markdown = "营业额按年增长 12.4%。")), expected: { code: "REPORT_NARRATIVE_UNSUPPORTED_NUMBER", field: "elements[5].props.markdown", token: "12.4%" } },
  { name: "number: derived value", build: withElements((e) => (e[5].props.markdown = "毛利率比增长率高 33.4 个百分点。")), expected: { code: "REPORT_NARRATIVE_UNSUPPORTED_NUMBER", field: "elements[5].props.markdown", token: "33.4" } },
  { name: "number: block not cited", build: withElements((e) => (e[5].props = { markdown: "毛利率 45.7%。", citations: ["b_revenue"] })), expected: { code: "REPORT_NARRATIVE_UNSUPPORTED_NUMBER", field: "elements[5].props.markdown", token: "45.7%" } },
  { name: "number: period count in cited text", build: withElements((e) => (e[5].props.markdown = "近 60 个交易日营业额按年增长 12.3%。")), expected: { code: "REPORT_NARRATIVE_UNSUPPORTED_NUMBER", field: "elements[5].props.markdown", token: "60" } },
  { name: "number: heading", build: withElements((e) => (e[1].props.heading = "增长 20%")), expected: { code: "REPORT_NARRATIVE_UNSUPPORTED_NUMBER", field: "elements[1].props.heading", token: "20%" } },
  { name: "number: failed block has no evidence", build: withElements((e) => (e[5].props.markdown = "毛利率 45.7%。")), evidence: { b_revenue: EVIDENCE.b_revenue!, b_margin: [] }, expected: { code: "REPORT_NARRATIVE_UNSUPPORTED_NUMBER", field: "elements[5].props.markdown", token: "45.7%" } },
];

export interface NumberCase {
  text: string;
  evidence: readonly ReportEvidenceNumber[];
  /** Whether the text cites blocks (`narrative`, `callout`) or cites none (titles, headings, descriptions, tab labels). */
  cited: boolean;
  /** The first unsupported token, or null when every number is supported or exempt. */
  unsupported: string | null;
}

export const NUMBER_CASES: readonly NumberCase[] = [
  { text: "增长 12.3%", evidence: [{ value: 12.34, unit: "percent" }], cited: true, unsupported: null },
  { text: "增长 12%", evidence: [{ value: 12.34, unit: "percent" }], cited: true, unsupported: null },
  { text: "增长 12.35%", evidence: [{ value: 12.34, unit: "percent" }], cited: true, unsupported: "12.35%" },
  { text: "毛利率 45.7%", evidence: [{ value: 0.4567, unit: "ratio" }], cited: true, unsupported: null },
  { text: "下降 5.2%", evidence: [{ value: -5.21, unit: "percent" }], cited: true, unsupported: null },
  { text: "变动 -5.2%", evidence: [{ value: 5.21, unit: "percent" }], cited: true, unsupported: "-5.2%" },
  { text: "营业额 6,602.6亿", evidence: [{ value: 660_257_000_000, unit: "plain" }], cited: true, unsupported: null },
  { text: "营业额 660.3bn", evidence: [{ value: 660_257_000_000, unit: "plain" }], cited: true, unsupported: null },
  { text: "市盈率 18.2倍", evidence: [{ value: 18.24, unit: "plain" }], cited: true, unsupported: null },
  { text: "市盈率 18.2x", evidence: [{ value: 18.24, unit: "plain" }], cited: true, unsupported: null },
  { text: "FY25 与 1H25、Q3、H1 对比", evidence: [], cited: true, unsupported: null },
  { text: "2025-06-30 与 2025年6月 与 2024年", evidence: [], cited: true, unsupported: null },
  { text: "腾讯控股（00700，0700.HK）", evidence: [], cited: true, unsupported: null },
  { text: "第3名，前10大股东", evidence: [], cited: true, unsupported: null },
  { text: "1. 营业额\n2. 毛利", evidence: [], cited: true, unsupported: null },
  { text: "占比 <0.01%", evidence: [], cited: true, unsupported: null },
  { text: "1 只标的", evidence: [], cited: true, unsupported: null },
  { text: "共 5 只标的", evidence: [], cited: true, unsupported: "5" },
  { text: "增长率之差 3.1%", evidence: [{ value: 12.3, unit: "percent" }, { value: 9.2, unit: "percent" }], cited: true, unsupported: "3.1%" },
  { text: "Shares fell 4.4%", evidence: [{ value: 100, unit: "plain" }, { value: 95.6, unit: "plain" }], cited: true, unsupported: "4.4%" },
  { text: "约为上年的 2.4 倍", evidence: [{ value: 12, unit: "plain" }, { value: 5, unit: "plain" }], cited: true, unsupported: "2.4 倍" },
  { text: "Revenue grew at roughly 5.9% CAGR", evidence: [{ value: 100, unit: "plain" }, { value: 125.8, unit: "plain" }], cited: true, unsupported: "5.9%" },
  // English prose: a number followed by a word still needs evidence.
  { text: "There were 999 customers", evidence: [], cited: true, unsupported: "999" },
  { text: "Revenue grew for 5 months", evidence: [], cited: true, unsupported: "5" },
  { text: "Revenue grew for 5 months", evidence: [{ value: 5, unit: "plain" }], cited: true, unsupported: null },
  { text: "Margins held at 45.7 percent", evidence: [], cited: true, unsupported: "45.7" },
  { text: "Sales of 3.2 m units", evidence: [{ value: 3_200_000, unit: "plain" }], cited: true, unsupported: null },
  { text: "The 5months and FY25 labels", evidence: [], cited: true, unsupported: null },
  // Chinese months and dates with spaces (month 1–12, day 1–31).
  { text: "11 月走高，10月回落", evidence: [], cited: true, unsupported: null },
  { text: "13 月", evidence: [], cited: true, unsupported: "13" },
  { text: "12 个月", evidence: [], cited: true, unsupported: "12" },
  { text: "10 月 12 日触及区间低点", evidence: [], cited: true, unsupported: null },
  { text: "2025 年 10 月 12 日与 2025 年 6 月", evidence: [], cited: true, unsupported: null },
  { text: "11 月 18–19 日、11月18-19日、11 月 18 至 19 日、11月18日至19日", evidence: [], cited: true, unsupported: null },
  { text: "10 月中旬、10月上旬、2025 年 10月下旬", evidence: [], cited: true, unsupported: null },
  { text: "收盘价在 11 月初触及高点，11月底回落，10 月末与 2025 年 12 月末持平", evidence: [], cited: true, unsupported: null },
  { text: "13 月 12 日", evidence: [], cited: true, unsupported: "13" },
  { text: "10 月 32 日", evidence: [], cited: true, unsupported: "10" },
  { text: "13 月中旬", evidence: [], cited: true, unsupported: "13" },
  { text: "13 月初", evidence: [], cited: true, unsupported: "13" },
  { text: "5.10 月中旬", evidence: [{ value: 5, unit: "plain" }], cited: true, unsupported: "5.10" },
  // 百万 and English scale words.
  { text: "FY2021 的 13,900 百万港元", evidence: [{ value: 13_900_000_000, unit: "plain" }], cited: true, unsupported: null },
  { text: "Revenue of HKD 13,900 million", evidence: [{ value: 13_900_000_000, unit: "plain" }], cited: true, unsupported: null },
  { text: "Revenue of HKD 13.9 billion", evidence: [{ value: 13_900_000_000, unit: "plain" }], cited: true, unsupported: null },
  { text: "Volume of 2,150 thousand shares", evidence: [{ value: 2_150_000, unit: "plain" }], cited: true, unsupported: null },
  { text: "FY2021 的 13,901 百万港元", evidence: [{ value: 13_900_000_000, unit: "plain" }], cited: true, unsupported: "13,901 百万" },
  { text: "Revenue of HKD 13,900 million", evidence: [{ value: 13_900, unit: "plain" }], cited: true, unsupported: "13,900 million" },
  // A unit word is whole: `millions` is a word after a bare number.
  { text: "Used by 5 millions of users", evidence: [{ value: 5, unit: "plain" }], cited: true, unsupported: null },
  { text: "Used by 5 millions of users", evidence: [{ value: 5_000_000, unit: "plain" }], cited: true, unsupported: "5" },
  // English month-name dates and day ranges.
  { text: "Shares fell on Oct 12 and Nov 18–19, then on 3 December and 18-19 Sept.", evidence: [], cited: true, unsupported: null },
  { text: "Results on October 30, 2025 and Mar. 5 to 6", evidence: [], cited: true, unsupported: null },
  { text: "Oct 32 is not a date", evidence: [], cited: true, unsupported: "32" },
  { text: "May 2025 guidance of 12", evidence: [], cited: true, unsupported: "12" },
  { text: "Shares rose in early October, peaked in mid-October and fell in late October", evidence: [], cited: true, unsupported: null },
  // `mn` is a scale word like `m`.
  { text: "Revenue of HKD 13,900mn", evidence: [{ value: 13_900_000_000, unit: "plain" }], cited: true, unsupported: null },
  { text: "Revenue of HKD 13,901 mn", evidence: [{ value: 13_900_000_000, unit: "plain" }], cited: true, unsupported: "13,901 mn" },
  { text: "The 5 mnemonic rules", evidence: [], cited: true, unsupported: "5" },
  // A scale word written once after a list or chain applies to every bare number in it.
  { text: "FY2021 至 FY2025 分别为 13,900、14,870、17,480 百万港元", evidence: [{ value: 13_900_000_000, unit: "plain" }, { value: 14_870_000_000, unit: "plain" }, { value: 17_480_000_000, unit: "plain" }], cited: true, unsupported: null },
  { text: "Revenue rose from 13.90 → 14.87 → 17.48bn", evidence: [{ value: 13_900_000_000, unit: "plain" }, { value: 14_870_000_000, unit: "plain" }, { value: 17_480_000_000, unit: "plain" }], cited: true, unsupported: null },
  { text: "Revenue of 13.9 to 17.48bn", evidence: [{ value: 13_900_000_000, unit: "plain" }, { value: 17_480_000_000, unit: "plain" }], cited: true, unsupported: null },
  { text: "分别为 13,901、17,480 百万港元", evidence: [{ value: 13_900_000_000, unit: "plain" }, { value: 17_480_000_000, unit: "plain" }], cited: true, unsupported: "13,901" },
  { text: "Revenue 13,900 and 17,480 百万港元", evidence: [{ value: 13_900_000_000, unit: "plain" }, { value: 17_480_000_000, unit: "plain" }], cited: true, unsupported: "13,900" },
  { text: "单位：百万港元；营收 13,900", evidence: [{ value: 13_900_000_000, unit: "plain" }], cited: true, unsupported: "13,900" },
  { text: "Margin 37.93% → 39.29 and 13,900 百万", evidence: [{ value: 37.93, unit: "percent" }, { value: 39.29, unit: "percent" }, { value: 13_900_000_000, unit: "plain" }], cited: true, unsupported: null },
  { text: "营收由 980 增至 1,520 百万港元，利润由 120 降至 95 百万港元", evidence: [{ value: 980_000_000, unit: "plain" }, { value: 1_520_000_000, unit: "plain" }, { value: 120_000_000, unit: "plain" }, { value: 95_000_000, unit: "plain" }], cited: true, unsupported: null },
  { text: "营收由 981 增至 1,520 百万港元", evidence: [{ value: 980_000_000, unit: "plain" }, { value: 1_520_000_000, unit: "plain" }], cited: true, unsupported: "981" },
  // One trend adverb from a closed list may stand before the direction verb; any other text, such as a new subject, ends the chain.
  { text: "收入自 13,900 逐年增至 17,480 百万港元", evidence: [{ value: 13_900_000_000, unit: "plain" }, { value: 17_480_000_000, unit: "plain" }], cited: true, unsupported: null },
  { text: "收入从 13,900 一路抬到 17,480 百万港元", evidence: [{ value: 13_900_000_000, unit: "plain" }, { value: 17_480_000_000, unit: "plain" }], cited: true, unsupported: null },
  { text: "收入从 13,901 一路抬到 17,480 百万港元", evidence: [{ value: 13_900_000_000, unit: "plain" }, { value: 17_480_000_000, unit: "plain" }], cited: true, unsupported: "13,901" },
  { text: "毛利由 33.66 逐步升至 36.91 亿，利润由 120 大幅降至 95 百万", evidence: [{ value: 3_366_000_000, unit: "plain" }, { value: 3_691_000_000, unit: "plain" }, { value: 120_000_000, unit: "plain" }, { value: 95_000_000, unit: "plain" }], cited: true, unsupported: null },
  { text: "利润由 120 进一步降至 95 百万", evidence: [{ value: 120_000_000, unit: "plain" }, { value: 95_000_000, unit: "plain" }], cited: true, unsupported: null },
  { text: "收入自 13,901 逐年增至 17,480 百万港元", evidence: [{ value: 13_900_000_000, unit: "plain" }, { value: 17_480_000_000, unit: "plain" }], cited: true, unsupported: "13,901" },
  { text: "收入为 13,900 而利润增至 1,520 百万港元", evidence: [{ value: 13_900_000_000, unit: "plain" }, { value: 1_520_000_000, unit: "plain" }], cited: true, unsupported: "13,900" },
  { text: "收入为 13,900 而净利润增至 1,520 百万港元", evidence: [{ value: 13_900_000_000, unit: "plain" }, { value: 1_520_000_000, unit: "plain" }], cited: true, unsupported: "13,900" },
  { text: "收入为 13,900，净利增至 1,520 百万港元", evidence: [{ value: 13_900_000_000, unit: "plain" }, { value: 1_520_000_000, unit: "plain" }], cited: true, unsupported: "13,900" },
  { text: "收入自 13,900 逐年至 17,480 百万港元", evidence: [{ value: 13_900_000_000, unit: "plain" }, { value: 17_480_000_000, unit: "plain" }], cited: true, unsupported: "13,900" },
  // Markdown emphasis is not part of a number.
  { text: "营收自 **13,900** 至 **17,480** 百万港元，毛利率 *39.29%*", evidence: [{ value: 13_900_000_000, unit: "plain" }, { value: 17_480_000_000, unit: "plain" }, { value: 39.29, unit: "percent" }], cited: true, unsupported: null },
  { text: "Revenue of **13,901**", evidence: [{ value: 13_901_000_000, unit: "plain" }], cited: true, unsupported: "13,901" },
  // Month/day written with a slash, month 1–12 and day 1–31.
  { text: "9/7 的收盘价 14.70，12/31 为 15.10", evidence: [{ value: 14.7, unit: "plain" }, { value: 15.1, unit: "plain" }], cited: true, unsupported: null },
  { text: "13/7 的收盘价", evidence: [], cited: true, unsupported: "13" },
  // A count of periods is exempt only in text that cites no block; integers only.
  { text: "60 trading sessions of share-price performance", evidence: [], cited: false, unsupported: null },
  { text: "60-session share-price performance", evidence: [], cited: false, unsupported: null },
  { text: "近 60 个交易日，30 days, 12 个月, 4 quarters, 5 years, 2 周", evidence: [], cited: false, unsupported: null },
  { text: "近 60 个交易日", evidence: [], cited: true, unsupported: "60" },
  { text: "Over 60 sessions", evidence: [], cited: true, unsupported: "60" },
  { text: "Over 2.5 years", evidence: [], cited: false, unsupported: "2.5" },
  { text: "Down -3 days", evidence: [], cited: false, unsupported: "-3" },
  { text: "There were 60 customers", evidence: [], cited: false, unsupported: "60" },
];

/** §3.5: one block ready, one failed on its first attempt; retry only the failed one. */
export const RETRY_SCENARIO = {
  reportId: "report:turn_1:tool:3:call_compose",
  firstAttempts: {
    b_revenue: {
      attemptId: "a1",
      status: "ready",
      ref: "widget:turn_1:tool:1:call_revenue",
      snapshot: { ref: "turn_1/tool:1:call_revenue", digest: DIGEST_A },
      asOf: "2026-11-28",
    },
    b_margin: { attemptId: "a1", status: "failed", ref: "widget:turn_1:tool:2:call_margin", code: "WIDGET_SOURCE_NOT_FOUND" },
  } satisfies Record<string, ReportBlockAttempt>,
  retry: {
    blockId: "b_margin",
    attempt: {
      attemptId: "a2",
      status: "ready",
      ref: "widget:turn_1:retry:b_margin:a2",
      snapshot: { ref: "turn_1/retry:b_margin:a2", digest: DIGEST_B },
      asOf: "2026-11-20",
      staleDatasets: ["financial_statements"],
    } satisfies ReportBlockAttempt,
  },
  expectedBefore: { status: "completed", readyBlockCount: 1, degradedBlockCount: 1 },
  expectedAfter: { status: "completed", readyBlockCount: 2, degradedBlockCount: 0, asOf: "2026-11-20" },
  rejected: [
    { blockId: "b_revenue", attemptId: "a2", rule: "block_ready" },
    { blockId: "b_ghost", attemptId: "a2", rule: "unknown_block" },
    { blockId: "b_margin", attemptId: "a1", rule: "duplicate_attempt" },
    // The host could not re-run the binding: there is no attempt to append.
    { blockId: "b_margin", attemptId: null, rule: "binding_unavailable" },
  ] satisfies { blockId: string; attemptId: string | null; rule: ReportRetryRule }[],
} as const;

/** Both blocks failed: no report forms. */
export const NO_READY_ATTEMPTS: Record<string, ReportBlockAttempt> = {
  b_revenue: { attemptId: "a1", status: "unavailable", code: "SOURCE_NOT_COVERED" },
  b_margin: { attemptId: "a1", status: "failed", ref: "widget:turn_1:tool:2:call_margin", code: "WIDGET_SOURCE_NOT_FOUND" },
};

type PatchEdits = "title" | "reorder" | "addBlock" | "removeMargin" | "removeRevenue" | "reviseReading" | "optionalFields";
type ReadyAttempt = Extract<ReportBlockAttempt, { status: "ready" }>;

/** ADR-062 edits against VALID_SPEC. Append first; remove indices in descending order. */
export const PATCH_SCENARIO: Readonly<Record<PatchEdits, readonly ReportPatchOp[]> & {
  newAttempt: ReadyAttempt;
  overEnvelopeAttempt: ReadyAttempt;
  conflict: ReportRevConflict;
}> = {
  title: [{ op: "replace", path: "/elements/0/props/title", value: "Earnings overview" }],
  reorder: [{ op: "replace", path: "/elements/2/children", value: ["margin", "revenue"] }],
  addBlock: [
    { op: "add", path: "/blocks/-", value: { blockId: "b_price", kind: "price_chart", binding: { opaque: "price history" } } },
    { op: "add", path: "/elements/-", value: { id: "price", type: "data_block", props: { blockId: "b_price", emphasis: "primary" } } },
    { op: "add", path: "/elements/1/children/-", value: "price" },
    { op: "add", path: "/elements/5/props/citations/1", value: "b_price" },
  ],
  removeMargin: [
    { op: "replace", path: "/elements/1/children/0", value: "revenue" },
    { op: "remove", path: "/elements/5/props/citations/1" },
    { op: "remove", path: "/elements/4" },
    { op: "remove", path: "/elements/2" },
    { op: "remove", path: "/blocks/1" },
  ],
  removeRevenue: [
    { op: "replace", path: "/elements/1/children", value: ["margin"] },
    { op: "remove", path: "/elements/5" },
    { op: "remove", path: "/elements/3" },
    { op: "remove", path: "/elements/2" },
    { op: "remove", path: "/blocks/0" },
  ],
  reviseReading: [{
    op: "replace", path: "/elements/5/props",
    value: { markdown: "腾讯控股（00700）营业额约 6,603亿。", citations: ["b_revenue", "b_margin"] },
  }],
  optionalFields: [
    { op: "add", path: "/elements/0/props/subtitle", value: "Annual results" },
    { op: "remove", path: "/elements/0/props/subtitle" },
    { op: "add", path: "/elements/1/props/description", value: "Annual earnings" },
    { op: "remove", path: "/elements/1/props/description" },
  ],
  newAttempt: { ...RETRY_SCENARIO.retry.attempt, attemptId: "a1" },
  overEnvelopeAttempt: { ...RETRY_SCENARIO.retry.attempt, attemptId: "a1", staleDatasets: Array.from({ length: 8 }, (_, i) => String.fromCharCode(i).repeat(48)) },
  conflict: { code: "REPORT_REV_CONFLICT", expectedRev: 1, currentRev: 2 },
};

const patch = (ops: unknown[]) => ({ reportId: RETRY_SCENARIO.reportId, baseRev: 1, ops });
const invalidPatch = (rule: Exclude<ReportPatchError["rule"], "schema">, opIndex = 0) => ({
  code: "REPORT_PATCH_INVALID", rule, opIndex,
} as const);

/** One refusal per patch rule. Application failures start from VALID_SPEC. */
export const INVALID_PATCH_CASES: readonly { name: string; input: unknown; expected: ReportPatchError }[] = [
  { name: "patch bytes before schema", input: { oversize: "字".repeat(6_000) }, expected: invalidPatch("patch_bytes", -1) },
  {
    name: "operation outside the subset",
    input: patch([{ op: "move", path: "/elements/0/children/0", from: "/elements/1/children/0" }]),
    expected: {
      code: "REPORT_PATCH_INVALID", rule: "schema",
      issues: [{ pointer: "/ops/0/op", problem: "value", expected: '"add" | "remove" | "replace"' }],
    },
  },
  { name: "a block's immutable binding", input: patch([{ op: "replace", path: "/blocks/0/binding", value: {} }]), expected: invalidPatch("path_forbidden") },
  { name: "root removal", input: patch([{ op: "remove", path: "/elements/0" }]), expected: invalidPatch("root_remove_forbidden") },
  {
    name: "missing target on a later op", input: patch([...PATCH_SCENARIO.title, { op: "replace", path: "/elements/0/props/subtitle", value: "Absent" }]),
    expected: invalidPatch("path_not_found", 1),
  },
  { name: "out of bounds insertion", input: patch([{ op: "add", path: "/elements/0/children/2", value: "reading" }]), expected: invalidPatch("index_out_of_bounds") },
  {
    name: "reuse after removal in the same patch",
    input: patch([{ op: "remove", path: "/blocks/1" }, { op: "add", path: "/blocks/-", value: VALID_SPEC.blocks[1] }]),
    expected: invalidPatch("block_id_reused", 1),
  },
];

/** Long but schema-valid histories leave the current payload near its serialized byte limit. */
export function patchPayloadLimitFixture(): { payload: ReportPayload; ops: readonly ReportPatchOp[] } {
  const blocks = Array.from({ length: 8 }, (_, i) => ({ blockId: `b_${i}`, kind: "price_chart", binding: null }));
  const elements: ReportLayoutSpec["elements"] = [
    { id: "root", type: "report_root", props: { title: "Overview", layout: "report" }, children: [...blocks.map((block) => block.blockId), "reading"] },
    ...blocks.map(({ blockId }) => ({ id: blockId, type: "data_block" as const, props: { blockId, emphasis: "compact" as const } })),
    { id: "reading", type: "narrative", props: { markdown: "Price history", citations: ["b_0"] } },
  ];
  const ref = "\u0001".repeat(160);
  const records = blocks.map(({ blockId }, i) => ({
    blockId,
    attempts: [
      ...["a1", "a2", "a3"].map((attemptId) => ({ attemptId, status: "failed" as const, ref, code: "NO_DATA" })),
      {
        ...PATCH_SCENARIO.overEnvelopeAttempt, attemptId: "a4", ref,
        snapshot: { ref: String.fromCharCode(i).repeat(160), digest: DIGEST_A },
        // Identical entries across attempts keep the envelope's union small.
        staleDatasets: Array(8).fill("\u0001".repeat(48)) as string[],
      },
    ],
  }));
  return {
    payload: { schemaVersion: "dynamic_report.v1", reportId: "large", spec: { schemaVersion: "dynamic_report.v1", root: "root", elements, blocks }, blocks: records },
    ops: [{ op: "replace", path: "/elements/9/props/markdown", value: "字".repeat(2_000) }],
  };
}
