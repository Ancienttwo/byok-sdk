import { readTaskFailure } from '@byok-sdk/protocol';
import { enqueue, hash, project, promoteOccurrence, taskId as taskIdOf, type ApplicationRows, type ExecutionTemplate, type HostLedger, type Intent, type Json, type LedgerState } from '@byok-sdk/server/execution-core';
import { stateOf, type CollaborationState, type Turn, type TurnFailure } from './model.js';
import { admitLedgerWouldDo } from './ledger-compatibility.js';
import { intentFacts } from './delegation.js';
import { turnIntentRetired } from './compaction.js';
import { concludeRoutineTurn, routineOccurrence, type BotRoutine } from './routines.js';
import { dreamHolds, dreamIntentIds } from './dream.js';
import { syncTurn, type ExecutionUsageFact, type ResolveTurnExecution, type SyncFacts, type SyncOptions } from './rules/sync.js';
import { autonomousIntentIds, userFirst } from './rules/priority.js';
import { cardCallDue, cardRunning, commitCommand, endCardRun, refuseRetired, retiredIdentity, settleCardCall, startCardRun, type AdmittedIds, type Command,
  type CommandPorts } from './rules/commands.js';
import { runDeadlineOf, type CheckedOffer } from './rules/schema.js';
import type { CommandRecord, CommitRequest, CommitResult } from './rules/commit.js';
import { botDeviceRefusal } from './topology.js';
import { retainRoots, type RetentionInput, type RetentionLimits, type RetentionResult } from './retention.js';
import { refuseExported, refuseImported } from './switch.js';

// The L store of the commit contract (#739 D1): one K4 ledger transaction holds the state change,
// the command record and the outbox rows. K4 deduplicates terminals and messages, so L records no callback.
// Retention (#798) moves settled rows into K4 application rows of the same transaction.
// A sync step (#793 D2b) writes in the transaction of the Host sync. It records no command and keeps the revision.
export { CommitConflict, revisionOf, type CommitRequest, type CommitResult, type Disposition, type OutboxIntent } from './rules/commit.js';
export type { Command, CommandPorts } from './rules/commands.js';

/**
 * One K8 write to an L ledger in one ledger transaction (#975). It refuses a ledger that holds an uncommitted switch import
 * before the work runs. It refuses while the domain is exported after the work, so a new command on a frozen or H-owned
 * device still gets its device refusal. A refusal the work raises first (a replayed command id, an id conflict,
 * `stale_revision`, `RetentionRefused`) also comes before the export's; each refusal rolls the transaction back.
 */
export function writeLedger<T>(ledger: Pick<HostLedger, 'transaction'>, apply: (state: LedgerState, rows: ApplicationRows) => T): T {
  return ledger.transaction((s, rows) => {
    admitLedgerWouldDo(ledger, stateOf(s.application));
    refuseImported(stateOf(s.application));
    const result = apply(s, rows);
    refuseExported(stateOf(s.application));
    return result;
  });
}
/**
 * The scope of an L ledger is its tenant. `ports` gets the transaction state, so outbox writes join the commit.
 * Moved command records and tombstones come from K4 application rows of the same transaction (#798).
 */
export function commitInLedger(ledger: HostLedger, request: CommitRequest<Command>, ports: (s: LedgerState) => CommandPorts): CommitResult {
  return writeLedger(ledger, (s, rows) => commitInRows(stateOf(s.application), ledger.tenant, request, rows, ports(s)));
}
/**
 * One command in a K4 transaction of the ledger with tenant `scope`, which holds `rows`: an owner command, or a K4 outcome,
 * message or occurrence callback.
 */
export function commitInRows(state: CollaborationState, scope: string, request: CommitRequest<Command>, rows: ApplicationRows,
  ports: CommandPorts): CommitResult {
  let admitted: AdmittedIds | undefined;
  const result = commitCommand(state, request, { scope, recordCallbacks: false,
    archived: id => rows.get('commands', id) as CommandRecord | undefined, admitted: ids => { admitted = ids; } }, ports);
  refuseRetired(admitted, (namespace, id) => rows.isRetired(namespace, id));
  return result;
}
/** One retention call in one ledger transaction. K4 facts come from the same state. */
export function retainInLedger(ledger: HostLedger, input: RetentionInput, limits: RetentionLimits): RetentionResult {
  return writeLedger(ledger, (s, rows) => retainRoots(stateOf(s.application), input, limits, {
    hasIntent: turnId => !!s.intents[hash(turnId)],
    occurrenceOpen: turnId => { const occurrence = s.occurrences[routineOccurrence({ id: turnId })]; return !!occurrence && !occurrence.conclusion; },
  }, rows));
}
/**
 * The intents that user input goes ahead of (#1229): a Bot Turn whose source is a routine occurrence or another Bot's
 * request, and a dream (#1475). A self continuation, an answer result or a Bot reply keeps its FIFO position.
 */
