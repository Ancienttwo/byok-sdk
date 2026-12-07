import { BOT_TURN_OUTCOME_CONTRACT, validateResultOutcome, type AskUserAction, type BotTurnOutcome, type ResultSchema } from '@byok-sdk/protocol';
import { hash } from '@byok-sdk/server/execution-core/canonical';
import { json, type Card, type Json, type PermissionRefusal, type Question, type Turn } from './turn.js';
import { applyDelegate, arbitrateCancel, endChain, observeStart, type DelegationBot, type DelegationState, type IntentFacts, type Publish, type RootBudgetPolicy } from './delegation.js';
import { applySpeech, memberPresent, roomMessageProjection, type RoomsState } from './rooms.js';
import { inactive, requireMain } from './team.js';
import { autonomyGate, observes, type Autonomy, type AutonomyState } from './autonomy.js';
import { isMainThread, ThreadError, type ThreadRuntimeFacts, type ThreadsState } from './threads.js';
import { addRoutineThread, applyBotForward, applyBotReact, applyMessageThread, applyOpenThread, applyResolveThread, applyRetargetThread,
  applyRetitleThread, refuseClosedThread, type ProviderAvailable } from './thread-actions.js';
import { isWatchAction, proposeWatch, WatchError, type WatchContext, type WatchesState } from './watches.js';

/**
 * The outcome of one Bot Turn as pure rules (#739 D1): the frozen-schema check, the audit-only cases,
 * the management gate and the order of the actions. The Host gives the ports for its own stores:
 * team management, K4 routines and the channel outbox. Each port throws to refuse its action.
 */
