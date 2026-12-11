import { MAX_TRACKED_TASK_IDS } from './constants.js';
import {
  terminalTokenFor,
  type Effect,
  type EffectKind,
  type EffectMode,
  type EffectRequires,
  type EffectSpec,
  type PendingCancelV1,
  type ReducerEvent,
  type ReducerEventTemplate,
  type ReducerSnapshot,
  type RunnerStateV1,
  type TaskStateV1,
  type TerminalCause,
  type TerminalKind,
  type TerminalStateV1,
} from './state.js';

export function taskOf(snapshot: ReducerSnapshot): TaskStateV1 {
  if (snapshot.task === undefined) throw new Error('transition row requires a task');
  return snapshot.task;
}

export function taskIdOf(event: ReducerEvent): string {
  if (event.taskId === undefined) throw new Error(event.type + ' requires a taskId');
  return event.taskId;
}

export function runnerWith(runner: RunnerStateV1, patch: Partial<RunnerStateV1>): RunnerStateV1 {
  return { ...runner, ...patch };
}

export function taskWith(task: TaskStateV1, patch: Partial<TaskStateV1>): TaskStateV1 {
  return { ...task, ...patch };
}

function effect(kind: EffectKind, extra: Omit<Effect, 'kind'> = {}): Effect {
  return { kind, ...extra };
}

export interface SpecOptions {
  readonly requires?: EffectRequires;
  readonly completion?: ReducerEventTemplate;
}

// The taskRunnerReducer prefixes on module-scope helpers keep them from
// colliding with bundle-scope symbols in the client entry. With an exact
// closure budget, a collision renames an unrelated symbol in the built entry
// and changes the bundle size even though this module is tree-shaken in S1.
function taskRunnerReducerSpec(mode: EffectMode, kind: EffectKind, extra: Omit<Effect, 'kind'> = {}, options: SpecOptions = {}): EffectSpec {
  return {
    effect: effect(kind, extra),
    mode,
    ...(options.requires === undefined ? {} : { requires: options.requires }),
    ...(options.completion === undefined ? {} : { completion: options.completion }),
  };
}

export function atom(kind: EffectKind, extra: Omit<Effect, 'kind'> = {}, options: SpecOptions = {}): EffectSpec {
  return taskRunnerReducerSpec('atomic', kind, extra, options);
}

export function barrier(kind: EffectKind, extra: Omit<Effect, 'kind'> = {}, options: SpecOptions = {}): EffectSpec {
  return taskRunnerReducerSpec('barrier', kind, extra, options);
}

export function bestEffort(kind: EffectKind, extra: Omit<Effect, 'kind'> = {}, options: SpecOptions = {}): EffectSpec {
  return taskRunnerReducerSpec('bestEffort', kind, extra, options);
}

export const NEVER: EffectRequires = { claim: 'forbidden', terminal: 'none' };
export const CLAIMED: EffectRequires = { claim: 'required' };
export const CLEANUP: EffectRequires = { alwaysRun: true };

function pushBounded<T>(values: readonly T[], value: T, cap = MAX_TRACKED_TASK_IDS): readonly T[] {
  const next = [...values, value];
  return next.length > cap ? next.slice(next.length - cap) : next;
}

export function addUniqueBounded(values: readonly string[], value: string, cap = MAX_TRACKED_TASK_IDS): readonly string[] {
  if (values.includes(value)) return values;
  return pushBounded(values, value, cap);
}

export function removeValue<T>(values: readonly T[], predicate: (value: T) => boolean): readonly T[] {
  const index = values.findIndex(predicate);
  if (index === -1) return values;
  return [...values.slice(0, index), ...values.slice(index + 1)];
}

export function upsertPendingCancel(
  values: readonly PendingCancelV1[], entry: PendingCancelV1,
): readonly PendingCancelV1[] {
  const index = values.findIndex(value => value.taskId === entry.taskId);
  if (index !== -1) {
    const next = [...values];
    next[index] = entry;
    return next;
  }
  return pushBounded(values, entry);
}

export function terminalReasonForCancel(reason: string | undefined): string {
  return reason === undefined || reason.length === 0 ? 'cancelled before claim' : 'cancelled before claim: ' + reason;
}

export function selectTerminal(
  task: TaskStateV1,
  input: {
    readonly kind: TerminalKind;
    readonly cause: TerminalCause;
    readonly reason?: string;
    readonly retryable?: boolean;
    readonly failureClass?: string;
    readonly token?: string;
  },
): TerminalStateV1 {
  return {
    token: input.token ?? terminalTokenFor(task.taskId, task.revision + 1),
    kind: input.kind,
    cause: input.cause,
    stage: 'selected',
    evidence: 'none',
    envelope: 'none',
    ...(input.reason === undefined ? {} : { reason: input.reason }),
    ...(input.retryable === undefined ? {} : { retryable: input.retryable }),
    ...(input.failureClass === undefined ? {} : { failureClass: input.failureClass }),
  };
}

