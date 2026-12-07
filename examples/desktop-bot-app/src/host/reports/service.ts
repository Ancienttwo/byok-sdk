/**
 * The Host side of report tools and bridge methods (ADR-056 and ADR-062).
 */
import {
  applyReportSpecPatch, canonicalReportJson, canRetryReportBlock, checkReportPatchRevision, composeReportPayload, currentReadyAttempt,
  parseReportPatch, patchReportPayload, REPORT_LIMITS, reportBlockStatus, reportEnvelopeFits, retryReportBlock, validateReportLayout,
  type ReportBlockStatus, type ReportLayoutError, type ReportLayoutSpec, type ReportPatchError, type ReportPatchRule,
  type ReportRetryRule, type ReportRevConflict, type ReportSchemaIssue, type ReportSchemaProblem, type ReportSpecRule, type ReportValidationHooks,
} from '@byok-sdk/protocol/report-layout';
import { BridgeError } from '../../bridge/protocol.ts';
import { WIDGET_LIMITS } from '../../widgets/limits.ts';
import type { ReportToolOutcome } from '../../widgets/types.ts';
import { refuseCall, reportNotFound, widgetTaskInactive, type HostStore } from '../store/store.ts';
import type { ReportItemCopy, ReportRead, ReportRecord, ReportWriteResult, StagedReport, WidgetCaller } from '../store/types.ts';
import { READ_REPORT_INPUT } from '../widgets/protocol.ts';
import type { BlockRefRule, ReportBlockOutcome, ReportExtensions, ReportScope, ResolvedReportBlock } from './extensions.ts';

/** L1's `field` (`elements[5].props.markdown`) as a JSON Pointer into the arguments (`/elements/5/props/markdown`). */
export function fieldPointer(field: string): string {
  return field.replace(/\[(\d+)\]/g, '.$1').split('.').filter(token => token !== '')
    .map(token => `/${token.replace(/~/g, '~0').replace(/\//g, '~1')}`).join('');
}

const BLOCK_REF_MESSAGES: Readonly<Record<BlockRefRule, string>> = {
  block_ref_unknown_kind: 'Not a block kind of this app',
  block_ref_model_filled: 'This kind shows numbers from the model; only a data widget can be a report block',
  block_ref_binding: 'The binding must be { widgetId } of a widget that render_widget returned',
  block_ref_not_found: 'This Bot has no widget with this id',
  block_ref_other_turn: 'The widget was rendered in another turn; render it again in this turn',
  block_ref_folded: 'The widget is above a context clear',
  block_ref_kind_mismatch: 'The kind must be the component of the cited widget',
  block_ref_duplicate: 'Another block already cites this widget',
};

/**
 * What each L1 layout rule asks for, so the model can correct the field the pointer names. A forbidden-term refusal
 * does not repeat the term (ADR-056 D11). A `schema` refusal lists every refused field (`SCHEMA_PROBLEM_MESSAGES`).
 */
const LAYOUT_RULE_MESSAGES: Readonly<Record<Exclude<ReportSpecRule, 'schema'>, string>> = {
  spec_bytes: `The report is larger than ${REPORT_LIMITS.maxSpecBytes} bytes; shorten the text or use fewer elements`,
  duplicate_id: 'Another element already has this id',
  root_not_report_root: 'root must be the id of the one report_root element',
  multiple_report_root: 'A report has exactly one report_root element',
  unknown_child: 'children may list only ids of elements in this report',
  multiple_parents: 'An element may be the child of only one parent',
  cycle: 'An element may not contain itself or the report_root',
  orphan: 'Every element must be reachable from the report_root through children',
  depth: `The report may nest at most ${REPORT_LIMITS.maxDepth} levels, counting the report_root`,
  tabs_child_not_tab_panel: 'Every child of tabs must be a tab_panel',
  tab_panel_outside_tabs: 'A tab_panel must be a child of tabs',
  default_tab_missing: 'defaultTabId must be the id of one of the tabs children',
  grid_nested_container: 'A grid cell may not hold a section, grid or tabs',
  duplicate_block_id: 'Another block already has this blockId',
  unknown_block: 'This is not a blockId of the blocks list',
  block_not_mounted: 'Every block must be shown by a data_block element',
  raw_html: 'Markdown may not contain HTML',
  forbidden_term: 'This text contains a term the app does not allow; rephrase it',
  filter_bar_placement: 'A filter_bar must be a direct child of the report_root',
  multiple_filter_bar: 'A report has at most one filter_bar; put every filter in it',
  duplicate_filter_id: 'Another filter already has this id',
  duplicate_filter_value: 'Another option of this filter already has this value',
  default_filter_value_missing: 'defaultValue must be the value of one of the options',
  visible_when_unknown_filter: 'visibleWhen.filter must be the id of a filter in the filter_bar',
  visible_when_unknown_value: 'visibleWhen.in may list only values of that filter\'s options',
  filter_empty_container: 'For some filter value this container shows no child; give every value something to show',
};

