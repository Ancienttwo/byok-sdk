import { expect, it } from 'vitest';
import { botTurnOutcomeFragments as f, composeBotTurnOutcomeSchema } from '@byok-sdk/protocol';
import { hash } from '@byok-sdk/server/execution-core/canonical';
import { addTurn, type Turn } from './turn';
import { applyTurnOutcome, type OutcomePorts, type OutcomeState } from './outcome';
import { outcomeSchema, type ContextState } from './schema';
import { addMainThread, addThread, mainThreadId, ownerThreadId, reactionMessageKey } from './threads';
import { decideCommand } from './commands';
import { botTurnInstruction } from './context';
import { PROPOSE_RULE_ACTION } from './standing-rules';

/** A plain slice with a Main Bot (plus optional peer) and one Turn (on `main` or an executor `owner` thread). */
function setup(authority: 'owner' | 'bot', channel = true, thread: 'main' | 'owner' = 'main', botId = 'main') {
  const makeBot = (id: string, mainBot: boolean) => ({ id, name: id, role: mainBot ? 'Coordinator' : 'Member', mainBot, archived: false, readyRevision: '1',
    execution: { deviceId: 'device', payload: { agentRef: { agentId: id, profileRevision: '1' } } } });
  const state: OutcomeState & ContextState = {
    team: { bots: { main: makeBot('main', true), peer: makeBot('peer', false), third: makeBot('third', false) },
      notes: [], homeOperations: [] },
    turns: {}, budgets: {}, delegations: {}, batches: {}, replies: {}, rejected: [], audit: [], schemas: {}, cards: {}, questions: {}, threads: {}, threadViews: {}, reactions: {}, sequence: 0,
  };
  for (const id of ['main', 'peer', 'third']) addMainThread(state, id, 0);
  const threadId = thread === 'owner'
    ? addThread(state, { id: ownerThreadId(botId, 'work'), botId, title: 'Work', origin: 'owner', createdAt: 0 }).id
    : mainThreadId(botId);
  const turn = addTurn(state, { id: 't1', root: 't1', source: 'user', request: 'Work', botId, threadId, hop: 0, authority });
  // Freeze a schema for owner authority on `main` (or normal executor role on `owner`), so authority checks are exercised at apply time.
  state.schemas.t1 = outcomeSchema(botId, state, thread === 'main' ? { ...turn, authority: 'owner' } : turn, ['default'], [], undefined, undefined, undefined, undefined, ['default']);
  const log: string[] = [];
  const delivered: Array<{ key: string; text: string }> = [];
  const ports: OutcomePorts = {
    now: () => 1000, publish: key => { log.push(`publish ${key}`); }, committed: { intent: () => undefined },
    manage: (_turn, outcome, managed) => {
      if (outcome.team_note) managed('team_note', () => { log.push('manage team_note'); });
    },
    createRoutine: () => { throw new Error('No routines'); }, updateRoutine: () => {}, cancelRoutine: () => {},
    providerAvailable: (_bot, key) => key === 'default',
    ...(channel ? { deliver: (_turn: Turn, key: string, text: string) => { log.push(`deliver ${key}`); delivered.push({ key, text }); } } : {}),
  };
  return { state, ports, log, delivered, threadId };
}
const action = { action: 'send_message', summary: 'Send', draft: { text: 'hello' } };