function prioritiseUser(s: LedgerState, state: ReturnType<typeof stateOf>, user: Intent): void {
  // K4 keys an intent by `hash(turn.id)`, so the priority rule compares intent ids, not Turn ids.
  const autonomous = autonomousIntentIds(Object.values(state.turns), dreamIntentIds(state));
  const plan = userFirst(Object.values(s.intents), user.id, autonomous, s.sequence);
  if (!plan) return;
  for (const { id, sequence } of plan.assignments) s.intents[id]!.sequence = sequence;
  s.sequence = plan.sequence;
}
function parseIsoMs(value: string | undefined): number | undefined {
  if (typeof value !== 'string') return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}
export function terminalFailure(s: LedgerState, turnId: string): TurnFailure | undefined {
  const row = s.intents[hash(turnId)], envelope = row && s.executions[row.taskId]?.terminal?.envelope;
  if (envelope?.type !== 'task.fail') return undefined;
  const reason = 'reason' in envelope.payload && typeof envelope.payload.reason === 'string' && envelope.payload.reason ? envelope.payload.reason : undefined;
  if (envelope.payload.failure) {
    const reading = readTaskFailure(envelope.payload.failure);
    return {
      class: reading.class,
      ...(reason ? { reason } : {}),
      ...(reading.class === 'quota' ? {
        ...(reading.resetsAt === undefined ? {} : { resetsAt: reading.resetsAt }),
        ...(reading.scope === undefined ? {} : { scope: reading.scope }),
      } : {}),
    };
  }
  return reason ? { class: 'unknown', reason } : undefined;
}
function terminalMemoryWarning(s: LedgerState, turnId: string): readonly string[] | undefined {
  const row = s.intents[hash(turnId)], envelope = row && s.executions[row.taskId]?.terminal?.envelope;
  if (!envelope || (envelope.type !== 'task.complete' && envelope.type !== 'task.fail' && envelope.type !== 'task.cancelled')) return undefined;
  const change = envelope.payload.agentHomeMemoryChange;
  return change?.outcome === 'reader-attributed' ? change.paths : undefined;
}
function executionUsages(s: LedgerState, turnId: string): ExecutionUsageFact[] {
  const row = s.intents[hash(turnId)];
  if (!row) return [];
  const usages: ExecutionUsageFact[] = [];
  for (let generation = 0; generation <= row.generation; generation++) {
    const id = taskIdOf(turnId, generation);
    const execution = s.executions[id];
    if (!execution) continue;
    const envelope = execution.terminal?.envelope;
    if (!execution.started && (!envelope || envelope.type === 'task.decline')) continue;
    const payload = envelope && (envelope.type === 'task.complete' || envelope.type === 'task.fail' || envelope.type === 'task.cancelled')
      ? envelope.payload : undefined;
    const startedAt = parseIsoMs(execution.attempt?.claimedAt);
    const endedAt = parseIsoMs(execution.attempt?.terminalAt);
    const durationMs = payload?.usage?.durationMs
      ?? (startedAt !== undefined && endedAt !== undefined ? Math.max(0, endedAt - startedAt) : undefined);
    usages.push({
      taskId: id,
      ...(durationMs === undefined ? {} : { durationMs }),
      ...(startedAt === undefined ? {} : { startedAt }),
      ...(endedAt === undefined ? {} : { endedAt }),
    });
  }
  return usages;
}
/**
 * One sync step of one Turn in the L ledger, inside the caller's transaction. The Host sync loop calls it for each Turn.
 * The K4 writes stay here: `enqueue`, `promoteOccurrence`, the intent cancel and the occurrence conclusion.
 * Returns true when the step queued work or concluded an occurrence, so that K4 drains again.
 */
