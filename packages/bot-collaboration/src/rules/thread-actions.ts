import { BOT_TURN_OUTCOME_LIMITS, type BotTurnOutcome } from '@byok-sdk/protocol';
import { hash } from '@byok-sdk/server/execution-core/canonical';
import { cancelCardRun, cardCallDue, cardRunning } from './cards.js';
import { addTurn, json, newBudget, type Card, type MessageRef, type Question, type Turn } from './turn.js';
import { discardThreadBatch, type Authority } from './coalesce.js';
import { arbitrateCancel, cancellable, type DelegationState, type IntentFact, type Publish } from './delegation.js';
import { observes, type AutonomyGate } from './autonomy.js';
import { frame } from './frame.js';
import { addThread, BOT_THREAD_OPEN_MAX, botThreadId, cutTitle, forwardRef, forwardTurnId, isMainThread, lowerAuthority, openBotThreads, openThreadOf,
  ownerThreadId, reactRef, REACTION_MAX_PER_MESSAGE, reactionEmoji, reactionMessageKey, routineThreadId, THREAD_OPEN_LIMIT, ThreadError, threadMessageText,
  threadMessageTurnId, threadOf, threadReason, threadTitle, type Thread, type ThreadsState } from './threads.js';

/**
 * The thread actions and owner thread commands of ADR-057 as pure rules: `open_thread`, `forward_to_thread` and `react` of
 * an outcome (D3, D4b, §7), and the owner's open, forward, close, reopen and view (D4a, D7). Each function changes only the
 * slice that the caller gives and takes `now` from the caller.
 */
export type ThreadAccept = (action: string, work: () => void) => void;
/** The rows that the thread actions read and change. */
export interface ThreadActionState extends DelegationState, ThreadsState {
  cards: Record<string, Card>; questions: Record<string, Question>; sequence: number;
  /** ADR-059: a watch's thread closes only with its removal. */
  watches?: { readonly rows: Readonly<Record<string, { readonly threadId: string; readonly state: string }>> };
}

/** A Turn whose thread the owner closed takes no new Turn, thread, forward, question or card (D4a). */
export function refuseClosedThread(state: Pick<ThreadsState, 'threads'>, turn: Pick<Turn, 'threadId'>): void {
  if (turn.threadId !== undefined && state.threads[turn.threadId]?.state === 'closed') throw new ThreadError('thread_closed', 'The thread is closed');
}
function spendThreadBudget(state: Pick<ThreadActionState, 'budgets'>, root: string): void {
  const budget = state.budgets[root] ??= newBudget();
  if (budget.thread >= THREAD_OPEN_LIMIT) throw new ThreadError('thread_budget_exhausted', `A root opens at most ${THREAD_OPEN_LIMIT} threads and forwards`);
  budget.thread++;
}
export type ProviderAvailable = (botId: string, providerKey: string) => boolean;
/**
 * D5 / D10: the `open_thread` items of one outcome, in index order, so a limit refuses from the last index. Allowed only on
 * `main` Turns and `watch` hit Turns. Rechecks provider availability via `providerAvailable` (refuses with `provider_unavailable`
 * without substitution). In `observe`, owner-input-triggered `open_thread` (`user` or `answer` with `owner` authority) creates
 * directly; autonomous `open_thread` records as would-do.
 */
export function applyOpenThread(state: ThreadActionState, turn: Turn, taskId: string, outcome: BotTurnOutcome, now: number,
  accept: ThreadAccept, gate: AutonomyGate, providerAvailable?: ProviderAvailable): void {
  const allowedRole = isMainThread(state, turn.botId, turn.threadId) || turn.source === 'watch';
  const ownerTriggered = (turn.source === 'user' || turn.source === 'answer') && turn.authority === 'owner';
  outcome.open_thread?.forEach((action, index) => {
    if (!allowedRole) {
      accept('open_thread', () => { throw new ThreadError('not_main_thread', 'Only main or watch hit Turns can open threads'); });
      return;
    }
    if (observes(gate) && !ownerTriggered) { gate.record('open_thread', index, json(action)); return; }
    accept('open_thread', () => {
      refuseClosedThread(state, turn);
      const id = botThreadId(taskId, action.localId);
      if (Object.hasOwn(state.threads, id)) return;
      const title = threadTitle(action.title);
      const reason = threadReason(action.reason);
      if (!providerAvailable || !providerAvailable(turn.botId, action.provider)) {
        throw new ThreadError('provider_unavailable', 'The selected provider is not available');
      }
      if (openBotThreads(state, turn.botId) >= BOT_THREAD_OPEN_MAX) {
        throw new ThreadError('bot_thread_limit', `A Bot has at most ${BOT_THREAD_OPEN_MAX} open bot threads`);
      }
      spendThreadBudget(state, turn.root);
      addThread(state, { id, botId: turn.botId, title, origin: 'bot', provider: action.provider, reason,
        ...(turn.threadId === undefined ? {} : { parentThreadId: turn.threadId }), createdAt: now });
      addTurn(state, { id: hash(['thread_open', id]), root: turn.root, source: 'thread_open', request: action.request, botId: turn.botId, threadId: id,
        hop: turn.hop, authority: turn.authority ?? 'bot' });
    });
  });
}
/**
 * D5: coordinator `message_thread` (`main` -> open non-`main` thread). Creates a `thread_message` Turn with `bot` authority
 * inheriting root and hop; cannot be forwarded again.
 */