it('applies coordinator and executor actions in order, through the ports, and keeps a refused action in rejected', () => {
  const coord = setup('owner', true, 'main');
  applyTurnOutcome(coord.state, 't1', 'task', { team_note: { text: 'Note' }, ask_user: { question: 'Go?', answerKind: 'text' } }, coord.ports);
  const question = hash(['task', 'ask_user']);
  expect(coord.log).toEqual(['manage team_note', `publish question:${question}`, `deliver question:${question}`]);
  expect(coord.state.turns.t1!.outcome).toEqual({ team_note: { text: 'Note' }, ask_user: { question: 'Go?', answerKind: 'text' } });
  expect(coord.state.rejected).toEqual([]);

  const exec = setup('owner', true, 'owner');
  applyTurnOutcome(exec.state, 't1', 'task-exec', { confirmable_action: [action], ask_user: { question: 'Go?', answerKind: 'text' } }, exec.ports);
  const card = hash(['task-exec', 'confirmable_action', 0]), execQ = hash(['task-exec', 'ask_user']);
  expect(exec.log).toEqual([`publish card:${card}`, `deliver card:${card}`, `publish question:${execQ}`, `deliver question:${execQ}`]);
  expect(exec.state.cards[card]).toMatchObject({ turnId: 't1', state: 'pending', expiresAt: 1000 + 86_400_000, action });
  expect(exec.state.rejected).toEqual([]);
});

it('refuses management without owner authority, and queues no delivery without a channel', () => {
  const { state, ports, log } = setup('bot', false, 'main');
  applyTurnOutcome(state, 't1', 'task', { team_note: { text: 'Note' }, ask_user: { question: 'Go?', answerKind: 'text' } }, ports);
  expect(log).toEqual([`publish question:${hash(['task', 'ask_user'])}`]);
  expect(state.rejected).toEqual([{ botId: 'main', threadId: mainThreadId('main'), taskId: 'task', action: 'team_note', reason: 'Management needs owner authority' }]);
});

it('records an archived Bot outcome as audit only, and refuses a document outside the frozen schema', () => {
  const archived = setup('owner', true, 'owner');
  archived.state.team.bots = { ...archived.state.team.bots, main: { ...archived.state.team.bots.main!, archived: true } };
  applyTurnOutcome(archived.state, 't1', 'task', { confirmable_action: [action] }, archived.ports);
  expect(archived.state.audit).toEqual(['Outcome audit only: task']);
  expect(archived.log).toEqual([]);
  const invalid = setup('owner');
  expect(() => applyTurnOutcome(invalid.state, 't1', 'task', { unknown_action: true }, invalid.ports)).toThrow('Outcome differs from the frozen schema');
  const duplicate = { ask_user: { question: 'Choose', answerKind: 'single_choice', recommended: 'same', undoable: true, options: [{ id: 'same', label: 'A' }, { id: 'same', label: 'B' }] } };
  expect(() => applyTurnOutcome(invalid.state, 't1', 'task', duplicate, invalid.ports)).toThrow('Outcome differs from the frozen schema');
  expect(() => applyTurnOutcome(invalid.state, 'missing', 'task', {}, invalid.ports)).toThrow('Missing Bot turn');
});

it('ADR-057 D2 / D5: main Turn refuses confirmable_action and self-continuation at apply time even on a crafted schema', () => {
  const { state, ports } = setup('owner', true, 'main');
  state.schemas.t1 = composeBotTurnOutcomeSchema({
    confirmable_action: f.confirmableAction({ actions: [{ action: 'send_message', draft: { type: 'object', additionalProperties: false, required: ['text'], properties: { text: { type: 'string', minLength: 1, maxLength: 100 } } } }] }),
    delegate: f.delegate({ to: ['main'] }),
  });
  applyTurnOutcome(state, 't1', 'task', {
    confirmable_action: [action],
    delegate: [{ to: 'main', title: 'Continue', request: 'Keep going' }],
  }, ports);
  expect(Object.keys(state.cards)).toEqual([]);
  expect(Object.values(state.turns).filter(t => t.source === 'continuation')).toEqual([]);
  expect(state.rejected).toEqual([
    { botId: 'main', threadId: mainThreadId('main'), taskId: 'task', action: 'confirmable_action', reason: 'Coordinator main Turn cannot propose confirmable_action' },
    { botId: 'main', threadId: mainThreadId('main'), taskId: 'task', action: 'delegate', reason: 'Coordinator main Turn cannot self-continue' },
  ]);
});

