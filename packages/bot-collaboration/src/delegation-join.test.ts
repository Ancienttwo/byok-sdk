import { expect, it } from 'vitest';
import { hash, type Json } from '@byok-sdk/server/execution-core';
import { template } from './k4-fixtures.test-support';
import { addTurn, stateOf, type CollaborationState, type Delegation, type Turn, type Verdict } from './model';
import { applyDelegate, DEFAULT_ROOT_MAX_DURATION_MS, endChain, releaseRootBudget, REPLY_UNCERTAIN_AFTER_MS, reserveRootBudget, resolveDelegation,
  retryReply, rootBudgetPolicy, settleRootBudget, type RootBudgetPolicy } from './delegation';
import type { AutonomyGate } from './rules/autonomy';
import { addMainThread } from './rules/threads';
import { mainThreadId } from './rules/threads';
/** These cases apply every autonomous action, as a Bot in `auto` does. */
const auto: AutonomyGate = { autonomy: 'auto', record: () => { throw new Error('auto records nothing'); } };

function setup(spentDurationMs = 0, policy: RootBudgetPolicy = { maxDurationMs: 10_000 }) {
  const state = stateOf({});
  for (const id of ['a', 'b', 'c']) { state.team.bots[id] = { id, name: id, role: 'Member', persona: '', model: 'default',
    mainBot: false, archived: false, revision: '1', readyRevision: '1', execution: template('device', id) }; addMainThread(state, id, 0); }
  const root = addTurn(state, { id: 'root', root: 'root', source: 'user', origin: 'local' as const, request: 'Ask', botId: 'a', threadId: mainThreadId('a'), hop: 0, authority: 'owner' });
  state.budgets.root!.spentDurationMs = spentDurationMs;
  const emit = (_id: string, _value: Json) => {};
  const apply = (turn: Turn, task: string, to: string[], now = 0) => applyDelegate(state, turn, task,
    { delegate: to.map(target => ({ to: target, title: 'Task', request: `Ask ${target}` })) }, false, now, emit, (_kind, work) => work(), auto, policy);
  return { state, root, emit, apply, policy };
}
/** B ran, reply_pending without a Host record, then no verdict for uncertainAfterMs (§3.3, §8.3). */
function makeUncertain(state: CollaborationState, d: Delegation, now: number, policy?: RootBudgetPolicy) {
  settleRootBudget(state, d.root, d.chainTurnIds[0]!, { durationMs: 100 });
  if (d.status !== 'reply_pending') endChain(state, state.turns[d.chainTurnIds.at(-1)!]!, `${d.id}-task`, false, now, () => {}, policy);
  retryReply(state, d, now + REPLY_UNCERTAIN_AFTER_MS, () => {}, REPLY_UNCERTAIN_AFTER_MS, policy);
}
const replyTurns = (state: CollaborationState) => Object.values(state.turns).filter(turn => turn.source === 'bot_reply');

it('defaults rootBudget to 2 hours maxDurationMs and unlimited cost, and rejects non-positive caps', () => {
  expect(rootBudgetPolicy()).toEqual({ maxDurationMs: DEFAULT_ROOT_MAX_DURATION_MS });
  expect(rootBudgetPolicy({ maxCost: 2.5 })).toEqual({ maxDurationMs: DEFAULT_ROOT_MAX_DURATION_MS, maxCost: 2.5 });
  expect(() => rootBudgetPolicy({ maxDurationMs: 0 })).toThrow();
  expect(() => rootBudgetPolicy({ maxCost: -1 })).toThrow();
});

