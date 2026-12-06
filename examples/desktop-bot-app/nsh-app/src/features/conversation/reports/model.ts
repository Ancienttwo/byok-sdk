import {
  canRetryReportBlock,
  currentReadyAttempt,
  REPORT_LAYOUT_SCHEMA_VERSION,
  reportBlockStatus,
  type ReportBlockRecord,
  type ReportBlockSpec,
  type ReportLayoutElement,
  type ReportLayoutElementType,
  type ReportPayload,
} from "@byok-sdk/protocol/report-layout";
import type { ReportItem } from "../../../../../src/host/conversation/view.ts";
import type { ReportRead } from "../../../../../src/host/store/types.ts";
import type { FinanceItem, HostItem } from "../../../../../src/widgets/types.ts";
import { appLocale, t, tCount } from "../../../i18n.ts";
import { financeTables } from "../finance/data.ts";
import { componentName, isAction, isDrawn, isFinance, type ActionItem, type DrawnItem, type PanelTab } from "../widgets/catalog.ts";
import { dataTables, type DataTableModel } from "../widgets/data.ts";

/** What the card model reads of a report: its item without the transcript's fold state, so the Library's copies pass too. */
export type ReportShape = Omit<ReportItem, "folded">;

/** The detail panel's tabs of a report (ADR-056 D8). */
export const REPORT_TABS: readonly PanelTab[] = ["report", "data"];

/** The node types this renderer draws: every `dynamic_report.v1` node. Another type is `upgrade_required` (D10). */
const NODE_TYPES: Readonly<Record<ReportLayoutElementType, true>> = {
  report_root: true,
  section: true,
  grid: true,
  tabs: true,
  tab_panel: true,
  narrative: true,
  callout: true,
  data_block: true,
  filter_bar: true,
};

/**
 * True when this renderer draws the report's envelope. The item's type names the one version the Host writes; a
 * renderer built before a newer L1 receives other values all the same (ADR-056 D10), so the value is compared.
 */
export const isSupportedReport = (item: ReportShape): boolean =>
  (item.schemaVersion as string) === REPORT_LAYOUT_SCHEMA_VERSION &&
  (item.envelope?.schemaVersion as string | undefined) === REPORT_LAYOUT_SCHEMA_VERSION;

/** The title of a report, also of one whose envelope this renderer cannot read. */
export function reportTitle(item: ReportShape): string {
  const title = (item.envelope as { title?: unknown } | null)?.title;
  return typeof title === "string" && title !== "" ? title : t("report.untitled");
}

/** The report-level "Data as of": the envelope's earliest ready date (L1 `buildReportEnvelope`), blank without one. */
export const reportAsOf = (item: ReportShape): string => {
  const asOf = item.envelope?.summary.asOf ?? null;
  return asOf === null ? "" : t("report.dataAsOf", { date: asOf });
};

/**
 * What the card draws: the envelope (`ready`), `upgrade_required` for an envelope of another version (D10), or
 * `unavailable` for a report the Host could place but not summarize (no envelope, ADR-056 D5), which cannot be opened.
 */
export type ReportCardState = "ready" | "upgrade" | "unavailable";

export interface ReportCardModel {
  readonly state: ReportCardState;
  readonly title: string;
  readonly subtitle: string;
  /** Each count with its symbol, as shown. */
  readonly counts: string;
  /** The same counts in words, as a screen reader reads them. */
  readonly countsLabel: string;
  readonly asOf: string;
  readonly hint: string;
}

/** What the summary card shows, from the envelope alone (ADR-056 D8; the card never reads the payload). */
export function reportCard(item: ReportShape): ReportCardModel {
  const title = reportTitle(item);
  if (item.envelope === null) return { state: "unavailable", title, subtitle: "", counts: "", countsLabel: "", asOf: "", hint: "" };
  if (!isSupportedReport(item)) {
    return { state: "upgrade", title, subtitle: "", counts: "", countsLabel: "", asOf: "", hint: t("report.notice.upgradeRequired") };
  }
  const { layout, summary } = item.envelope;
  const counts = [
    ["▤", tCount("report.count.blocks", summary.blockCount)],
    ["✓", tCount("report.count.ready", summary.readyBlockCount)],
    ...(summary.degradedBlockCount > 0 ? [["○", tCount("report.count.notLoaded", summary.degradedBlockCount)]] : []),
  ] as const;
  return {
    state: "ready",
    title,
    subtitle: [t(`report.layout.${layout}`), ...summary.subjects].join(" · "),
    counts: counts.map(([symbol, text]) => `${symbol} ${text}`).join(" · "),
    countsLabel: counts.map(([, text]) => text).join(", "),
    asOf: reportAsOf(item),
    hint:
      summary.degradedBlockCount > 0
        ? t("report.notice.notLoaded")
        : summary.staleDatasets.length > 0
          ? t("report.notice.stale")
          : "",
  };
}

/** True when this renderer draws every node of the payload: a known schema version and only known node types. */
export const drawsPayload = (payload: ReportPayload): boolean =>
  (payload.schemaVersion as string) === REPORT_LAYOUT_SCHEMA_VERSION &&
  payload.spec.elements.every((element) => Object.hasOwn(NODE_TYPES, element.type));

