import { BOT_TURN_OUTCOME_LIMITS, isReactionEmoji, REACTION_EMOJI_MAX_BYTES } from '@byok-sdk/protocol';
import { hash } from '@byok-sdk/server/execution-core/canonical';
import type { WatchHealth } from '@byok-sdk/protocol/watch';
import type { MessageRef, Turn } from './turn.js';

/**
 * Bot threads as pure rules (ADR-057). A thread splits one Bot's conversation; it never splits its Agent, home, memory or
 * writer queue (D2). Every Turn outside a room seat belongs to exactly one thread, set at insert (D1). The thread record
 * holds no status: `threadStatus` derives it each time (D6).
 */
export type ThreadOrigin = 'main' | 'owner' | 'bot' | 'delegation' | 'routine' | 'watch';
export interface Thread {
  id: string; botId: string;
  /** At most `THREAD_TITLE_MAX_LENGTH` code points, never blank. */
  title: string;
  origin: ThreadOrigin;
  state: 'open' | 'closed';
  /** Highest Turn ordinal ever assigned, including Turns removed by retention. Zero until the first Turn. */
  lastTurnOrdinal: number;
  /** A `bot` thread: the thread of the Turn whose `open_thread` opened it. Its first Turn reads that thread as background (D4). */
  parentThreadId?: string;
  createdAt: number; closedAt?: number;
}
/**
 * The thread rows. Each Bot has its `main` thread from creation, each Bot routine its `routine` thread (D9), and each watch
 * its `watch` thread (ADR-059 D1).
 */
export interface ThreadsState {
  threads: Record<string, Thread>;
  /**
   * D6: the owner's last viewed position of each thread, by thread id and then owner principal id. A position is a value
   * of the K8 `sequence` counter, never a time: Turns have no time field.
   */
  threadViews: Record<string, Record<string, number>>;
  /**
   * #2751: the Bot's emoji reactions on live human input messages of its threads, keyed by `reactionMessageKey(ref)` in
   * insertion order. Empty entries are never stored.
   */
  reactions: Record<string, string[]>;
}

/** D3: `open_thread` items of one root. A `thread_open` Turn inherits its root, so a child thread spends the same budget. */
export const THREAD_OPEN_LIMIT = 4;
/** D3: open `bot` threads of one Bot. Routine occurrences are new roots, so only this cap bounds their threads. */
export const BOT_THREAD_OPEN_MAX = 8;
/** D4: the Turns of the opening thread that a `bot` thread's first Turn gets as background. */
export const THREAD_BACKGROUND_TURNS = 8;
export const THREAD_TITLE_MAX_LENGTH = BOT_TURN_OUTCOME_LIMITS.threadTitleMaxLength;
/** D4b: the Host enumerates at most this many forward targets. */
export const FORWARD_TARGETS_MAX = BOT_TURN_OUTCOME_LIMITS.forwardTargetsMaxItems;
/** Host slots of `open_thread.localId`. */
export const NEW_THREADS = ['new_thread_1', 'new_thread_2', 'new_thread_3', 'new_thread_4'] as const;

/** #2751: maximum human input messageRefs the Host offers in a Turn's `react` schema. */
export const REACT_TARGETS_MAX = BOT_TURN_OUTCOME_LIMITS.reactTargetsMaxItems;
/** #2751: maximum distinct emoji the Bot may keep on one human input message. */
export const REACTION_MAX_PER_MESSAGE = 8;

export type ThreadErrorCode = 'thread_not_found' | 'thread_closed' | 'thread_open' | 'main_thread' | 'routine_open' | 'invalid_title'
  | 'thread_bot_mismatch' | 'message_not_found' | 'content_mismatch' | 'not_forwardable' | 'not_reactable' | 'thread_budget_exhausted'
  | 'bot_thread_limit' | 'watch_open' | 'invalid_emoji' | 'reaction_limit';
/**
 * A refused thread command or action. `code` is stable; the message names no model text. A refused outcome action records
 * `code` as its rejection reason.
 */
export class ThreadError extends Error {
  constructor(readonly code: ThreadErrorCode, message: string) { super(`${code}: ${message}`); this.name = 'ThreadError'; }
}

