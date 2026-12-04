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
  ReportRetryRule,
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
  { name: "schema: unknown prop", build: withElements((e) => (e[1].props.color = "red")), expected: { code: "REPORT_SPEC_INVALID", field: "elements[1].props", rule: "schema" } },
  { name: "schema: leaf with children", build: withElements((e) => (e[3].children = ["margin"])), expected: { code: "REPORT_SPEC_INVALID", field: "elements[3]", rule: "schema" } },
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
  { name: "number: wrong rounding", build: withElements((e) => (e[5].props.markdown = "营业额按年增长 12.4%。")), expected: { code: "REPORT_NARRATIVE_UNSUPPORTED_NUMBER", field: "elements[5].props.markdown", token: "12.4%" } },
  { name: "number: derived value", build: withElements((e) => (e[5].props.markdown = "毛利率比增长率高 33.4 个百分点。")), expected: { code: "REPORT_NARRATIVE_UNSUPPORTED_NUMBER", field: "elements[5].props.markdown", token: "33.4" } },
  { name: "number: block not cited", build: withElements((e) => (e[5].props = { markdown: "毛利率 45.7%。", citations: ["b_revenue"] })), expected: { code: "REPORT_NARRATIVE_UNSUPPORTED_NUMBER", field: "elements[5].props.markdown", token: "45.7%" } },
  { name: "number: heading", build: withElements((e) => (e[1].props.heading = "增长 20%")), expected: { code: "REPORT_NARRATIVE_UNSUPPORTED_NUMBER", field: "elements[1].props.heading", token: "20%" } },
  { name: "number: failed block has no evidence", build: withElements((e) => (e[5].props.markdown = "毛利率 45.7%。")), evidence: { b_revenue: EVIDENCE.b_revenue!, b_margin: [] }, expected: { code: "REPORT_NARRATIVE_UNSUPPORTED_NUMBER", field: "elements[5].props.markdown", token: "45.7%" } },
];

export interface NumberCase {
  text: string;
  evidence: readonly ReportEvidenceNumber[];
  /** The first unsupported token, or null when every number is supported or exempt. */
  unsupported: string | null;
}