/** The elements of a payload by id. */
export const elementIndex = (payload: ReportPayload): ReadonlyMap<string, ReportLayoutElement> =>
  new Map(payload.spec.elements.map((element) => [element.id, element]));

/** An item that a data block draws: a finance item, or a read-only base item (the widget body dispatch). */
export type BlockItem = FinanceItem | Exclude<DrawnItem, ActionItem>;

/**
 * One block as the view draws it (ADR-056 D8): ready with the copy its latest ready attempt pins, or not drawn because
 * this renderer does not know its kind (`upgrade`), or failed or unavailable (L1 `reportBlockStatus`).
 */
export type BlockView =
  | { readonly state: "ready"; readonly spec: ReportBlockSpec; readonly record: ReportBlockRecord; readonly item: BlockItem; readonly asOf: string }
  | { readonly state: "upgrade"; readonly spec: ReportBlockSpec; readonly record: ReportBlockRecord }
  | { readonly state: "failed" | "unavailable"; readonly spec: ReportBlockSpec; readonly record: ReportBlockRecord };

/** The pinned copy is drawn only as the kind the block names, and only by a body this renderer has (D10). */
function drawnCopy(kind: string, copy: unknown): BlockItem | null {
  if (typeof copy !== "object" || copy === null || (copy as { component?: unknown }).component !== kind) return null;
  const item = copy as HostItem;
  if (isFinance(item)) return item;
  return isDrawn(item) && !isAction(item) ? item : null;
}

/** The view of block `blockId`, or null when the payload has no such block (the Host checked it; L1 closes references). */
export function blockView(read: ReportRead, blockId: string): BlockView | null {
  const spec = read.payload.spec.blocks.find((block) => block.blockId === blockId);
  const record = read.payload.blocks.find((block) => block.blockId === blockId);
  if (spec === undefined || record === undefined) return null;
  const attempt = currentReadyAttempt(record);
  if (attempt === null) {
    const status = reportBlockStatus(record);
    return { state: status === "unavailable" ? "unavailable" : "failed", spec, record };
  }
  const item = drawnCopy(spec.kind, read.items.find((copy) => copy.ref === attempt.snapshot.ref)?.item);
  return item === null ? { state: "upgrade", spec, record } : { state: "ready", spec, record, item, asOf: attempt.asOf };
}

/** Whether L1 lets the block be retried (ADR-056 D4): only a failed or unavailable block under the attempt limit. */
export const canRetry = (read: ReportRead, blockId: string): boolean => canRetryReportBlock(read.payload, blockId) === null;

/** A block's title: the title of the item it draws, else its kind's name, else a generic one for a kind unknown here. */
export function blockTitle(view: BlockView): string {
  if (view.state === "ready") return view.item.props.title || componentName(view.item.component);
  const name = componentName(view.spec.kind);
  return view.state === "upgrade" || name === view.spec.kind ? t("report.block.unknown") : name;
}

/** The titles of the blocks a narrative or callout cites, in its order. */
export const citedTitles = (read: ReportRead, citations: readonly string[]): readonly string[] =>
  citations.flatMap((blockId) => {
    const view = blockView(read, blockId);
    return view === null ? [] : [blockTitle(view)];
  });

/** A ready block's source line: its data source and its own "Data as of" (ADR-056 D8 invariant 3). */
export function blockSource(view: Extract<BlockView, { state: "ready" }>): string {
  const label = isFinance(view.item) ? view.item.source.label : "";
  return [label, t("report.dataAsOf", { date: view.asOf })].filter(Boolean).join(" · ");
}

/** The Data tables of a ready block, built apart from its drawing (ADR-053 D1). */
export const blockTables = (item: BlockItem): readonly DataTableModel[] =>
  isFinance(item) ? financeTables(item, appLocale()) : dataTables(item);

/**
 * The Technical details lines (ADR-056 D8, Owner D12): the report id and rev, the schema version, and per block its id,
 * kind, the `w<n>` of its latest attempt, its attempt count and, when it is not ready, its failure code.
 */
export function reportTechnical(item: ReportItem, read: ReportRead | undefined): readonly string[] {
  const version = String(read?.payload.schemaVersion ?? item.schemaVersion);
  const drawn = read === undefined ? isSupportedReport(item) : isSupportedReport(item) && drawsPayload(read.payload);
  const lines = [t("widget.revision", { id: item.key, rev: String(read?.rev ?? item.rev) }), drawn ? version : `${version} · upgrade_required`];
  if (read === undefined) return lines;
  for (const spec of read.payload.spec.blocks) {
    const record = read.payload.blocks.find((block) => block.blockId === spec.blockId);
    if (record === undefined) continue;
    const latest = record.attempts[record.attempts.length - 1]!;
    lines.push(
      [spec.blockId, spec.kind, latest.ref, tCount("report.technical.attempts", record.attempts.length), latest.status === "ready" ? "" : latest.code]
        .filter(Boolean)
        .join(" · "),
    );
  }
  return lines;
}

/** A file name from the report title, for its CSV or its print document: the characters a file system refuses become `-`, at most 80 of them. */
export function reportFileName(title: string, extension: "csv" | "html"): string {
  const base = title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-").replace(/^[.\s]+|[.\s]+$/g, "").slice(0, 80);
  return `${base === "" ? "report" : base}.${extension}`;
}
