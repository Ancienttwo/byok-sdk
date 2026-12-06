/**
 * Report fixtures for the nsh-app tests (ADR-056 D14 item 3): reports as the Host stores them, built from the golden
 * finance widgets. Test use only: `reports.fixture.tsx` and `reports.test.tsx` import it, no screen does.
 */
import type { ReportBlockAttempt, ReportEnvelope, ReportLayoutElement, ReportLayoutSpec, ReportPayload } from "@byok-sdk/protocol/report-layout";
import type { ReportItem } from "../../../../../src/host/conversation/view.ts";
import type { ReportItemId, ReportRead } from "../../../../../src/host/store/types.ts";
import { ADDED, GOLDEN } from "../../../../../src/widgets/fixtures.ts";
import type { FinanceItem } from "../../../../../src/widgets/types.ts";

const golden = (name: string) => GOLDEN.find((fixture) => fixture.name === name)!.item as FinanceItem;

/** The three widgets the blocks cite: w1 `metric_compare`, w2 `statement_chart`, w14 `change_list`. */
export const COMPARE = golden("w01");
export const STATEMENT = golden("w02");
export const WATCHLIST = golden("w14") as Extract<FinanceItem, { component: "change_list" }>;

/** The subject codes of every fixture report. */
export const SUBJECTS = ["HBLH"] as const;

const DIGEST = "d".repeat(64);
const VERSION = "dynamic_report.v1" as const;

/** The narrative and callout texts; L1 allows no number in them that the cited blocks do not show. */
export const TEXT = {
  title: "Harbourline results review",
  subtitle: "Results and the watchlist",
  results: "Results",
  reading: "Revenue and parent net income both rose year on year, and the gross margin widened.",
  cautionTitle: "Interim lines are unaudited",
  caution: "Read the interim statement lines against the annual ones only once the audited results are out.",
  notesTitle: "How to read the watchlist",
  notes: "A move is the change since the previous close; a note is what the company announced.",
} as const;

/**
 * One report of every node type, within the depth limit: a section with a two-column grid (a primary and a compact
 * block), a narrative and a caution callout; then root-level tabs with the watchlist block and an info callout.
 */
export const SPEC: ReportLayoutSpec = {
  schemaVersion: VERSION,
  root: "root",
  elements: [
    { id: "root", type: "report_root", props: { title: TEXT.title, subtitle: TEXT.subtitle, layout: "report" }, children: ["results", "watch_tabs"] },
    { id: "results", type: "section", props: { heading: TEXT.results }, children: ["figures", "reading", "caution"] },
    { id: "figures", type: "grid", props: { columns: 2 }, children: ["compare", "statement"] },
    { id: "compare", type: "data_block", props: { blockId: "b_compare", emphasis: "primary" } },
    { id: "statement", type: "data_block", props: { blockId: "b_statement", emphasis: "compact" } },
    { id: "reading", type: "narrative", props: { markdown: TEXT.reading, citations: ["b_compare", "b_statement"] } },
    { id: "caution", type: "callout", props: { tone: "caution", title: TEXT.cautionTitle, body: TEXT.caution, citations: ["b_statement"] } },
    { id: "watch_tabs", type: "tabs", props: { defaultTabId: "moves" }, children: ["moves", "notes"] },
    { id: "moves", type: "tab_panel", props: { label: "Moves" }, children: ["watch"] },
    { id: "watch", type: "data_block", props: { blockId: "b_watch", emphasis: "primary" } },
    { id: "notes", type: "tab_panel", props: { label: "Notes" }, children: ["notes_callout"] },
    { id: "notes_callout", type: "callout", props: { tone: "info", title: TEXT.notesTitle, body: TEXT.notes, citations: ["b_watch"] } },
  ],
  blocks: [
    { blockId: "b_compare", kind: "metric_compare", binding: { widgetId: COMPARE.id } },
    { blockId: "b_statement", kind: "statement_chart", binding: { widgetId: STATEMENT.id } },
    { blockId: "b_watch", kind: "change_list", binding: { widgetId: WATCHLIST.id } },
  ],
};