it('every accepted delegation uncertain: no batch Turn; each later verdict reports in its own runnable Turn', () => {
  const { state, root, emit, apply, policy } = setup();
  apply(root, 'task', ['b', 'c']);
  const [d0, d1] = [0, 1].map(index => state.delegations[hash(['task', 'delegate', index])]!) as [Delegation, Delegation];
  makeUncertain(state, d0, 0, policy);
  expect(state.batches.task!.released).toBeUndefined();
  makeUncertain(state, d1, 0, policy);
  expect([d0.status, d1.status]).toEqual(['uncertain', 'uncertain']);
  expect(state.batches.task!.released).toBe(true);
  expect(replyTurns(state)).toEqual([]);
  expect(state.turns[hash(['bot_reply', 'task'])]).toBeUndefined();

  resolveDelegation(state, d1, 'answered', 1, emit, undefined, 'b-task', policy);
  expect(replyTurns(state)).toEqual([expect.objectContaining({ id: hash(['bot_reply', d1.id]), status: 'queued',
    replies: [expect.objectContaining({ delegationId: d1.id })] })]);
  resolveDelegation(state, d0, 'failed', 2, emit, 'no_reply', undefined, policy);
  expect(replyTurns(state).map(turn => [turn.id, turn.status])).toEqual([
    [hash(['bot_reply', d1.id]), 'queued'],
    [hash(['bot_reply', d0.id]), 'queued'],
  ]);
  expect(state.budgets.root!.spentDurationMs).toBe(200);
});

it('a batch of one with an uncertain delegation keeps its refusal for the late report under the single key', () => {
  const { state, root, emit, apply, policy } = setup();
  state.team.bots.c!.archived = true;
  apply(root, 'task', ['b', 'c']);
  const d = state.delegations[hash(['task', 'delegate', 0])]!, refused = state.delegations[hash(['task', 'delegate', 1])]!;
  expect(refused).toMatchObject({ verdict: 'refused', reason: 'target_archived' });
  makeUncertain(state, d, 0, policy);
  expect(replyTurns(state)).toEqual([]);
  resolveDelegation(state, d, 'answered', 1, emit, undefined, 'b-task', policy);
  expect(replyTurns(state)).toEqual([expect.objectContaining({ id: hash(['bot_reply', d.id]),
    replies: [expect.objectContaining({ delegationId: d.id }), expect.objectContaining({ delegationId: refused.id, verdict: 'refused' })] })]);
  expect(refused.replyTurnId).toBe(hash(['bot_reply', d.id]));
});

/** Deterministic PRNG (mulberry32), so a failing seed reproduces. */
function random(seed: number) {
  let value = seed >>> 0;
  const next = () => {
    value = (value + 0x6D2B79F5) >>> 0;
    let x = Math.imul(value ^ (value >>> 15), 1 | value);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4_294_967_296;
  };
  return { int: (n: number) => Math.floor(next() * n), pick: <T>(items: readonly T[]) => items[Math.floor(next() * items.length)]! };
}

function check(state: CollaborationState, initial: number, seed: number) {
  const budget = state.budgets.root!;
  const where = `seed ${seed}`;
  expect(budget.spentDurationMs, where).toBeGreaterThanOrEqual(initial);
  const reported = new Map<string, string>();
  for (const turn of replyTurns(state)) for (const entry of turn.replies!) {
    expect(reported.has(entry.delegationId), where).toBe(false);
    reported.set(entry.delegationId, turn.id);
  }
  for (const d of Object.values(state.delegations)) expect(reported.get(d.id), where).toBe(d.replyTurnId);
  for (const batch of Object.values(state.batches)) {
    const rows = batch.delegationIds.map(id => state.delegations[id]!), n = rows.filter(row => row.requestTurnId).length;
    const turns = new Set(rows.flatMap(row => row.replyTurnId ? [row.replyTurnId] : []));
    expect(turns.size, where).toBeLessThanOrEqual(Math.max(n, 1));
    if (!n) continue;
    // ADR-041 §6.2 / I8: every report of a batch with an accepted item stays runnable (never delivery-only).
    for (const id of turns) expect(state.turns[id]!.status, where).toBe('queued');
  }
}