export type Accept = (action: string, work: () => void) => void;
type Action<K extends 'create_routine' | 'update_routine' | 'cancel_routine'> = NonNullable<BotTurnOutcome[K]>[number];
export interface OutcomeState extends DelegationState, AutonomyState, ThreadsState {
  team: { bots: Readonly<Record<string, DelegationBot & { readonly mainBot: boolean; readonly autonomy?: Autonomy }>> } & RoomsState;
  schemas: Record<string, ResultSchema>; cards: Record<string, Card>; questions: Record<string, Question>; sequence: number;
  watches?: WatchesState;
}
export interface OutcomePorts {
  /** The Host clock. Each action reads it when it runs. */
  now(): number;
  publish: Publish;
  /** The committed K4 intents, for a Main Bot cancel. */
  committed: Pick<IntentFacts, 'intent'>;
  /** Team management actions. Run each one through `managed`. */
  manage(turn: Turn, outcome: BotTurnOutcome, managed: Accept): void;
  /** Returns the new routine's id: the rules open its `routine` thread (ADR-057 D8). */
  createRoutine(turn: Turn, action: Action<'create_routine'>, index: number): string;
  updateRoutine(turn: Turn, action: Action<'update_routine'>): void;
  cancelRoutine(turn: Turn, action: Action<'cancel_routine'>): void;
  /** Capability: queue one channel message. Absent: skipped, the Host has no channel. */
  deliver?(turn: Turn, key: string, text: string): void;
  /** Return a Bot-facing refusal for a schema-checked Host card draft before it is staged. No I/O. */
  validateDraft?(action: string, draft: Json): string | undefined;
  /**
   * Capability: the Host's watch context (ADR-059 D9). A `watch_*` item passes its checks here and waits for its dry run, or
   * becomes a card. Absent: refused, the Host has no watches.
   */
  watch?: WatchContext;
  /**
   * Mode: room history mode (#883). An accepted seat post also publishes `room-message:<roomId>:<messageId>` with the stored
   * message, so the Host can write it to its room authority. Absent: off, no such projection.
   */
  roomPosts?: boolean;
  /**
   * ADR-057 D5 / ADR-064 D4: rechecks whether `providerKey` is currently available for `botId`. Absent or false refuses
   * `open_thread` and `retarget_thread` with `provider_unavailable` (never substitutes another provider).
   */
  providerAvailable?: ProviderAvailable;
  threadRuntime?(threadId: string): ThreadRuntimeFacts | undefined;
  /** Whether a Turn's K4 intent was submitted or has attempt evidence, used by `resolve_thread` close disposal. */
  submitted?(turnId: string): boolean;
  /** Queued unsubmitted Turn intents that `resolve_thread` asks the Host to cancel in K4. */
  onCloseCancel?(turnIds: readonly string[]): void;
  /** User-adjustable per-root duration/cost budget policy (ADR-041 §6.2). Absent uses `DEFAULT_ROOT_BUDGET`. */
  rootBudget?: RootBudgetPolicy;
}
/** Formats an `ask_user` prompt for delivery, preserving `recommended` and per-option `consequence` on `single_choice` (ADR-057 D5, D10). */
function formatAskUser(question: AskUserAction): string {
  if (question.answerKind !== 'single_choice') return question.question;
  const lines = question.options.map(option => {
    const rec = option.id === question.recommended ? ' (recommended)' : '';
    const consequence = option.consequence ? ` — ${option.consequence}` : '';
    return `- ${option.label}${rec}${consequence}`;
  });
  return [question.question, ...lines].join('\n');
}
/** `turnId` is the Turn of the K4 intent key; `taskId` is the task of the terminal. A refused action goes to `rejected`. */
export function applyTurnOutcome(state: OutcomeState, turnId: string, taskId: string, document: unknown, ports: OutcomePorts): PermissionRefusal | undefined {
  const turn = state.turns[turnId];
  if (!turn) throw new Error('Missing Bot turn');
  const schema = state.schemas[turn.id];
  if (!schema || !validateResultOutcome({ contract: BOT_TURN_OUTCOME_CONTRACT, schema }, document).ok) throw new Error('Outcome differs from the frozen schema');
  const delegation = turn.delegationId ? state.delegations[turn.delegationId] : undefined;
  // A cancelled or resolved chain never applies B's staged outcome (§8.3, §8.8).
  if (delegation && (delegation.verdict || delegation.cancel)) { state.audit.push(`Outcome audit only: ${taskId}`); return; }
  const outcome = document as BotTurnOutcome;
  const cloud = turn.origin === 'cloud';
  turn.outcome = json(document);
  // A refused action is visible to the next Turn of the same thread only (ADR-057 D4). A thread refusal records its code.
  const reject = (action: string, reason: string) => {
    state.rejected.push({ botId: turn.botId, ...(turn.threadId === undefined ? {} : { threadId: turn.threadId }), taskId, action, reason });
  };
  const accept: Accept = (action, work) => {
    try { work(); } catch (error) {
      reject(action, error instanceof ThreadError ? error.code : error instanceof WatchError ? error.reason : String(error instanceof Error ? error.message : error));
    }
  };
  const bot = state.team.bots[turn.botId];
  const seat = state.team.seats[turn.id];
  if (inactive(bot) || seat && (!memberPresent(state.team, seat) || ['removed', 'busy', 'blocked'].includes(seat.status))) {
    state.audit.push(`Outcome audit only: ${taskId}`); return;
  }
  // #1229: the rules build the gate from the state, so no Host adapter can leave it out. `ports.publish` is the
  // command layer's publish, so each would-do projection is also an outbox intent.
  const gate = autonomyGate(state, turn.id, taskId, ports.now, ports.publish);
  if (seat) {
    applySpeech(state.team, turn.id, outcome, taskId, ports.now(), ports.publish, accept, gate);
    if (state.team.seats[turn.id]?.status === 'post' && outcome.speech?.kind === 'post') {
      ports.deliver?.(turn, `speech:${turn.id}`, outcome.speech.text);
      if (ports.roomPosts) {
        const roomId = state.team.rounds[seat.roundId]!.roomId, message = state.team.rooms[roomId]!.messages.find(row => row.id === turn.id)!;
        ports.publish(roomMessageProjection(roomId, message.id), { roomId, ...message });
      }
    }
  }
  const main = isMainThread(state, turn.botId, turn.threadId);
  const managed: Accept = (kind, work) => accept(kind, () => {
    // Also deny management from room offers or executor thread offers frozen before this policy change.
    if (seat) throw new Error('Room seats cannot manage the team');
    // Another Bot's request never drives management, at any depth (§6.1).
    if (turn.authority !== 'owner') throw new Error('Management needs owner authority');
    if (!main) throw new Error('Management requires the main thread');
    work();
  });
  ports.manage(turn, outcome, managed);
  // Delegator or Main Bot cancel (ADR-041 §8.8, ADR-057 D10): after management, before routines, in the same arbitration as cancelDelegation.
  outcome.cancel_delegation?.forEach(action => accept('cancel_delegation', () => {
    if (seat) throw new Error('Room seats cannot cancel delegations');
    if (turn.source === 'watch') throw new Error('Watch hit Turns cannot cancel delegations');
    const d = state.delegations[action.delegationId];
    if (!d) throw new Error('Delegation not found');
    if (d.fromBotId === turn.botId) {
      if (!Object.hasOwn(state.turns, d.fromTurnId) || state.turns[d.fromTurnId]!.threadId !== turn.threadId) {
        throw new Error('Delegation belongs to another thread');
      }
      if (d.verdict) throw new Error('already_resolved');
      arbitrateCancel(state, ports.committed, d, ports.now(), ports.publish, 'initiator_cancelled', ports.rootBudget);
    } else {
      if (turn.authority !== 'owner') throw new Error('Management needs owner authority');
      if (!main) throw new Error('Main Bot team cancel requires the main thread');
      requireMain(state.team, turn.botId);
      if (d.verdict) throw new Error('already_resolved');
      arbitrateCancel(state, ports.committed, d, ports.now(), ports.publish, 'main_bot_cancelled', ports.rootBudget);
    }
  }));
  // K4 routine commands refuse before any write, so a rejected action changes no routine. Coordinator (`main`) only (ADR-057 D2).
  // #1229: an observing Bot records the routine it would have created. No routine row, wake or occurrence is written.
  outcome.create_routine?.forEach((action, index) => {
    if (cloud) { reject('create_routine', 'cloud_write_denied'); return; }
    if (seat || !main || turn.source === 'watch') {
      accept('create_routine', () => { throw new ThreadError('not_main_thread', 'Only the main thread can manage routines'); });
      return;
    }
    if (observes(gate)) { gate.record('create_routine', index, json(action)); return; }
    accept('create_routine', () => addRoutineThread(state, turn.botId, ports.createRoutine(turn, action, index), action.prompt, ports.now()));
  });
  outcome.update_routine?.forEach(action => accept('update_routine', () => {
    if (cloud) { reject('update_routine', 'cloud_write_denied'); return; }
    if (seat || !main || turn.source === 'watch') throw new ThreadError('not_main_thread', 'Only the main thread can manage routines');
    ports.updateRoutine(turn, action);
  }));
  outcome.cancel_routine?.forEach(action => accept('cancel_routine', () => {
    if (cloud) { reject('cancel_routine', 'cloud_write_denied'); return; }
    if (seat || !main || turn.source === 'watch') throw new ThreadError('not_main_thread', 'Only the main thread can manage routines');
    ports.cancelRoutine(turn, action);
  }));
  // ADR-057 D4a: a Turn of a closed thread still finishes, but it opens no card, question, thread or forward there.
  // Only the thread refusal is a rejected action; a projection conflict still aborts the whole commit.
  const closed = (action: string) => {
    if (turn.threadId === undefined || state.threads[turn.threadId]?.state !== 'closed') return false;
    accept(action, () => refuseClosedThread(state, turn));
    return true;
  };
  const confirmable = outcome.confirmable_action;
  if (cloud && confirmable?.length) {
    // ADR-065: even a frozen schema that admits this branch cannot stage a cloud confirmation.
    const { action } = confirmable[0]!;
    turn.refusal = { code: 'cloud_confirmation_unavailable', origin: 'cloud', action,
      ...(isWatchAction(action) ? { capability: 'watch' } : {}),
      message: 'This action requires local confirmation, which is unavailable for cloud requests.' };
  }
  if (!cloud) confirmable?.forEach((action, index) => {
    if (seat || main || turn.source === 'watch') {
      accept('confirmable_action', () => {
        throw new Error(main ? 'Coordinator main Turn cannot propose confirmable_action' : 'This Turn cannot propose confirmable_action');
      });
      return;
    }
    if (closed('confirmable_action')) return;
    const draft = json(action.draft);
    // ADR-059 D9: a watch item passes the config, limit and secret checks first; a create or update then waits for its dry run.
    if (isWatchAction(action.action)) {
      accept('confirmable_action', () => {
        const card = proposeWatch(state, turn, taskId, index, { action: action.action, summary: action.summary, draft }, ports.watch,
          ports.now(), ports.publish);
        if (card) ports.deliver?.(turn, `card:${card.id}`, action.summary);
      });
      return;
    }
    const refusal = ports.validateDraft?.(action.action, draft);
    if (refusal !== undefined) {
      reject('confirmable_action', refusal);
      return;
    }
    const id = hash([taskId, 'confirmable_action', index]);
    state.cards[id] = { id, turnId: turn.id, action: { action: action.action, summary: action.summary, draft },
      state: 'pending', expiresAt: ports.now() + 86_400_000 };
    ports.publish(`card:${id}`, json(state.cards[id]));
    ports.deliver?.(turn, `card:${id}`, action.summary);
  });
  if (outcome.ask_user && !closed('ask_user')) {
    const question = outcome.ask_user;
    const id = hash([taskId, 'ask_user']);
    state.questions[id] = { id, turnId: turn.id, value: question };
    ports.publish(`question:${id}`, json(state.questions[id]));
    ports.deliver?.(turn, `question:${id}`, formatAskUser(question));
  }
  // D5 / D7 / #2751: thread actions, reactions, resolve_thread, then delegation.
  applyOpenThread(state, turn, taskId, outcome, ports.now(), accept, gate, ports.providerAvailable, ports.threadRuntime);
  applyMessageThread(state, turn, taskId, outcome, accept);
  applyBotForward(state, turn, outcome, accept);
  applyRetitleThread(state, turn, outcome, accept);
  applyRetargetThread(state, turn, outcome, accept, ports.providerAvailable);
  applyBotReact(state, turn, outcome, accept);
  const resolved = applyResolveThread(state, turn, outcome, ports.now(),
    { intent: id => ports.committed.intent(id), submitted: id => ports.submitted?.(id) ?? false }, ports.publish, accept);
  if (resolved.cancel.length) ports.onCloseCancel?.(resolved.cancel);
  const { successor } = applyDelegate(state, turn, taskId, outcome, !!seat, ports.now(), ports.publish, accept, gate, ports.rootBudget);
  if (turn.delegationId) {
    // A device terminal proves that this chain Turn ran.
    observeStart(state, turn, ports.now(), ports.publish, taskId);
    if (!successor) endChain(state, turn, taskId, !!outcome.delegate?.some(action => action.to === turn.botId), ports.now(), ports.publish, ports.rootBudget);
  }
  return turn.refusal;
}
