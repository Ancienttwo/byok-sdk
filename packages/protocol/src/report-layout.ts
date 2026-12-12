/**
 * `dynamic_report.v1` layout layer (L1): a product-neutral report spec, its
 * limits, its validator, the stored report shape with host-issued block
 * identity and attempts, single-block retry, and the ≤2 KiB envelope.
 *
 * L1 knows no component, no finance field and no product. What a block is
 * (`kind` + `binding`) belongs to the host's block registry; the numbers a
 * block exposes to the model, the forbidden-term list and where a report is
 * stored are host extension points. Readers follow the widget-envelope
 * compatibility rules: unknown versions or kinds degrade to a typed
 * upgrade/unsupported state, never a guess.
 */
import { z } from "zod";
import {
  findUnsupportedReportNumber,
  type ReportEvidenceNumber,
} from "./report-layout-numbers.js";

export * from "./report-layout-numbers.js";

export const REPORT_LAYOUT_SCHEMA_VERSION = "dynamic_report.v1" as const;

export const REPORT_LIMITS = {
  maxElements: 40,
  maxDepth: 4,
  maxBlocks: 8,
  maxAttemptsPerBlock: 4,
  maxSpecBytes: 16 * 1024,
  maxPayloadBytes: 64 * 1024,
  maxEnvelopeBytes: 2 * 1024,
  maxOpsPerPatch: 16,
  maxPatchBytes: 16 * 1024,
  maxFilters: 3,
  maxFilterOptions: 8,
} as const;

/** Report-level failure codes. Block-level codes are each host's own closed list. */
export const REPORT_ERROR_CODES = [
  "REPORT_SPEC_INVALID",
  "REPORT_NARRATIVE_UNSUPPORTED_NUMBER",
  "REPORT_PAYLOAD_LIMIT",
  "REPORT_NO_READY_BLOCK",
  "REPORT_RETRY_REJECTED",
  "REPORT_PATCH_INVALID",
  "REPORT_REV_CONFLICT",
] as const;
export type ReportErrorCode = (typeof REPORT_ERROR_CODES)[number];

/** Closed list of `REPORT_SPEC_INVALID.rule`. */
export const REPORT_SPEC_RULES = [
  "schema",
  "spec_bytes",
  "duplicate_id",
  "root_not_report_root",
  "multiple_report_root",
  "unknown_child",
  "multiple_parents",
  "cycle",
  "orphan",
  "depth",
  "tabs_child_not_tab_panel",
  "tab_panel_outside_tabs",
  "default_tab_missing",
  "grid_nested_container",
  "duplicate_block_id",
  "unknown_block",
  "block_not_mounted",
  "raw_html",
  "forbidden_term",
  "filter_bar_placement",
  "multiple_filter_bar",
  "duplicate_filter_id",
  "duplicate_filter_value",
  "default_filter_value_missing",
  "visible_when_unknown_filter",
  "visible_when_unknown_value",
  "filter_empty_container",
] as const;
export type ReportSpecRule = (typeof REPORT_SPEC_RULES)[number];

/** Closed list of `REPORT_RETRY_REJECTED.rule`. */
export const REPORT_RETRY_RULES = [
  "unknown_block",
  "block_ready",
  "attempt_limit",
  "duplicate_attempt",
  "attempt_invalid",
  "binding_unavailable",
] as const;
export type ReportRetryRule = (typeof REPORT_RETRY_RULES)[number];

/** Closed list of `REPORT_PATCH_INVALID.rule`. */
export const REPORT_PATCH_RULES = [
  "patch_bytes",
  "schema",
  "path_forbidden",
  "root_remove_forbidden",
  "path_not_found",
  "index_out_of_bounds",
  "block_id_reused",
] as const;
export type ReportPatchRule = (typeof REPORT_PATCH_RULES)[number];

export const blockFailureCode = z.string().regex(/^[A-Z][A-Z0-9_]{2,63}$/);
export const reportElementId = z.string().regex(/^[a-z][a-z0-9_]{0,47}$/);
export const reportBlockId = z.string().regex(/^b_[a-z0-9_]{1,46}$/);
/** A filter's id and each of its option values. */
export const reportFilterKey = z.string().regex(/^[a-z][a-z0-9_]{0,31}$/);
/** Registry key of a host's block kind; opaque to L1. */
export const reportBlockKind = z.string().regex(/^[a-z][a-z0-9_.-]{0,63}$/);

const text = (max: number) => z.string().min(1).max(max);
const citations = z.array(reportBlockId).min(1).max(8);

/**
 * Shows an element only while the report's filter `filter` has one of the values `in`. Readers filter on their own;
 * nothing goes back to the host, and a hidden element keeps its blocks.
 */
export const reportVisibleWhen = z
  .object({ filter: reportFilterKey, in: z.array(reportFilterKey).min(1).max(REPORT_LIMITS.maxFilterOptions) })
  .strict()
  // One `$defs` entry in the JSON Schema instead of a copy on each of the six element types that take it.
  .meta({ id: "visibleWhen" });
export type ReportVisibleWhen = z.infer<typeof reportVisibleWhen>;

/** The report root, a tab panel and the filter bar always show; every other element may take `visibleWhen`. */
const filterable = { visibleWhen: reportVisibleWhen.optional() };

