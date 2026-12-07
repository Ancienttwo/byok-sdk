import { hash, type Intent, type LedgerState } from '@byok-sdk/server/execution-core';
import { intentFor, type CollaborationState, type Turn } from './model.js';
import { admitDeviceSlot, BOT_THREAD_CONCURRENCY, isAutonomous, type DispatchIntent } from './rules/priority.js';
import { turnForIntent, turnIntentKey } from './rules/turn.js';
import { isMainThread, mainThreadId } from './rules/threads.js';

export const executorTurn = (turn: Turn): boolean => turn.threadId !== undefined && turn.source !== 'room_slot'
  && turn.threadId !== mainThreadId(turn.botId);

/** The only Turn of a thread eligible to freeze. A settled K4 intent still owns the thread until K8 syncs its terminal. */
export function threadHead(ledger: LedgerState, state: CollaborationState, threadId: string): Turn | undefined {
  const open = Object.values(state.turns).filter(turn => turn.threadId === threadId && turn.conclusion === undefined);
  return open.find(turn => turn.sessionReset === 'resume_failed' || intentFor(ledger, turn.id) !== undefined)
    ?? open.find(turn => !isAutonomous(turn))
    ?? open[0];
}

export function dispatchRow(ledger: LedgerState, state: CollaborationState, row: Intent, reserveTurns = false): DispatchIntent {
  const execution = ledger.executions[row.taskId], turn = turnForIntent(state.turns, row.key);
  return { id: row.id, agent: row.agent, sequence: row.sequence, phase: row.phase, attempts: row.attempts,
    main: !!turn && isMainThread(state, turn.botId, turn.threadId),
    deviceId: row.execution.deviceId,
    occupies: !row.conclusion && (reserveTurns && !!turn && executorTurn(turn)
      || row.phase === 'inflight' && execution !== undefined && execution.submission !== 'reserved') };
}

export function capacityHold(ledger: LedgerState, state: CollaborationState, turn: Turn, deviceId: string,
  deviceLimit: number): 'bot' | 'device' | undefined {
  if (!executorTurn(turn)) return undefined;
  const id = hash(turnIntentKey(turn));
  const rows = Object.values(ledger.intents);
  const readers = rows.filter(row => row.id !== id && !row.conclusion
    && row.execution.payload.agentRef.agentId === turn.botId && row.execution.payload.homeAccess === 'memory-reader');
  if (readers.length >= BOT_THREAD_CONCURRENCY) return 'bot';
  const candidate: DispatchIntent = { id, agent: turn.botId, sequence: 0, phase: 'queued', attempts: 0, main: false, deviceId, occupies: false };
  if (!admitDeviceSlot(candidate, rows.map(row => dispatchRow(ledger, state, row, true)), deviceLimit)) return 'device';
}