it('ADR-041 §5 / ADR-057 D2: executor Turn refuses cross-Bot delegate with not_main_thread even on a crafted schema', () => {
  const { state, ports } = setup('owner', true, 'owner');
  state.schemas.t1 = composeBotTurnOutcomeSchema({ delegate: f.delegate({ to: ['peer'] }) });
  applyTurnOutcome(state, 't1', 'task', { delegate: [{ to: 'peer', title: 'Ask', request: 'Do this' }] }, ports);
  const d = state.delegations[hash(['task', 'delegate', 0])]!;
  expect(d).toMatchObject({ verdict: 'refused', reason: 'not_main_thread' });
  expect(state.rejected).toContainEqual(expect.objectContaining({ action: 'delegate', reason: 'not_main_thread' }));
});

it('ADR-057 D5 / D10 / ADR-0082: ask_user single_choice requires valid recommended + undoable, supports expires, and plumbs through record, delivery, answer and ContextPack', () => {
  const bad = setup('owner');
  expect(() => applyTurnOutcome(bad.state, 't1', 'task', {
    ask_user: { question: 'Route where?', answerKind: 'single_choice', undoable: true, options: [{ id: 'a', label: 'Thread A' }, { id: 'b', label: 'New thread' }] },
  }, bad.ports)).toThrow('Outcome differs from the frozen schema');
  expect(() => applyTurnOutcome(bad.state, 't1', 'task', {
    ask_user: { question: 'Route where?', answerKind: 'single_choice', recommended: 'missing', undoable: true, options: [{ id: 'a', label: 'Thread A' }, { id: 'b', label: 'New thread' }] },
  }, bad.ports)).toThrow('Outcome differs from the frozen schema');
  expect(() => applyTurnOutcome(bad.state, 't1', 'task', {
    ask_user: { question: 'Route where?', answerKind: 'single_choice', recommended: 'a', options: [{ id: 'a', label: 'Thread A' }, { id: 'b', label: 'New thread' }] },
  }, bad.ports)).toThrow('Outcome differs from the frozen schema');
  expect(() => applyTurnOutcome(bad.state, 't1', 'task', {
    ask_user: { question: 'Route where?', answerKind: 'single_choice', recommended: 'a', undoable: false, expires: { minutes: 10, default: 'missing' }, options: [{ id: 'a', label: 'Thread A' }, { id: 'b', label: 'New thread' }] },
  }, bad.ports)).toThrow('Outcome differs from the frozen schema');

  const { state, ports, delivered } = setup('owner');
  const ask = {
    question: 'Which thread should handle this?',
    answerKind: 'single_choice' as const,
    recommended: 'a',
    undoable: true,
    options: [
      { id: 'a', label: 'Existing thread A', consequence: 'Continues in the active workspace' },
      { id: 'new', label: 'Open a new thread', consequence: 'Starts an isolated workspace' },
    ],
  };
  applyTurnOutcome(state, 't1', 'task', { ask_user: ask }, ports);
  const qid = hash(['task', 'ask_user']);
  expect(state.questions[qid]).toEqual({ id: qid, turnId: 't1', value: ask });
  expect(delivered).toEqual([{
    key: `question:${qid}`,
    text: 'Which thread should handle this?\n- Existing thread A (recommended) — Continues in the active workspace\n- Open a new thread — Starts an isolated workspace',
  }]);

  // Answering plumbs full question (recommended + consequence + undoable) and answeredBy into answer Turn request and next ContextPack.
  decideCommand(state as never, { kind: 'answer', questionId: qid, answer: 'a' }, { now: () => 2000, publish: () => {} }, () => {});
  const answerTurn = state.turns[hash(['answer', qid])]!;
  expect(JSON.parse(answerTurn.request)).toEqual({ question: ask, answer: 'a', answeredBy: 'owner' });
  const { context } = botTurnInstruction(state, answerTurn, { turnLimit: 12, contextMaxBytes: 32_768, instructionMaxBytes: 65_536 });
  expect((context as { questions: unknown[] }).questions).toEqual([{ id: qid, turnId: 't1', value: ask, answer: 'a', answeredBy: 'owner', answeredAt: 2000 }]);

  // Non-undoable expiring single_choice computes expiresAt from now + minutes and notes both in delivery text.
  const expiring = setup('owner');
  const askExpiring = { ...ask, undoable: false, expires: { minutes: 15, default: 'new' } };
  applyTurnOutcome(expiring.state, 't1', 'task-exp', { ask_user: askExpiring }, expiring.ports);
  const qidExp = hash(['task-exp', 'ask_user']);
  expect(expiring.state.questions[qidExp]).toEqual({ id: qidExp, turnId: 't1', value: askExpiring, expiresAt: 1000 + 15 * 60_000 });
  expect(expiring.delivered).toEqual([{
    key: `question:${qidExp}`,
    text: 'Which thread should handle this?\n- Existing thread A (recommended) — Continues in the active workspace\n- Open a new thread — Starts an isolated workspace\nNote: this choice cannot be undone.\nDefaults to "Open a new thread" after 15 min if unanswered.',
  }]);
});