function container<T extends string, P extends z.ZodRawShape>(type: T, props: P, min: number, max: number, filtered = true) {
  return z
    .object({
      id: reportElementId,
      type: z.literal(type),
      props: z.object(props).strict(),
      children: z.array(reportElementId).min(min).max(max),
      ...(filtered ? filterable : {}),
    })
    .strict();
}
function leaf<T extends string, P extends z.ZodRawShape>(type: T, props: P, filtered = true) {
  return z.object({ id: reportElementId, type: z.literal(type), props: z.object(props).strict(), ...(filtered ? filterable : {}) }).strict();
}

const reportFilter = z
  .object({
    id: reportFilterKey,
    label: text(24),
    options: z.array(z.object({ value: reportFilterKey, label: text(24) }).strict()).min(2).max(REPORT_LIMITS.maxFilterOptions),
    defaultValue: reportFilterKey,
  })
  .strict();
export type ReportFilter = z.infer<typeof reportFilter>;

export const reportLayoutElement = z.discriminatedUnion("type", [
  container("report_root", { title: text(80), subtitle: text(140).optional(), layout: z.enum(["report", "dashboard"]) }, 1, 12, false),
  container("section", { heading: text(60), description: text(160).optional() }, 1, 8),
  container("grid", { columns: z.union([z.literal(2), z.literal(3)]) }, 2, 6),
  container("tabs", { defaultTabId: reportElementId }, 2, 5),
  container("tab_panel", { label: text(24) }, 1, 8, false),
  leaf("narrative", { markdown: text(2000), citations }),
  leaf("callout", { tone: z.enum(["info", "caution", "neutral"]), title: text(60), body: text(400), citations }),
  leaf("data_block", { blockId: reportBlockId, emphasis: z.enum(["primary", "compact"]) }),
  leaf("filter_bar", { filters: z.array(reportFilter).min(1).max(REPORT_LIMITS.maxFilters) }, false),
]);
export type ReportLayoutElement = z.infer<typeof reportLayoutElement>;
export type ReportLayoutElementType = ReportLayoutElement["type"];

/** One block as composed: its stable id, the host registry key and the original binding the host reruns on retry. */
export const reportBlockSpec = z
  .object({ blockId: reportBlockId, kind: reportBlockKind, binding: z.unknown() })
  .strict();
export type ReportBlockSpec = z.infer<typeof reportBlockSpec>;

export const reportLayoutSpec = z
  .object({
    schemaVersion: z.literal(REPORT_LAYOUT_SCHEMA_VERSION),
    root: reportElementId,
    elements: z.array(reportLayoutElement).min(2).max(REPORT_LIMITS.maxElements),
    blocks: z.array(reportBlockSpec).min(1).max(REPORT_LIMITS.maxBlocks),
  })
  .strict();
export type ReportLayoutSpec = z.infer<typeof reportLayoutSpec>;

const reportId = z.string().min(1).max(160);
const patchPath = z.string();
const patchOps = z.discriminatedUnion("op", [
  z.object({ op: z.literal("add"), path: patchPath, value: z.unknown() }).strict(),
  z.object({ op: z.literal("remove"), path: patchPath }).strict(),
  z.object({ op: z.literal("replace"), path: patchPath, value: z.unknown() }).strict(),
]);
export const reportPatchInput = z.object({
  reportId,
  baseRev: z.number().int().min(1),
  ops: z.array(patchOps).min(1).max(REPORT_LIMITS.maxOpsPerPatch),
}).strict();
export type ReportPatchInput = z.infer<typeof reportPatchInput>;
export type ReportPatchOp = ReportPatchInput["ops"][number];

/**
 * One attempt at a block. `ref` names what ran (AiphaBee cloud: the
 * `render_widget` widgetId, failed or not); `snapshot` exists only when ready.
 * `unavailable` without `ref` is a block nothing could fetch.
 */
export const reportBlockAttempt = z.discriminatedUnion("status", [
  z
    .object({
      attemptId: z.string().regex(/^a[1-9][0-9]{0,2}$/),
      status: z.literal("ready"),
      ref: z.string().min(1).max(160),
      snapshot: z.object({ ref: z.string().min(1).max(160), digest: z.string().regex(/^[0-9a-f]{64}$/) }).strict(),
      asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      staleDatasets: z.array(z.string().min(1).max(48)).max(8).optional(),
    })
    .strict(),
  z
    .object({
      attemptId: z.string().regex(/^a[1-9][0-9]{0,2}$/),
      status: z.enum(["failed", "unavailable"]),
      ref: z.string().min(1).max(160).optional(),
      code: blockFailureCode,
    })
    .strict(),
]);
export type ReportBlockAttempt = z.infer<typeof reportBlockAttempt>;

export const reportBlockRecord = z
  .object({
    blockId: reportBlockId,
    attempts: z.array(reportBlockAttempt).min(1).max(REPORT_LIMITS.maxAttemptsPerBlock),
  })
  .strict();
export type ReportBlockRecord = z.infer<typeof reportBlockRecord>;

/** The stored report (≤ maxPayloadBytes): patches edit the spec; retries append attempts to a block. */
export const reportPayload = z
  .object({
    schemaVersion: z.literal(REPORT_LAYOUT_SCHEMA_VERSION),
    reportId,
    spec: reportLayoutSpec,
    blocks: z.array(reportBlockRecord).min(1).max(REPORT_LIMITS.maxBlocks),
  })
  .strict();
export type ReportPayload = z.infer<typeof reportPayload>;

export type ReportBlockStatus = "ready" | "failed" | "unavailable";