/** A ready attempt that pins `item` at its rev, as the default registry writes it. */
type ReadyAttempt = Extract<ReportBlockAttempt, { status: "ready" }>;
const ready = (item: { id: string; rev: number; source?: { asOf: string } }, attemptId = "a1", asOf = item.source!.asOf): ReadyAttempt => ({
  attemptId, status: "ready", ref: item.id, snapshot: { ref: `${item.id}@${item.rev}`, digest: DIGEST }, asOf,
});
const failed = (attemptId: string, ref: string): ReportBlockAttempt => ({ attemptId, status: "failed", ref, code: "DATA_TIMEOUT" });
const unavailable = (attemptId: string): ReportBlockAttempt => ({ attemptId, status: "unavailable", code: "NO_DATA" });

/** The copy that a ready attempt pins, under its snapshot ref. */
const copy = (item: { id: string; rev: number }) => ({ ref: `${item.id}@${item.rev}`, item: item as unknown as ReportRead["items"][number]["item"] });

/** A stored report with its envelope; the envelope's counts and dates are what L1 `buildReportEnvelope` writes. */
export interface ReportFixture {
  readonly item: ReportItem;
  /** What `thread.report` answers for this item; null for one this renderer never reads. */
  readonly read: ReportRead | null;
}

function report(key: ReportItemId, rev: number, payload: ReportPayload, items: ReportRead["items"]): ReportFixture {
  const attempts = payload.blocks.map((block) => block.attempts[block.attempts.length - 1]!);
  const readyAttempts = attempts.filter((attempt) => attempt.status === "ready");
  const root = payload.spec.elements.find((element) => element.id === payload.spec.root) as Extract<ReportLayoutElement, { type: "report_root" }>;
  const envelope: ReportEnvelope = {
    schemaVersion: VERSION,
    reportId: payload.reportId,
    status: readyAttempts.length > 0 ? "completed" : "failed",
    title: root.props.title,
    layout: root.props.layout,
    digest: DIGEST,
    summary: {
      subjects: [...SUBJECTS],
      blockCount: payload.blocks.length,
      readyBlockCount: readyAttempts.length,
      degradedBlockCount: payload.blocks.length - readyAttempts.length,
      asOf: readyAttempts.map((attempt) => attempt.asOf).sort()[0] ?? null,
      staleDatasets: [...new Set(readyAttempts.flatMap((attempt) => attempt.staleDatasets ?? []))].sort(),
    },
  };
  return {
    item: { kind: "report", key, rev, schemaVersion: VERSION, envelope, folded: false },
    read: { rev, payload, items },
  };
}

const payload = (reportId: string, blocks: ReportPayload["blocks"], spec: ReportLayoutSpec = SPEC): ReportPayload => ({
  schemaVersion: VERSION, reportId, spec, blocks,
});

const ALL_COPIES = [copy(COMPARE), copy(STATEMENT), copy(WATCHLIST)];

/** r1: every block ready. */
export const READY = report("r1", 1, payload("r1", [
  { blockId: "b_compare", attempts: [ready(COMPARE)] },
  { blockId: "b_statement", attempts: [ready(STATEMENT)] },
  { blockId: "b_watch", attempts: [ready(WATCHLIST)] },
]), ALL_COPIES);

/** r2 at rev 1: the statement block failed its first attempt, so it can be retried; rev 2 is the retry that worked. */
export const FAILED = [
  report("r2", 1, payload("r2", [
    { blockId: "b_compare", attempts: [ready(COMPARE)] },
    { blockId: "b_statement", attempts: [failed("a1", STATEMENT.id)] },
    { blockId: "b_watch", attempts: [ready(WATCHLIST)] },
  ]), [copy(COMPARE), copy(WATCHLIST)]),
  report("r2", 2, payload("r2", [
    { blockId: "b_compare", attempts: [ready(COMPARE)] },
    { blockId: "b_statement", attempts: [failed("a1", STATEMENT.id), ready(STATEMENT, "a2")] },
    { blockId: "b_watch", attempts: [ready(WATCHLIST)] },
  ]), ALL_COPIES),
] as const;

/** r3: the watchlist block has used its four attempts, each unavailable, so no retry is left. */
export const UNAVAILABLE = report("r3", 4, payload("r3", [
  { blockId: "b_compare", attempts: [ready(COMPARE)] },
  { blockId: "b_statement", attempts: [ready(STATEMENT)] },
  { blockId: "b_watch", attempts: [unavailable("a1"), unavailable("a2"), unavailable("a3"), unavailable("a4")] },
]), [copy(COMPARE), copy(STATEMENT)]);