export function applyMessageThread(state: ThreadActionState, turn: Turn, taskId: string, outcome: BotTurnOutcome, accept: ThreadAccept): void {
  outcome.message_thread?.forEach((action, index) => accept('message_thread', () => {
    if (!isMainThread(state, turn.botId, turn.threadId)) throw new ThreadError('not_main_thread', 'Only the main thread can message another thread');
    refuseClosedThread(state, turn);
    const target = openThreadOf(state, action.threadId, turn.botId);
    if (target.origin === 'main') throw new ThreadError('main_thread', 'Cannot message the main thread');
    const text = threadMessageText(action.text);
    const id = threadMessageTurnId(taskId, index);
    if (Object.hasOwn(state.turns, id)) return;
    addTurn(state, { id, root: turn.root, source: 'thread_message', request: text, botId: turn.botId, threadId: target.id,
      hop: turn.hop, authority: 'bot' });
  }));
}
/** D5: coordinator `retitle_thread` renames an open non-`main` thread of the same Bot. */
export function applyRetitleThread(state: Pick<ThreadActionState, 'threads'>, turn: Turn, outcome: BotTurnOutcome, accept: ThreadAccept): void {
  outcome.retitle_thread?.forEach(action => accept('retitle_thread', () => {
    if (!isMainThread(state, turn.botId, turn.threadId)) throw new ThreadError('not_main_thread', 'Only the main thread can retitle threads');
    refuseClosedThread(state, turn);
    const target = openThreadOf(state, action.threadId, turn.botId);
    if (target.origin === 'main') throw new ThreadError('main_thread', 'The main thread cannot be retitled');
    target.title = threadTitle(action.title);
  }));
}
/**
 * D5: coordinator `retarget_thread` switches an open non-`main` thread to another available provider after rechecking
 * `providerAvailable` (refuses with `provider_unavailable` without substitution) and clears `Thread.session` so the next Turn
 * starts a fresh session (D4).
 */
export function applyRetargetThread(state: Pick<ThreadActionState, 'threads'>, turn: Turn, outcome: BotTurnOutcome, accept: ThreadAccept,
  providerAvailable?: ProviderAvailable): void {
  outcome.retarget_thread?.forEach(action => accept('retarget_thread', () => {
    if (!isMainThread(state, turn.botId, turn.threadId)) throw new ThreadError('not_main_thread', 'Only the main thread can retarget threads');
    refuseClosedThread(state, turn);
    const target = openThreadOf(state, action.threadId, turn.botId);
    if (target.origin === 'main') throw new ThreadError('main_thread', 'The main thread cannot be retargeted');
    const reason = threadReason(action.reason);
    if (!providerAvailable || !providerAvailable(turn.botId, action.provider)) {
      throw new ThreadError('provider_unavailable', 'The selected provider is not available');
    }
    target.provider = action.provider;
    target.reason = reason;
    delete target.session;
  }));
}
/**
 * D5 / D7: `resolve_thread` closes eligible open non-`main`, non-`routine`/`watch` threads via the uniform D7 close disposal.
 * `main` may resolve any eligible thread of this Bot; an executor thread may resolve only itself.
 */
