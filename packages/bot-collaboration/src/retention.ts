import { buildHandoffPack, type HandoffPackBudgets } from '@byok-sdk/protocol';
import { hash, MIN_TOMBSTONE_RETENTION_MS, time, type Json } from '@byok-sdk/server/execution-core';
import { DEFAULT_CONTEXT_TURN_LIMIT, handoffFrameBytes, handoffTurn, turnReactionNote } from './rules/context.js';
import { reactionMessageKey, turnReactionRefs } from './rules/threads.js';
import { latestThreadReport } from './rules/mailbox.js';
import type { CollaborationState, Turn } from './model.js';
import { refuseUnmigratedWouldDo } from './rules/autonomy.js';
import { supersededDeliveryIds } from './delivery-superseded.js';

/**
 * Explicit retention (#798). The Host acknowledges settled roots. One call moves every row of each root out of the
 * state into per-id rows, and retires the root's Turn, input and round ids for good. It never runs on its own.
 * Command records answer replays for `retentionMs` after they move; the other rows stay.
 */
export interface RetentionInput {
  /**
   * Root ids: the `root` field of a Turn projection, or the round root that `roomInput` and a room `receive` return.
   * A room seat Turn shows its seat id as `root`; it is refused with `seat_root` and its `roundRoot`.
   * A root that is already archived counts again harmlessly.
   */
  acknowledgedRoots: readonly string[];
  now: number;
  /** At least seven days: the replay window of the moved command records. */
  retentionMs: number;
}
/** The ContextPack limits of the Host. Rows in the window of a Bot stay in the state. */
export interface RetentionLimits {
  contextTurnLimit: number;
  /** The budgets of the Bot history: the ones the Host freezes with, so its Turns read only what stays. */
  handoff: HandoffPackBudgets;
}
/** K4 facts by Turn id. */
export interface RetentionFacts {
  /** The Turn still has its K4 intent. */
  hasIntent(turnId: string): boolean;
  /** The routine occurrence of a routine Turn is not concluded yet. */
  occurrenceOpen(turnId: string): boolean;
}
/** Where retention writes, in the same transaction as the state. L: the K4 application row port. */
export interface RetentionStore {
  put(namespace: string, id: string, value: Json, expiresAt?: number): void;
  expire(namespace: string, now: number): number;
  retire(namespace: string, id: string): void;
  isRetired(namespace: string, id: string): boolean;
}
export interface RetentionResult {
  archivedRoots: number; alreadyArchivedRoots: number; archivedRows: number;
  archivedCommands: number; expiredCommands: number; beforeBytes: number; afterBytes: number;
}
/**
 * The whole call changes nothing. `protected_root`: the root is still in use; acknowledge it again after it settles.
 * `seat_root`: the id is a room seat Turn, which belongs to its round's root. Acknowledge `roundRoot` instead; a retry of
 * the seat id fails the same way each time.
 */
export type RetentionRefusedCode = 'protected_root' | 'seat_root';
export class RetentionRefused extends Error {
  constructor(readonly code: RetentionRefusedCode, readonly root: string, reason: string, readonly roundRoot?: string) {
    super(`Retention refused: ${reason}`); this.name = 'RetentionRefused';
  }
}
const OPEN_DELIVERY = new Set(['staged', 'pending', 'sending', 'unknown']);
const values = <T>(rows: Record<string, T> | undefined): T[] => Object.values(rows ?? {});
const own = <T>(rows: Record<string, T> | undefined, id: string): T | undefined => rows && Object.hasOwn(rows, id) ? rows[id] : undefined;

/**
 * The ids that the next ContextPacks of each open thread can still read (ADR-057 §4): the turns of its handoff pack, up to
 * its newest, and its last cards and questions. A room seat reads room messages, not Turns. A closed thread has no next ContextPack,
 * so it keeps nothing here. The pack leaves out the Turns that can still freeze, and its total always gives `earlier` all of
 * `earlyBytes`. A freeze has no more than that, a Cross-Bot Turn often less, and its extra Turns only start `earlier` at a
 * newer turn. So no freeze reads a turn older than this pack.
 */