export const NUMBER_CASES: readonly NumberCase[] = [
  { text: "增长 12.3%", evidence: [{ value: 12.34, unit: "percent" }], unsupported: null },
  { text: "增长 12%", evidence: [{ value: 12.34, unit: "percent" }], unsupported: null },
  { text: "增长 12.35%", evidence: [{ value: 12.34, unit: "percent" }], unsupported: "12.35%" },
  { text: "毛利率 45.7%", evidence: [{ value: 0.4567, unit: "ratio" }], unsupported: null },
  { text: "下降 5.2%", evidence: [{ value: -5.21, unit: "percent" }], unsupported: null },
  { text: "变动 -5.2%", evidence: [{ value: 5.21, unit: "percent" }], unsupported: "-5.2%" },
  { text: "营业额 6,602.6亿", evidence: [{ value: 660_257_000_000, unit: "plain" }], unsupported: null },
  { text: "营业额 660.3bn", evidence: [{ value: 660_257_000_000, unit: "plain" }], unsupported: null },
  { text: "市盈率 18.2倍", evidence: [{ value: 18.24, unit: "plain" }], unsupported: null },
  { text: "市盈率 18.2x", evidence: [{ value: 18.24, unit: "plain" }], unsupported: null },
  { text: "FY25 与 1H25、Q3、H1 对比", evidence: [], unsupported: null },
  { text: "2025-06-30 与 2025年6月 与 2024年", evidence: [], unsupported: null },
  { text: "腾讯控股（00700，0700.HK）", evidence: [], unsupported: null },
  { text: "第3名，前10大股东", evidence: [], unsupported: null },
  { text: "1. 营业额\n2. 毛利", evidence: [], unsupported: null },
  { text: "占比 <0.01%", evidence: [], unsupported: null },
  { text: "1 只标的", evidence: [], unsupported: null },
  { text: "共 5 只标的", evidence: [], unsupported: "5" },
  { text: "增长率之差 3.1%", evidence: [{ value: 12.3, unit: "percent" }, { value: 9.2, unit: "percent" }], unsupported: "3.1%" },
  // English prose: a number followed by a word still needs evidence.
  { text: "There were 999 customers", evidence: [], unsupported: "999" },
  // A count of periods is exempt (O12), so `5 months` needs no evidence.
  { text: "Revenue grew for 5 months", evidence: [], unsupported: null },
  { text: "Margins held at 45.7 percent", evidence: [], unsupported: "45.7" },
  { text: "Sales of 3.2 m units", evidence: [{ value: 3_200_000, unit: "plain" }], unsupported: null },
  { text: "The 5months and FY25 labels", evidence: [], unsupported: null },
  // Chinese dates with spaces, and day ranges (month 1–12, day 1–31).
  { text: "10 月 12 日触及区间低点", evidence: [], unsupported: null },
  { text: "2025 年 10 月 12 日与 2025 年 6 月", evidence: [], unsupported: null },
  { text: "11 月 18–19 日、11月18-19日、11 月 18 至 19 日、11月18日至19日", evidence: [], unsupported: null },
  // Not dates, but each number is followed by a period word, so both are exempt as period counts (O12).
  { text: "13 月 12 日", evidence: [], unsupported: null },
  { text: "10 月 32 日", evidence: [], unsupported: null },
  { text: "13 月 12 日营收 9.9%", evidence: [], unsupported: "9.9%" },
  // 百万 and English scale words.
  { text: "FY2021 的 13,900 百万港元", evidence: [{ value: 13_900_000_000, unit: "plain" }], unsupported: null },
  { text: "Revenue of HKD 13,900 million", evidence: [{ value: 13_900_000_000, unit: "plain" }], unsupported: null },
  { text: "Revenue of HKD 13.9 billion", evidence: [{ value: 13_900_000_000, unit: "plain" }], unsupported: null },
  { text: "Volume of 2,150 thousand shares", evidence: [{ value: 2_150_000, unit: "plain" }], unsupported: null },
  { text: "FY2021 的 13,901 百万港元", evidence: [{ value: 13_900_000_000, unit: "plain" }], unsupported: "13,901 百万" },
  { text: "Revenue of HKD 13,900 million", evidence: [{ value: 13_900, unit: "plain" }], unsupported: "13,900 million" },
  // A unit word is whole: `millions` is a word after a bare number.
  { text: "Used by 5 millions of users", evidence: [{ value: 5, unit: "plain" }], unsupported: null },
  { text: "Used by 5 millions of users", evidence: [{ value: 5_000_000, unit: "plain" }], unsupported: "5" },
  // English month-name dates and day ranges.
  { text: "Shares fell on Oct 12 and Nov 18–19, then on 3 December and 18-19 Sept.", evidence: [], unsupported: null },
  { text: "Results on October 30, 2025 and Mar. 5 to 6", evidence: [], unsupported: null },
  { text: "Oct 32 is not a date", evidence: [], unsupported: "32" },
  { text: "May 2025 guidance of 12", evidence: [], unsupported: "12" },
  // `mn` is a scale word like `m`.
  { text: "Revenue of HKD 13,900mn", evidence: [{ value: 13_900_000_000, unit: "plain" }], unsupported: null },
  { text: "Revenue of HKD 13,901 mn", evidence: [{ value: 13_900_000_000, unit: "plain" }], unsupported: "13,901 mn" },
  { text: "The 5 mnemonic rules", evidence: [], unsupported: "5" },
  // A scale word written once after a list or chain applies to every bare number in it.
  { text: "FY2021 至 FY2025 分别为 13,900、14,870、17,480 百万港元", evidence: [{ value: 13_900_000_000, unit: "plain" }, { value: 14_870_000_000, unit: "plain" }, { value: 17_480_000_000, unit: "plain" }], unsupported: null },
  { text: "Revenue rose from 13.90 → 14.87 → 17.48bn", evidence: [{ value: 13_900_000_000, unit: "plain" }, { value: 14_870_000_000, unit: "plain" }, { value: 17_480_000_000, unit: "plain" }], unsupported: null },
  { text: "Revenue of 13.9 to 17.48bn", evidence: [{ value: 13_900_000_000, unit: "plain" }, { value: 17_480_000_000, unit: "plain" }], unsupported: null },
  { text: "分别为 13,901、17,480 百万港元", evidence: [{ value: 13_900_000_000, unit: "plain" }, { value: 17_480_000_000, unit: "plain" }], unsupported: "13,901" },
  { text: "Revenue 13,900 and 17,480 百万港元", evidence: [{ value: 13_900_000_000, unit: "plain" }, { value: 17_480_000_000, unit: "plain" }], unsupported: "13,900" },
  { text: "单位：百万港元；营收 13,900", evidence: [{ value: 13_900_000_000, unit: "plain" }], unsupported: "13,900" },
  { text: "Margin 37.93% → 39.29 and 13,900 百万", evidence: [{ value: 37.93, unit: "percent" }, { value: 39.29, unit: "percent" }, { value: 13_900_000_000, unit: "plain" }], unsupported: null },
  // A count of periods is exempt in any text (ADR-056 §5 O12); integers only.
  { text: "60-session share-price performance", evidence: [], unsupported: null },
  { text: "近 60 个交易日，30 days, 12 个月, 4 quarters, 5 years, 2 周", evidence: [], unsupported: null },
  { text: "近 60 个交易日营业额按年增长 12.3%", evidence: [{ value: 12.34, unit: "percent" }], unsupported: null },
  { text: "Over the 60 sessions to 2026-11-27, and 60 trading sessions", evidence: [], unsupported: null },
  { text: "的60个交易日里，近 **60** 个交易日", evidence: [], unsupported: null },
  { text: "Over 2.5 years", evidence: [], unsupported: "2.5" },
  { text: "Down -3 days", evidence: [], unsupported: "-3" },
  { text: "There were 60 customers", evidence: [], unsupported: "60" },
  // A verb of change before 至 joins a list, and Markdown emphasis does not break one.
  { text: "净利润由 980 增至 1520 百万港元", evidence: [{ value: 980_000_000, unit: "plain" }, { value: 1_520_000_000, unit: "plain" }], unsupported: null },
  { text: "经营现金流由 9,310 降至 8,904 百万港元", evidence: [{ value: 9_310_000_000, unit: "plain" }, { value: 8_904_000_000, unit: "plain" }], unsupported: null },
  { text: "收入自 **13,900** 增至 **17,480** 百万港元", evidence: [{ value: 13_900_000_000, unit: "plain" }, { value: 17_480_000_000, unit: "plain" }], unsupported: null },
  { text: "收入自 **13,900** 至 **17,480** 百万港元", evidence: [{ value: 13_900_000_000, unit: "plain" }, { value: 17_480_000_000, unit: "plain" }], unsupported: null },
  { text: "收入 **17,480** 百万港元", evidence: [{ value: 17_480_000_000, unit: "plain" }], unsupported: null },
  { text: "收入自 **13,901** 增至 **17,480** 百万港元", evidence: [{ value: 13_900_000_000, unit: "plain" }, { value: 17_480_000_000, unit: "plain" }], unsupported: "13,901" },
  { text: "由 980 增加到 1520 百万港元", evidence: [{ value: 980_000_000, unit: "plain" }, { value: 1_520_000_000, unit: "plain" }], unsupported: "980" },
  // Month/day dates.
  { text: "股价自 9/7 的 14.70 回落至 10/2 低点，11/27 收盘", evidence: [{ value: 14.7, unit: "plain" }], unsupported: null },
  { text: "13/7 与 9/32 不是日期", evidence: [], unsupported: "13" },
  { text: "比例 1/2.5 与 2025/06/30", evidence: [], unsupported: "1" },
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