const envelopeError = z.object({ code: z.enum(REPORT_ERROR_CODES) }).strict();
const envelopeSummary = z
  .object({
    subjects: z.array(z.string().min(1).max(24)).max(8),
    blockCount: z.number().int().min(0).max(REPORT_LIMITS.maxBlocks),
    readyBlockCount: z.number().int().min(0).max(REPORT_LIMITS.maxBlocks),
    degradedBlockCount: z.number().int().min(0).max(REPORT_LIMITS.maxBlocks),
    asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
    staleDatasets: z.array(z.string().min(1).max(48)).max(8),
  })
  .loose();

/** Writer schema of the ≤2 KiB envelope carried by events and the transcript. */
export const reportEnvelope = z
  .object({
    schemaVersion: z.literal(REPORT_LAYOUT_SCHEMA_VERSION),
    reportId,
    status: z.enum(["completed", "failed"]),
    title: text(80),
    layout: z.enum(["report", "dashboard"]),
    digest: z.string().regex(/^[0-9a-f]{64}$/),
    summary: envelopeSummary,
    error: envelopeError.optional(),
  })
  .loose()
  // Field lengths count characters; multibyte metadata can still pass them, so the serialized size is checked too.
  .refine((value) => utf8Bytes(JSON.stringify(value)) <= REPORT_LIMITS.maxEnvelopeBytes, { message: "envelope_bytes" });
export type ReportEnvelope = z.infer<typeof reportEnvelope>;

/** Closed list of what is wrong with one field of a spec that fails the schema (`ReportSchemaIssue.problem`). */
export const REPORT_SCHEMA_PROBLEMS = ["missing", "unknown", "type", "value", "format", "too_small", "too_big"] as const;
export type ReportSchemaProblem = (typeof REPORT_SCHEMA_PROBLEMS)[number];

/**
 * One field of a spec that fails the schema. `missing`: a required field is absent; `unknown`: the object does not
 * have this field; `type`, `value`, `format`, `too_small`, `too_big`: the field is present and wrong.
 */
export interface ReportSchemaIssue {
  /** RFC 6901 JSON Pointer to the field, such as `/elements/1/props/citations`; a literal key keeps its dots and brackets. */
  pointer: string;
  problem: ReportSchemaProblem;
  /** What the schema takes here, such as `array`, `"primary" | "compact"` or `at most 80 characters`. Absent for `unknown`. */
  expected?: string;
}

export type ReportLayoutError =
  | { code: "REPORT_SPEC_INVALID"; rule: "schema"; issues: ReportSchemaIssue[] }
  | { code: "REPORT_SPEC_INVALID"; field: string; rule: Exclude<ReportSpecRule, "schema"> }
  | { code: "REPORT_NARRATIVE_UNSUPPORTED_NUMBER"; field: string; token: string };

export type ReportResult<T, E> = { ok: true; value: T } | { ok: false; error: E };

type ReportPatchApplicationError = {
  code: "REPORT_PATCH_INVALID";
  opIndex: number;
  rule: Exclude<ReportPatchRule, "schema">;
};
export type ReportPatchError = ReportPatchApplicationError
  | { code: "REPORT_PATCH_INVALID"; rule: "schema"; issues: ReportSchemaIssue[] };
export type ReportRevConflict = { code: "REPORT_REV_CONFLICT"; expectedRev: number; currentRev: number };

const arrayIndex = /^(?:0|[1-9][0-9]*)$/;
const patchProps = new Set(reportLayoutElement.options.flatMap((element) => Object.keys(element.shape.props.shape)));

/** Every allowed token is literal ASCII. Escapes cannot introduce any allowed segment. */
function patchTarget({ op, path }: ReportPatchOp): string[] | undefined {
  const [slash, list, index, member, field, item, ...extra] = path.split("/");
  if (slash !== "" || (list !== "elements" && list !== "blocks") || index === undefined || extra.length > 0) return undefined;
  if (member === undefined) {
    if ((op === "add" && index === "-") || (op === "remove" && arrayIndex.test(index))) return [list, index];
    return undefined;
  }
  if (list !== "elements" || !arrayIndex.test(index)) return undefined;
  if (member === "visibleWhen" && field === undefined) return [list, index, member];
  if (member === "children" || member === "props") {
    if (field === undefined && op === "replace") return [list, index, member];
    if (field === undefined) return undefined;
    if (member === "children" && item === undefined && (arrayIndex.test(field) || (op === "add" && field === "-"))) {
      return [list, index, member, field];
    }
    if (member === "props") {
      if (item === undefined && (op === "replace" ? patchProps.has(field) : field === "subtitle" || field === "description")) {
        return [list, index, member, field];
      }
      if (field === "citations" && item !== undefined && (arrayIndex.test(item) || (op === "add" && item === "-"))) {
        return [list, index, member, field, item];
      }
    }
  }
  return undefined;
}

const patchInvalid = (opIndex: number, rule: ReportPatchApplicationError["rule"]): ReportResult<never, ReportPatchApplicationError> =>
  ({ ok: false, error: { code: "REPORT_PATCH_INVALID", opIndex, rule } });

/** Preflight before looking up the report: serialized bytes, schema, then the closed operation/path grammar. */
export function parseReportPatch(input: unknown): ReportResult<ReportPatchInput, ReportPatchError> {
  if (utf8Bytes(JSON.stringify(input ?? null)) > REPORT_LIMITS.maxPatchBytes) return patchInvalid(-1, "patch_bytes");
  const parsed = reportPatchInput.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: { code: "REPORT_PATCH_INVALID", rule: "schema", issues: schemaIssues(parsed.error, input) } };
  }
  const forbidden = parsed.data.ops.findIndex((op) => patchTarget(op) === undefined);
  return forbidden < 0 ? { ok: true, value: parsed.data } : patchInvalid(forbidden, "path_forbidden");
}