function contextWindow(state: CollaborationState, limit: number, handoff: HandoffPackBudgets): Set<string> {
  const kept = new Set<string>(), byThread = new Map<string, { turns: Turn[]; cards: string[]; questions: string[] }>();
  const of = (turn: Turn) => {
    let rows = byThread.get(turn.threadId!);
    if (!rows) byThread.set(turn.threadId!, rows = { turns: [], cards: [], questions: [] });
    return rows;
  };
  const open = (turn: Turn) => turn.threadId !== undefined && state.threads[turn.threadId]?.state === 'open';
  // A frozen Turn is `processing` (its offer is in K4) or concluded. Queued and blocked Turns can still freeze.
  for (const turn of values(state.turns)) if ((turn.conclusion || turn.status === 'processing') && open(turn)) of(turn).turns.push(turn);
  for (const card of values(state.cards)) { const turn = own(state.turns, card.turnId); if (turn && open(turn)) of(turn).cards.push(card.turnId); }
  for (const question of values(state.questions)) { const turn = own(state.turns, question.turnId); if (turn && open(turn)) of(turn).questions.push(question.turnId); }
  const rows = Math.min(limit, DEFAULT_CONTEXT_TURN_LIMIT);
  for (const thread of byThread.values()) {
    const totalBytes = Math.max(handoff.totalBytes, handoff.recentBytes + handoff.earlyBytes + handoffFrameBytes(thread.turns.length));
    const pack = buildHandoffPack(thread.turns.map(turn => handoffTurn(turn, turnReactionNote(turn, state.reactions))), { ...handoff, totalBytes });
    // `omittedTurns` counts the older turns, and a newest turn that did not fit, which an empty `recent` shows.
    const oldest = pack.omittedTurns - (pack.recent.length ? 0 : 1);
    for (const turn of thread.turns.slice(oldest)) kept.add(turn.id);
    for (const id of [...thread.cards.slice(-rows), ...thread.questions.slice(-rows)]) kept.add(id);
  }
  return kept;
}
interface Members {
  turns: Turn[]; roots: Set<string>; delegations: string[]; batches: string[]; replies: string[]; reactions: string[]; reports: string[];
  cards: string[]; questions: string[]; inputs: string[]; batch?: string; rounds: string[]; seats: string[]; inbounds: string[]; deliveries: string[]; wouldDo: string[];
}
/** Every row of root `root`. A round's seat Turns have their own root, so they join the round's root. */
function members(state: CollaborationState, root: string): Members {
  const rounds = values(state.team.rounds).filter(round => round.root === root);
  const seats = rounds.flatMap(round => round.seats), roots = new Set([root, ...seats]);
  const turns = values(state.turns).filter(turn => roots.has(turn.root)), ids = new Set(turns.map(turn => turn.id));
  const delegations = values(state.delegations).filter(d => roots.has(d.root)).map(d => d.id), chained = new Set(delegations);
  const replies = Object.entries(state.replies).filter(([, reply]) => ids.has(reply.turnId)).map(([taskId]) => taskId);
  // #2751: reactions live as long as K8's live state holds their message's Turn.
  const reactions = [...new Set(turns.flatMap(turn => turnReactionRefs(turn).map(reactionMessageKey)))].filter(key => own(state.reactions, key) !== undefined);
  const reports = values(state.mailbox?.reports).filter(report => roots.has(report.root)).map(report => report.id);
  const batch = own(state.inputBatches, root);
  return {
    turns, roots, delegations, replies, reactions, reports, rounds: rounds.map(round => round.id), seats,
    batches: values(state.batches).filter(row => row.delegationIds.some(id => chained.has(id))).map(row => row.id),
    cards: values(state.cards).filter(card => ids.has(card.turnId)).map(card => card.id),
    questions: values(state.questions).filter(question => ids.has(question.turnId)).map(question => question.id),
    ...(batch ? { batch: batch.id } : {}), inputs: batch ? [...batch.inputIds] : [],
    // A filtered inbound has no root (#1229), so a root acknowledgement does not move it; it stays with its audit row.
    inbounds: values(state.channel?.inbounds).filter(row => row.root !== undefined && roots.has(row.root)).map(row => row.id),
    deliveries: values(state.channel?.deliveries).filter(row => ids.has(row.turnId)).map(row => row.id),
    wouldDo: values(state.wouldDo).filter(row => ids.has(row.turnId)).map(row => row.id),
  };
}
/** The first reason that the root is still in use, or `undefined`. */
function protection(state: CollaborationState, m: Members, facts: RetentionFacts, window: Set<string>, superseded: ReadonlySet<string>, now: number): string | undefined {
  for (const turn of m.turns) {
    if (!turn.conclusion) return 'A Turn of the root is not concluded';
    if (facts.hasIntent(turn.id) && !turn.reported) return 'A Turn of the root is not reported';
    if (turn.source === 'routine' && facts.occurrenceOpen(turn.id)) return 'A routine occurrence of the root is open';
  }
  for (const id of m.delegations) {
    const d = state.delegations[id]!;
    if (!d.verdict || d.lateTurnId || d.cancel && !d.cancel.delivered) return 'A delegation of the root is unresolved';
  }
  if (m.batches.some(id => !state.batches[id]!.released)) return 'A delegation batch of the root is not released';
  if ([...m.roots].some(root => { const active = state.budgets[root]?.active; return !!active && Object.keys(active).length > 0; })) {
    return 'A budget run of the root is active';
  }
  if (m.reports.some(id => state.mailbox!.reports[id]!.consumedBy === undefined)) {
    return 'A mailbox report of the root is unconsumed';
  }
  for (const id of m.cards) {
    const card = state.cards[id]!;
    if (card.state === 'pending' || card.state === 'confirmed' && card.result === undefined && card.error === undefined || !card.decisionReported) {
      return 'A card of the root is not settled';
    }
  }
  // A question closed with its thread (D4a) is settled: no answer can arrive.
  if (m.questions.some(id => state.questions[id]!.answer === undefined && !state.questions[id]!.closed)) return 'A question of the root is unanswered';
  const batch = m.batch === undefined ? undefined : state.inputBatches![m.batch]!;
  if (batch && (batch.state === 'open' || batch.revision !== 2)) return 'The input batch of the root is not settled';
  if (m.rounds.some(id => !state.team.rounds[id]!.closed)) return 'A round of the root is open';
  if (m.seats.some(id => !state.team.seats[id]?.released)) return 'A room seat of the root is not released';
  if (m.deliveries.some(id => !superseded.has(id) && OPEN_DELIVERY.has(state.channel!.deliveries[id]!.state))) return 'A delivery of the root is not settled';
  if (m.inbounds.some(id => { const reply = state.channel!.inbounds[id]!.reply; return !!reply?.token && reply.expiresAt > now; })) {
    return 'An inbound reply route of the root is live';
  }
  if (m.turns.some(turn => window.has(turn.id))) return 'The root is in the ContextPack window of its Bot';
  return undefined;
}
/** Moves rows of one map. */
function move<T>(store: RetentionStore, namespace: string, rows: Record<string, T> | undefined, ids: readonly string[]): number {
  if (!rows) return 0;
  for (const id of ids) { store.put(namespace, id, rows[id] as unknown as Json); delete rows[id]; }
  return ids.length;
}
/** Bytes of the state, for the result. */
const bytes = (state: CollaborationState) => Buffer.byteLength(JSON.stringify(state));

