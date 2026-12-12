import { expect, it } from 'vitest';
import { enqueue, hash, type Intent, type Json, type LedgerState } from '@byok-sdk/server/execution-core';
import { template } from './k4-fixtures.test-support';
import { addTurn, stateOf } from './model';
import { abandonDelegation, applyDelegate, arbitrateCancel, DEFAULT_CANCEL_GRACE_MS, DEFAULT_ROOT_BUDGET, delegationDue, releaseRootBudget,
  REPLY_UNCERTAIN_AFTER_MS, reserveRootBudget, resolveDelegation, retryReply, rootBudgetExhausted, rootBudgetSpent, settleDelegations,
  settleRootBudget } from './delegation';
import type { AutonomyGate } from './rules/autonomy';
import { addMainThread } from './rules/threads';
import { mainThreadId } from './rules/threads';
/** These cases apply every autonomous action, as a Bot in `auto` does. */
const auto: AutonomyGate = { autonomy: 'auto', record: () => { throw new Error('auto records nothing'); } };

function setup() {
  const state = stateOf({});
  for (const id of ['a', 'b']) { state.team.bots[id] = { id, name: id, role: 'Member', persona: '', model: 'default',
    mainBot: false, archived: false, revision: '1', readyRevision: '1', execution: template('device', id) }; addMainThread(state, id, 0); }
  const turn = addTurn(state, { id: 'root', root: 'root', source: 'user', request: 'Ask b', botId: 'a', threadId: mainThreadId('a'), hop: 0, authority: 'owner' });
  const events: string[] = [];
  const emit = (id: string, _value: Json) => { events.push(id); };
  const apply = () => applyDelegate(state, turn, 'task', { delegate: [{ to: 'b', title: 'Task', request: 'Check' }] }, 0, emit, (_kind, work) => work(), auto);
  return { state, events, emit, apply };
}

it('keeps replay idempotent and tracks reserve -> settle / release against root duration/cost budget', () => {
  const { state, events, emit, apply } = setup();
  expect(apply()).toEqual({ successor: false });
  const saved = structuredClone(state);
  const published = [...events];
  expect(apply()).toEqual({ successor: false });
  expect(state).toEqual(saved);
  expect(events).toEqual(published);
  const id = hash(['task', 'delegate', 0]);
  expect(state.budgets.root).toEqual({ continuation: 0, thread: 0, threadMessage: 0, spentDurationMs: 0, spentCost: 0, spentTokens: 0 });

  reserveRootBudget(state, 'root', 'b-task', 100);
  reserveRootBudget(state, 'root', 'b-task', 200); // idempotent
  expect(rootBudgetSpent(state, 'root', 600)).toEqual({ durationMs: 500, cost: 0, tokens: 0, settledDurationMs: 0, settledCost: 0, settledTokens: 0 });
  settleRootBudget(state, 'root', 'b-task', { durationMs: 450, cost: 0.25, tokens: 300 });
  settleRootBudget(state, 'root', 'b-task', { durationMs: 999, cost: 9, tokens: 999 }); // idempotent once settled
  releaseRootBudget(state, 'root', 'b-task'); // no-op once settled
  expect(state.budgets.root).toMatchObject({ spentDurationMs: 450, spentCost: 0.25, spentTokens: 300 });
  expect(state.budgets.root!.active).toBeUndefined();
  expect(rootBudgetExhausted(state, 'root', DEFAULT_ROOT_BUDGET, 600)).toBe(false);
  expect(rootBudgetExhausted(state, 'root', { maxDurationMs: 450 }, 600)).toBe(true);
  expect(rootBudgetExhausted(state, 'root', { maxCost: 0.25 }, 600)).toBe(true);
  expect(rootBudgetExhausted(state, 'root', { maxTokens: 300 }, 600)).toBe(true);
  expect(rootBudgetExhausted(state, 'root', { maxTokens: 301 }, 600)).toBe(false);

  const d = state.delegations[id]!;
  expect(resolveDelegation(state, d, 'answered', 1, emit, undefined, 'b-task')).toBe(true);
  const resolved = structuredClone(state);
  expect(resolveDelegation(state, d, 'failed', 2, emit, 'no_reply')).toBe(false);
  expect(state).toEqual(resolved);
  expect(state.turns[hash(['bot_reply', id])]).toMatchObject({ source: 'bot_reply', botId: 'a', status: 'queued' });
});