// NSH QuickJS has no structuredClone. Copy report wire data without a JSON
// round trip, which can drop properties or turn invalid numbers into null
// before validation. fromEntries preserves "__proto__" as an own data key.
function copyReportValue<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(copyReportValue) as T;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, copyReportValue(child)])) as T;
}

/**
 * Apply parsed ops in order to a private copy. Pass the candidate to `validateReportLayout` before using it.
 * Intermediate values can be invalid, so only inspect the container and target needed by each operation.
 */
export function applyReportSpecPatch(baseSpec: ReportLayoutSpec, ops: readonly ReportPatchOp[]): ReportResult<unknown, ReportPatchApplicationError> {
  const candidate = copyReportValue(baseSpec);
  const originalIds = new Set(baseSpec.blocks.map((block) => block.blockId));
  for (const [opIndex, op] of ops.entries()) {
    const target = patchTarget(op);
    if (target === undefined) return patchInvalid(opIndex, "path_forbidden");
    const key = target.pop()!;
    const parent = valueAt(candidate, target);
    const value = op.op === "remove" ? undefined : copyReportValue(op.value);
    if (key === "-" || arrayIndex.test(key)) {
      if (!Array.isArray(parent)) return patchInvalid(opIndex, "path_not_found");
      const index = key === "-" ? parent.length : Number(key);
      if (index > parent.length || (op.op !== "add" && index === parent.length)) return patchInvalid(opIndex, "index_out_of_bounds");
      if (op.op === "remove" && parent === candidate.elements && valueAt(parent[index], ["type"]) === "report_root") {
        return patchInvalid(opIndex, "root_remove_forbidden");
      }
      if (op.op === "add" && parent === candidate.blocks && originalIds.has(valueAt(value, ["blockId"]) as string)) {
        return patchInvalid(opIndex, "block_id_reused");
      }
      if (op.op === "replace") parent[index] = value;
      else if (op.op === "remove") parent.splice(index, 1);
      else parent.splice(index, 0, value);
    } else {
      // List entries address arrays. Props fields address an object, including after an earlier whole-props replacement.
      if (parent === null || typeof parent !== "object" || Array.isArray(parent)) {
        return patchInvalid(opIndex, "path_not_found");
      }
      const fields = parent as Record<string, unknown>;
      if (op.op !== "add" && !Object.hasOwn(fields, key)) return patchInvalid(opIndex, "path_not_found");
      if (op.op === "remove") delete fields[key];
      else fields[key] = value;
    }
  }
  return { ok: true, value: candidate };
}

/** Check a patch's base against the current revision, inside the host's write transaction. */
export function checkReportPatchRevision(baseRev: number, currentRev: number): ReportRevConflict | null {
  return baseRev === currentRev ? null : { code: "REPORT_REV_CONFLICT", expectedRev: baseRev, currentRev };
}

/** Host extension points used by validation. */
export interface ReportValidationHooks {
  /** Numbers the model could see for one block; null when the block has none (failed, unavailable). */
  evidence(blockId: string): readonly ReportEvidenceNumber[] | null;
  /** Security codes of the report's subjects (exempt from the number check). */
  readonly subjectCodes: readonly string[];
  /** The matched forbidden term in `text`, or null. Absent: no forbidden-term check. */
  forbiddenTerm?(text: string): string | null;
}

const RAW_HTML = /<\/?[A-Za-z][^>]*>/;
const CONTAINERS = new Set<ReportLayoutElementType>(["grid", "tabs"]);

/**
 * Validate a spec. Rules run in a fixed order and the first failing rule is
 * returned. A `schema` failure lists every field the schema refuses, so a
 * model can fix them in one call; every other rule names one field.
 */
