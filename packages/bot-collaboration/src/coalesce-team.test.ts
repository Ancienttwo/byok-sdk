import { afterEach, expect, it, vi } from 'vitest';
import { hash } from '@byok-sdk/server/execution-core';
import { openTeam, type TestTeam } from './__tests__/team.test-support';
import { crossBot } from './__tests__/cross-bot.test-support';
import { mainThreadId } from './rules/threads';

let fixture: TestTeam;
afterEach(async () => { await fixture?.close(); });
const idOf = (key: string, botId = 'main') => hash(['user', mainThreadId(botId), key]);

it('keeps delegation input isolated, seals the origin batch for bot_reply and seals Bot batches at the room boundary (S5)', async () => {
  fixture = await openTeam({ routeMessages: true });
  const t = crossBot(() => fixture), host = () => fixture.host, seq = (id: string) => host().core.intent(id)!.sequence;
  const created = await host().input('create', 'Create a Bot and a room', { threadId: host().mainThreadId() });
  await t.finish(created, { create_bot: [{ localId: 'new_bot_1', name: 'Bot 1', role: 'Reviewer', persona: 'Persona 1', model: 'default' }],
    create_room: [{ localId: 'new_room_1', name: 'Room', members: ['new_bot_1'] }] });
  const other = Object.keys(host().snapshot().team.bots).find(id => id !== 'main')!, room = Object.values(host().snapshot().team.rooms)[0]!;
  await vi.waitFor(async () => { await host().drain(); expect(host().snapshot().team.bots[other]!.readyRevision).toBe('1'); }, { timeout: 5000 });
  // The Host restarts with input coalescing on. The window outlasts the test, so only a boundary seals a batch here.
  fixture.botOptions.coalesce = { windowMs: 60_000 };
  await fixture.reopen();

  const otherBusy = await host().input('other-busy', 'Long work', { threadId: host().mainThreadId(other) });
  await t.running(otherBusy);
  const queued = await host().input('other-queued', 'Queued for Bot 1', { threadId: host().mainThreadId(other) });
  const ask = await host().input('ask', 'Ask Bot 1', { threadId: host().mainThreadId() });
  await t.finish(ask, { delegate: [{ to: other, title: 'Task', request: 'Check this' }] });
  const delegation = t.delegationOf(t.taskOf(ask));
  await t.running(delegation.id);
  expect(host().snapshot().inputBatches![queued]).toMatchObject({ state: 'open', inputIds: [queued] });
  expect(host().core.intent(queued)).toBeUndefined();

  const mainBusy = await host().input('main-busy', 'Long work', { threadId: host().mainThreadId() });
  await t.running(mainBusy);
  const mainQueued = await host().input('main-queued', 'Queued for Main', { threadId: host().mainThreadId() });
  await t.finish(otherBusy);
  await t.finish(queued);
  await t.finish(delegation.id);
  const reply = hash(['bot_reply', delegation.id]);
  await vi.waitFor(async () => { await host().drain(); expect(host().core.intent(reply)).toBeDefined(); }, { timeout: 5000 });
  expect(host().snapshot().inputBatches![mainQueued]).toMatchObject({ state: 'sealed', sealReason: 'boundary', inputIds: [mainQueued] });
  expect(seq(mainQueued)).toBeLessThan(seq(reply));

  const otherBusyAgain = await host().input('other-busy-2', 'More work', { threadId: host().mainThreadId(other) });
  await t.running(otherBusyAgain);
  const roomQueued = await host().input('other-queued-2', 'Queued again', { threadId: host().mainThreadId(other) });
  const round = await host().roomInput('room', room.id, 'Review this', [other]);
  const seat = host().snapshot().team.rounds[round]!.seats[0]!;
  expect(host().snapshot().inputBatches![roomQueued]).toMatchObject({ state: 'sealed', sealReason: 'boundary', inputIds: [roomQueued] });
  expect(seq(roomQueued)).toBeLessThan(seq(seat));
  expect([queued, mainQueued, roomQueued]).toEqual([idOf('other-queued', other), idOf('main-queued'), idOf('other-queued-2', other)]);
});
