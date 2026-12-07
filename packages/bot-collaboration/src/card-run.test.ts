import { afterEach, expect, it } from 'vitest';
import { openTeam, type TestTeam } from './__tests__/team.test-support';
import { crossBot } from './__tests__/cross-bot.test-support';
import type { CardStart } from './commit';
import type { Card } from './model';
import { DEFAULT_CONFIRMABLE } from './schema';

// ADR-058 D4 acceptance: a long external effect does not hold the Host pass.
let fixture: TestTeam;
afterEach(async () => { await fixture?.close(); });
const t = crossBot(() => fixture);
const BROWSER_RUN = { action: 'browser_run', runDeadlineMs: 15 * 60_000, draft: {
  type: 'object', additionalProperties: false, required: ['url'], properties: { url: { type: 'string', minLength: 1, maxLength: 200 } },
} } as const;

it('a 3-minute card runs while another Bot\'s input becomes a Turn and its message is delivered, then settles before its deadline', async () => {
  let now = Date.now();
  const started: { card: CardStart; signal: AbortSignal }[] = [];
  fixture = await openTeam({ routeMessages: true, now: () => now, bot: {
    outcome: { confirmable: [BROWSER_RUN] },
    connector: { start: (card, signal) => { started.push({ card, signal }); } },
  } });
  const [other] = await t.createBots(1) as [string];
  const work = await t.host().openThread('main', { requestId: 'browser', title: 'Browser' });
  const root = await t.host().input('effect', 'Open the page', { threadId: work });
  await t.finish(root, { confirmable_action: [{ action: 'browser_run', summary: 'Open the page', draft: { url: 'https://example.com' } }] });
  const card = Object.values(t.host().snapshot().cards)[0]!;
  await t.host().decide(card.id, 'confirmed');
  expect(started.map(s => s.card)).toEqual([{ id: card.id, action: 'browser_run', draft: { url: 'https://example.com' }, deadlineAt: now + 15 * 60_000 }]);

  // One minute into the effect, another Bot's input freezes, runs and delivers its message while the card still runs.
  now += 60_000;
  const turn = await t.host().input('meanwhile', 'Answer while the page loads', { threadId: t.host().mainThreadId(other) });
  await t.finish(turn);
  expect(t.host().snapshot().turns[turn]).toMatchObject({ botId: other, status: 'succeeded' });
  expect(fixture.received.some(message => message.taskId === t.taskOf(turn))).toBe(true);
  expect(t.host().snapshot().cards[card.id]).toMatchObject({ state: 'confirmed', run: { deadlineAt: expect.any(Number) } });
  expect(t.host().snapshot().cards[card.id]!.result).toBeUndefined();
  // Drain the debounced needs_you report that flushed onto `main` while the card ran.
  const reportTurn = Object.values(t.host().snapshot().turns).find(row => row.source === 'thread_report');
  if (reportTurn && !reportTurn.conclusion) await t.finish(reportTurn.id);

  // Three minutes after the start, the connector settles; the result becomes the action_result Turn of the card's thread.
  now += 120_000;
  expect(await t.host().settleCard(card.id, { result: { observed: 'Example Domain' } })).toEqual({ outcome: 'settled' });
  expect(started[0]!.signal.aborted).toBe(false);
  const result = Object.values(t.host().snapshot().turns).find(row => row.source === 'action_result')!;
  expect(result).toMatchObject({ botId: 'main', root });
  expect(JSON.parse(result.request)).toEqual({ cardId: card.id, state: 'confirmed', conclusion: 'succeeded', result: { observed: 'Example Domain' } });
  await t.finish(result.id);
});

it('a confirmed card whose action the Host offer no longer has fails with no start, and a later offer starts its cards again', async () => {
  const now = Date.now(), started: CardStart[] = [];
  fixture = await openTeam({ routeMessages: true, now: () => now, bot: {
    outcome: { confirmable: [BROWSER_RUN] }, connector: { start: card => { started.push(card); } },
  } });
  const work = await t.host().openThread('main', { requestId: 'browser', title: 'Browser' });
  for (const page of [1, 2]) {
    const turn = await t.host().input(`effect-${page}`, `Open page ${page}`, { threadId: work });
    await t.finish(turn, { confirmable_action: [{ action: 'browser_run', summary: `Open page ${page}`, draft: { url: `https://example.com/${page}` } }] });
  }
  const [first, second] = Object.values(t.host().snapshot().cards) as [Card, Card];
  // The Host loses the browser backend, so its offer drops browser_run, and then the owner confirms the first card.
  await t.host().setOffer({ confirmable: [...DEFAULT_CONFIRMABLE] });
  await t.host().decide(first.id, 'confirmed');
  expect(started).toEqual([]);
  expect(t.host().snapshot().cards[first.id]).toMatchObject({ state: 'confirmed', conclusion: 'failed', error: 'The Host no longer offers browser_run' });
  expect(t.host().snapshot().cards[first.id]!.run).toBeUndefined();
  // The backend comes back: the second card starts under the run deadline of the current offer.
  await t.host().setOffer({ confirmable: [{ ...BROWSER_RUN, runDeadlineMs: 60_000 }] });
  await t.host().decide(second.id, 'confirmed');
  expect(started).toEqual([{ id: second.id, action: 'browser_run', draft: { url: 'https://example.com/2' }, deadlineAt: now + 60_000 }]);
});