export function retainRoots(state: CollaborationState, input: RetentionInput, limits: RetentionLimits, facts: RetentionFacts,
  store: RetentionStore): RetentionResult {
  const now = time(input.now), retention = time(input.retentionMs);
  if (retention < MIN_TOMBSTONE_RETENTION_MS) throw new Error('Retention must be at least seven days');
  const expiresAt = time(now + retention);
  if (!Array.isArray(input.acknowledgedRoots)) throw new Error('Acknowledged roots must be an array');
  const roots = [...new Set(input.acknowledgedRoots)];
  if (roots.some(root => typeof root !== 'string' || !root)) throw new Error('Invalid acknowledged root');
  if (!Number.isSafeInteger(limits.contextTurnLimit) || limits.contextTurnLimit < 1) throw new Error('Invalid ContextPack limits');
  refuseUnmigratedWouldDo(state);
  const result: RetentionResult = { archivedRoots: 0, alreadyArchivedRoots: 0, archivedRows: 0, archivedCommands: 0,
    expiredCommands: store.expire('commands', now), beforeBytes: bytes(state), afterBytes: 0 };
  // Decide every root on the state before this call, then move. A refusal throws before any move.
  const window = contextWindow(state, limits.contextTurnLimit, limits.handoff), selected: Members[] = [];
  const superseded = supersededDeliveryIds(state.channel?.deliveries ?? {});
  for (const root of roots) {
    const seat = own(state.team.seats, root);
    if (seat) {
      const roundRoot = state.team.rounds[seat.roundId]?.root ?? seat.roundId;
      throw new RetentionRefused('seat_root', root, `The Turn is a room seat of root ${roundRoot}`, roundRoot);
    }
    const m = members(state, root);
    if (!m.turns.length && !m.rounds.length && m.batch === undefined && !own(state.budgets, root)) {
      if (!store.isRetired('root', root)) throw new Error('Acknowledged root not found');
      result.alreadyArchivedRoots++; continue;
    }
    const reason = protection(state, m, facts, window, superseded, now);
    if (reason) throw new RetentionRefused('protected_root', root, reason);
    selected.push(m);
  }
  for (const m of selected) {
    const turnIds = m.turns.map(turn => turn.id), consumed = new Set(turnIds);
    // ADR-057 D6: keep the latest report snapshot of any still-open thread in live mailbox state; archive all other consumed reports.
    const archivableReports = m.reports.filter(id => {
      const report = state.mailbox?.reports[id];
      if (!report) return false;
      return !(state.threads[report.threadId]?.state === 'open' && latestThreadReport(state, report.threadId)?.id === id);
    });
    result.archivedRows += move(store, 'turns', state.turns, turnIds) + move(store, 'schemas', state.schemas, turnIds.filter(id => own(state.schemas, id)))
      + move(store, 'budgets', state.budgets, [...m.roots].filter(id => own(state.budgets, id)))
      + move(store, 'delegations', state.delegations, m.delegations) + move(store, 'batches', state.batches, m.batches)
      + move(store, 'replies', state.replies, m.replies)
      + move(store, 'reactions', state.reactions, m.reactions)
      + move(store, 'threadReports', state.mailbox?.reports, archivableReports)
      + move(store, 'cards', state.cards, m.cards) + move(store, 'questions', state.questions, m.questions)
      + move(store, 'inputs', state.inputs, m.inputs) + move(store, 'inputBatches', state.inputBatches, m.batch === undefined ? [] : [m.batch])
      + move(store, 'rounds', state.team.rounds, m.rounds) + move(store, 'seats', state.team.seats, m.seats)
      + move(store, 'roots', state.team.roots, [...m.roots].filter(id => own(state.team.roots, id)))
      + move(store, 'inbounds', state.channel?.inbounds, m.inbounds) + move(store, 'deliveries', state.channel?.deliveries, m.deliveries)
      + move(store, 'wouldDo', state.wouldDo, m.wouldDo);
    // A rejection has no id. Its hash is its id; equal rows are equal evidence.
    const rejected = state.rejected.filter(row => row.consumedBy !== undefined && consumed.has(row.consumedBy));
    for (const row of rejected) store.put('rejected', hash(['rejected', row]), row as unknown as Json);
    state.rejected = state.rejected.filter(row => !rejected.includes(row));
    result.archivedRows += rejected.length;
    for (const id of turnIds) store.retire('turn', id);
    for (const id of m.inputs) store.retire('input', id);
    for (const id of m.rounds) store.retire('round', id);
    for (const root of m.roots) store.retire('root', root);
    result.archivedRoots++;
  }
  result.archivedRows += retainRoomMessages(state, store, limits.contextTurnLimit) + retainRootless(state, store);
  // A record moves when its root has moved, or when it has no root. It then answers replays until it expires.
  for (const [id, record] of Object.entries(state.commands ?? {})) {
    if (record.root !== undefined && !store.isRetired('root', record.root)) continue;
    store.put('commands', id, record as unknown as Json, expiresAt);
    delete state.commands![id];
    result.archivedCommands++;
  }
  result.afterBytes = bytes(state);
  return result;
}
/**
 * Room messages of archived roots (#1394). A message's id is its round root (a room input) or its seat (a post), so a message
 * whose id is in neither `team.rounds` nor `team.seats` belongs to an archived root. It moves unless it is one of the last
 * `limit` messages of its room: a seat ContextPack reads at most that many, newest last. `visibleFrom` then counts in the
 * kept list, so each member sees the same kept messages as before.
 */