function declineFacts(
  snapshot: ReducerSnapshot, event: ReducerEvent, stage: string,
): { readonly reason: string; readonly retryable: boolean; readonly code?: string } {
  // Shutdown only owns the limits-stage verdict: an offer already parked on a
  // busy Agent home still reports that concrete, machine-readable cause first.
  if (stage === 'limits'
    && (snapshot.runner.shutdown !== undefined || !snapshot.runner.acceptingOffers)) {
    return { reason: 'daemon is shutting down', retryable: true };
  }
  return {
    reason: event.reason ?? 'declined',
    retryable: event.retryable ?? false,
    ...(event.code === undefined ? {} : { code: event.code }),
  };
}

export function declinedTask(
  snapshot: ReducerSnapshot, event: ReducerEvent,
  stage: string,
  forced?: { readonly reason: string; readonly retryable: boolean; readonly code?: string },
): { readonly task: TaskStateV1; readonly reason: string } {
  const task = taskOf(snapshot);
  const facts = forced ?? declineFacts(snapshot, event, stage);
  const terminal = selectTerminal(task, {
    kind: 'declined',
    cause: 'declined',
    reason: facts.reason,
    retryable: facts.retryable,
  });
  return {
    reason: facts.reason,
    task: taskWith(task, {
      phase: 'declined',
      admission: {
        ...task.admission,
        stage,
        decline: {
          stage,
          reason: facts.reason,
          retryable: facts.retryable,
          ...(facts.code === undefined ? {} : { code: facts.code }),
        },
      },
      terminal,
      teardown: { ...task.teardown, batcher: 'stopped', hostContexts: 'revoked' },
    }),
  };
}

export function claimedCleanupEffects(): readonly EffectSpec[] {
  return [
    bestEffort('release.home_reservation', {}, { requires: CLEANUP }),
    bestEffort('release.deviceSlot', {}, { requires: CLEANUP }),
    bestEffort('release.scratch', {}, { requires: CLEANUP }),
    bestEffort('release.lease', {}, { requires: CLEANUP }),
    bestEffort('release.pin', {}, { requires: CLEANUP }),
  ];
}

export function declineCleanupEffects(): readonly EffectSpec[] {
  return [
    atom('revoke.host_contexts', {}, { requires: CLEANUP }),
    ...claimedCleanupEffects(),
    atom('finish.declined', {}, { requires: CLEANUP }),
  ];
}

export function clearCompletion(task: TaskStateV1): TaskStateV1 {
  const { completion: _completion, ...withoutCompletion } = task;
  void _completion;
  return withoutCompletion;
}

export function terminalizeEffects(options: {
  readonly token: string;
  readonly aborted: boolean;
}): readonly EffectSpec[] {
  return [
    atom('revoke.host_contexts', {}, { requires: CLEANUP }),
    atom('stop.batcher'),
    atom('stop.draft'),
    ...(options.aborted ? [atom('abort.blob')] : []),
    barrier('interrupt.session', { token: options.token }),
    barrier('persist.evidence', { token: options.token }),
    barrier('prepare.envelope', { token: options.token }),
  ];
}

export function terminalCompleteEffects(token: string, aborted: boolean): readonly EffectSpec[] {
  return [
    atom('revoke.host_contexts', {}, { requires: CLEANUP }),
    atom('stop.batcher'),
    atom('stop.draft'),
    ...(aborted ? [atom('abort.blob')] : []),
    barrier('persist.evidence', { token }),
    barrier('prepare.envelope', { token }),
  ];
}

export function dispatchApprovalEffects(pending: {
  readonly approvalId: string;
  readonly requestId: string;
}): readonly EffectSpec[] {
  return [
    atom('flush.batcher'),
    atom('send.approval_request', pending),
    atom('register.approval', pending),
    atom('arm.approval_timeout', pending),
  ];
}

export function approvalResolvedEffects(event: ReducerEvent, approved: boolean): readonly EffectSpec[] {
  const effects: EffectSpec[] = [
    atom('clear.timeout', { ...(event.approvalId === undefined ? {} : { approvalId: event.approvalId }) }),
    ...(event.origin === 'wire'
      ? []
      : [atom('send.approval_resolved', {
          ...(event.approvalId === undefined ? {} : { approvalId: event.approvalId }),
          decision: approved ? 'approve' : 'reject',
          ...(event.reason === undefined ? {} : { reason: event.reason }),
        })]),
    atom('resolve.approval_promise', {
      approved,
      ...(event.approvalId === undefined ? {} : { approvalId: event.approvalId }),
      ...(event.reason === undefined ? {} : { reason: event.reason }),
    }),
    atom('dispatch.next_approval', {}, {
      completion: { type: 'approval.dispatch_next' },
    }),
  ];
  return effects;
}

export function nextAdmissionEffect(stage: string | undefined): EffectSpec | undefined {
  switch (stage) {
    case 'home':
      return barrier('admission.limits', {}, { requires: NEVER });
    case 'limits':
      return barrier('prepare.runtime', {}, { requires: NEVER });
    case 'runtime':
      return barrier('bind.workspace', {}, { requires: NEVER });
    case 'workspace':
      return barrier('seal.manifest', {}, { requires: NEVER });
    case 'manifest':
      return barrier('pin.preparation', {}, { requires: NEVER });
    default:
      return undefined;
  }
}
