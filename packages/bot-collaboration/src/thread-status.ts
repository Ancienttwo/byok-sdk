import { hash, occurrenceIntentKey, type LedgerState } from '@byok-sdk/server/execution-core';
import { stateOf } from './model.js';
import { cardCallDue, cardRunning } from './rules/cards.js';
import type { BotRoutine } from './routines.js';
import { routineThreadId, type QueueItem, type ThreadFacts, type ThreadRuntimeFacts } from './rules/threads.js';
import { watchThreadFact, type WatchFacts } from './rules/watches.js';

/**
 * The facts of `threadStatus` (ADR-057 D9) from one ledger snapshot: the K8 rows of the thread, the K4 intents of its
 * Bot's writer queue, and optional runtime/scheduler facts (`concurrencyFull`, `providerExhausted`, `memoryWarning`,
 * `sessionReset`). A Host builds them here and never stores the status. `watches` are the Host's watch facts: a watch
 * thread's idle reason reads its last status read (ADR-059 D7).
 */
export function threadFacts(ledger: LedgerState, threadId: string, viewer: string, routines: readonly BotRoutine[], watches?: WatchFacts,
  runtime?: ThreadRuntimeFacts): ThreadFacts {
  const state = stateOf(ledger.application), thread = state.threads[threadId]!;
  const turns = Object.values(state.turns).filter(turn => turn.threadId === threadId);
  const inThread = (turnId: string) => Object.hasOwn(state.turns, turnId) && state.turns[turnId]!.threadId === threadId;
  const intentOf = (key: string) => ledger.intents[hash(key)];
  const running = turns.find(turn => !turn.conclusion && intentOf(turn.id)?.phase === 'inflight');
  const queued = turns.find(turn => !turn.conclusion && turn.status !== 'blocked' && turn !== running);
  // The Bot's writer queue is the K4 FIFO of its Agent: the open intents of that Agent ahead of the thread's first queued Turn.
  const agent = Object.values(state.turns).map(turn => turn.botId === thread.botId ? intentOf(turn.id)?.agent : undefined).find(id => id !== undefined);
  const mine = queued && intentOf(queued.id);
  const dreams = new Set(Object.keys(state.dreams?.open ?? {}).map(key => occurrenceIntentKey(key)));
  const ahead: QueueItem[] = queued === undefined || agent === undefined ? [] : Object.values(ledger.intents)
    .filter(intent => intent.agent === agent && !intent.conclusion && intent.key !== queued.id && (!mine || intent.sequence < mine.sequence))
    .sort((a, b) => b.sequence - a.sequence)
    .flatMap((intent): QueueItem[] => {
      const turn = Object.hasOwn(state.turns, intent.key) ? state.turns[intent.key]! : undefined;
      if (turn) return [{ kind: 'turn', id: turn.id, ...(turn.threadId === undefined ? {} : { threadId: turn.threadId }) }];
      return dreams.has(intent.key) ? [{ kind: 'dream', id: intent.key }] : [];
    });
  // An open batch of another thread of the Bot seals ahead of a Turn that is not enqueued yet.
  if (queued && !mine) {
    for (const batch of Object.values(state.inputBatches ?? {})) {
      if (batch.botId === thread.botId && batch.threadId !== threadId && batch.state === 'open') ahead.push({ kind: 'batch', id: batch.id, threadId: batch.threadId });
    }
  }
  const batch = Object.values(state.inputBatches ?? {}).find(row => row.threadId === threadId && row.state === 'open');
  const routine = thread.origin === 'routine' ? routines.find(row => routineThreadId(row.owner, row.id) === threadId) : undefined;
  const nextRunAt = routine && routine.lifecycle !== 'completed'
    ? Object.values(ledger.routines).find(row => row.definition.id === routine.id)?.next?.availableAt : undefined;
  const viewed = state.threadViews[threadId]?.[viewer];
  const watch = thread.origin === 'watch' ? watchThreadFact(state, threadId, watches) : undefined;
  return {
    turns: turns.map(turn => ({
      id: turn.id, status: turn.status,
      ...(turn.conclusion === undefined ? {} : { conclusion: turn.conclusion }),
      ...(turn.cancelReason === undefined ? {} : { cancelReason: turn.cancelReason }),
      ...(turn.blockedReason === undefined ? {} : { blockedReason: turn.blockedReason }),
      ...(turn.endSeq === undefined ? {} : { endSeq: turn.endSeq }),
      ...(turn.endedAt === undefined ? {} : { endedAt: turn.endedAt }),
      ...(statusNote(turn.outcome) === undefined ? {} : { statusNote: statusNote(turn.outcome)! }),
      ...(turn.failure === undefined ? {} : { failure: turn.failure }),
      ...(turn.memoryWarning === undefined ? {} : { memoryWarning: turn.memoryWarning }),
      ...(turn.sessionReset === undefined ? {} : { sessionReset: turn.sessionReset }),
    })),
    questions: Object.values(state.questions).filter(q => q.answer === undefined && !q.closed && inThread(q.turnId)).map(q => q.id),
    cards: Object.values(state.cards).filter(card => card.state === 'pending' && inThread(card.turnId)).map(card => card.id),
    actions: Object.values(state.cards).filter(card => (cardCallDue(card) || cardRunning(card)) && inThread(card.turnId)).map(card => card.id),
    delegations: Object.values(state.delegations).filter(d => !d.verdict && inThread(d.fromTurnId)).map(d => d.id),
    ...(batch ? { batch: { id: batch.id, sealAt: batch.sealAt } } : {}),
    ...(running ? { running: running.id } : {}),
    ahead,
    ...(typeof nextRunAt === 'number' ? { nextRunAt } : {}),
    ...(watch ? { watch } : {}),
    ...(viewed === undefined ? {} : { lastViewedSeq: viewed }),
    ...(runtime?.concurrencyFull === undefined ? {} : { concurrencyFull: runtime.concurrencyFull }),
    ...(runtime?.providerExhausted === undefined ? {} : { providerExhausted: runtime.providerExhausted }),
    ...(runtime?.memoryWarning === undefined ? {} : { memoryWarning: runtime.memoryWarning }),
    ...(runtime?.sessionReset === undefined ? {} : { sessionReset: runtime.sessionReset }),
  };
}
function statusNote(outcome: unknown): string | undefined {
  const note = outcome && typeof outcome === 'object' && !Array.isArray(outcome) ? (outcome as { status_note?: unknown }).status_note : undefined;
  return typeof note === 'string' ? note : undefined;
}