it('randomized interleaving of two batches preserves exactly-once delivery, budget exhaustion refusals, and runnable in-flight replies', () => {
  const verdicts: Verdict[] = ['answered', 'failed', 'expired', 'cancelled', 'abandoned'];
  const reached = new Set<string>();
  const observe = (state: CollaborationState) => {
    const batches = Object.values(state.batches);
    for (const batch of batches) {
      const rows = batch.delegationIds.map(id => state.delegations[id]!), accepted = rows.filter(row => row.requestTurnId);
      if (rows.some(row => row.reason === 'budget_exhausted')) reached.add('budget_exhausted');
      if (accepted.length === 2 && rows.some(row => row.replyTurnId === hash(['bot_reply', batch.id]))) reached.add('batch Turn');
      if (accepted.length === 2 && rows.some(row => row.replyTurnId === hash(['bot_reply', row.id]))) reached.add('late report');
      if (batch.released && accepted.length && accepted.every(row => !row.replyTurnId)) reached.add('released with no Turn');
    }
    if (batches.length === 2 && batches.every(batch => batch.delegationIds.some(id => state.delegations[id]!.requestTurnId && !state.delegations[id]!.replyTurnId))) {
      reached.add('two open batches');
    }
  };
  for (let seed = 1; seed <= 300; seed++) {
    const r = random(seed), initial = r.int(12) * 1000;
    const policy: RootBudgetPolicy = { maxDurationMs: 10_000 };
    const { state, root, emit, apply } = setup(initial, policy);
    const origins = [root, addTurn(state, { id: 'second', root: 'root', source: 'user', origin: 'local' as const, request: 'Again', botId: 'a', threadId: mainThreadId('a'), hop: 0, authority: 'owner' })];
    const targets = () => r.pick([['b', 'c'], ['c', 'b'], ['b'], ['b', 'b']]);
    const applied: Array<{ turn: Turn; task: string; to: string[]; at: number }> = [];
    let now = 0;
    const open = () => Object.values(state.delegations).filter(d => d.requestTurnId && !d.verdict);
    for (let step = 0; step < 40; step++) {
      now += 1000;
      const action = r.int(7);
      if (action === 0 && applied.length < origins.length) {
        const next = { turn: origins[applied.length]!, task: `task-${applied.length}`, to: targets(), at: now };
        apply(next.turn, next.task, next.to, now);
        applied.push(next);
      } else if (action === 1 && applied.length) {
        const saved = structuredClone(state), again = r.pick(applied);
        apply(again.turn, again.task, again.to, again.at);
        expect(state, `seed ${seed}`).toEqual(saved);
      } else if (action === 2 && open().length) {
        const d = r.pick(open());
        reserveRootBudget(state, d.root, d.id, now);
      } else if (action === 3 && open().length) {
        const d = r.pick(open());
        if (d.status !== 'uncertain') makeUncertain(state, d, now, policy);
      } else if (action === 4 && open().length) {
        const d = r.pick(open());
        expect(resolveDelegation(state, d, r.pick(verdicts), now, emit, undefined, undefined, policy), `seed ${seed}`).toBe(true);
        const saved = structuredClone(state);
        expect(resolveDelegation(state, d, 'failed', now, emit, undefined, undefined, policy), `seed ${seed}`).toBe(false);
        expect(state, `seed ${seed}`).toEqual(saved);
      } else if (action >= 5) {
        const running = Object.keys(state.budgets.root?.active ?? {});
        if (running.length) {
          const id = r.pick(running);
          if (action === 5) settleRootBudget(state, 'root', id, { durationMs: 500 });
          else releaseRootBudget(state, 'root', id);
        }
      }
      check(state, initial, seed);
      observe(state);
    }
    for (const d of open()) { resolveDelegation(state, d, 'answered', now, emit, undefined, undefined, policy); check(state, initial, seed); observe(state); }
    for (const d of Object.values(state.delegations)) expect(d.replyTurnId, `seed ${seed}`).toBeDefined();
  }
  expect([...reached].sort()).toEqual(['batch Turn', 'budget_exhausted', 'late report', 'released with no Turn', 'two open batches']);
});
