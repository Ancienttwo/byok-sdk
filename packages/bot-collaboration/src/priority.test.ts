import { afterEach, expect, it, vi } from 'vitest';
import { openTeam, type TestTeam } from './__tests__/team.test-support';
import type { BotProfile } from './team-model';

let fixture: TestTeam;
afterEach(async () => { await fixture?.close(); vi.restoreAllMocks(); });
const host = () => fixture.host;
async function running(id: string) {
  await host().drain();
  return fixture.adapter.whenStarted(host().core.intent(id)!.taskId);
}
async function finish(id: string, document: unknown = {}) {
  await (await running(id)).finish(document);
  await vi.waitFor(async () => { await host().drain(); expect(host().snapshot().turns[id]?.status).toBe('succeeded'); }, { timeout: 5000 });
}
/** Two ready Bots on the one device of the fixture, so their Agent FIFOs share its slots. */
async function twoBots(): Promise<[BotProfile, BotProfile]> {
  const id = await host().input('create-team', 'Create three Bots', { threadId: host().mainThreadId() });
  await finish(id, { create_bot: [1, 2, 3].map(i => ({ localId: `new_bot_${i}`, name: `Bot ${i}`, role: 'Reviewer', persona: `Persona ${i}`, model: 'default' })) });
  const profiles = Object.values(host().snapshot().team.bots).filter(bot => bot.id !== 'main');
  await vi.waitFor(async () => {
    await host().drain();
    for (const profile of profiles) expect(host().snapshot().team.bots[profile.id]?.readyRevision).toBe(host().snapshot().team.bots[profile.id]?.revision);
  }, { timeout: 5000 });
  return [profiles[0]!, profiles[1]!];
}
const delegationTo = (request: string) => Object.values(host().snapshot().delegations).find(row => row.request === request)!;
/** Main delegates `request` to `to` from its main thread. */
async function mainDelegates(request: string, to: string, key: string) {
  const root = await host().input(key, `Ask ${to}`, { threadId: host().mainThreadId() });
  await finish(root, { delegate: [{ to, title: 'Task', request }] });
  return delegationTo(request);
}

it('keeps separate delegation readers in flight across restart while the next main Turn waits for its writer', async () => {
  fixture = await openTeam();
  const [b] = await twoBots();
  const busy = await host().input('busy', 'Long work', { threadId: host().mainThreadId(b.id) });
  await running(busy);
  const first = await mainDelegates('One', b.id, 'ask-1');
  const second = await mainDelegates('Two', b.id, 'ask-2');
  expect(first.requestTurnId).not.toBe(second.requestTurnId);
  await running(first.requestTurnId!);
  await running(second.requestTurnId!);
  const keys = [busy, first.requestTurnId!, second.requestTurnId!];
  const before = keys.map(key => host().core.intent(key)!.taskId);
  const urgent = await host().input('urgent', 'Now, please', { threadId: host().mainThreadId(b.id) });
  expect(host().core.intent(urgent)?.phase).toBe('queued');

  await fixture.reopen();
  expect(keys.map(key => host().core.intent(key)!.taskId)).toEqual(before);
  expect(host().core.intent(urgent)?.phase).toBe('queued');
  await finish(busy);
  await running(urgent);
  await finish(urgent);
  await finish(first.requestTurnId!);
  await finish(second.requestTurnId!);
});

it('seals a main input batch after its writer settles while a separate delegation reader is running', async () => {
  fixture = await openTeam({ bot: { coalesce: { windowMs: 60_000 } } });
  const [b] = await twoBots();
  const busy = await host().input('busy', 'Long work', { threadId: host().mainThreadId(b.id) });
  await running(busy);
  const request = await mainDelegates('One', b.id, 'ask-1');
  await running(request.requestTurnId!);
  const one = await host().input('one', 'First message', { threadId: host().mainThreadId(b.id) });
  const two = await host().input('two', 'Second message', { threadId: host().mainThreadId(b.id) });
  expect(two).toBe(one);
  expect(host().snapshot().inputBatches![one]).toMatchObject({ state: 'open' });
  expect(host().core.intent(one)).toBeUndefined();

  await finish(busy);
  await running(one);
  expect(host().core.intent(request.requestTurnId!)?.phase).toBe('inflight');
  expect(host().snapshot().inputBatches![one]).toMatchObject({ state: 'sealed', sealReason: 'idle' });
  expect(host().snapshot().turns[one]).toMatchObject({ source: 'user' });
  expect(host().snapshot().turns[one]!.inputIds).toHaveLength(2);
  await finish(one);
  await finish(request.requestTurnId!);
});

it('reserves one device slot for main work and never cancels a submitted execution to free one', async () => {
  fixture = await openTeam({ bot: { deviceConcurrency: 2 } });
  const [b, c] = await twoBots();
  await host().setBotAutonomy('main', 'auto');
  // B's own work takes one of the two slots.
  const busy = await host().input('busy', 'Long work', { threadId: host().mainThreadId(b.id) });
  await running(busy);
  // C's request is autonomous work: with one slot free and one reserved, it must wait.
  const request = await mainDelegates('Check the totals', c.id, 'ask-c');
  expect(host().core.intent(request.requestTurnId!)).toBeUndefined();
  // User work may take the last slot, and the held request is not cancelled.
  const urgent = await host().input('urgent', 'Now, please', { threadId: host().mainThreadId(c.id) });
  await running(urgent);
  expect(host().core.intent(request.requestTurnId!)).toBeUndefined();
  // One slot frees, but the other is still occupied: the autonomous request keeps waiting.
  await finish(urgent);
  await host().drain();
  expect(host().core.intent(request.requestTurnId!)).toBeUndefined();
  // With the device idle the held request starts; no submitted execution was cancelled.
  await finish(busy);
  await running(request.requestTurnId!);
  await finish(request.requestTurnId!);
});