/**
 * r4: the watchlist copy is one whose drawing throws: its rows have no `series`. The Host refuses such an item; it
 * stands for a renderer that cannot draw a valid one (the drawing failure of ADR-056 D8 invariant 4).
 */
const BROKEN_WATCHLIST = {
  ...WATCHLIST,
  snapshot: { ...WATCHLIST.snapshot, items: WATCHLIST.snapshot.items.map(({ code, name, changePercent, note }) => ({ code, name, changePercent, note })) },
} as unknown as FinanceItem;
export const NOT_DRAWN = report("r4", 1, payload("r4", [
  { blockId: "b_compare", attempts: [ready(COMPARE)] },
  { blockId: "b_statement", attempts: [ready(STATEMENT)] },
  { blockId: "b_watch", attempts: [ready(BROKEN_WATCHLIST)] },
]), [copy(COMPARE), copy(STATEMENT), copy(BROKEN_WATCHLIST)]);

/** r5: a newer L1 node type in the tree; the whole view is `upgrade_required` (ADR-056 D10). */
const NEWER_NODE_SPEC = {
  ...SPEC,
  elements: SPEC.elements.map((element) =>
    element.id === "root" ? { ...element, children: ["results", "heat", "watch_tabs"] } : element,
  ).concat([{ id: "heat", type: "heatmap", props: { blockId: "b_watch" } } as unknown as ReportLayoutElement]),
} as ReportLayoutSpec;
export const NEWER_NODE = report("r5", 1, payload("r5", READY.read!.payload.blocks, NEWER_NODE_SPEC), ALL_COPIES);

/** r6: a block kind that a custom registry adds and this renderer lacks; only that block is `upgrade_required`. */
const FLOW = { kind: "widget", specVersion: 1, id: "w60", rev: 1, component: "fund_flow", props: { title: "Fund flow" }, state: "ready" };
const NEWER_KIND_SPEC: ReportLayoutSpec = {
  ...SPEC,
  elements: SPEC.elements.map((element): ReportLayoutElement => {
    if (element.type === "data_block" && element.props.blockId === "b_watch") return { ...element, props: { blockId: "b_flow", emphasis: "primary" } };
    return element.type === "callout" && element.id === "notes_callout" ? { ...element, props: { ...element.props, citations: ["b_flow"] } } : element;
  }),
  blocks: [...SPEC.blocks.slice(0, 2), { blockId: "b_flow", kind: "fund_flow", binding: { flow: "HBLH" } }],
};
export const NEWER_KIND = report("r6", 1, payload("r6", [
  { blockId: "b_compare", attempts: [ready(COMPARE)] },
  { blockId: "b_statement", attempts: [ready(STATEMENT)] },
  { blockId: "b_flow", attempts: [ready(FLOW, "a1", WATCHLIST.source.asOf)] },
], NEWER_KIND_SPEC), [copy(COMPARE), copy(STATEMENT), copy(FLOW)]);

/** r7: an envelope of a newer L1; the card and the view are `upgrade_required`, and the payload is never read. */
export const NEWER_SCHEMA: ReportFixture = {
  item: {
    ...READY.item,
    key: "r7",
    schemaVersion: "dynamic_report.v2" as typeof VERSION,
    envelope: { ...READY.item.envelope!, schemaVersion: "dynamic_report.v2" as typeof VERSION, reportId: "r7" },
  },
  read: null,
};

/** r10: a report the Host placed without an envelope (ADR-056 D5); it cannot be opened, so its payload is never read. */
export const NO_ENVELOPE: ReportFixture = { item: { ...READY.item, key: "r10", envelope: null }, read: null };

/**
 * One report in the states its card takes across revs (ADR-053 D2): ready, a block not loaded, stale data, a newer
 * schema, and no envelope. Each is the same key `r8` at a new rev.
 */