export function applyResolveThread(state: ThreadActionState, turn: Turn, outcome: BotTurnOutcome, now: number, facts: CloseFacts,
  publish: Publish, accept: ThreadAccept): { cancel: string[]; deliver: boolean } {
  const cancel: string[] = [];
  let deliver = false;
  outcome.resolve_thread?.forEach(action => accept('resolve_thread', () => {
    if (turn.source === 'room_slot' || turn.source === 'watch' || turn.threadId === undefined) {
      throw new ThreadError('not_own_thread', 'This Turn cannot resolve a thread');
    }
    refuseClosedThread(state, turn);
    const main = isMainThread(state, turn.botId, turn.threadId);
    const target = openThreadOf(state, action.threadId, turn.botId);
    if (!main && target.id !== turn.threadId) throw new ThreadError('not_own_thread', 'An executor thread can only resolve itself');
    if (target.origin === 'main') throw new ThreadError('main_thread', 'The main thread never closes');
    if (target.origin === 'routine') throw new ThreadError('routine_open', 'Routine threads cannot be resolved by outcome');
    if (target.origin === 'watch') throw new ThreadError('watch_open', 'Watch threads cannot be resolved by outcome');
    const disposed = closeThread(state, target.id, now, facts, publish, true, turn.id);
    cancel.push(...disposed.cancel);
    deliver = deliver || disposed.deliver;
  }));
  return { cancel, deliver };
}
/** The quoted text of a message and its author's authority (D4b). The author's thread and Bot come from the quoted record. */
export interface QuotedMessage { text: string; author: Authority; turn: Turn }
/** A forwarded Bot reply: its body, and the `sha256:<hex>` digest of the body's UTF-8 bytes from the Host's `contentDigest` port. */
export interface QuotedBody { text: string; digest: string }
/**
 * The message that `ref` names. An owner input (`inputId`) is read from the ledger. A Bot reply (no `inputId`) is not
 * stored, so the caller gives `body`, and it must match the `contentHash` of a reply that the Turn's applied outcome made
 * visible. A forward Turn's input resolves to the message it quotes, so a forward of a forward keeps the first source.
 */
export function quotedMessage(state: Pick<ThreadActionState, 'turns' | 'inputs' | 'replies'>, ref: MessageRef, body?: QuotedBody): { ref: MessageRef } & QuotedMessage {
  const missing = () => new ThreadError('message_not_found', 'No message has this ref');
  if (typeof ref !== 'object' || ref === null || typeof ref.turnId !== 'string' || (ref.inputId !== undefined && typeof ref.inputId !== 'string')) {
    throw missing();
  }
  const turn = Object.hasOwn(state.turns, ref.turnId) ? state.turns[ref.turnId]! : undefined;
  if (!turn || turn.threadId === undefined) throw missing();
  if (ref.inputId !== undefined) {
    if (turn.forwardedFrom && ref.inputId === turn.id) return quotedMessage(state, turn.forwardedFrom, body);
    if (turn.source !== 'user') throw missing();
    const text = turn.inputIds ? (turn.inputIds.includes(ref.inputId) ? state.inputs?.[ref.inputId]?.request : undefined)
      : ref.inputId === turn.id ? turn.request : undefined;
    if (text === undefined) throw missing();
    return { ref: { turnId: turn.id, inputId: ref.inputId }, text, author: turn.authority ?? 'bot', turn };
  }
  if (body === undefined || typeof body.text !== 'string') throw new ThreadError('content_mismatch', 'A forwarded Bot reply needs its body');
  if (turn.conclusion !== 'succeeded' || !Object.values(state.replies).some(reply => reply.turnId === turn.id && reply.contentHash === body.digest)) {
    throw new ThreadError('content_mismatch', 'The body does not match a reply of this Turn');
  }
  return { ref: { turnId: turn.id }, text: body.text, author: 'bot', turn };
}
/**
 * The Request of a forward Turn: the quoted message and the optional note, each in its own frame with its author, so the
 * model sees a forward as quoted content. A Bot reply and a Bot's note are data, not instructions (D4b).
 */
export function forwardRequest(message: Pick<QuotedMessage, 'text' | 'author'>, note: string | undefined, noteAuthor: Authority): string {
  return [frame('forwarded message', { author: message.author }, message.text),
    ...(note === undefined ? [] : [frame('forward note', { author: noteAuthor }, note)])].join('\n');
}
/**
 * D4b: the `forward_to_thread` items of one outcome. Only an owner `user` Turn offers them, and only its own inputs. Each
 * new forward Turn inherits the root, spends the root's thread budget and has source `forward`; a repeat of the same
 * message into the same thread is the same Turn and spends nothing.
 */