it('ADR-041 §8.8 / ADR-057 D10: originator cancels own thread delegation (initiator_cancelled), non-Main cannot cancel others, Main Bot owner main cancels others (main_bot_cancelled)', () => {
  const { state, ports } = setup('owner', false, 'main', 'peer');
  // Seed peer's own delegation from peer's main thread, and main's delegation from main's main thread.
  const peerOrigin = state.turns.t1!;
  const mainOrigin = addTurn(state, { id: 'm-origin', root: 'm-origin', source: 'user', request: 'Ask third', botId: 'main', threadId: mainThreadId('main'), hop: 0, authority: 'owner' });
  const seedDelegation = (id: string, fromTurn: Turn, toBotId: string) => {
    const targetThread = addThread(state, { id: `del-${id}`, botId: toBotId, title: 'Task', origin: 'delegation', createdAt: 0 }).id;
    addTurn(state, { id, root: fromTurn.root, source: 'bot_request', request: 'Work', botId: toBotId, threadId: targetThread, hop: 1, authority: 'bot', delegationId: id });
    state.delegations[id] = { id, root: fromTurn.root, fromBotId: fromTurn.botId, fromTurnId: fromTurn.id, fromTaskId: `task-${id}`, index: 0,
      toBotId, request: 'Work', hop: 1, requestTurnId: id, chainTurnIds: [id], batch: `task-${id}`, status: 'queued', revision: 1 };
    state.batches[`task-${id}`] = { id: `task-${id}`, delegationIds: [id] };
  };
  seedDelegation('d-peer', peerOrigin, 'third');
  seedDelegation('d-main', mainOrigin, 'third');

  // Non-Main Bot `peer` on a bot-authority Turn in its originating thread cancels its own delegation -> initiator_cancelled.
  const peerFollow = addTurn(state, { id: 'p2', root: 'p2', source: 'bot_reply', request: 'Update', botId: 'peer', threadId: mainThreadId('peer'), hop: 0, authority: 'bot' });
  const peerSchema = outcomeSchema('peer', state, peerFollow);
  expect(peerSchema.properties!.cancel_delegation!.items!.properties!.delegationId!.enum).toEqual(['d-peer']);
  state.schemas.p2 = composeBotTurnOutcomeSchema({ cancel_delegation: f.cancelDelegation({ delegationIds: ['d-peer', 'd-main'] }) });
  applyTurnOutcome(state, 'p2', 'task-p2', { cancel_delegation: [{ delegationId: 'd-peer' }, { delegationId: 'd-main' }] }, ports);
  expect(state.delegations['d-peer']).toMatchObject({ verdict: 'cancelled', reason: 'initiator_cancelled', cancel: { reason: 'initiator_cancelled' } });
  expect(state.delegations['d-main']!.verdict).toBeUndefined();
  expect(state.rejected).toContainEqual(expect.objectContaining({ botId: 'peer', action: 'cancel_delegation', reason: 'Management needs owner authority' }));

  // Non-Main Bot `peer` even with owner authority cannot cancel main's delegation -> Main Bot role required.
  const peerOwner = addTurn(state, { id: 'p3', root: 'p3', source: 'user', request: 'Cancel', botId: 'peer', threadId: mainThreadId('peer'), hop: 0, authority: 'owner' });
  state.schemas.p3 = composeBotTurnOutcomeSchema({ cancel_delegation: f.cancelDelegation({ delegationIds: ['d-main'] }) });
  applyTurnOutcome(state, 'p3', 'task-p3', { cancel_delegation: [{ delegationId: 'd-main' }] }, ports);
  expect(state.delegations['d-main']!.verdict).toBeUndefined();
  expect(state.rejected).toContainEqual(expect.objectContaining({ botId: 'peer', action: 'cancel_delegation', reason: 'Main Bot role required' }));

  // Seed another peer delegation so Main Bot can cancel both its own (initiator_cancelled) and peer's (main_bot_cancelled).
  seedDelegation('d-peer-2', peerOrigin, 'third');
  // Main Bot on an executor thread (even owner authority) cannot cancel other Bots' delegations or its own main-thread delegation.
  const mainExecThread = addThread(state, { id: ownerThreadId('main', 'side'), botId: 'main', title: 'Side', origin: 'owner', createdAt: 0 }).id;
  const mainExec = addTurn(state, { id: 'me1', root: 'me1', source: 'user', request: 'Side', botId: 'main', threadId: mainExecThread, hop: 0, authority: 'owner' });
  expect(outcomeSchema('main', state, mainExec).properties).not.toHaveProperty('cancel_delegation');
  state.schemas.me1 = composeBotTurnOutcomeSchema({ cancel_delegation: f.cancelDelegation({ delegationIds: ['d-main', 'd-peer-2'] }) });
  applyTurnOutcome(state, 'me1', 'task-me1', { cancel_delegation: [{ delegationId: 'd-main' }, { delegationId: 'd-peer-2' }] }, ports);
  expect(state.delegations['d-main']!.verdict).toBeUndefined();
  expect(state.delegations['d-peer-2']!.verdict).toBeUndefined();

  // Main Bot on owner-authority `main` Turn cancels both: own -> initiator_cancelled, peer's -> main_bot_cancelled.
  const mainTurn = addTurn(state, { id: 'm2', root: 'm2', source: 'user', request: 'Stop both', botId: 'main', threadId: mainThreadId('main'), hop: 0, authority: 'owner' });
  const mainSchema = outcomeSchema('main', state, mainTurn);
  expect(mainSchema.properties!.cancel_delegation!.items!.properties!.delegationId!.enum).toEqual(['d-peer-2', 'd-main']);
  state.schemas.m2 = mainSchema;
  applyTurnOutcome(state, 'm2', 'task-m2', { cancel_delegation: [{ delegationId: 'd-main' }, { delegationId: 'd-peer-2' }] }, ports);
  expect(state.delegations['d-main']).toMatchObject({ verdict: 'cancelled', reason: 'initiator_cancelled', cancel: { reason: 'initiator_cancelled' } });
  expect(state.delegations['d-peer-2']).toMatchObject({ verdict: 'cancelled', reason: 'main_bot_cancelled', cancel: { reason: 'main_bot_cancelled' } });
});

