/* ------------------------------------------------------------------------- *
 * #1099 S1 — pure TaskRunner reducer state model.
 *
 * This module is deliberately pure: no fs, timers, process, network,
 * Promise, Session, lease, outbox or clock. Every timestamp / id / generation
 * arrives on the event; the reducer only decides the next frozen snapshot and
 * an ordered list of effect descriptions for the IO host (S3+) to execute.
 * See https://github.com/Ancienttwo/byok-sdk/pull/1215 §4–§8.
 * ------------------------------------------------------------------------- */

/** Internal task lifecycle phase. Not the wire TaskState (protocol/task-state.ts). */
export type TaskPhase =
  | 'received'
  | 'admitting'
  | 'claiming'
  | 'claimed'
  | 'running'
  | 'awaiting_approval'
  | 'terminalizing'
  | 'retiring'
  | 'finished'
  | 'declined';

/** Ordered effect classes (§6.1): atomic groups cannot be interleaved. */
export type EffectMode = 'atomic' | 'barrier' | 'bestEffort';

export type TerminalKind = 'complete' | 'failed' | 'cancelled' | 'declined';
export type TerminalCause = 'complete' | 'failed' | 'cancelled' | 'declined' | 'rejected' | 'shutdown';
export type TerminalStage = 'selected' | 'evidence' | 'envelope' | 'sent' | 'closed' | 'committed';
export type ApprovalKind = 'tool-authorization' | 'task-terminal';
export type ApprovalDecision = 'approve' | 'reject';
export type ApprovalOrigin =
  | 'wire'
  | 'in-process'
  | 'control-socket'
  | 'timeout'
  | 'withdraw'
  | 'eviction'
  | 'fail-closed';

/** Every effect the host executor knows, in one vocabulary (§6.2). */
export type EffectKind =
  | 'journal.admission'
  | 'open.preparation'
  | 'reserve.home'
  | 'admission.limits'
  | 'prepare.runtime'
  | 'bind.workspace'
  | 'seal.manifest'
  | 'pin.preparation'
  | 'track.inflight'
  | 'consume.pendingCancelled'
  | 'send.decline'
  | 'send.claim'
  | 'send.terminal'
  | 'send.started'
  | 'send.cancelled'
  | 'send.fail'
  | 'send.approval_request'
  | 'send.approval_resolved'
  | 'flush.batcher'
  | 'stop.batcher'
  | 'stop.draft'
  | 'abort.blob'
  | 'abort.inflightBlob'
  | 'abort.inflightBlobs'
  | 'revoke.host_contexts'
  | 'revoke.allHostContexts'
  | 'revoke.message_context'
  | 'delete.contexts'
  | 'delete.host_contexts'
  | 'register.startup_owner'
  | 'dispose.startup'
  | 'dispose.startup_all'
  | 'transfer.startup'
  | 'startup.stopRetry'
  | 'start.runtime'
  | 'bind.session'
  | 'persist.handoff'
  | 'activate.message'
  | 'register.active'
  | 'arm.max_duration'
  | 'start.pump'
  | 'register.approval'
  | 'arm.approval_timeout'
  | 'clear.timeout'
  | 'resolve.approval'
  | 'resolve.approval_promise'
  | 'dispatch.next_approval'
  | 'drain.approval_queue'
  | 'persist.evidence'
  | 'prepare.envelope'
  | 'interrupt.session'
  | 'await.close'
  | 'await.terminal_commit'
  | 'retry.close'
  | 'retry.commit'
  | 'publish.record'
  | 'snapshot.memory'
  | 'release.lease'
  | 'release.pin'
  | 'release.scratch'
  | 'release.home_reservation'
  | 'release.deviceSlot'
  | 'finish'
  | 'finish.declined'
  | 'failClaimedAgent'
  | 'steer.session'
  | 'await.offerSettlements'
  | 'shutdown.fail_active_tasks'
  | 'report.disposalFailure';

/** Pure effect description; never a handle or a closure. */
export interface Effect {
  readonly kind: EffectKind;
  readonly taskId?: string;
  readonly reason?: string;
  readonly retryable?: boolean;
  readonly token?: string;
  readonly requestId?: string;
  readonly approvalId?: string;
  readonly decision?: ApprovalDecision;
  readonly approved?: boolean;
  readonly origin?: ApprovalOrigin;
  readonly stage?: string;
  readonly detail?: Readonly<Record<string, string | number | boolean>>;
}