/** The one `main` thread of a Bot. Every IM input of the Bot goes here (D4a). */
export function mainThreadId(botId: string): string { return hash(['thread', 'main', botId]); }
/** An owner thread: its `requestId` makes `openThread` idempotent. */
export function ownerThreadId(botId: string, requestId: string): string { return hash(['thread', 'owner', botId, requestId]); }
/** A thread that one `open_thread` item of task `taskId` opened. */
export function botThreadId(taskId: string, localId: string): string { return hash(['thread', 'bot', taskId, localId]); }
/** D5: the B-side thread of one delegation. */
export function delegationThreadId(delegationId: string): string { return hash(['thread', 'delegation', delegationId]); }
/** D8: the thread of one Bot routine. */
export function routineThreadId(botId: string, routineId: string): string { return hash(['thread', 'routine', botId, routineId]); }

/** A title that is not blank and has at most THREAD_TITLE_MAX_LENGTH code points. */
export function threadTitle(title: unknown): string {
  if (typeof title !== 'string' || !title.trim() || [...title].length > THREAD_TITLE_MAX_LENGTH) {
    throw new ThreadError('invalid_title', `A thread title has 1 to ${THREAD_TITLE_MAX_LENGTH} code points and is not blank`);
  }
  return title;
}
/** The first `max` code points of the first line of `text`, for a title that a Host derives (a routine prompt). */
export function cutTitle(text: string, max = THREAD_TITLE_MAX_LENGTH): string {
  const cut = [...text.trim().split('\n')[0]!.trim()].slice(0, max).join('');
  return cut || 'Untitled';
}
/** Idempotent by id: an existing thread is returned as it is. */
export function addThread(state: Pick<ThreadsState, 'threads'>, fields: Omit<Thread, 'state' | 'closedAt' | 'lastTurnOrdinal'>): Thread {
  const existing = Object.hasOwn(state.threads, fields.id) ? state.threads[fields.id] : undefined;
  if (existing) {
    if (existing.botId !== fields.botId || existing.origin !== fields.origin) throw new Error('Thread identity conflict');
    return existing;
  }
  const thread: Thread = { ...fields, title: threadTitle(fields.title), state: 'open', lastTurnOrdinal: 0 };
  state.threads[thread.id] = thread;
  return thread;
}
/** D1: each Bot has its `main` thread from creation. It never closes. */
export function addMainThread(state: Pick<ThreadsState, 'threads'>, botId: string, now: number): Thread {
  return addThread(state, { id: mainThreadId(botId), botId, title: 'Main', origin: 'main', createdAt: now });
}
export function threadOf(state: Pick<ThreadsState, 'threads'>, threadId: string): Thread {
  const thread = typeof threadId === 'string' && Object.hasOwn(state.threads, threadId) ? state.threads[threadId] : undefined;
  if (!thread) throw new ThreadError('thread_not_found', 'No thread has this id');
  return thread;
}
/** D4: admission records the target thread. A closed thread refuses with a visible reason; nothing moves to `main`. */
export function openThreadOf(state: Pick<ThreadsState, 'threads'>, threadId: string, botId?: string): Thread {
  const thread = threadOf(state, threadId);
  if (botId !== undefined && thread.botId !== botId) throw new ThreadError('thread_bot_mismatch', 'The thread belongs to another Bot');
  if (thread.state !== 'open') throw new ThreadError('thread_closed', 'The thread is closed');
  return thread;
}
/** The open `bot` threads of a Bot: the D3 cap counts these. */
export function openBotThreads(state: Pick<ThreadsState, 'threads'>, botId: string): number {
  return Object.values(state.threads).filter(thread => thread.botId === botId && thread.origin === 'bot' && thread.state === 'open').length;
}

function isHumanInputTurn(turn: Partial<Pick<Turn, 'source' | 'authority' | 'forwardedFrom'>>): boolean {
  return turn.source === 'user' && turn.authority === 'owner' && !turn.forwardedFrom;
}
/**
 * D4b: the message refs that a Bot Turn may forward, as `forward_to_thread` enum values. Only an owner `user` Turn that is
 * not itself a forward offers any: its own inputs, so a Bot can never quote an earlier message, another thread's or another
 * author's. A batch Turn offers each input id; a Turn without a batch offers its own id.
 */
