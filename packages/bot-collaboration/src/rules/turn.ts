import type { AskUserAction, ConfirmableAction, InputImageBlobRef } from '@byok-sdk/protocol';
import { sealAtBoundary, validateInputImages, type Authority, type BatchTurn, type CoalesceState } from './coalesce.js';
import { ThreadError, type ThreadsState } from './threads.js';
import type { WatchCard } from './watches.js';

/**
 * Turn rows and the rows that a Turn makes, as pure rules (#739 D1). The functions change only the rows
 * that the caller gives and do no I/O. `model.ts` stores these rows in the K8 ledger.
 */
/** The same JSON value type as the K4 `Json`. Rules do not import K4 types. */
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export function json(value: unknown): Json { return JSON.parse(JSON.stringify(value)) as Json; }

/**
 * Where a Turn comes from. `thread_open` is the first Turn of a thread that an `open_thread` action opened; `thread_message`
 * is a coordinator message sent via `message_thread`; `thread_report` delivers executor thread reports to `main`; `forward` is
 * a Turn that a Bot's `forward_to_thread` action made (ADR-057 D1, D5, D6). An owner forward is a `user` Turn. `watch` reports
 * the hits of one watch in its standing thread (ADR-059 D7).
 * Root inheritance (ADR-057 D1): `user`, `answer`, `routine`, `watch`, `bot_request` and owner forwards start a new root;
 * `continuation`, `bot_reply`, `action_result`, `thread_open`, `thread_message`, `thread_report` and Bot forwards inherit root.
 */
export type TurnSource = 'user' | 'continuation' | 'answer' | 'action_result' | 'routine' | 'room_slot' | 'bot_request' | 'bot_reply'
  | 'thread_open' | 'thread_message' | 'thread_report' | 'forward' | 'watch';
export const TURN_SOURCES: readonly TurnSource[] = ['user', 'continuation', 'answer', 'action_result', 'routine', 'room_slot', 'bot_request',
  'bot_reply', 'thread_open', 'thread_message', 'thread_report', 'forward', 'watch'];
/** The message a forward Turn quotes (D4b): an owner input (`inputId`) or the Bot reply of Turn `turnId`. Never a copy of it. */
export interface MessageRef { turnId: string; inputId?: string }
export interface Turn {
  id: string; root: string; botId: string;
  /**
   * ADR-057 D1: the thread of this Turn, set at insert and never changed. Absent exactly on a room seat Turn: room speech is
   * not in a thread.
   */
  threadId?: string;
  source: TurnSource;
  request: string; images?: readonly InputImageBlobRef[]; hop: number; status: 'queued' | 'processing' | 'succeeded' | 'failed' | 'blocked' | 'delivered';
  /** Set at insert and never changed. Absent counts as `bot`: only `owner` turns can manage the team. */
  authority?: Authority;
  /** B side of a delegation: the bot_request Turn and its continuations. */
  delegationId?: string;
  /** bot_reply Turns: one entry per reported delegation. Bodies stay in `replies`. */
  replies?: ReplyEntry[];
  /** A refusal report gets no delegate fragment, so it cannot report again. */
  refusalReport?: boolean;
  /** Budget unit that this Turn's execution spends when it is claimed. */
  unit?: string;
  /** Input batch Turns: the user inputs that this one reply answers, in arrival order. */
  inputIds?: string[];
  /** A forward Turn (D4b): the message it quotes. The author, thread and authority come from that record. */
  forwardedFrom?: MessageRef;
  /**
   * The `sequence` value at which this Turn's intent concluded. `threadStatus` compares it with the owner's last viewed
   * position (D6), since a Turn has no time.
   */
  endSeq?: number;
  /** History mode: the hash of the injected history that this Turn's offer froze (#739 Q4b), or of a seat's injected room messages (#883). */
  historyDigest?: string;
  /**
   * A sealed routine Turn (#953): the occurrence's routine version, whose member-sealed template is the whole instruction.
   * Its `request` is empty. Set at insert and never changed.
   */
  sealedRoutine?: SealedRoutineRef;
  /** Set while the sync holds this Turn because its Bot's device has no active binding (#956) or is frozen for an owner switch (#957). */
  held?: 'device_not_bound' | 'device_switching';
  /**
   * The code of a refused image submission or a terminal that the owner settled with `failStuckIntent` (#1405).
   */
  settleCode?: 'outcome_failed' | 'coordination_input_invalid';
  blockedReason?: string; profileFailure?: { sequence: number; revision: string; reason: string }; outcome?: Json; conclusion?: string; reported?: boolean;
}
export interface SealedRoutineRef { routineId: string; definitionVersion: number }
export type Verdict = 'answered' | 'failed' | 'cancelled' | 'refused' | 'expired' | 'abandoned';
export interface ReplyEntry {
  delegationId: string; from: string; request: string; verdict: Verdict; reason?: string;
  /** B taskId of the accepted reply body in `CollaborationState.replies`. */
  reply?: string; continuationRefused?: true;
  /** The reply was accepted before a cancel. The cancel stopped the rest of the execution. */
  partial?: true;
}
/** Why a started card ended with `CONNECTOR_OUTCOME_UNKNOWN` (ADR-058 D4). */
export type CardRunEnd = 'deadline' | 'cancelled' | 'restart' | 'start_timeout';
export interface Card {
  id: string; turnId: string; action: ConfirmableAction<Json>;
  state: 'pending' | 'confirmed' | 'rejected' | 'expired'; expiresAt: number;
  /**
   * The connector run (ADR-058 D4): written in the transaction that claims the card's one `start`, before the call. A card
   * with a run and no outcome is running until its settle, its cancel, or `deadlineAt`.
   */
  run?: { deadlineAt: number };
  result?: Json; error?: string; conclusion?: 'succeeded' | 'failed'; decisionReported?: boolean;
  /** ADR-057 D4a: the card's thread was closed when its result came, so no `action_result` Turn reports it. */
  threadClosed?: true;
  /** Set when the run ended with `CONNECTOR_OUTCOME_UNKNOWN`. */
  runEnd?: CardRunEnd;
  /** ADR-059 D9: a `watch_*` card. The connector writes this Worker copy; its success writes the ledger's watch row. */
  watch?: WatchCard;
}
/** `closed`: the owner closed the question's thread before an answer (D4a). A later answer refuses with `thread_closed`. */
export interface Question { id: string; turnId: string; value: AskUserAction; answer?: string; closed?: true }
/**
 * A refused action. `threadId` is the thread of the Turn that proposed it (absent for a room seat): only the next Turn of
 * the same thread consumes it (D4).
 */