/** Pre-execution predicate (§6.1). */
export interface EffectRequires {
  readonly phase?: readonly TaskPhase[];
  readonly claim?: 'required' | 'forbidden';
  readonly terminal?: 'none' | 'selected';
  readonly generation?: number;
  readonly alwaysRun?: boolean;
}

/** A completion event the host enqueues after a synchronous atomic effect. */
export type ReducerEventTemplate = Omit<ReducerEvent, 'type' | 'taskId' | 'atMs'> & {
  readonly type: ReducerEventType;
};

export interface EffectEnvelope {
  readonly id: string;
  readonly effect: Effect;
  readonly asOfRevision: number;
  readonly mode: EffectMode;
  readonly requires?: EffectRequires;
  /** Present only for atomic effects that produce their own completion synchronously. */
  readonly completion?: ReducerEventTemplate;
}

/** Intermediate effect produced by a transition row, before envelope ids. */
export interface EffectSpec {
  readonly effect: Effect;
  readonly mode: EffectMode;
  readonly requires?: EffectRequires;
  readonly completion?: ReducerEventTemplate;
}

/* -------------------------------- State -------------------------------- */

export interface OfferMessageFactsV1 {
  readonly required: boolean;
  readonly contentType?: string;
  readonly maxBytes?: number;
}

export interface OfferTerminalProjectionV1 {
  readonly mode: string;
  readonly contract?: string;
}

export interface OfferPreparationV1 {
  readonly reference: string;
  readonly memoryMode: string;
}

/** Decision-relevant offer facts only; no instruction/schema/payload bytes. */
export interface OfferFactsV1 {
  readonly digest: string;
  readonly readerAttempt: boolean;
  readonly homeAccess: 'writer' | 'memory-reader';
  readonly egressEnabled: boolean;
  readonly requiredToolsets: readonly string[];
  readonly requiredSkills?: readonly string[];
  readonly strict: boolean;
  readonly sealed: boolean;
  readonly agentRef?: string;
  readonly sessionRef?: string;
  readonly maxDurationMs?: number;
  readonly message?: OfferMessageFactsV1;
  readonly terminalProjection?: OfferTerminalProjectionV1;
  readonly preparation?: OfferPreparationV1;
}

export interface AdmissionDeclineV1 {
  readonly stage: string;
  readonly reason: string;
  readonly retryable: boolean;
  readonly code?: string;
}

export interface AdmissionStateV1 {
  readonly stage: string;
  readonly deviceSlot: boolean;
  readonly scratch: boolean;
  readonly lease: boolean;
  readonly pin?: string;
  readonly decline?: AdmissionDeclineV1;
}

export interface StartupStateV1 {
  readonly owner?: 'startup' | 'active';
  readonly registered: boolean;
  readonly dispose: 'none' | 'pending' | 'settled';
}

export interface ClaimStateV1 {
  readonly journaled: boolean;
  readonly sent: boolean;
}

export interface ExecutionFactsV1 {
  readonly sessionRef: string;
  readonly runtimeId: string;
  readonly harnessId?: string;
  readonly home: string;
  readonly cwd: string;
  readonly leaseId: string;
  readonly startedAtMs: number;
}

export interface PendingApprovalV1 {
  readonly approvalId: string;
  readonly requestId: string;
  readonly kind: ApprovalKind;
}

export interface ApprovalQueueEntryV1 {
  readonly requestId: string;
  readonly kind: ApprovalKind;
}

export interface ApprovalStateV1 {
  readonly pending?: PendingApprovalV1;
  readonly queue: readonly ApprovalQueueEntryV1[];
}

export interface MessageStateV1 {
  readonly accepted: boolean;
  readonly sendAttempted: boolean;
}

export interface CompletionStateV1 {
  readonly token: string;
  readonly kind: 'complete';
  readonly atMs: number;
}

export interface TerminalStateV1 {
  readonly token: string;
  readonly kind: TerminalKind;
  readonly cause: TerminalCause;
  readonly stage: TerminalStage;
  readonly evidence: 'none' | 'ok' | 'degraded';
  readonly envelope: 'none' | 'ready';
  readonly reason?: string;
  readonly retryable?: boolean;
  readonly failureClass?: string;
}

export interface CancelStateV1 {
  readonly requested: boolean;
  readonly reason?: string;
  readonly source?: 'wire' | 'in-process' | 'shutdown' | 'timeout' | 'local';
  readonly atMs?: number;
}