it('#2751: applies react at Turn end with the other outcome actions and refuses invalid emoji via the frozen contract', () => {
  const { state, ports } = setup('owner');
  const key = reactionMessageKey({ turnId: 't1', inputId: 't1' });
  applyTurnOutcome(state, 't1', 'task', { react: [{ messageRef: 't1', emoji: '👍' }, { messageRef: 't1', emoji: '🎉' }] }, ports);
  expect(state.reactions[key]).toEqual(['👍', '🎉']);
  expect(state.rejected).toEqual([]);
  const bad = setup('owner');
  expect(() => applyTurnOutcome(bad.state, 't1', 'task', { react: [{ messageRef: 't1', emoji: 'not-emoji' }] }, bad.ports))
    .toThrow('Outcome differs from the frozen schema');
});

it('ADR-0084: auto-confirms matching confirmable_action cards via standing rule, records owner confirm, and keeps propose_rule always pending', () => {
  const auto = setup('owner', true, 'owner');
  applyTurnOutcome(auto.state, 't1', 'task-auto', { confirmable_action: [action] }, {
    ...auto.ports,
    matchStandingRule: (botId, name) => (botId === 'main' && name === 'send_message' ? 'rule-1' : undefined),
  });
  const autoId = hash(['task-auto', 'confirmable_action', 0]);
  expect(auto.state.cards[autoId]).toMatchObject({ state: 'confirmed', confirmedBy: 'rule', confirmedRuleId: 'rule-1' });
  // Auto-confirmed cards publish state without sending an owner confirmation prompt.
  expect(auto.log).toEqual([`publish card:${autoId}`]);

  // A propose_rule outcome always stages a pending owner card even when matchStandingRule matches every action.
  const proposal = setup('owner', true, 'owner');
  applyTurnOutcome(proposal.state, 't1', 'task-prop', {
    propose_rule: { action: 'send_message', reason: 'Confirmed send_message twice' },
  }, {
    ...proposal.ports,
    matchStandingRule: () => 'rule-any',
  });
  const propId = hash(['task-prop', 'propose_rule']);
  expect(proposal.state.cards[propId]).toMatchObject({
    state: 'pending',
    action: {
      action: PROPOSE_RULE_ACTION,
      summary: 'Confirmed send_message twice',
      draft: { botId: 'main', action: 'send_message', reason: 'Confirmed send_message twice' },
    },
  });
  expect(proposal.state.cards[propId]!.confirmedBy).toBeUndefined();
  expect(proposal.log).toEqual([`publish card:${propId}`, `deliver card:${propId}`]);

  // Owner confirmation stamps confirmedBy: 'owner'; replaying confirm on a rule-confirmed card keeps confirmedBy: 'rule'.
  decideCommand(proposal.state as never, { kind: 'decide', cardId: propId, decision: 'confirmed' }, { now: () => 2000, publish: () => {} }, () => {});
  expect(proposal.state.cards[propId]).toMatchObject({ state: 'confirmed', confirmedBy: 'owner' });
  expect(proposal.state.cards[propId]!.confirmedRuleId).toBeUndefined();
  decideCommand(auto.state as never, { kind: 'decide', cardId: autoId, decision: 'confirmed' }, { now: () => 2000, publish: () => {} }, () => {});
  expect(auto.state.cards[autoId]).toMatchObject({ state: 'confirmed', confirmedBy: 'rule', confirmedRuleId: 'rule-1' });

  // Coordinator main Turn refuses propose_rule at apply time even on a crafted schema.
  const mainRefused = setup('owner', true, 'main');
  mainRefused.state.schemas.t1 = composeBotTurnOutcomeSchema({ propose_rule: f.proposeRule({ actions: ['send_message'] }) });
  applyTurnOutcome(mainRefused.state, 't1', 'task-main-prop', {
    propose_rule: { action: 'send_message', reason: 'Should fail on main' },
  }, mainRefused.ports);
  expect(Object.keys(mainRefused.state.cards)).toEqual([]);
  expect(mainRefused.state.rejected).toEqual([
    { botId: 'main', threadId: mainThreadId('main'), taskId: 'task-main-prop', action: 'propose_rule', reason: 'Coordinator main Turn cannot propose a standing rule' },
  ]);
});