export function forwardRefs(turn: Pick<Turn, 'id' | 'source' | 'authority' | 'forwardedFrom' | 'inputIds'>): string[] {
  if (!isHumanInputTurn(turn)) return [];
  return turn.inputIds ? [...turn.inputIds] : [turn.id];
}
/** The message that a `forward_to_thread` enum value of `turn` names. Refuses a value that `forwardRefs` does not offer. */
export function forwardRef(turn: Pick<Turn, 'id' | 'source' | 'authority' | 'forwardedFrom' | 'inputIds'>, ref: string): MessageRef {
  if (!forwardRefs(turn).includes(ref)) throw new ThreadError('not_forwardable', 'A Bot forwards only the owner inputs of its own Turn');
  return { turnId: turn.id, inputId: ref };
}
/**
 * D4b: the threads that a Bot Turn may forward to: at most FORWARD_TARGETS_MAX open threads of the same Bot other than the
 * Turn's own, most recently active first. Activity is the ledger order of each thread's last Turn; a thread with no Turn
 * counts from its creation, after every thread that has one.
 */
export function forwardTargets(state: Pick<ThreadsState, 'threads'> & { readonly turns: Readonly<Record<string, Pick<Turn, 'botId' | 'threadId'>>> },
  turn: Pick<Turn, 'botId' | 'threadId'>): string[] {
  const last = new Map<string, number>();
  Object.values(state.turns).forEach((row, index) => { if (row.botId === turn.botId && row.threadId !== undefined) last.set(row.threadId, index); });
  return Object.values(state.threads).filter(thread => thread.botId === turn.botId && thread.state === 'open' && thread.id !== turn.threadId)
    .map((thread, order) => ({ id: thread.id, rank: last.get(thread.id) ?? -1, created: thread.createdAt, order }))
    .sort((a, b) => b.rank - a.rank || b.created - a.created || b.order - a.order).slice(0, FORWARD_TARGETS_MAX).map(row => row.id);
}
/** The forward Turn id: one per (quoted message, target thread), so a repeat forward is the same Turn (D4b). */
export function forwardTurnId(ref: MessageRef, threadId: string): string {
  return hash(['forward', ref.turnId, ref.inputId ?? null, threadId]);
}
/** Stable key of a message's reaction bucket in `ThreadsState.reactions` (#2751). */
export function reactionMessageKey(ref: MessageRef): string {
  return hash(['reaction', ref.turnId, ref.inputId ?? null]);
}
/** Every live human-input `MessageRef` of `turn` that can hold Bot reactions (#2751). */
export function turnReactionRefs(turn: Pick<Turn, 'id' | 'source' | 'authority' | 'inputIds' | 'forwardedFrom'>): MessageRef[] {
  if (!isHumanInputTurn(turn)) return [];
  return turn.inputIds ? turn.inputIds.map(inputId => ({ turnId: turn.id, inputId })) : [{ turnId: turn.id, inputId: turn.id }];
}
type ReactTurnRow = Pick<Turn, 'botId' | 'threadId'> & Partial<Pick<Turn, 'id' | 'source' | 'authority' | 'forwardedFrom' | 'inputIds'>>;
/**
 * #2751: the human input messageRefs of `turn`'s own thread that a Bot Turn may react to, as `react` enum values: at most
 * `REACT_TARGETS_MAX` most recent live owner `user` inputs of that Bot and thread (not forwarded). When `allowedTurnIds`
 * is passed (external history mode), earlier turns outside that set are excluded so cleared messages are never offered.
 */