export interface TeardownStateV1 {
  readonly hostContexts: 'live' | 'revoked' | 'deleted';
  readonly batcher: 'stopped' | 'running';
  readonly blob: 'live' | 'aborted';
  readonly interrupt: 'none' | 'pending' | 'settled';
  readonly close: 'none' | 'pending' | 'settled' | 'failed';
  readonly commit: 'none' | 'pending' | 'ok' | 'failed';
  readonly lease: 'none' | 'held' | 'released';
  readonly pin: 'none' | 'held' | 'released';
  readonly scratch: 'none' | 'held' | 'released';
}

/** Per-task state: JSON-serializable, deep frozen, O(1) sized. */
export interface TaskStateV1 {
  readonly v: 1;
  readonly taskId: string;
  readonly generation: number;
  readonly revision: number;
  readonly phase: TaskPhase;
  readonly offer: OfferFactsV1;
  readonly admission: AdmissionStateV1;
  readonly startup: StartupStateV1;
  readonly claim: ClaimStateV1;
  readonly execution?: ExecutionFactsV1;
  readonly approval: ApprovalStateV1;
  readonly message: MessageStateV1;
  readonly completion?: CompletionStateV1;
  readonly terminal?: TerminalStateV1;
  readonly cancel: CancelStateV1;
  readonly teardown: TeardownStateV1;
}

export interface PendingCancelV1 {
  readonly taskId: string;
  readonly reason?: string;
  readonly atMs: number;
}

export interface ShutdownStateV1 {
  readonly reason: string;
  readonly atMs: number;
  readonly phase: 'stopping' | 'draining' | 'complete';
}

/** Runner-wide state: bounded collections and global gates. */
export interface RunnerStateV1 {
  readonly v: 1;
  readonly revision: number;
  readonly acceptingOffers: boolean;
  readonly shutdown?: ShutdownStateV1;
  readonly pendingCancelled: readonly PendingCancelV1[];
  readonly finished: readonly string[];
  readonly strictDeclined: readonly string[];
}

export interface ReducerSnapshot {
  readonly runner: RunnerStateV1;
  readonly task?: TaskStateV1;
}

/* -------------------------------- Events ------------------------------- */

export type ReducerEventType =
  | 'offer.received'
  | 'admission.begin'
  | 'admission.stage'
  | 'admission.declined'
  | 'admission.claimable'
  | 'claim.journaled'
  | 'claim.journal_failed'
  | 'claim.sent'
  | 'claim.refused'
  | 'startup.registered'
  | 'startup.transferred'
  | 'startup.disposed'
  | 'runtime.session_bound'
  | 'runtime.started'
  | 'runtime.activation_failed'
  | 'runtime.start_failed'
  | 'runtime.prestart_failed'
  | 'runtime.run_failed'
  | 'turn.ended'
  | 'stream.ended'
  | 'resource.exceeded'
  | 'approval.requested'
  | 'approval.dispatch_next'
  | 'approval.decided'
  | 'approval.withdrawn'
  | 'approval.stale'
  | 'terminal.requested'
  | 'terminal.evidence'
  | 'terminal.envelope_ready'
  | 'terminal.envelope_failed'
  | 'terminal.sent'
  | 'terminal.close'
  | 'terminal.commit'
  | 'finish.completed'
  | 'retry.finalization'
  | 'cancel.received'
  | 'steer.received'
  | 'steer.failed'
  | 'message.accepted'
  | 'message.refused'
  | 'message.send_attempted'
  | 'shutdown.stop_accepting'
  | 'shutdown.drain'
  | 'shutdown.completed';

/**
 * One internal event. Payloads are deliberately flat: a transition row names
 * exactly the fields it reads, and every field stays JSON-serializable. Ids and
 * timestamps are injected by the host; the reducer never mints them.
 */
export interface ReducerEvent {
  readonly type: ReducerEventType;
  readonly atMs: number;
  readonly taskId?: string;
  readonly generation?: number;
  readonly offer?: OfferFactsV1;
  readonly strict?: boolean;
  readonly sealed?: boolean;
  readonly stage?: string;
  readonly reason?: string;
  readonly retryable?: boolean;
  readonly code?: string;
  readonly kind?: TerminalKind | ApprovalKind;
  readonly decision?: ApprovalDecision;
  readonly origin?: ApprovalOrigin;
  readonly approvalId?: string;
  readonly requestId?: string;
  readonly token?: string;
  readonly ok?: boolean;
  readonly source?: 'wire' | 'in-process' | 'shutdown' | 'timeout' | 'local';
  readonly execution?: ExecutionFactsV1;
  readonly completionToken?: string;
}