export interface Rejection { botId: string; threadId?: string; taskId: string; action: string; reason: string; consumedBy?: string }
/**
 * Per root. `delegation` counts spent Bot units; `reserved` counts open units and appears at the first Cross-Bot admission.
 * `thread` counts accepted `open_thread` items (D3).
 */
export interface Budget { continuation: number; delegation: number; thread: number; reserved?: number }
export function newBudget(): Budget { return { continuation: 0, delegation: 0, thread: 0 }; }
/** The rows that adding a Turn changes. */
export interface TurnsState extends CoalesceState, Pick<ThreadsState, 'threads'> { turns: Record<string, Turn>; budgets: Record<string, Budget> }
export interface TurnFields {
  id: string; root: string; source: Turn['source']; request: string; images?: readonly InputImageBlobRef[]; botId: string; hop: number; authority: Authority;
  /** Required on every Turn but a room seat (D1). */
  threadId?: string;
  delegationId?: string; replies?: ReplyEntry[]; refusalReport?: boolean; unit?: string; inputIds?: string[]; sealedRoutine?: SealedRoutineRef;
  forwardedFrom?: MessageRef;
}
/**
 * Idempotent by id. Hop, authority and thread come from the caller; nothing resets them.
 * A new Turn first seals its Bot's open input batches, so the Bot's writer queue keeps arrival order.
 */
export function addTurn(state: TurnsState, fields: TurnFields): Turn {
  const turn = validateInputImages(fields);
  if (!state.turns[turn.id]) addBatchTurns(state, sealAtBoundary(state, turn.botId));
  return insertTurn(state, turn);
}
/** One user Turn per sealed input batch, in order. A batch Turn id is new and its batch is sealed, so no boundary seal applies. */
export function addBatchTurns(state: TurnsState, sealed: readonly BatchTurn[]): void {
  for (const batch of sealed) insertTurn(state, { id: batch.id, root: batch.id, source: 'user', request: batch.request, botId: batch.botId, hop: 0,
    authority: batch.authority, threadId: batch.threadId, inputIds: batch.inputIds, ...(batch.images === undefined ? {} : { images: batch.images }) });
}
function insertTurn(state: TurnsState, fields: TurnFields): Turn {
  const existing = state.turns[fields.id];
  if (existing) return existing;
  // D1: a Turn belongs to one thread of its own Bot, and only a room seat has none.
  if ((fields.source === 'room_slot') !== (fields.threadId === undefined)) throw new Error('Every Turn but a room seat names its thread');
  const thread = fields.threadId === undefined ? undefined : state.threads[fields.threadId];
  if (fields.threadId !== undefined && thread?.botId !== fields.botId) throw new Error('A Turn belongs to a thread of its own Bot');
  // D4a: a closed thread takes no new Turn.
  if (thread?.state === 'closed') throw new ThreadError('thread_closed', 'The thread is closed');
  state.turns[fields.id] = { ...fields, status: 'queued' };
  state.budgets[fields.root] ??= newBudget();
  return state.turns[fields.id]!;
}