export function reactRefs(
  state: { readonly turns: Readonly<Record<string, ReactTurnRow>> },
  turn: Pick<Turn, 'id' | 'botId' | 'threadId' | 'source' | 'authority' | 'forwardedFrom' | 'inputIds'>,
  allowedTurnIds?: ReadonlySet<string>,
): string[] {
  if (turn.threadId === undefined) return [];
  const seen = new Set<string>();
  const refs: string[] = [];
  const pushTurn = (id: string, row: ReactTurnRow) => {
    if (row.botId !== turn.botId || row.threadId !== turn.threadId || !isHumanInputTurn(row)) return;
    if (allowedTurnIds !== undefined && id !== turn.id && !allowedTurnIds.has(id)) return;
    for (const ref of row.inputIds ?? [id]) {
      if (!seen.has(ref)) { seen.add(ref); refs.push(ref); }
    }
  };
  let includedCurrent = false;
  for (const [id, row] of Object.entries(state.turns)) {
    if (id === turn.id) { pushTurn(turn.id, turn); includedCurrent = true; }
    else pushTurn(id, row);
  }
  if (!includedCurrent) pushTurn(turn.id, turn);
  return refs.slice(-REACT_TARGETS_MAX);
}
/** The human input message of `turn`'s own thread that a `react` `messageRef` names. Refuses any other message. */
export function reactRef(
  state: { readonly turns: Readonly<Record<string, ReactTurnRow>> },
  turn: Pick<Turn, 'id' | 'botId' | 'threadId' | 'source' | 'authority' | 'forwardedFrom' | 'inputIds'>,
  ref: string,
): MessageRef {
  if (turn.threadId !== undefined && typeof ref === 'string') {
    const check = (id: string, row: ReactTurnRow): MessageRef | undefined => {
      if (row.botId !== turn.botId || row.threadId !== turn.threadId || !isHumanInputTurn(row)) return undefined;
      return (row.inputIds ?? [id]).includes(ref) ? { turnId: id, inputId: ref } : undefined;
    };
    let checkedCurrent = false;
    for (const [id, row] of Object.entries(state.turns)) {
      const found = id === turn.id ? (checkedCurrent = true, check(turn.id, turn)) : check(id, row);
      if (found) return found;
    }
    if (!checkedCurrent) {
      const found = check(turn.id, turn);
      if (found) return found;
    }
  }
  throw new ThreadError('not_reactable', 'A Bot reacts only to human input messages of its own thread');
}
/** Validates one RGI emoji grapheme of at most `REACTION_EMOJI_MAX_BYTES` UTF-8 bytes via the shared protocol rule (#2751). */
export function reactionEmoji(emoji: unknown): string {
  if (!isReactionEmoji(emoji)) {
    throw new ThreadError('invalid_emoji', `A reaction must be one RGI emoji grapheme of at most ${REACTION_EMOJI_MAX_BYTES} UTF-8 bytes`);
  }
  return emoji;
}
/** The lower of two authorities: `bot` is below `owner` (D4b). */
export function lowerAuthority(a: 'owner' | 'bot', b: 'owner' | 'bot'): 'owner' | 'bot' { return a === 'owner' && b === 'owner' ? 'owner' : 'bot'; }

/** D6 status values, in priority order. */
export const THREAD_STATUSES = ['resolved', 'needs_you', 'working', 'waiting', 'ready_for_review', 'idle'] as const;
export type ThreadStatusValue = typeof THREAD_STATUSES[number];
/** The structural reason of a status. The Host shows it; a downstream maps it to its own UI and never computes another. */
export type ThreadStatusReason =
  | { kind: 'closed'; closedAt: number }
  | { kind: 'question'; questionId: string }
  | { kind: 'card'; cardId: string }
  | { kind: 'blocked'; turnId: string; reason: string }
  | { kind: 'running'; turnId: string }
  | { kind: 'action'; cardId: string }
  | { kind: 'queued'; turnId: string; behind: QueueItem | null; ahead: number }
  | { kind: 'batch'; batchId: string; sealAt: number }
  | { kind: 'delegation'; delegationIds: string[] }
  | { kind: 'reply'; turnId: string; seq: number }
  | { kind: 'scheduled'; nextRunAt: number }
  /**
   * ADR-059 D7: a watch thread with nothing else to show. `health` and the times come from the Host's last status read,
   * passed in as facts; a paused watch shows `paused`.
   */
  | { kind: 'watch'; state: 'active' | 'paused'; health?: WatchHealth; lastCheckedAt?: number; nextCheckAt?: number };
/** One item of the Bot's writer queue ahead of a thread's work: another thread's Turn, an open batch, or a dream. */
export interface QueueItem { kind: 'turn' | 'batch' | 'dream'; id: string; threadId?: string }
/**
 * Everything `threadStatus` reads (D6). The Host builds it from the ledger and K4; `turns` are this thread's Turns in
 * ledger order.
 */
