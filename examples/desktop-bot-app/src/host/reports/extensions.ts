/**
 * The four Host extension points of a report (ADR-056 D12): the block registry, the number evidence, the forbidden
 * terms and the storage outlet. `compose.ts` assembles them; a custom build replaces their implementations and changes
 * no caller. L1, the check order of `compose_report` (D3), the renderer and the bridge are not extension points.
 */
import type { JsonValue } from '@byok-sdk/core';
import type { ReportBlockAttempt, ReportBlockSpec, ReportEvidenceNumber } from '@byok-sdk/protocol/report-layout';
import type { ReportToolOutcome } from '../../widgets/types.ts';
import type { HostStore } from '../store/store.ts';
import type { ReportItemId, ReportRecord, ReportWriteResult, StagedReport, WidgetCaller } from '../store/types.ts';

/**
 * The Host's own `REPORT_SPEC_INVALID.rule` values for the blocks of a spec, apart from L1's `REPORT_SPEC_RULES`, in
 * the order they are checked for one block.
 */
export const BLOCK_REF_RULES = [
  /** The registry does not know the `kind`. */
  'block_ref_unknown_kind',
  /** The `kind` is model-filled: its numbers come from the model's arguments, so it is no data block (O11). */
  'block_ref_model_filled',
  /** The `binding` is not one this registry reads. */
  'block_ref_binding',
  /** Nothing the Bot owns answers the binding. */
  'block_ref_not_found',
  /** The binding names something of another Turn. */
  'block_ref_other_turn',
  /** A clear folded what the binding names. */
  'block_ref_folded',
  /** What the binding names is not of this `kind`. */
  'block_ref_kind_mismatch',
  /** Another block of the spec already cites what the binding names. */
  'block_ref_duplicate',
] as const;
export type BlockRefRule = (typeof BLOCK_REF_RULES)[number];

/** Whether a kind's numbers are bound by the Host or filled in by the model (ADR-056 O11). */
export type ReportBlockKindClass = 'host_bound' | 'model_filled';

/** The Bot and Turn that compose a report, or that composed the report a retry acts on. */
export interface ReportScope {
  readonly botId: string;
  readonly turnId: string;
}

/** One attempt at a block and, when it is ready, the copy that its `snapshot` pins. */
export interface ReportBlockOutcome {
  readonly attempt: ReportBlockAttempt;
  /** Present exactly when `attempt` is ready; stored under `attempt.snapshot.ref`. */
  readonly copy?: JsonValue;
}

/** A block of a composing report as its registry resolved it. */
export interface ResolvedReportBlock extends ReportBlockOutcome {
  /** What the binding names; no two blocks of a report may name the same (`block_ref_duplicate`). */
  readonly source: string | undefined;
}

/** The block registry: the one place that decides what a block is and where its data comes from (ADR-056 §3). */
export interface ReportBlockRegistry {
  /** The class of a kind, or undefined for a kind this registry does not know. Only `host_bound` kinds may be data blocks. */
  kindClass(kind: string): ReportBlockKindClass | undefined;
  /** The original binding's deduplication key, without re-resolving its data. */
  sourceOf(block: ReportBlockSpec): string | undefined;
  /**
   * Resolves a block of a host-bound kind to its first attempt. It runs in the synchronous step of `compose_report`,
   * so it reads Host state and never waits. It may refuse with any rule from `block_ref_binding` on, except
   * `block_ref_duplicate`, which the caller checks across blocks.
   */
  resolve(block: ReportBlockSpec, scope: ReportScope): { ok: true; value: ResolvedReportBlock & { readonly source: string } } | { ok: false; rule: Exclude<BlockRefRule, 'block_ref_unknown_kind' | 'block_ref_model_filled' | 'block_ref_duplicate'> };
  /**
   * Reruns a block's original binding for a single-block retry, as attempt `attemptId`. Null when this registry cannot
   * rerun it, which refuses the retry as `binding_unavailable` and records nothing.
   */
  rerun(block: ReportBlockSpec, attemptId: string, scope: ReportScope): Promise<ReportBlockOutcome | null>;
}

/** The number evidence of L1's allow-list (`ReportValidationHooks.evidence`) and the subjects of a report. */
export interface ReportEvidenceSource {
  /**
   * The numbers the model saw that the block shows, or null when it has none (a block without a ready attempt). It
   * never answers "anything goes".
   */
  evidence(blockId: string, block: ResolvedReportBlock): readonly ReportEvidenceNumber[] | null;
  /** The security codes of the report's subjects: exempt from the number check and shown in the envelope summary. */
  subjects(blocks: readonly ResolvedReportBlock[]): readonly string[];
}

/** The forbidden-term list (`ReportValidationHooks.forbiddenTerm`). A hit is always `REPORT_SPEC_INVALID` `forbidden_term`. */
export interface ReportForbiddenTerms {
  /** The matched term in `text`, or null. */
  forbiddenTerm(text: string): string | null;
}

/**
 * Where an accepted report goes. The Host store stays the one source that the transcript, `thread.report` and retries read:
 * a custom outlet writes through the default one first, then publishes elsewhere after the commit, keyed by the report
 * id.
 */
export interface ReportOutlet {
  /** Writes an accepted report in the transaction of `compose_report` (`HostStore.writeReport`). */
  write(caller: WidgetCaller, stage: (id: ReportItemId) => ReportToolOutcome<StagedReport>): ReportToolOutcome<ReportWriteResult>;
  /** Writes one accepted patch and counts it against the calling Turn. */
  patch(caller: WidgetCaller, key: string, stage: (record: ReportRecord, turnId: string) => ReportToolOutcome<StagedReport>): ReportToolOutcome<ReportWriteResult>;
  /** Writes one retried attempt (`HostStore.updateReport`). */
  update<R>(botId: string, key: string, stage: (record: ReportRecord) => { ok: true; value: StagedReport } | { ok: false; refusal: R }):
    { ok: true; rev: number } | { ok: false; refusal: R } | undefined;
}

export interface ReportExtensions {
  readonly registry: ReportBlockRegistry;
  readonly evidence: ReportEvidenceSource;
  readonly terms: ReportForbiddenTerms;
  readonly outlet: ReportOutlet;
}

/** How `compose.ts` makes the extension points once the k8 domain has opened the Host store. */
export type ReportExtensionsFactory = (store: HostStore) => ReportExtensions;