/** What is wrong with one field of a `schema` refusal; L1's `expected` follows it. */
const SCHEMA_PROBLEM_MESSAGES: Readonly<Record<ReportSchemaProblem, string>> = {
  missing: 'This required field is missing',
  unknown: 'This object has no such field in the schema',
  type: 'This field has the wrong type',
  value: 'This value is not allowed',
  format: 'This value does not match the pattern',
  too_small: 'This value is too short or too small',
  too_big: 'This value is too long or too large',
};

const specInvalid = (field: string, rule: string, message: string) => refuseCall('REPORT_SPEC_INVALID', rule, fieldPointer(field), message);

/** Every field the schema refuses, up to the issue limit of a tool failure (ADR-053 D6), so the model fixes them in one call. */
function schemaFailure<E extends 'REPORT_SPEC_INVALID' | 'REPORT_PATCH_INVALID'>(error: E, issues: readonly ReportSchemaIssue[]) {
  return {
    ok: false as const,
    failure: {
      error,
      reason: 'schema',
      issues: issues.slice(0, WIDGET_LIMITS.issues).map(({ pointer, problem, expected }) => ({
        pointer, keyword: problem,
        message: expected === undefined ? SCHEMA_PROBLEM_MESSAGES[problem] : `${SCHEMA_PROBLEM_MESSAGES[problem]}; expected ${expected}`,
      })),
      truncated: issues.length > WIDGET_LIMITS.issues,
    },
  };
}

function layoutFailure(error: ReportLayoutError) {
  if (error.code === 'REPORT_SPEC_INVALID') {
    return error.rule === 'schema' ? schemaFailure(error.code, error.issues) : specInvalid(error.field, error.rule, LAYOUT_RULE_MESSAGES[error.rule]);
  }
  // The token is the model's own text, and it needs it to correct the field. Nothing logs it.
  return refuseCall('REPORT_NARRATIVE_UNSUPPORTED_NUMBER', 'unsupported_number', fieldPointer(error.field),
    `No cited block shows the number ${error.token}; write only numbers that the cited blocks display`);
}

const PATCH_RULE_MESSAGES: Readonly<Record<Exclude<ReportPatchRule, 'schema'>, string>> = {
  patch_bytes: `The patch is larger than ${REPORT_LIMITS.maxPatchBytes} bytes`,
  path_forbidden: 'This operation cannot edit the given path',
  root_remove_forbidden: 'The report_root cannot be removed',
  path_not_found: 'The target or its parent does not exist in the required form',
  index_out_of_bounds: 'The index is outside the list at this operation',
  block_id_reused: 'Use a new blockId for a new binding',
};

function patchFailure(error: ReportPatchError) {
  if (error.rule === 'schema') return schemaFailure(error.code, error.issues);
  return refuseCall(error.code, error.rule, error.rule === 'patch_bytes' ? '' : `/ops/${error.opIndex}/path`, PATCH_RULE_MESSAGES[error.rule]);
}

function revConflict({ code, currentRev }: ReportRevConflict) {
  const result = refuseCall(code, 'rev-conflict', '/baseRev', 'Read the current report and retry with its revision');
  return { ...result, failure: { ...result.failure, currentRev } };
}

type Resolution =
  | { readonly ok: true; readonly blocks: ReadonlyMap<string, ResolvedReportBlock>; readonly subjects: readonly string[] }
  | { readonly ok: false; readonly index: number; readonly rule: BlockRefRule };

/** Resolves every block in spec order; the first block that fails stops it. */
function resolveBlocks(spec: ReportLayoutSpec, scope: ReportScope, { registry, evidence }: ReportExtensions, stored?: ReportRecord): Resolution {
  const blocks = new Map<string, ResolvedReportBlock>();
  const sources = new Set<string>();
  for (const [index, block] of spec.blocks.entries()) {
    const retained = stored?.payload.blocks.find(record => record.blockId === block.blockId);
    if (retained !== undefined) {
      // A retained block contributes only the snapshot pinned by this report, even if its widget has since changed.
      const ready = currentReadyAttempt(retained);
      const source = registry.sourceOf(block);
      if (source !== undefined) sources.add(source);
      const copy = ready === null ? undefined : stored!.items.find(item => item.ref === ready.snapshot.ref)?.item;
      blocks.set(block.blockId, { source, attempt: ready ?? retained.attempts.at(-1)!, ...(copy === undefined ? {} : { copy }) });
      continue;
    }
    const kind = registry.kindClass(block.kind);
    if (kind !== 'host_bound') return { ok: false, index, rule: kind === undefined ? 'block_ref_unknown_kind' : 'block_ref_model_filled' };
    const resolved = registry.resolve(block, scope);
    if (!resolved.ok) return { ok: false, index, rule: resolved.rule };
    if (sources.has(resolved.value.source)) return { ok: false, index, rule: 'block_ref_duplicate' };
    sources.add(resolved.value.source);
    blocks.set(block.blockId, resolved.value);
  }
  return { ok: true, blocks, subjects: evidence.subjects([...blocks.values()]) };
}