export function syncTurnInLedger(ledger: HostLedger, s: LedgerState, rows: ApplicationRows, turn: Turn, options: SyncOptions<BotRoutine>,
  resolveExecution?: ResolveTurnExecution<ExecutionTemplate>): boolean {
  const facts: SyncFacts = {
    intent: intentFacts(s).intent,
    executionStarted: id => { const row = s.intents[hash(id)]; return !!row && !!s.executions[row.taskId]?.started; },
    executionStartedAt: id => { const row = s.intents[hash(id)]; return row ? parseIsoMs(s.executions[row.taskId]?.attempt?.claimedAt) : undefined; },
    executionUsages: id => executionUsages(s, id),
    failure: id => terminalFailure(s, id),
    memoryWarning: id => terminalMemoryWarning(s, id),
    preparationError: id => s.intents[hash(id)]?.preparationError,
    retired: id => turnIntentRetired(ledger, s, turn, options.now) ? 'result_retired' : retiredIdentity('turn', id, (namespace, row) => rows.isRetired(namespace, row)) ? 'turn_retired' : undefined,
    // #957: a Turn whose Bot's device is frozen for a switch, or owned by H, is held and never frozen into an intent.
    deviceRefusal: botId => botDeviceRefusal(stateOf(s.application), botId),
    dreamHold: botId => dreamHolds(s).get(botId),
  };
  refuseImported(stateOf(s.application));
  const step = syncTurn(stateOf(s.application), turn, facts, options, (key, value) => project(s, key, value), resolveExecution);
  const more = applyStep();
  // The caller's transaction rolls the step back on an uncommitted import or an exported domain (#975).
  refuseExported(stateOf(s.application));
  return more;
  function applyStep(): boolean {
    switch (step?.kind) {
      case 'freeze': {
        const input = step.input;
        // A reader-capacity decline is a scheduler defect, so this lane never queues a K4 retry.
        const intent = enqueue(s, ledger.tenant, input.execution.payload.homeAccess === 'memory-reader'
          ? { ...input, retry: { maxAttempts: 1, delaysMs: [], retryFailures: false } }
          : input);
        // #1229 item 1: a user-source intent goes ahead of the queued, never-submitted routine and bot_request intents
        // of the same Agent FIFO. Submitted work keeps its order and its taskId generation; the order lives in the ledger.
        if (step.input.source === 'user') prioritiseUser(s, stateOf(s.application), intent);
        return true;
      }
      case 'routine': promoteOccurrence(s, ledger.tenant, routineOccurrence(turn), step.execution); return true;
      case 'cancel': s.intents[hash(turn.id)]!.cancelReason = 'cancelled'; return false;
      // A concluded occurrence can make a staged version due, so the next pass drains K4 again.
      case 'ended': return turn.source === 'routine' && concludeRoutineTurn(s, turn);
      default: return false;
    }
  }
}
/** What a connector's `start` receives (ADR-058 D4): the card id, the confirmed branch and draft, and the run deadline. */
export interface CardStart { readonly id: string; readonly action: string; readonly draft: Json; readonly deadlineAt: number }
/**
 * The two-phase card connector of L and H (ADR-058 D4). `start` returns once it has taken the card over; a throw means it
 * did not. The effect ends with the Host's `settleCard`. `signal` aborts when the Host gives the run up.
 */
export interface CardConnector { start(card: CardStart, signal: AbortSignal): Promise<void> | void }
/**
 * L's card claim step (ADR-058 D4). One transaction ends each running card that `live` does not own (a run from before a
 * Host restart: its effects process ended with the Host) as `restart`, and claims each due card's one `start` with the run
 * deadline of its branch in `offer`. A card whose branch the offer no longer has fails with no start. The caller starts the
 * returned cards after the commit, so a claim always precedes its call and a crash leaves a run that the next Host ends.
 */
export function claimCardRuns(ledger: HostLedger, offer: CheckedOffer, now: number, live: (cardId: string) => boolean): CardStart[] {
  return writeLedger(ledger, s => {
    const starts: CardStart[] = [];
    for (const card of Object.values(stateOf(s.application).cards)) {
      if (cardRunning(card) && !live(card.id)) endCardRun(card, 'restart');
      if (!cardCallDue(card)) continue;
      const runDeadlineMs = runDeadlineOf(offer, card.action.action);
      if (runDeadlineMs === undefined) { settleCardCall(card, { error: new Error(`The Host no longer offers ${card.action.action}`) }); continue; }
      startCardRun(card, now, runDeadlineMs);
      starts.push({ id: card.id, action: card.action.action, draft: card.action.draft, deadlineAt: card.run!.deadlineAt });
    }
    return starts;
  });
}