export interface ThreadFacts {
  turns: ReadonlyArray<{ readonly id: string; readonly status: string; readonly conclusion?: string; readonly blockedReason?: string;
    readonly endSeq?: number; readonly statusNote?: string }>;
  /** Unanswered ask_user questions of this thread, oldest first. */
  questions: readonly string[];
  /** Pending confirmation cards of this thread, oldest first. */
  cards: readonly string[];
  /** Open delegations that this thread started. */
  delegations: readonly string[];
  /** This thread's open input batch. */
  batch?: { readonly id: string; readonly sealAt: number };
  /** The Turn of this thread that the Bot's writer is running now. */
  running?: string;
  /** ADR-058 D4: confirmed cards of this thread whose external action has not ended, oldest first. */
  actions: readonly string[];
  /** The items of the Bot's writer queue ahead of this thread's first queued Turn, nearest first. */
  ahead: readonly QueueItem[];
  /** A routine thread: its next run time. */
  nextRunAt?: number;
  /** A watch thread: its watch's state and last status read (ADR-059 D7). */
  watch?: { readonly state: 'active' | 'paused'; readonly health?: WatchHealth; readonly lastCheckedAt?: number; readonly nextCheckAt?: number };
  /** The owner's last viewed position, in `sequence` values. */
  lastViewedSeq?: number;
}
export interface ThreadStatus {
  threadId: string; status: ThreadStatusValue; reason?: ThreadStatusReason;
  /** The model's `status_note` of the thread's last ended Turn, only when no structural reason applies. */
  note?: string;
}
/**
 * D6: the status of one thread, a pure function of its record and facts. Several can hold; the first in
 * `resolved > needs_you > working > waiting > ready_for_review > idle` wins. Nothing stores the result.
 */
export function threadStatus(thread: Thread, facts: ThreadFacts): ThreadStatus {
  const of = (status: ThreadStatusValue, reason?: ThreadStatusReason): ThreadStatus =>
    ({ threadId: thread.id, status, ...(reason ? { reason } : {}) });
  if (thread.state === 'closed') return of('resolved', { kind: 'closed', closedAt: thread.closedAt! });
  if (facts.questions.length) return of('needs_you', { kind: 'question', questionId: facts.questions[0]! });
  if (facts.cards.length) return of('needs_you', { kind: 'card', cardId: facts.cards[0]! });
  const blocked = facts.turns.find(turn => turn.status === 'blocked' && !turn.conclusion);
  if (blocked) return of('needs_you', { kind: 'blocked', turnId: blocked.id, reason: blocked.blockedReason ?? 'blocked' });
  if (facts.running !== undefined) return of('working', { kind: 'running', turnId: facts.running });
  if (facts.actions.length) return of('working', { kind: 'action', cardId: facts.actions[0]! });
  const queued = facts.turns.find(turn => !turn.conclusion && turn.status !== 'blocked');
  if (queued) return of('waiting', { kind: 'queued', turnId: queued.id, behind: facts.ahead[0] ?? null, ahead: facts.ahead.length });
  if (facts.batch) return of('waiting', { kind: 'batch', batchId: facts.batch.id, sealAt: facts.batch.sealAt });
  if (facts.delegations.length) return of('waiting', { kind: 'delegation', delegationIds: [...facts.delegations] });
  // The latest completion by ledger sequence: Turns can end out of insertion order (owner input overtakes queued background work).
  const ended = facts.turns.reduce<ThreadFacts['turns'][number] | undefined>(
    (latest, turn) => turn.endSeq !== undefined && (latest === undefined || turn.endSeq > latest.endSeq!) ? turn : latest, undefined);
  if (ended && ended.endSeq! > (facts.lastViewedSeq ?? -1)) return of('ready_for_review', { kind: 'reply', turnId: ended.id, seq: ended.endSeq! });
  if (facts.nextRunAt !== undefined) return of('idle', { kind: 'scheduled', nextRunAt: facts.nextRunAt });
  if (facts.watch !== undefined) return of('idle', { kind: 'watch', ...facts.watch });
  const note = ended?.statusNote;
  return { ...of('idle'), ...(note ? { note } : {}) };
}