export function validateReportLayout(input: unknown, hooks: ReportValidationHooks): ReportResult<ReportLayoutSpec, ReportLayoutError> {
  const invalid = (field: string, rule: Exclude<ReportSpecRule, "schema">): ReportResult<never, ReportLayoutError> => ({
    ok: false,
    error: { code: "REPORT_SPEC_INVALID", field, rule },
  });
  if (utf8Bytes(JSON.stringify(input ?? null)) > REPORT_LIMITS.maxSpecBytes) return invalid("", "spec_bytes");
  const parsed = reportLayoutSpec.safeParse(input);
  if (!parsed.success) return { ok: false, error: { code: "REPORT_SPEC_INVALID", rule: "schema", issues: schemaIssues(parsed.error, input) } };
  const spec = parsed.data;

  // 1. Tree.
  const index = new Map<string, number>();
  for (const [i, element] of spec.elements.entries()) {
    if (index.has(element.id)) return invalid(`elements[${i}].id`, "duplicate_id");
    index.set(element.id, i);
  }
  const rootIndex = index.get(spec.root);
  if (rootIndex === undefined || spec.elements[rootIndex]!.type !== "report_root") return invalid("root", "root_not_report_root");
  for (const [i, element] of spec.elements.entries())
    if (element.type === "report_root" && i !== rootIndex) return invalid(`elements[${i}].type`, "multiple_report_root");
  const parent = new Map<string, string>();
  for (const [i, element] of spec.elements.entries()) {
    if (!("children" in element)) continue;
    for (const [j, child] of element.children.entries()) {
      const field = `elements[${i}].children[${j}]`;
      if (!index.has(child)) return invalid(field, "unknown_child");
      if (child === spec.root) return invalid(field, "cycle");
      if (parent.has(child)) return invalid(field, "multiple_parents");
      parent.set(child, element.id);
    }
  }
  for (const [i, element] of spec.elements.entries()) {
    if (element.id === spec.root) continue;
    // Walk up; a chain that never reaches the root is an orphan, a repeat is a cycle.
    const seen = new Set<string>([element.id]);
    let at = parent.get(element.id);
    if (at === undefined) return invalid(`elements[${i}]`, "orphan");
    while (at !== undefined && at !== spec.root) {
      if (seen.has(at)) return invalid(`elements[${i}]`, "cycle");
      seen.add(at);
      at = parent.get(at);
    }
    if (at === undefined) return invalid(`elements[${i}]`, "orphan");
    if (seen.size + 1 > REPORT_LIMITS.maxDepth) return invalid(`elements[${i}]`, "depth");
  }

  // 2. Nesting.
  const byId = (id: string) => spec.elements[index.get(id)!]!;
  for (const [i, element] of spec.elements.entries()) {
    if (element.type === "tab_panel" && byId(parent.get(element.id)!).type !== "tabs") return invalid(`elements[${i}]`, "tab_panel_outside_tabs");
    if (element.type === "tabs") {
      for (const [j, child] of element.children.entries())
        if (byId(child).type !== "tab_panel") return invalid(`elements[${i}].children[${j}]`, "tabs_child_not_tab_panel");
      if (!element.children.includes(element.props.defaultTabId)) return invalid(`elements[${i}].props.defaultTabId`, "default_tab_missing");
    }
    if (element.type === "grid")
      for (const [j, child] of element.children.entries())
        if (CONTAINERS.has(byId(child).type)) return invalid(`elements[${i}].children[${j}]`, "grid_nested_container");
  }

  // 3. Filters: one bar, directly under the root; every visibleWhen names its options; no filter choice empties a container.
  const filters = new Map<string, Set<string>>();
  let bar: number | undefined;
  for (const [i, element] of spec.elements.entries()) {
    if (element.type !== "filter_bar") continue;
    if (parent.get(element.id) !== spec.root) return invalid(`elements[${i}]`, "filter_bar_placement");
    if (bar !== undefined) return invalid(`elements[${i}]`, "multiple_filter_bar");
    bar = i;
    for (const [j, filter] of element.props.filters.entries()) {
      const at = `elements[${i}].props.filters[${j}]`;
      if (filters.has(filter.id)) return invalid(`${at}.id`, "duplicate_filter_id");
      const values = new Set<string>();
      for (const [k, option] of filter.options.entries()) {
        if (values.has(option.value)) return invalid(`${at}.options[${k}].value`, "duplicate_filter_value");
        values.add(option.value);
      }
      if (!values.has(filter.defaultValue)) return invalid(`${at}.defaultValue`, "default_filter_value_missing");
      filters.set(filter.id, values);
    }
  }
  for (const [i, element] of spec.elements.entries()) {
    const condition = visibleWhenOf(element);
    if (condition === undefined) continue;
    const values = filters.get(condition.filter);
    if (values === undefined) return invalid(`elements[${i}].visibleWhen.filter`, "visible_when_unknown_filter");
    for (const [k, value] of condition.in.entries())
      if (!values.has(value)) return invalid(`elements[${i}].visibleWhen.in[${k}]`, "visible_when_unknown_value");
  }
  if (bar !== undefined) {
    for (const selection of filterSelections(spec.elements[bar] as Extract<ReportLayoutElement, { type: "filter_bar" }>)) {
      const shown = visibleReportElements(spec, selection);
      for (const [i, element] of spec.elements.entries()) {
        if (!("children" in element) || !shown.has(element.id)) continue;
        if (!element.children.some((child) => shown.has(child) && byId(child).type !== "filter_bar")) return invalid(`elements[${i}]`, "filter_empty_container");
      }
    }
  }

  // 4. Block references.
  const blocks = new Set<string>();
  for (const [i, block] of spec.blocks.entries()) {
    if (blocks.has(block.blockId)) return invalid(`blocks[${i}].blockId`, "duplicate_block_id");
    blocks.add(block.blockId);
  }
  const mounted = new Set<string>();
  for (const [i, element] of spec.elements.entries()) {
    if (element.type === "data_block") {
      if (!blocks.has(element.props.blockId)) return invalid(`elements[${i}].props.blockId`, "unknown_block");
      mounted.add(element.props.blockId);
    }
    if (element.type === "narrative" || element.type === "callout")
      for (const [j, cited] of element.props.citations.entries())
        if (!blocks.has(cited)) return invalid(`elements[${i}].props.citations[${j}]`, "unknown_block");
  }
  for (const [i, block] of spec.blocks.entries()) if (!mounted.has(block.blockId)) return invalid(`blocks[${i}]`, "block_not_mounted");

  // 5. Text: raw HTML and forbidden terms.
  const texts = reportTexts(spec);
  for (const item of texts) {
    if (item.markdown && RAW_HTML.test(item.text)) return invalid(item.field, "raw_html");
    if (hooks.forbiddenTerm?.(item.text) != null) return invalid(item.field, "forbidden_term");
  }

  // 6. Numbers: cited blocks for narrative/callout; every block, and period counts, for titles and headings.
  const allBlocks = spec.blocks.map((block) => block.blockId);
  for (const item of texts) {
    const evidence = (item.citations ?? allBlocks).flatMap((blockId) => hooks.evidence(blockId) ?? []);
    const token = findUnsupportedReportNumber(item.text, {
      evidence,
      cited: item.citations !== null,
      subjectCodes: hooks.subjectCodes,
      subjectCount: new Set(hooks.subjectCodes).size,
    });
    if (token !== null) return { ok: false, error: { code: "REPORT_NARRATIVE_UNSUPPORTED_NUMBER", field: item.field, token: token.text } };
  }
  return { ok: true, value: spec };
}