function retainRoomMessages(state: CollaborationState, store: RetentionStore, limit: number): number {
  let count = 0;
  for (const room of values(state.team.rooms)) {
    const window = room.messages.length - limit;
    const moved = room.messages.map((message, index) => index < window && !own(state.team.rounds, message.id) && !own(state.team.seats, message.id));
    if (!moved.includes(true)) continue;
    for (const [botId, from] of Object.entries(room.visibleFrom)) room.visibleFrom[botId] = from - moved.slice(0, from).filter(Boolean).length;
    room.messages.forEach((message, index) => { if (moved[index]) store.put('roomMessages', message.id, message as unknown as Json); });
    room.messages = room.messages.filter((_, index) => !moved[index]);
    count += moved.filter(Boolean).length;
  }
  return count;
}
/** Rows outside any root: audit lines, revoked push routes and settled persona deliveries. They stay as history. */
function retainRootless(state: CollaborationState, store: RetentionStore): number {
  let count = 0;
  if (state.audit.length) {
    store.put('audit', hash(['audit', state.revision ?? 0, state.audit]), state.audit);
    count += state.audit.length; state.audit = [];
  }
  const routes = state.channel?.pushRoutes ?? {}, used = new Set(values(state.channel?.deliveries).map(row => row.route.kind === 'push' ? row.route.pushRouteId : ''));
  count += move(store, 'pushRoutes', routes, Object.keys(routes).filter(id => routes[id]!.revokedAt !== undefined && !used.has(id)));
  // Keep pending work, the newest applied delivery of each Bot (it proves that a persona was applied) and failures of the current revision.
  const newest = new Map<string, number>();
  for (const op of state.team.homeOperations) if (op.status === 'applied') newest.set(op.botId, Math.max(newest.get(op.botId) ?? 0, op.sequence));
  const settled = state.team.homeOperations.filter(op => op.status === 'applied' ? newest.get(op.botId) !== op.sequence
    : op.status === 'failed' && op.request.payload.agentRef.profileRevision !== state.team.bots[op.botId]?.revision);
  for (const op of settled) store.put('homeOperations', String(op.sequence), op as unknown as Json);
  state.team.homeOperations = state.team.homeOperations.filter(op => !settled.includes(op));
  return count + settled.length;
}