/** A payload over L1's `maxPayloadBytes`, or one whose envelope `reportEnvelopeFits` refuses: the report is too large. */
const payloadLimit = () => refuseCall('REPORT_PAYLOAD_LIMIT', 'payload_limit', '', 'The report is over the payload limit');

const KIND_RULES: ReadonlySet<BlockRefRule> = new Set(['block_ref_unknown_kind', 'block_ref_model_filled', 'block_ref_kind_mismatch']);

/** The copies that a payload's ready attempts pin, from the outcomes that made them. */
function copiesOf(outcomes: readonly ReportBlockOutcome[]): ReportItemCopy[] {
  return outcomes.flatMap(({ attempt, copy }) => {
    if (attempt.status !== 'ready') return [];
    if (copy === undefined) throw new Error('A ready attempt needs the copy that it pins');
    return [{ ref: attempt.snapshot.ref, item: copy }];
  });
}

/** Resolve references between L1's structural and number checks so a bad reference takes precedence over a number error. */
function validateReport(args: unknown, scope: ReportScope, extensions: ReportExtensions, stored?: ReportRecord):
  ReportToolOutcome<{ spec: ReportLayoutSpec; resolved: Extract<Resolution, { ok: true }> }> {
  let resolution: Resolution | undefined;
  // L1 calls the evidence hook and reads `subjectCodes` only in its number step, after its schema step, so `args` is a
  // valid spec by then. The first call resolves every block, in spec order.
  const resolved = () => resolution ??= resolveBlocks(args as ReportLayoutSpec, scope, extensions, stored);
  const hooks: ReportValidationHooks = {
    evidence: blockId => {
      const blocks = resolved();
      return blocks.ok ? extensions.evidence.evidence(blockId, blocks.blocks.get(blockId)!) : null;
    },
    get subjectCodes() {
      const blocks = resolved();
      return blocks.ok ? blocks.subjects : [];
    },
    forbiddenTerm: text => extensions.terms.forbiddenTerm(text),
  };
  const validated = validateReportLayout(args, hooks);
  if (!validated.ok && validated.error.code === 'REPORT_SPEC_INVALID') return layoutFailure(validated.error);
  const blocks = resolved();
  if (!blocks.ok) {
    const at = `blocks[${blocks.index}].${KIND_RULES.has(blocks.rule) ? 'kind' : 'binding'}`;
    return specInvalid(at, blocks.rule, BLOCK_REF_MESSAGES[blocks.rule]);
  }
  if (!validated.ok) return layoutFailure(validated.error);
  return { ok: true, value: { spec: validated.value, resolved: blocks } };
}

function stageReport(payload: ReturnType<typeof patchReportPayload>, subjects: readonly string[], items: () => ReportItemCopy[]):
  ReportToolOutcome<StagedReport> {
  if (payload.ok) {
    // `board.view` builds the envelope on every read, so a payload whose envelope L1 refuses is never stored.
    if (!reportEnvelopeFits(payload.value, subjects)) return payloadLimit();
    return { ok: true, value: { payload: payload.value, subjects, items: items() } };
  }
  switch (payload.error.code) {
    case 'REPORT_NO_READY_BLOCK':
      return refuseCall('REPORT_NO_READY_BLOCK', 'no_ready_block', '/blocks', 'No block of the report has data');
    case 'REPORT_PAYLOAD_LIMIT':
      return payloadLimit();
    case 'REPORT_REV_CONFLICT':
      return revConflict(payload.error);
    default:
      // The spec already passed L1. Only a registry's first attempt can fail here.
      throw new Error('The block registry made an invalid first attempt');
  }
}

const firstAttempts = (blocks: ReadonlyMap<string, ResolvedReportBlock>) =>
  Object.fromEntries([...blocks].map(([id, block]) => [id, block.attempt]));