interface ReportText {
  field: string;
  text: string;
  markdown: boolean;
  citations: readonly string[] | null;
}

function reportTexts(spec: ReportLayoutSpec): ReportText[] {
  const out: ReportText[] = [];
  for (const [i, element] of spec.elements.entries()) {
    const at = (key: string) => `elements[${i}].props.${key}`;
    switch (element.type) {
      case "report_root":
        out.push({ field: at("title"), text: element.props.title, markdown: false, citations: null });
        if (element.props.subtitle !== undefined) out.push({ field: at("subtitle"), text: element.props.subtitle, markdown: false, citations: null });
        break;
      case "section":
        out.push({ field: at("heading"), text: element.props.heading, markdown: false, citations: null });
        if (element.props.description !== undefined) out.push({ field: at("description"), text: element.props.description, markdown: false, citations: null });
        break;
      case "tab_panel":
        out.push({ field: at("label"), text: element.props.label, markdown: false, citations: null });
        break;
      case "narrative":
        out.push({ field: at("markdown"), text: element.props.markdown, markdown: true, citations: element.props.citations });
        break;
      case "callout":
        out.push({ field: at("title"), text: element.props.title, markdown: false, citations: element.props.citations });
        out.push({ field: at("body"), text: element.props.body, markdown: true, citations: element.props.citations });
        break;
      case "filter_bar":
        for (const [j, filter] of element.props.filters.entries()) {
          out.push({ field: at(`filters[${j}].label`), text: filter.label, markdown: false, citations: null });
          for (const [k, option] of filter.options.entries())
            out.push({ field: at(`filters[${j}].options[${k}].label`), text: option.label, markdown: false, citations: null });
        }
        break;
      default:
        break;
    }
  }
  return out;
}

/** An element's `visibleWhen`; the root, a tab panel and the filter bar have none. */
const visibleWhenOf = (element: ReportLayoutElement): ReportVisibleWhen | undefined =>
  (element as { readonly visibleWhen?: ReportVisibleWhen }).visibleWhen;

/** A value for each filter of the report: the filter id to one of its option values. */
export type ReportFilterSelection = Readonly<Record<string, string>>;

/** The filter bar of a report, or null when it has none. */
export function reportFilterBar(spec: ReportLayoutSpec): Extract<ReportLayoutElement, { type: "filter_bar" }> | null {
  return spec.elements.find((element): element is Extract<ReportLayoutElement, { type: "filter_bar" }> => element.type === "filter_bar") ?? null;
}

/** Each filter at its default value: what a reader shows first. Empty without a filter bar. */
export function defaultReportFilterSelection(spec: ReportLayoutSpec): ReportFilterSelection {
  return Object.fromEntries((reportFilterBar(spec)?.props.filters ?? []).map((filter) => [filter.id, filter.defaultValue]));
}

/** Every combination of filter values: at most `maxFilterOptions ^ maxFilters` (512). */
function filterSelections(bar: Extract<ReportLayoutElement, { type: "filter_bar" }>): ReportFilterSelection[] {
  return bar.props.filters.reduce<ReportFilterSelection[]>(
    (selections, filter) => selections.flatMap((selection) => filter.options.map((option) => ({ ...selection, [filter.id]: option.value }))),
    [{}],
  );
}

/**
 * The ids of the elements shown under `selection`: an element shows when its own `visibleWhen` holds and its parent
 * shows. The validator and every reader use this one rule. A filter missing from `selection` matches nothing.
 */
export function visibleReportElements(spec: ReportLayoutSpec, selection: ReportFilterSelection): Set<string> {
  const byId = new Map(spec.elements.map((element) => [element.id, element]));
  const shown = new Set<string>();
  const visit = (id: string) => {
    const element = byId.get(id);
    if (element === undefined || shown.has(id)) return;
    const condition = visibleWhenOf(element);
    if (condition !== undefined && !condition.in.includes(selection[condition.filter] ?? "")) return;
    shown.add(id);
    if ("children" in element) element.children.forEach(visit);
  };
  visit(spec.root);
  return shown;
}

/** A block's status is the status of its latest attempt. */
export function reportBlockStatus(record: ReportBlockRecord): ReportBlockStatus {
  return record.attempts[record.attempts.length - 1]!.status;
}

/** The latest ready attempt of a block, or null. Renderers show this one. */
export function currentReadyAttempt(record: ReportBlockRecord): Extract<ReportBlockAttempt, { status: "ready" }> | null {
  const last = record.attempts[record.attempts.length - 1]!;
  return last.status === "ready" ? last : null;
}

/**
 * Form the stored report from a validated spec and each block's first
 * attempt. A report forms when at least one block is ready.
 */
export function composeReportPayload(
  reportId: string,
  spec: ReportLayoutSpec,
  firstAttempts: Readonly<Record<string, ReportBlockAttempt>>,
): ReportResult<ReportPayload, ReportPayloadError> {
  return materializeReportPayload(reportId, spec, firstAttempts, []);
}

type ReportPayloadError = { code: "REPORT_NO_READY_BLOCK" | "REPORT_PAYLOAD_LIMIT" } | ReportLayoutError;