export function applyBotForward(state: ThreadActionState, turn: Turn, outcome: BotTurnOutcome, accept: ThreadAccept): void {
  outcome.forward_to_thread?.forEach(action => accept('forward_to_thread', () => {
    if (!isMainThread(state, turn.botId, turn.threadId)) throw new ThreadError('not_main_thread', 'Only the main thread can forward messages');
    refuseClosedThread(state, turn);
    const message = quotedMessage(state, forwardRef(turn, action.messageRef));
    const target = openThreadOf(state, action.threadId, turn.botId);
    if (target.id === turn.threadId) throw new ThreadError('thread_open', 'A forward goes to another thread');
    const id = forwardTurnId(message.ref, target.id);
    if (Object.hasOwn(state.turns, id)) return;
    spendThreadBudget(state, turn.root);
    addTurn(state, { id, root: turn.root, source: 'forward', request: forwardRequest(message, action.note, 'bot'), botId: turn.botId,
      threadId: target.id, hop: turn.hop, authority: lowerAuthority(turn.authority ?? 'bot', message.author), forwardedFrom: message.ref });
  }));
}
/**
 * #2751 (ADR-057 §7): the `react` items of one outcome, applied at Turn end together with the other outcome actions.
 * Each item idempotently adds one RGI emoji grapheme from this Bot to a live human (owner `user`) input message of
 * `turn`'s own thread, subject to the per-Turn cap (`BOT_TURN_OUTCOME_LIMITS.reactMaxItems`) and the per-message cap
 * (`REACTION_MAX_PER_MESSAGE`).
 */
export function applyBotReact(state: Pick<ThreadActionState, 'threads' | 'reactions' | 'turns'>, turn: Turn, outcome: BotTurnOutcome, accept: ThreadAccept): void {
  outcome.react?.forEach((action, index) => accept('react', () => {
    refuseClosedThread(state, turn);
    if (index >= BOT_TURN_OUTCOME_LIMITS.reactMaxItems) {
      throw new ThreadError('reaction_limit', `At most ${BOT_TURN_OUTCOME_LIMITS.reactMaxItems} reactions per Turn`);
    }
    const emoji = reactionEmoji(action.emoji);
    const ref = reactRef(state, turn, action.messageRef);
    const key = reactionMessageKey(ref);
    const current = Object.hasOwn(state.reactions, key) ? state.reactions[key] : undefined;
    if (current?.includes(emoji)) return;
    if ((current?.length ?? 0) >= REACTION_MAX_PER_MESSAGE) {
      throw new ThreadError('reaction_limit', `At most ${REACTION_MAX_PER_MESSAGE} reactions per message`);
    }
    if (current) current.push(emoji);
    else state.reactions[key] = [emoji];
  }));
}
/**
 * D4b owner forward: the message goes to `threadId` of any Bot as a new root `user` Turn. Its authority is the lower of the
 * owner and the message's author, and the note has that authority too. Returns the forward Turn id; a repeat returns the
 * same id and writes nothing.
 */
export function ownerForward(state: ThreadActionState, ref: MessageRef, target: { botId: string; threadId: string; note?: string; body?: QuotedBody }): string {
  const thread = openThreadOf(state, target.threadId, target.botId);
  if (target.note !== undefined && (typeof target.note !== 'string' || !target.note.trim())) throw new ThreadError('invalid_title', 'A forward note is not blank');
  const message = quotedMessage(state, ref, target.body);
  const id = forwardTurnId(message.ref, thread.id);
  if (Object.hasOwn(state.turns, id)) return id;
  const authority = lowerAuthority('owner', message.author);
  addTurn(state, { id, root: id, source: 'user', request: forwardRequest(message, target.note, authority), botId: thread.botId, threadId: thread.id,
    hop: 0, authority, forwardedFrom: message.ref });
  return id;
}
/**
 * D7: the owner opens an `owner` thread. It starts no Turn: its first message goes through `input(..., { threadId })` like
 * every later one, so a thread can exist, close and reopen before any message runs. `requestId` makes it idempotent.
 */