export function composeReport(args: unknown, caller: WidgetCaller, extensions: ReportExtensions): ReportToolOutcome<ReportWriteResult> {
  const turn = caller.activeTurn();
  if (!turn) return widgetTaskInactive();
  const validated = validateReport(args, { botId: turn.botId, turnId: turn.id }, extensions);
  if (!validated.ok) return validated;
  const { spec, resolved: { blocks, subjects } } = validated.value;
  return extensions.outlet.write(caller, id =>
    stageReport(composeReportPayload(id, spec, firstAttempts(blocks)), subjects, () => copiesOf([...blocks.values()])));
}

export function patchReport(args: unknown, caller: WidgetCaller, extensions: ReportExtensions): ReportToolOutcome<ReportWriteResult> {
  const parsed = parseReportPatch(args);
  if (!parsed.ok) return patchFailure(parsed.error);
  const { reportId, baseRev, ops } = parsed.value;
  return extensions.outlet.patch(caller, reportId, (stored, turnId) => {
    const conflict = checkReportPatchRevision(baseRev, stored.rev);
    if (conflict !== null) return revConflict(conflict);
    const applied = applyReportSpecPatch(stored.payload.spec, ops);
    if (!applied.ok) return patchFailure(applied.error);
    const validated = validateReport(applied.value, { botId: stored.botId, turnId }, extensions, stored);
    if (!validated.ok) return validated;
    const { spec, resolved: { blocks, subjects } } = validated.value;
    const retainedIds = new Set(stored.payload.blocks.map(block => block.blockId));
    const added = new Map([...blocks].filter(([id]) => !retainedIds.has(id)));
    const next = patchReportPayload(stored.payload, stored.rev, baseRev, spec, firstAttempts(added));
    return stageReport(next, subjects, () => {
      const refs = new Set(stored.payload.blocks.filter(block => blocks.has(block.blockId))
        .flatMap(block => block.attempts.flatMap(attempt => attempt.status === 'ready' ? [attempt.snapshot.ref] : [])));
      return [...stored.items.filter(item => refs.has(item.ref)), ...copiesOf([...added.values()])];
    });
  });
}

interface ReportToolDetail extends ReportWriteResult {
  spec: ReportLayoutSpec;
  blocks: { blockId: string; status: ReportBlockStatus; attempts: number }[];
}

function reportToolSummary({ id, rev, subjects, payload }: ReportRecord) {
  const root = payload.spec.elements.find(element => element.id === payload.spec.root);
  if (root?.type !== 'report_root') throw new Error('payload spec has no report_root');
  const blockCount = payload.blocks.length;
  const readyBlockCount = payload.blocks.filter(block => reportBlockStatus(block) === 'ready').length;
  return {
    id, rev, title: root.props.title, layout: root.props.layout, subjects,
    blockCount, readyBlockCount, degradedBlockCount: blockCount - readyBlockCount,
  };
}

export type ReportToolRead = ReportToolDetail | { reports: ReturnType<typeof reportToolSummary>[]; truncated: boolean };

export function readReport(args: unknown, caller: WidgetCaller, store: Pick<HostStore, 'visibleReport' | 'visibleReports'>): ReportToolOutcome<ReportToolRead> {
  const turn = caller.activeTurn();
  if (!turn) return widgetTaskInactive();
  const parsed = READ_REPORT_INPUT.safeParse(args);
  if (!parsed.success) return specInvalid('reportId', 'schema', 'Supply only a valid reportId or omit it to list visible reports');
  const { reportId } = parsed.data;
  if (reportId === undefined) {
    const { reports, truncated } = store.visibleReports(turn);
    return { ok: true, value: { reports: reports.map(reportToolSummary), truncated } };
  }
  const stored = store.visibleReport(turn, reportId);
  if (!stored) return reportNotFound();
  const { id, rev, payload } = stored;
  return { ok: true, value: { id, rev, spec: payload.spec, blocks: payload.blocks.map(block => ({
    blockId: block.blockId, status: reportBlockStatus(block), attempts: block.attempts.length,
  })) } };
}

const text = (value: unknown, name: string): string => {
  if (typeof value !== 'string' || value === '') throw new BridgeError('invalid_params', `${name} must be a non-empty string`);
  return value;
};
const record = (params: unknown, method: string): Record<string, unknown> => {
  if (typeof params !== 'object' || params === null || Array.isArray(params)) throw new BridgeError('invalid_params', `${method} needs an object`);
  return params as Record<string, unknown>;
};

const unknownReport = () => new BridgeError('invalid_params', 'Unknown report for this Bot');