/** Materialize a validated patched spec, keeping each retained block's full attempt history. */
export function patchReportPayload(
  basePayload: ReportPayload,
  currentRev: number,
  baseRev: number,
  validatedSpec: ReportLayoutSpec,
  newFirstAttempts: Readonly<Record<string, ReportBlockAttempt>>,
): ReportResult<ReportPayload, ReportPayloadError | ReportRevConflict> {
  const conflict = checkReportPatchRevision(baseRev, currentRev);
  if (conflict !== null) return { ok: false, error: conflict };
  return materializeReportPayload(basePayload.reportId, validatedSpec, newFirstAttempts, basePayload.blocks);
}

function materializeReportPayload(
  reportId: string,
  spec: ReportLayoutSpec,
  firstAttempts: Readonly<Record<string, ReportBlockAttempt>>,
  retainedBlocks: readonly ReportBlockRecord[],
): ReportResult<ReportPayload, ReportPayloadError> {
  const blocks: ReportBlockRecord[] = [];
  for (const [i, block] of spec.blocks.entries()) {
    const retained = retainedBlocks.find((record) => record.blockId === block.blockId);
    if (retained !== undefined) {
      blocks.push(retained);
      continue;
    }
    const attempt = reportBlockAttempt.safeParse(firstAttempts[block.blockId]);
    if (!attempt.success)
      return { ok: false, error: { code: "REPORT_SPEC_INVALID", rule: "schema", issues: schemaIssues(attempt.error, firstAttempts[block.blockId], ["blocks", i]) } };
    blocks.push({ blockId: block.blockId, attempts: [attempt.data] });
  }
  if (!blocks.some((record) => reportBlockStatus(record) === "ready")) return { ok: false, error: { code: "REPORT_NO_READY_BLOCK" } };
  const payload: ReportPayload = { schemaVersion: REPORT_LAYOUT_SCHEMA_VERSION, reportId, spec, blocks };
  if (utf8Bytes(JSON.stringify(payload)) > REPORT_LIMITS.maxPayloadBytes) return { ok: false, error: { code: "REPORT_PAYLOAD_LIMIT" } };
  return { ok: true, value: payload };
}

/**
 * Whether a block may be retried, judged from the stored report alone, before
 * the host spends anything re-running its binding: `unknown_block`, then
 * `block_ready`, then `attempt_limit`, or null when a retry may proceed.
 * `retryReportBlock` runs this first, so the rule order exists only here.
 * Renderers use it to decide whether to offer Retry.
 */
export function canRetryReportBlock(payload: ReportPayload, blockId: string): ReportRetryRule | null {
  const record = payload.blocks.find((candidate) => candidate.blockId === blockId);
  if (record === undefined) return "unknown_block";
  if (reportBlockStatus(record) === "ready") return "block_ready";
  if (record.attempts.length >= REPORT_LIMITS.maxAttemptsPerBlock) return "attempt_limit";
  return null;
}

/**
 * Single-block retry: the host reran the block's original `binding` and
 * appends the new attempt. Only a failed or unavailable block can be retried.
 * The spec, every other block and every earlier attempt stay byte-identical.
 * `attempt` is the outcome of the host's re-run: `null` when the host cannot
 * re-run the binding, rejected as `binding_unavailable` with nothing recorded.
 */
export function retryReportBlock(
  payload: ReportPayload,
  blockId: string,
  attempt: ReportBlockAttempt | null,
):ReportResult<ReportPayload, { code: "REPORT_RETRY_REJECTED"; rule: ReportRetryRule } | { code: "REPORT_PAYLOAD_LIMIT" }> {
  const reject = (rule: ReportRetryRule) => ({ ok: false as const, error: { code: "REPORT_RETRY_REJECTED" as const, rule } });
  const ineligible = canRetryReportBlock(payload, blockId);
  if (ineligible !== null) return reject(ineligible);
  const at = payload.blocks.findIndex((record) => record.blockId === blockId);
  const record = payload.blocks[at]!;
  if (attempt === null) return reject("binding_unavailable");
  const parsed = reportBlockAttempt.safeParse(attempt);
  if (!parsed.success) return reject("attempt_invalid");
  if (record.attempts.some((earlier) => earlier.attemptId === parsed.data.attemptId)) return reject("duplicate_attempt");
  const blocks = payload.blocks.map((other, i) => (i === at ? { blockId, attempts: [...record.attempts, parsed.data] } : other));
  const next: ReportPayload = { ...payload, blocks };
  if (utf8Bytes(JSON.stringify(next)) > REPORT_LIMITS.maxPayloadBytes) return { ok: false, error: { code: "REPORT_PAYLOAD_LIMIT" } };
  return { ok: true, value: next };
}

/** Canonical JSON (sorted keys, no whitespace): the digest input. */
export function canonicalReportJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalReportJson).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.keys(value)
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalReportJson((value as Record<string, unknown>)[key])}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