const STALE_WATCHLIST: ReadyAttempt = { ...ready(WATCHLIST), staleDatasets: ["quotes"] };
export const CARD_STATES: readonly ReportItem[] = [
  { ...READY.item, key: "r8" },
  { ...FAILED[0].item, key: "r8", rev: 2 },
  {
    ...report("r8", 3, payload("r8", [
      { blockId: "b_compare", attempts: [ready(COMPARE)] },
      { blockId: "b_statement", attempts: [ready(STATEMENT)] },
      { blockId: "b_watch", attempts: [STALE_WATCHLIST] },
    ]), ALL_COPIES).item,
  },
  { ...NEWER_SCHEMA.item, key: "r8", rev: 4 },
  { ...NO_ENVELOPE.item, key: "r8", rev: 5 },
];

/** r9: the compare block draws a single period, so its earlier figures and changes are missing (ADR-056 O7). */
const SINGLE_PERIOD = ADDED.find((fixture) => fixture.name === "new metrics in a single period")!.item as FinanceItem;
export const BLANKS = report("r9", 1, payload("r9", [
  { blockId: "b_compare", attempts: [ready(SINGLE_PERIOD)] },
  { blockId: "b_statement", attempts: [ready(STATEMENT)] },
  { blockId: "b_watch", attempts: [ready(WATCHLIST)] },
]), [copy(SINGLE_PERIOD), copy(STATEMENT), copy(WATCHLIST)]);

const added = (name: string) => ADDED.find((fixture) => fixture.name === name)!.item as FinanceItem;
export const KPIS = added("key figures");
export const GRID = added("valuation sensitivity");

/**
 * r11: a dashboard with a filter bar (ADR-056 D16). View (3 options, toggles) shows the figures, the valuation or
 * both; Period (4 options, a Select) shows the full-year note for FY and TTM only.
 */
export const FILTERED_SPEC: ReportLayoutSpec = {
  schemaVersion: VERSION,
  root: "root",
  elements: [
    { id: "root", type: "report_root", props: { title: "HBLH dashboard", layout: "dashboard" }, children: ["filters", "figures", "valuation"] },
    {
      id: "filters",
      type: "filter_bar",
      props: {
        filters: [
          { id: "view", label: "View", options: [{ value: "all", label: "All" }, { value: "figures", label: "Figures" }, { value: "valuation", label: "Valuation" }], defaultValue: "all" },
          {
            id: "period",
            label: "Period",
            options: [{ value: "fy", label: "Full year" }, { value: "h1", label: "Half year" }, { value: "q3", label: "Third quarter" }, { value: "ttm", label: "Trailing twelve months" }],
            defaultValue: "fy",
          },
        ],
      },
    },
    { id: "figures", type: "section", props: { heading: "Key figures" }, children: ["kpis", "fy_note"], visibleWhen: { filter: "view", in: ["all", "figures"] } },
    { id: "kpis", type: "data_block", props: { blockId: "b_kpis", emphasis: "primary" } },
    { id: "fy_note", type: "narrative", props: { markdown: "The figures are on the last close.", citations: ["b_kpis"] }, visibleWhen: { filter: "period", in: ["fy", "ttm"] } },
    { id: "valuation", type: "section", props: { heading: "Valuation" }, children: ["grid"], visibleWhen: { filter: "view", in: ["all", "valuation"] } },
    { id: "grid", type: "data_block", props: { blockId: "b_grid", emphasis: "primary" } },
  ],
  blocks: [
    { blockId: "b_kpis", kind: "kpi_strip", binding: { widgetId: KPIS.id } },
    { blockId: "b_grid", kind: "valuation_sensitivity", binding: { widgetId: GRID.id } },
  ],
};

export const FILTERED = report("r11", 1, payload("r11", [
  { blockId: "b_kpis", attempts: [ready(KPIS)] },
  { blockId: "b_grid", attempts: [ready(GRID)] },
], FILTERED_SPEC), [copy(KPIS), copy(GRID)]);

/** Every report the full view reads, by key and rev. */
export const REPORTS: readonly ReportFixture[] = [READY, ...FAILED, UNAVAILABLE, NOT_DRAWN, NEWER_NODE, NEWER_KIND, NEWER_SCHEMA, BLANKS, FILTERED];

/** What `thread.report` answers for `itemKey` at `rev`. */
export const readOf = (itemKey: string, rev: number): ReportRead | undefined =>
  REPORTS.find((fixture) => fixture.item.key === itemKey && fixture.item.rev === rev)?.read ?? undefined;