/* ------------------------------ Row model ------------------------------ */

export type Disposition = 'applied' | 'dropped' | 'rejected' | 'threw';

export interface RowOutcome {
  readonly runner: RunnerStateV1;
  readonly task?: TaskStateV1;
  readonly effects: readonly EffectSpec[];
  readonly disposition?: Disposition;
  readonly threw?: boolean;
}

export interface TransitionRow {
  readonly id: string;
  readonly events: readonly ReducerEventType[];
  /** Task phases this row accepts; `none` = task absent, `*` = any. */
  readonly phase: readonly TaskPhase[] | 'none' | '*';
  readonly when?: (snapshot: ReducerSnapshot, event: ReducerEvent) => boolean;
  readonly apply: (snapshot: ReducerSnapshot, event: ReducerEvent) => RowOutcome;
  /** Contract sentence: rejection / race semantics for this row. */
  readonly rejection: string;
  readonly disposition?: Disposition;
}

export interface ReduceResult {
  readonly runner: RunnerStateV1;
  readonly task?: TaskStateV1;
  readonly effects: readonly EffectEnvelope[];
  readonly disposition: Disposition;
  /** Stable transition row id, or a cross-cutting guard id. */
  readonly rowId: string;
  readonly reason?: string;
}

/* ------------------------------- Helpers ------------------------------- */

export function terminalTokenFor(taskId: string, revision: number): string {
  return taskId + ':' + String(revision);
}

/**
 * The offer dedup rule: a task that finished, or was declined strictly, never
 * starts again from a redelivered offer. O1 applies it; the runner's guard
 * before `beginOffer` asks the same question through this function.
 */
export function offerSettled(runner: RunnerStateV1, taskId: string): boolean {
  return runner.finished.includes(taskId) || runner.strictDeclined.includes(taskId);
}

export function createRunnerState(): RunnerStateV1 {
  return taskRunnerReducerDeepFreeze({
    v: 1 as const,
    revision: 0,
    acceptingOffers: true,
    pendingCancelled: [] as readonly PendingCancelV1[],
    finished: [] as readonly string[],
    strictDeclined: [] as readonly string[],
  });
}

export function createOfferFacts(overrides: Partial<OfferFactsV1> = {}): OfferFactsV1 {
  return taskRunnerReducerDeepFreeze({
    digest: 'digest',
    readerAttempt: false,
    homeAccess: 'writer' as const,
    egressEnabled: false,
    requiredToolsets: [] as readonly string[],
    strict: false,
    sealed: false,
    ...overrides,
  });
}

export interface CreateTaskStateInput {
  readonly taskId: string;
  readonly generation?: number;
  readonly revision?: number;
  readonly phase?: TaskPhase;
  readonly offer?: OfferFactsV1;
}

export function createTaskState(input: CreateTaskStateInput): TaskStateV1 {
  return taskRunnerReducerDeepFreeze({
    v: 1 as const,
    taskId: input.taskId,
    generation: input.generation ?? 1,
    revision: input.revision ?? 1,
    phase: input.phase ?? 'received',
    offer: input.offer ?? createOfferFacts(),
    admission: {
      stage: 'received',
      deviceSlot: false,
      scratch: false,
      lease: false,
    },
    startup: { registered: false, dispose: 'none' as const },
    claim: { journaled: false, sent: false },
    approval: { queue: [] as readonly ApprovalQueueEntryV1[] },
    message: { accepted: false, sendAttempted: false },
    cancel: { requested: false },
    teardown: {
      hostContexts: 'live' as const,
      batcher: 'stopped' as const,
      blob: 'live' as const,
      interrupt: 'none' as const,
      close: 'none' as const,
      commit: 'none' as const,
      lease: 'none' as const,
      pin: 'none' as const,
      scratch: 'none' as const,
    },
  });
}

// Prefixed for the same bundle-symbol reason as taskRunnerReducerSpec.
export function taskRunnerReducerDeepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      taskRunnerReducerDeepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const entry = (value as Record<string, unknown>)[key];
      if (entry !== undefined) out[key] = canonical(entry);
    }
    return out;
  }
  return value;
}

/** Canonical JSON for goldens/tests only — not a production API. */
export function serialize(value: unknown): string {
  return JSON.stringify(canonical(value));
}