it('releases an unstarted reservation without spending duration or cost', () => {
  const { state, emit, apply } = setup();
  apply();
  const id = hash(['task', 'delegate', 0]);
  reserveRootBudget(state, 'root', id, 100);
  releaseRootBudget(state, 'root', id);
  resolveDelegation(state, state.delegations[id]!, 'expired', 1, emit);
  expect(state.budgets.root).toMatchObject({ spentDurationMs: 0, spentCost: 0 });
  expect(state.budgets.root!.active).toBeUndefined();
});

it('backs off reply checks from 1 s to 60 s and shows uncertain after 30 minutes without a verdict', () => {
  const { state, emit, apply, events } = setup();
  apply();
  const d = state.delegations[hash(['task', 'delegate', 0])]!;
  Object.assign(d, { status: 'reply_pending', pendingSince: 0, nextCheckAt: 0, checks: 0 });
  const delays = Array.from({ length: 8 }, () => { const at = REPLY_UNCERTAIN_AFTER_MS - 1; retryReply(state, d, at, emit); return d.nextCheckAt! - at; });
  expect(delays).toEqual([1000, 2000, 4000, 8000, 16_000, 32_000, 60_000, 60_000]);
  expect(d.status).toBe('reply_pending');
  retryReply(state, d, REPLY_UNCERTAIN_AFTER_MS, emit);
  expect(d).toMatchObject({ status: 'uncertain', uncertainSince: REPLY_UNCERTAIN_AFTER_MS });
  expect(d.verdict).toBeUndefined();
  expect(events.at(-1)).toBe(`delegation:${d.id}:${d.revision}`);
});

function ledger(): LedgerState {
  return { sequence: 0, scanSequence: 0, intents: {}, executions: {}, routines: {}, occurrences: {}, slots: {}, outbox: {},
    applied: {}, application: {}, scanWake: null };
}
const decline = (code: string) => ({ envelope: { type: 'task.decline', payload: { code } } }) as never;

it.each<[string, (intent: Intent, s: LedgerState) => void, { verdict: string; reason?: string }]>([
  ['cancelled with Host cancel reason expired', intent => { intent.cancelReason = 'expired'; intent.conclusion = 'cancelled'; },
    { verdict: 'expired', reason: 'claim_raced_deadline' }],
  ['cancelled after a user cancel', intent => { intent.cancelReason = 'cancelled'; intent.conclusion = 'cancelled'; },
    { verdict: 'cancelled', reason: 'user_cancelled' }],
  ['expired', intent => { intent.conclusion = 'expired'; }, { verdict: 'expired' }],
  ['declined busy', (intent, s) => { s.executions[intent.taskId]!.terminal = decline('agent_home_writer_busy'); intent.conclusion = 'declined'; },
    { verdict: 'failed', reason: 'busy' }],
  ['declined with another code', (intent, s) => { s.executions[intent.taskId]!.terminal = decline('runtime_unavailable'); intent.conclusion = 'declined'; },
    { verdict: 'failed', reason: 'runtime_unavailable' }],
  ['failed', intent => { intent.conclusion = 'failed'; }, { verdict: 'failed' }],
])('maps the K4 conclusion %s to its verdict (§8.1)', (_name, conclude, expected) => {
  const { state, emit, apply } = setup();
  apply();
  const s = ledger(), d = state.delegations[hash(['task', 'delegate', 0])]!;
  conclude(enqueue(s, 'tenant', { key: d.id, source: 'bot', waitUntil: 1, execution: template('device', 'b') }), s);
  settleDelegations(s, state, 1, emit);
  expect({ verdict: d.verdict, reason: d.reason }).toEqual(expected);
});

