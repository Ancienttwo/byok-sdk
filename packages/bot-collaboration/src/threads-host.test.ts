import { afterEach, expect, it, vi } from 'vitest';
import { openTeam, type TestTeam } from './__tests__/team.test-support';
import { crossBot } from './__tests__/cross-bot.test-support';

let fixture: TestTeam | undefined;
afterEach(async () => { await fixture?.close(); fixture = undefined; });
const t = crossBot(() => fixture!);

it('ADR-057 on the Host: two owner threads share one writer queue, keep their own history and status, and close independently', async () => {
  fixture = await openTeam();
  const host = t.host();
  expect(host.threads('main').map(thread => thread.origin)).toEqual(['main']);
  const a = await host.openThread('main', { requestId: 'a', title: 'Trip' });
  const b = await host.openThread('main', { requestId: 'b', title: 'Taxes' });
  expect(await host.openThread('main', { requestId: 'a', title: 'Trip' })).toBe(a);
  expect(host.threadStatus(a)).toEqual({ threadId: a, status: 'idle' });

  const first = await host.input('a1', 'Book the flights', { threadId: a });
  await t.running(first);
  expect(host.threadStatus(a)).toMatchObject({ status: 'working', reason: { kind: 'running', turnId: first } });
  // One Bot, one writer: the other thread's input waits behind the running Turn.
  const second = await host.input('b1', 'File the return', { threadId: b });
  expect(host.threadStatus(b)).toMatchObject({ status: 'waiting', reason: { kind: 'queued', turnId: second, behind: { kind: 'turn', id: first, threadId: a } } });
  await t.finish(first, { status_note: 'Flights held until Friday' });
  await t.running(second);
  // Each thread's ContextPack holds only its own history.
  expect(JSON.stringify(t.context(second).history)).not.toContain('Book the flights');
  expect(t.context(second).thread).toEqual({ id: b, title: 'Taxes', origin: 'owner' });
  expect(host.threadStatus(a)).toMatchObject({ status: 'ready_for_review', reason: { kind: 'reply', turnId: first } });
  await host.markThreadViewed(a);
  expect(host.threadStatus(a)).toEqual({ threadId: a, status: 'idle', note: 'Flights held until Friday' });

  // The owner forwards the first message to the main thread: a new root with the quoted text, once.
  const forwarded = await host.forward({ turnId: first, inputId: first }, { botId: 'main', threadId: host.mainThreadId() });
  expect(await host.forward({ turnId: first, inputId: first }, { botId: 'main', threadId: host.mainThreadId() })).toBe(forwarded);
  expect(host.snapshot().turns[forwarded]).toMatchObject({ root: forwarded, threadId: host.mainThreadId(), authority: 'owner', forwardedFrom: { turnId: first, inputId: first } });
  expect(host.snapshot().turns[forwarded]!.request).toContain('Book the flights');

  // Closing b lets its running Turn finish; a new input there is refused, and the main thread never closes.
  await host.closeThread(b);
  expect(host.threadStatus(b)).toMatchObject({ status: 'resolved', reason: { kind: 'closed' } });
  await expect(host.input('b2', 'One more', { threadId: b })).rejects.toMatchObject({ code: 'thread_closed' });
  await expect(host.closeThread(host.mainThreadId())).rejects.toMatchObject({ code: 'main_thread' });
  await t.finish(second);
  await vi.waitFor(async () => { await host.drain(); expect(host.snapshot().turns[second]!.conclusion).toBe('succeeded'); });
  await host.reopenThread(b);
  expect(host.threadStatus(b).status).not.toBe('resolved');
});

it('#2751 on the Host: reactions never start a Turn, appear once on the next Turn in that thread, and refuse non-owners', async () => {
  fixture = await openTeam({ routeMessages: true });
  const host = t.host();
  const main = host.mainThreadId();
  const first = await host.input('m1', 'Summarize Q3', { threadId: main });
  await t.finish(first, {});

  const turnsBefore = Object.keys(host.snapshot().turns).length;
  expect(await host.setReaction({ turnId: first }, '👍', true)).toEqual(['👍']);
  expect(await host.setReaction({ turnId: first, inputId: first }, '❤️', true)).toEqual(['❤️']);
  // A reaction never starts or queues a Turn.
  expect(Object.keys(host.snapshot().turns)).toHaveLength(turnsBefore);
  expect(host.threadStatus(main).status).not.toBe('working');
  await expect(host.setReaction({ turnId: first }, '🎉', true, { id: 'stranger', kind: 'human' })).rejects.toThrow('not_owner');

  const second = await host.input('m2', 'Anything else?', { threadId: main });
  await t.running(second);
  expect(t.context(second).reactions).toEqual([
    'Owner reacted ❤️ to their message: "Summarize Q3"',
    'Owner reacted 👍 to your reply',
  ]);
  await t.finish(second, {});

  // Once Turn 2 ends, those earlier reactions are not repeated on Turn 3.
  const third = await host.input('m3', 'Thanks', { threadId: main });
  await t.running(third);
  expect(t.context(third).reactions).toBeUndefined();
});