/** sha256 of the canonical payload. A retry changes it; readers use it to detect corruption, not tampering. */
export async function reportDigest(payload: ReportPayload): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalReportJson(payload)));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The envelope of `payload` under `digest`, before the envelope schema judges it: the one place its fields are made. */
function envelopeOf(payload: ReportPayload, subjects: readonly string[], digest: string): ReportEnvelope {
  const root = payload.spec.elements.find((element) => element.id === payload.spec.root);
  if (root?.type !== "report_root") throw new Error("payload spec has no report_root");
  const ready = payload.blocks.map(currentReadyAttempt).filter((attempt) => attempt !== null);
  // The earliest ready date: the one date on the summary never makes the report look newer than its oldest data.
  const asOf = ready.map((attempt) => attempt.asOf).sort()[0] ?? null;
  const stale = [...new Set(ready.flatMap((attempt) => attempt.staleDatasets ?? []))].sort().slice(0, 8);
  return {
    schemaVersion: REPORT_LAYOUT_SCHEMA_VERSION,
    reportId: payload.reportId,
    status: ready.length > 0 ? "completed" : "failed",
    title: root.props.title,
    layout: root.props.layout,
    digest,
    summary: {
      subjects: subjects.slice(0, 8),
      blockCount: payload.blocks.length,
      readyBlockCount: ready.length,
      degradedBlockCount: payload.blocks.length - ready.length,
      asOf,
      staleDatasets: stale,
    },
    ...(ready.length > 0 ? {} : { error: { code: "REPORT_NO_READY_BLOCK" as const } }),
  };
}

/** A SHA-256 hex digest always has 64 characters, so this stand-in gives the envelope its exact size. */
const DIGEST_STAND_IN = "0".repeat(64);

/**
 * Whether `buildReportEnvelope(payload, subjects)` succeeds, decided synchronously so a host can ask in the step that
 * writes: after composition, patching or retry accepts and before the payload is stored. It checks the
 * envelope that `buildReportEnvelope` builds, with a stand-in digest of the same length. A host refuses a payload whose
 * envelope does not fit as `REPORT_PAYLOAD_LIMIT` (the report is too large) and stores nothing.
 */
export function reportEnvelopeFits(payload: ReportPayload, subjects: readonly string[]): boolean {
  return reportEnvelope.safeParse(envelopeOf(payload, subjects, DIGEST_STAND_IN)).success;
}

/**
 * Build the envelope for a stored report. `subjects` are short display codes chosen by the host. It throws for a
 * payload whose envelope `reportEnvelopeFits` refuses; a host asks that before it stores the payload.
 */
export async function buildReportEnvelope(payload: ReportPayload, subjects: readonly string[]): Promise<ReportEnvelope> {
  return reportEnvelope.parse(envelopeOf(payload, subjects, await reportDigest(payload)));
}

export function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).length;
}

/** The value at `path` in `input`, or undefined when a step is not an own key. */
function valueAt(input: unknown, path: readonly PropertyKey[]): unknown {
  let node = input;
  for (const key of path) {
    if (node === null || typeof node !== "object" || !Object.hasOwn(node, key)) return undefined;
    node = (node as Record<PropertyKey, unknown>)[key];
  }
  return node;
}

const literalList = (values: readonly unknown[]) => values.map((value) => JSON.stringify(value)).join(" | ");

function bound(issue: { origin: string; minimum?: unknown; maximum?: unknown; inclusive?: boolean }, side: "at least" | "at most"): string {
  const limit = side === "at least" ? issue.minimum : issue.maximum;
  const unit = issue.origin === "string" ? " characters" : issue.origin === "array" ? " items" : "";
  return issue.inclusive === false ? `${side === "at least" ? "more" : "less"} than ${String(limit)}${unit}` : `${side} ${String(limit)}${unit}`;
}

/** What one non-key issue expects: the type, the allowed values, the pattern or the bound. */
function expectedOf(issue: z.core.$ZodIssue): string | undefined {
  switch (issue.code) {
    case "invalid_type":
      return issue.expected;
    case "invalid_value":
      return literalList(issue.values);
    case "invalid_union": {
      // A discriminated union lists its options; a union of literals (`columns`) lists each branch's values.
      const options = (issue as { options?: readonly unknown[] }).options;
      if (options !== undefined) return literalList(options);
      const values = issue.errors.flatMap((branch) => branch.flatMap((inner) => (inner.code === "invalid_value" && inner.path.length === 0 ? inner.values : [])));
      return values.length > 0 ? literalList(values) : undefined;
    }
    case "invalid_format":
      return issue.format === "regex" ? (issue as { pattern?: string }).pattern : issue.format;
    case "too_small":
      return bound(issue, "at least");
    case "too_big":
      return bound(issue, "at most");
    default:
      return undefined;
  }
}

function problemOf(issue: z.core.$ZodIssue): Exclude<ReportSchemaProblem, "missing" | "unknown"> {
  switch (issue.code) {
    case "invalid_type":
      return "type";
    case "invalid_format":
      return "format";
    case "too_small":
      return "too_small";
    case "too_big":
      return "too_big";
    default:
      return "value";
  }
}

/** Every field the schema refuses, in schema order: one issue per unknown key, `missing` for an absent required field. */
function schemaIssues(error: z.ZodError, input: unknown, base: readonly PropertyKey[] = []): ReportSchemaIssue[] {
  return error.issues.flatMap((issue): ReportSchemaIssue[] => {
    const path = [...base, ...issue.path];
    if (issue.code === "unrecognized_keys") return issue.keys.map((key) => ({ pointer: jsonPointer([...path, key]), problem: "unknown" }));
    const expected = expectedOf(issue);
    const problem = valueAt(input, issue.path) === undefined ? "missing" : problemOf(issue);
    return [{ pointer: jsonPointer(path), problem, ...(expected === undefined ? {} : { expected }) }];
  });
}

function jsonPointer(path: readonly PropertyKey[]): string {
  return path.map((key) => `/${String(key).replace(/~/g, "~0").replace(/\//g, "~1")}`).join("");
}