it('freezes a cancel without a K4 intent, closes the Turn, and sets the verdict once', () => {
  const { state, emit, apply } = setup();
  apply();
  const s = ledger(), d = state.delegations[hash(['task', 'delegate', 0])]!;
  expect(arbitrateCancel(s, state, d, 5, emit)).toBe(false);
  expect(d).toMatchObject({ verdict: 'cancelled', reason: 'user_cancelled', cancel: { requestedAt: 5, targetTurnId: d.id, delivered: true } });
  expect(state.turns[d.id]).toMatchObject({ status: 'failed', conclusion: 'cancelled' });
  expect(() => arbitrateCancel(s, state, d, 6, emit)).toThrow('already resolved');
});

it('keeps one undelivered cancel on an open intent until delivery, and replays it unchanged', () => {
  const { state, emit, apply } = setup();
  apply();
  const s = ledger(), d = state.delegations[hash(['task', 'delegate', 0])]!;
  enqueue(s, 'tenant', { key: d.id, source: 'bot', waitUntil: 1, execution: template('device', 'b') });
  expect(arbitrateCancel(s, state, d, 5, emit)).toBe(true);
  const saved = structuredClone(d);
  expect(arbitrateCancel(s, state, d, 9, emit)).toBe(true);
  expect(d).toEqual(saved);
  expect(d.verdict).toBeUndefined();
  expect(d.cancel).toEqual({ requestedAt: 5, targetTurnId: d.id, delivered: false });
});

it('End on a claimed uncertain chain writes one K4 cancel, and its later terminal is audited once', () => {
  const { state, emit, apply } = setup();
  apply();
  const s = ledger(), d = state.delegations[hash(['task', 'delegate', 0])]!;
  const intent = enqueue(s, 'tenant', { key: d.id, source: 'bot', waitUntil: 1, execution: template('device', 'b') });
  s.executions[intent.taskId]!.started = true;
  settleDelegations(s, state, 0, emit);
  expect(d).toMatchObject({ status: 'running', claimed: { turnId: d.id, at: 0 } });
  settleDelegations(s, state, REPLY_UNCERTAIN_AFTER_MS, emit);
  expect(d.status).toBe('uncertain');
  expect(abandonDelegation(s, state, d, REPLY_UNCERTAIN_AFTER_MS + 1, emit)).toBe(true);
  expect(d).toMatchObject({ verdict: 'abandoned', lateTurnId: d.id,
    cancel: { requestedAt: REPLY_UNCERTAIN_AFTER_MS + 1, targetTurnId: d.id, delivered: false } });
  intent.conclusion = 'succeeded';
  settleDelegations(s, state, REPLY_UNCERTAIN_AFTER_MS + 2, emit);
  settleDelegations(s, state, REPLY_UNCERTAIN_AFTER_MS + 3, emit);
  expect(state.audit.filter(line => line.startsWith('Delegation terminal after verdict'))).toEqual([`Delegation terminal after verdict: ${d.id} ${intent.taskId}`]);
  expect(d).toMatchObject({ verdict: 'abandoned' });
  expect(d.lateTurnId).toBeUndefined();
});

it('arms the claim timer only for the current chain Turn, so a queued successor cannot spin the timer', () => {
  const { state, emit, apply } = setup();
  apply();
  const s = ledger(), d = state.delegations[hash(['task', 'delegate', 0])]!;
  const timers = { cancelGraceMs: DEFAULT_CANCEL_GRACE_MS, uncertainAfterMs: REPLY_UNCERTAIN_AFTER_MS };
  const intent = enqueue(s, 'tenant', { key: d.id, source: 'bot', waitUntil: 1, execution: template('device', 'b') });
  s.executions[intent.taskId]!.started = true;
  settleDelegations(s, state, 0, emit);
  expect(delegationDue(state, timers)).toEqual([REPLY_UNCERTAIN_AFTER_MS]);
  // T1 succeeded with a self continuation T2 that has no intent yet.
  intent.conclusion = 'succeeded';
  addTurn(state, { id: 'successor', root: 'root', source: 'bot_request', request: 'Continue', botId: 'b', threadId: mainThreadId('b'), hop: 1, authority: 'bot', delegationId: d.id });
  d.chainTurnIds.push('successor');
  settleDelegations(s, state, REPLY_UNCERTAIN_AFTER_MS * 2, emit);
  expect(d.status).toBe('running');
  expect(delegationDue(state, timers)).toEqual([]);
});
