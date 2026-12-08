import { afterEach, expect, it, vi } from 'vitest';
import { hash } from '@byok-sdk/server/execution-core';
import { openTeam, type TestTeam } from './__tests__/team.test-support';
import { crossBot } from './__tests__/cross-bot.test-support';
import { stateOf } from './model';

let fixture: TestTeam;
afterEach(async () => { await fixture?.close(); vi.restoreAllMocks(); });
const t = crossBot(() => fixture);
const UNCERTAIN_AFTER_MS = 30 * 60_000;

/** The Host has observed the claim of this Turn. The §8.3 timer counts from that observation. */
async function claimed(id: string) {
  const session = await t.running(id);
  await vi.waitFor(async () => { await t.host().drain(); expect(t.delegation(id).claimed?.turnId).toBe(id); }, { timeout: 5000 });
  return session;
}
async function verdict(id: string) {
  await vi.waitFor(async () => { await t.host().drain(); expect(t.delegation(id).verdict).toBeDefined(); }, { timeout: 5000 });
  return t.delegation(id);
}
const replyTurns = () => Object.values(t.host().snapshot().turns).filter(turn => turn.source === 'bot_reply');
async function startWithSpentDuration(key: string, from: string, spentDurationMs: number) {
  const root = await t.host().input(key, 'Ask two Bots', { threadId: t.host().mainThreadId(from) });
  await t.running(root);
  fixture.ledger.transaction(s => { stateOf(s.application).budgets[root]!.spentDurationMs = spentDurationMs; });
  return root;
}

it('fan-out 2 with an uncertain sibling releases the batch, and its late verdict still delivers even if duration budget is exhausted', async () => {
  let clock = Date.now();
  const maxDurationMs = 10_000;
  fixture = await openTeam({ routeMessages: true, now: () => clock, bot: { rootBudget: { maxDurationMs } } });
  const [a, b, c] = await t.createBots(3) as [string, string, string];
  const root = await startWithSpentDuration('uncertain-late', a, 1_000);
  await t.finish(root, { delegate: [{ to: b, title: 'Task', request: 'fast' }, { to: c, title: 'Task', request: 'slow' }] });
  const task = t.taskOf(root), fast = t.delegationOf(task, 0), slow = t.delegationOf(task, 1);

  const slowSession = await claimed(slow.id);
  await t.finish(fast.id);
  expect(t.delegation(fast.id).verdict).toBe('answered');
  expect(replyTurns()).toEqual([]);
  clock += UNCERTAIN_AFTER_MS; await t.host().drain();
  expect(t.delegation(slow.id)).toMatchObject({ status: 'uncertain' });
  const batchId = hash(['bot_reply', task]);
  expect(replyTurns()).toEqual([expect.objectContaining({ id: batchId,
    replies: [expect.objectContaining({ delegationId: fast.id, verdict: 'answered' })] })]);
  expect(t.delegation(slow.id).replyTurnId).toBeUndefined();
  await t.finish(batchId);

  // Keep the root exhausted when the slow execution settles and its live reservation is replaced by actual usage.
  fixture.ledger.transaction(s => { stateOf(s.application).budgets[root]!.spentDurationMs = maxDurationMs; });
  await slowSession.finish({});
  expect(await verdict(slow.id)).toMatchObject({ verdict: 'answered', replyTurnId: hash(['bot_reply', slow.id]) });
  const lateId = hash(['bot_reply', slow.id]);
  await t.running(lateId);
  const late = t.host().snapshot().turns[lateId]!;
  expect(late).toMatchObject({ status: 'processing', replies: [expect.objectContaining({ delegationId: slow.id, verdict: 'answered' })] });
  await t.finish(late.id);
  expect(replyTurns().map(turn => turn.id)).toEqual([batchId, late.id]);
});

it('exhausted root duration budget refuses new cross-Bot fan-out with budget_exhausted and records delivery-only report', async () => {
  fixture = await openTeam({ routeMessages: true, bot: { rootBudget: { maxDurationMs: 10_000 } } });
  const [a, b, c] = await t.createBots(3) as [string, string, string];
  const root = await startWithSpentDuration('spent-10s', a, 10_000);
  await t.finish(root, { delegate: [{ to: b, title: 'Task', request: 'first' }, { to: c, title: 'Task', request: 'second' }] });
  const task = t.taskOf(root), d0 = t.delegationOf(task, 0), d1 = t.delegationOf(task, 1);
  expect([d0, d1].map(d => [d.verdict, d.reason])).toEqual([['refused', 'budget_exhausted'], ['refused', 'budget_exhausted']]);
  expect(t.host().snapshot().turns[d0.id]).toBeUndefined();
  expect(t.host().snapshot().turns[d1.id]).toBeUndefined();
  expect(t.host().snapshot().rejected.filter(r => r.reason === 'budget_exhausted')).toHaveLength(2);
  const reportId = hash(['bot_reply', task]);
  expect(t.host().snapshot().turns[reportId]).toMatchObject({ status: 'delivered', conclusion: 'delivered', refusalReport: true });
});

it('interleaved batches (§6.2): duration spent by first batch blocks new fan-out, while old uncertain delegation still delivers', async () => {
  let clock = Date.now();
  fixture = await openTeam({ routeMessages: true, now: () => clock, bot: { rootBudget: { maxDurationMs: 10_000 } } });
  const [a, b, c] = await t.createBots(3) as [string, string, string];
  const root = await startWithSpentDuration('interleaved', a, 1_000);
  await t.finish(root, { delegate: [{ to: b, title: 'Task', request: 'old answered' }, { to: c, title: 'Task', request: 'old uncertain' }] });
  const oldTask = t.taskOf(root), answered = t.delegationOf(oldTask, 0), open = t.delegationOf(oldTask, 1);
  const openSession = await claimed(open.id);
  await t.finish(answered.id);
  clock += UNCERTAIN_AFTER_MS; await t.host().drain();
  expect(t.delegation(open.id).status).toBe('uncertain');

  const batchId = hash(['bot_reply', oldTask]);
  await t.running(batchId);
  await t.finish(batchId, { delegate: [{ to: b, title: 'Task', request: 'new refused' }] });
  const newTask = t.taskOf(batchId), refused = t.delegationOf(newTask, 0);
  expect(refused).toMatchObject({ verdict: 'refused', reason: 'budget_exhausted' });
  expect(t.host().snapshot().turns[hash(['bot_reply', newTask])]).toMatchObject({ status: 'delivered', conclusion: 'delivered', refusalReport: true });

  openSession.finish({});
  expect(await verdict(open.id)).toMatchObject({ verdict: 'answered', replyTurnId: hash(['bot_reply', open.id]) });
  const late = hash(['bot_reply', open.id]);
  await t.running(late);
  await t.finish(late);
});
