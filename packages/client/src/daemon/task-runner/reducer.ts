import {
  taskRunnerReducerDeepFreeze,
  type Disposition,
  type EffectEnvelope,
  type ReduceResult,
  type ReducerEvent,
  type ReducerEventType,
  type ReducerSnapshot,
  type TransitionRow,
} from './state.js';
import { OFFER_CLAIM_ROWS } from './reducer-offer-rows.js';
import { APPROVAL_ROWS } from './reducer-approval-rows.js';
import { TERMINAL_ROWS } from './reducer-terminal-rows.js';
import { LIFECYCLE_ROWS } from './reducer-lifecycle-rows.js';

/** Explicit per-event fallbacks: every (event, phase) pair has a row. */
function fallbackRow(id: string, events: readonly ReducerEventType[]): TransitionRow {
  return {
    id,
    events,
    phase: '*',
    apply: snapshot => ({
      runner: snapshot.runner,
      ...(snapshot.task === undefined ? {} : { task: snapshot.task }),
      effects: [],
      disposition: 'dropped',
    }),
    rejection: 'Explicit drop: no state change, no wire effect.',
  };
}

const FALLBACK_ROWS: readonly TransitionRow[] = [
  /* @__PURE__ */ fallbackRow('F-OFFER', ['offer.received']),
  /* @__PURE__ */ fallbackRow('F-ADMISSION', ['admission.begin', 'admission.stage', 'admission.declined', 'admission.claimable']),
  /* @__PURE__ */ fallbackRow('F-CLAIM', ['claim.journaled', 'claim.journal_failed', 'claim.sent', 'claim.refused']),
  /* @__PURE__ */ fallbackRow('F-STARTUP', ['startup.registered', 'startup.transferred', 'startup.disposed']),
  /* @__PURE__ */ fallbackRow('F-RUNTIME', ['runtime.session_bound', 'runtime.started', 'runtime.activation_failed', 'runtime.start_failed', 'runtime.prestart_failed', 'runtime.run_failed']),
  /* @__PURE__ */ fallbackRow('F-TURN', ['turn.ended', 'stream.ended', 'resource.exceeded']),
  /* @__PURE__ */ fallbackRow('F-APPROVAL', ['approval.requested', 'approval.dispatch_next', 'approval.decided', 'approval.withdrawn', 'approval.stale']),
  /* @__PURE__ */ fallbackRow('F-TERMINAL', ['terminal.requested', 'terminal.evidence', 'terminal.envelope_ready', 'terminal.envelope_failed', 'terminal.sent', 'terminal.close', 'terminal.commit', 'retry.finalization', 'finish.completed']),
  /* @__PURE__ */ fallbackRow('F-MESSAGE', ['message.send_attempted']),
  /* @__PURE__ */ fallbackRow('F-SHUTDOWN', ['shutdown.stop_accepting', 'shutdown.drain', 'shutdown.completed']),
];

/** The single data source for reducer behavior (§7). Order is priority. */
export const TRANSITIONS: readonly TransitionRow[] = [
  ...OFFER_CLAIM_ROWS,
  ...APPROVAL_ROWS,
  ...TERMINAL_ROWS,
  ...LIFECYCLE_ROWS,
  ...FALLBACK_ROWS,
];

let taskRunnerReducerTableFrozen = false;

/**
 * The table is frozen on first use, not at module evaluation: S1 keeps the
 * reducer out of the client entry bundle (the closure budget is exact), and a
 * top-level freeze call defeats tree shaking.
 */
export function transitionTable(): readonly TransitionRow[] {
  if (!taskRunnerReducerTableFrozen) {
    taskRunnerReducerDeepFreeze(TRANSITIONS);
    taskRunnerReducerTableFrozen = true;
  }
  return TRANSITIONS;
}

function phaseMatches(phase: TransitionRow['phase'], snapshot: ReducerSnapshot): boolean {
  if (phase === '*') return true;
  if (phase === 'none') return snapshot.task === undefined;
  return snapshot.task !== undefined && phase.includes(snapshot.task.phase);
}

function dropResult(snapshot: ReducerSnapshot, rowId: string, detail: string): ReduceResult {
  return {
    runner: snapshot.runner,
    ...(snapshot.task === undefined ? {} : { task: snapshot.task }),
    effects: [],
    disposition: 'dropped',
    rowId,
    reason: detail,
  };
}

/**
 * Applies one event to a frozen runner/task snapshot and returns the next
 * frozen snapshot plus ordered effect descriptions. Pure: no clock, no ids,
 * no IO, no mutation of the input. Stale generation / wrong task / already
 * finished task ids drop before the table is consulted.
 */
export function reduce(snapshot: ReducerSnapshot, event: ReducerEvent): ReduceResult {
  if (event.taskId !== undefined && snapshot.task !== undefined
    && event.taskId !== snapshot.task.taskId) {
    return dropResult(snapshot, 'WRONG-TASK', 'drop:wrong-task');
  }
  if (event.taskId !== undefined && snapshot.task === undefined
    && snapshot.runner.finished.includes(event.taskId)) {
    return dropResult(snapshot, 'FINISHED-TASK', 'drop:finished');
  }
  if (snapshot.task !== undefined && event.taskId === snapshot.task.taskId
    && event.generation !== undefined && event.generation !== snapshot.task.generation) {
    return dropResult(snapshot, 'STALE-GENERATION', 'drop:stale-generation');
  }

  const row = transitionTable().find(candidate =>
    candidate.events.includes(event.type)
    && phaseMatches(candidate.phase, snapshot)
    && (candidate.when === undefined || candidate.when(snapshot, event)));
  if (row === undefined) {
    throw new Error('no transition row for ' + event.type + ' in phase ' + (snapshot.task?.phase ?? 'none'));
  }

  const outcome = row.apply(snapshot, event);
  let nextTask = outcome.task;
  if (nextTask !== undefined && snapshot.task !== undefined && nextTask !== snapshot.task) {
    nextTask = { ...nextTask, revision: snapshot.task.revision + 1 };
  }
  const nextRunner = outcome.runner === snapshot.runner
    ? snapshot.runner
    : { ...outcome.runner, revision: snapshot.runner.revision + 1 };
  const asOfRevision = nextTask?.revision ?? nextRunner.revision;
  const effects: EffectEnvelope[] = outcome.effects.map((entry, index) => ({
    id: row.id + '#' + String(index),
    effect: {
      ...entry.effect,
      ...(entry.effect.taskId === undefined && event.taskId !== undefined
        ? { taskId: event.taskId }
        : {}),
    },
    asOfRevision,
    mode: entry.mode,
    ...(entry.requires === undefined ? {} : { requires: entry.requires }),
    ...(entry.completion === undefined ? {} : { completion: entry.completion }),
  }));
  const disposition: Disposition = outcome.threw === true
    ? 'threw'
    : outcome.disposition ?? row.disposition ?? 'applied';

  return taskRunnerReducerDeepFreeze({
    runner: nextRunner,
    ...(nextTask === undefined ? {} : { task: nextTask }),
    effects,
    disposition,
    rowId: row.id,
  });
}