/** The bridge answer to a refused retry (ADR-056 D7). `block_ready` is no refusal; the caller answers the current rev. */
function retryRefusal(rule: Exclude<ReportRetryRule, 'block_ready'> | 'payload_limit'): Error {
  switch (rule) {
    case 'unknown_block': return new BridgeError('invalid_params', 'The report has no such block');
    case 'binding_unavailable': return new BridgeError('invalid_params', 'This block cannot be fetched again');
    case 'attempt_limit': return new BridgeError('method_failed', 'This block has no retries left');
    case 'payload_limit': return new BridgeError('method_failed', 'The report is over the payload limit');
    // The Host made the attempt itself, so these are its own defects.
    case 'attempt_invalid':
    case 'duplicate_attempt': return new Error(`The Host made a retry attempt that L1 refuses: ${rule}`);
  }
}

/**
 * `thread.report` and `thread.retryReportBlock`. A retry is the Host's own action: no model call, no K8 input, and no widget of
 * the Turn's quota. One retry of a block runs at a time; a second request for it waits for the same result.
 */
export class ReportService {
  readonly #store: Pick<HostStore, 'report'>;
  readonly #extensions: ReportExtensions;
  readonly #changed: () => void;
  readonly #retries = new Map<string, Promise<{ rev: number }>>();

  constructor(options: { store: Pick<HostStore, 'report'>; extensions: ReportExtensions; changed: () => void }) {
    this.#store = options.store;
    this.#extensions = options.extensions;
    this.#changed = options.changed;
  }

  read(params: unknown): ReportRead {
    const value = record(params, 'thread.report');
    const stored = this.#store.report(text(value.botId, 'botId'), text(value.itemKey, 'itemKey'));
    if (!stored) throw unknownReport();
    return { rev: stored.rev, payload: stored.payload, items: stored.items };
  }

  retryBlock(params: unknown): Promise<{ rev: number }> {
    let botId: string, itemKey: string, blockId: string;
    try {
      const value = record(params, 'thread.retryReportBlock');
      [botId, itemKey, blockId] = [text(value.botId, 'botId'), text(value.itemKey, 'itemKey'), text(value.blockId, 'blockId')];
    } catch (error) {
      return Promise.reject(error);
    }
    const key = JSON.stringify([botId, itemKey, blockId]);
    const running = this.#retries.get(key);
    if (running) return running;
    const retry = this.#retry(botId, itemKey, blockId).finally(() => this.#retries.delete(key));
    this.#retries.set(key, retry);
    return retry;
  }

  async #retry(botId: string, itemKey: string, blockId: string): Promise<{ rev: number }> {
    const stored = this.#store.report(botId, itemKey);
    if (!stored) throw unknownReport();
    // Judged from the stored report alone, before anything reruns.
    const ineligible = canRetryReportBlock(stored.payload, blockId);
    if (ineligible === 'block_ready') return { rev: stored.rev };
    if (ineligible !== null) throw retryRefusal(ineligible);
    const block = stored.payload.spec.blocks.find(candidate => candidate.blockId === blockId)!;
    const attempts = stored.payload.blocks.find(candidate => candidate.blockId === blockId)!.attempts.length;
    const rerun = await this.#extensions.registry.rerun(block, `a${attempts + 1}`, { botId, turnId: stored.turnId });
    let current = stored.rev;
    const written = this.#extensions.outlet.update(botId, itemKey, (latest: ReportRecord) => {
      current = latest.rev;
      const latestBlock = latest.payload.spec.blocks.find(candidate => candidate.blockId === blockId);
      if (latestBlock === undefined || canonicalReportJson(latestBlock) !== canonicalReportJson(block)) {
        return { ok: false, refusal: 'unknown_block' as const };
      }
      // `null` asks L1 to refuse it as `binding_unavailable`, after the rules that the stored report decides.
      const next = retryReportBlock(latest.payload, blockId, rerun?.attempt ?? null);
      if (!next.ok) return { ok: false, refusal: next.error.code === 'REPORT_PAYLOAD_LIMIT' ? 'payload_limit' as const : next.error.rule };
      // As at compose: an envelope that L1 would refuse on read is too large to store.
      if (!reportEnvelopeFits(next.value, latest.subjects)) return { ok: false, refusal: 'payload_limit' as const };
      return { ok: true, value: { payload: next.value, subjects: latest.subjects, items: [...latest.items, ...copiesOf(rerun ? [rerun] : [])] } };
    });
    if (written === undefined) throw unknownReport();
    if (!written.ok) {
      if (written.refusal === 'block_ready') return { rev: current };
      throw retryRefusal(written.refusal);
    }
    this.#changed();
    return { rev: written.rev };
  }
}