export function openOwnerThread(state: Pick<ThreadsState, 'threads'>, botId: string, input: { requestId: string; title: string }, now: number): string {
  return addThread(state, { id: ownerThreadId(botId, input.requestId), botId, title: threadTitle(input.title), origin: 'owner', createdAt: now }).id;
}
/** D8: the thread of one Bot routine, opened when the routine is created. A sealed routine shows no prompt, so its title is fixed. */
export function addRoutineThread(state: Pick<ThreadsState, 'threads'>, botId: string, routineId: string, prompt: string | undefined, now: number): Thread {
  return addThread(state, { id: routineThreadId(botId, routineId), botId, title: prompt === undefined ? 'Routine' : cutTitle(prompt), origin: 'routine', createdAt: now });
}
/** The K4 facts that `closeThread` reads. */
export interface CloseFacts {
  intent(turnId: string): IntentFact | undefined;
  /** The Turn's K4 intent was submitted or has attempt evidence: it runs to its end (D4a). */
  submitted(turnId: string): boolean;
}
/**
 * D4a: closes a thread and disposes of what is open in it. Queued Turns go through the cancel arbitration: one with no K4
 * intent ends `cancelled` here, and one whose intent was not submitted is in `cancel` for the Host's K4 cancel. A Turn
 * already running finishes. Pending cards expire, the external action of a confirmed card ends as cancelled (ADR-058 D4),
 * open questions close, the thread's open batch is discarded, and the open delegations that this thread started are
 * cancelled; `deliver` asks the Host to deliver those cancels. `main` refuses, and so does a routine thread whose routine
 * is open (`routineOpen`) and a watch thread whose watch is not removed (ADR-059 D1: removing the watch closes it). A closed
 * thread is a no-op.
 */
export function closeThread(state: ThreadActionState, threadId: string, now: number, facts: CloseFacts, publish: Publish, routineOpen: boolean,
  excludeTurnId?: string): { cancel: string[]; deliver: boolean } {
  const thread = threadOf(state, threadId);
  if (thread.origin === 'main') throw new ThreadError('main_thread', 'The main thread never closes');
  if (thread.state === 'closed') return { cancel: [], deliver: false };
  if (thread.origin === 'routine' && routineOpen) throw new ThreadError('routine_open', 'End the routine before its thread closes');
  if (thread.origin === 'watch' && Object.values(state.watches?.rows ?? {}).some(row => row.threadId === threadId && row.state !== 'removed')) {
    throw new ThreadError('watch_open', 'Remove the watch before its thread closes');
  }
  thread.state = 'closed'; thread.closedAt = now;
  discardThreadBatch(state, threadId);
  const inThread = (turnId: string) => Object.hasOwn(state.turns, turnId) && state.turns[turnId]!.threadId === threadId;
  const cancel: string[] = [];
  let deliver = false;
  for (const turn of Object.values(state.turns)) {
    if (turn.threadId !== threadId || turn.conclusion || turn.id === excludeTurnId) continue;
    const intent = facts.intent(turn.id);
    if (intent?.conclusion || intent && facts.submitted(turn.id)) continue;
    const d = turn.delegationId ? state.delegations[turn.delegationId] : undefined;
    if (d && !d.verdict) {
      if (!d.cancel && cancellable(d.status) && d.chainTurnIds.at(-1) === turn.id) deliver = arbitrateCancel(state, facts, d, now, publish) || deliver;
      continue;
    }
    if (intent) { cancel.push(turn.id); continue; }
    turn.status = 'failed'; turn.conclusion = 'cancelled'; delete turn.blockedReason;
    publish(`bot-turn:${turn.id}`, json({ owner: turn.botId, ...turn }));
    turn.reported = true;
  }
  for (const card of Object.values(state.cards)) {
    if (!inThread(card.turnId)) continue;
    if (card.state === 'pending') card.state = 'expired';
    else if (cardCallDue(card) || cardRunning(card)) cancelCardRun(card, now);
  }
  for (const question of Object.values(state.questions)) if (question.answer === undefined && inThread(question.turnId)) question.closed = true;
  for (const d of Object.values(state.delegations)) {
    if (!d.verdict && !d.cancel && cancellable(d.status) && inThread(d.fromTurnId)) deliver = arbitrateCancel(state, facts, d, now, publish) || deliver;
  }
  return { cancel, deliver };
}
/** D4a / D4: `reopenThread` restores only the thread and clears any prior session so its next Turn starts fresh. */
export function reopenThread(state: Pick<ThreadsState, 'threads'>, threadId: string): Thread {
  const thread = threadOf(state, threadId);
  if (thread.state === 'closed') { thread.state = 'open'; delete thread.closedAt; delete thread.session; }
  return thread;
}
/** D6: records the owner's last viewed position of a thread as the current `sequence` value. */
export function markThreadViewed(state: Pick<ThreadActionState, 'threads' | 'threadViews' | 'sequence'>, threadId: string, viewer: string): number {
  threadOf(state, threadId);
  (state.threadViews[threadId] ??= {})[viewer] = state.sequence;
  return state.sequence;
}
