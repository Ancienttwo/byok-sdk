import { afterEach, expect, it, vi } from 'vitest';
import { hash } from '@byok-sdk/server/execution-core';
import { openHost, type TestHost } from '@byok-sdk/example-host-execution-core/test-support';
import { BOT_WATCH_MAX, WATCH_PUSH_FANOUT_MAX, type WatchCatalog, type WatchConfig, type WatchDryRunResult, type WatchInboxHit } from '@byok-sdk/protocol/watch';
import { template } from './k4-fixtures.test-support';
import { testProviderOptions } from './provider-options.test-support';
import { BotCollaboration, type BotOptions } from './host';
import { stateOf } from './model';
import { botLedgerOptions } from './compaction';
import { addMainThread, botThreadId } from './rules/threads';
import { applyWatchWrite, WATCH_RUN_DEADLINE_MS, watchThreadId, type WatchFacts } from './rules/watches';
import { settlingConnector } from './card-connector.test-support';
import { CONFIRMABLE_MAX, DEFAULT_CONFIRMABLE } from './schema';
import type { CardStart } from './commit';

/** ADR-059 on an L Host: the watch cards, the hit Turns and the ledger rows, through the real SDK and daemon. */

const CATALOG: WatchCatalog = [
  {
    id: 'hk-quote', label: 'HK quote', unit: 'HKD', tz: 'Asia/Hong_Kong',
    params: { symbol: { type: 'string', maxLength: 8 } },
    secrets: ['QUOTE_KEY'],
    channel: {
      mode: 'do_alarm_pull',
      cadence: '1m',
      calendar: { days: ['mon', 'tue', 'wed', 'thu', 'fri'], sessions: [{ from: '09:30', to: '12:00' }, { from: '13:00', to: '16:00' }] },
    },
  },
  {
    id: 'hk-push', label: 'HK alert push', unit: 'HKD', tz: 'Asia/Hong_Kong',
    params: { symbol: { type: 'string', maxLength: 8 } },
    secrets: ['PUSH_HMAC_SECRET'],
    channel: {
      mode: 'signed_vendor_push',
      vendor: 'hk-alerts',
      auth: { scheme: 'hmac-sha256', currentSecret: 'PUSH_HMAC_SECRET', previousSecret: 'PUSH_HMAC_SECRET_PREV' },
      eventIdStrategy: 'vendor_event_id',
      replayWindowSec: 300,
      maxClockSkewSec: 60,
    },
  },
];
const CONFIG: WatchConfig = { title: 'Tencent below 380', source: { id: 'hk-quote', params: { symbol: '00700' } },
  condition: { op: 'crosses', value: 380, direction: 'down' }, every: '5m', window: 'source', sustain: 2, cooldown: '2h' };
const PUSH_CONFIG: WatchConfig = { title: 'Tencent push below 380', source: { id: 'hk-push', params: { symbol: '00700' } },
  condition: { op: 'lt', value: 380 }, sustain: 1, cooldown: '15m' };
const DRY_RUN: WatchDryRunResult = { ok: true, value: 392.4, asOf: 1_796_000_000_000, checkedAt: 1_796_000_005_000, satisfied: false, nextCheckAt: 1_796_000_300_000 };

let fixture: TestHost;
let bot: BotCollaboration;
let facts: WatchFacts;
afterEach(async () => { await bot?.close(); await fixture?.close(); vi.restoreAllMocks(); });

async function setup(rest: Partial<BotOptions> = {}, dryRun = vi.fn(async (_config: WatchConfig) => DRY_RUN)) {
  facts = { connection: 'connected', secrets: { QUOTE_KEY: 'in_worker' }, bots: ['main'] };
  fixture = await openHost({ externalCore: true, ledgerOptions: botLedgerOptions, consume: (wake, signal) => bot.consume(wake, signal),
    agentMessage: { consume: async () => ({ outcome: 'accepted' }) } });
  const base = template(fixture.deviceId);
  const run = vi.fn((card: CardStart) => ({ ok: true, externalId: card.id }));
  const connector = settlingConnector(() => bot, run);
  const options: BotOptions = { ...testProviderOptions(), botId: 'main', execution: { ...base, agentMessageContext: { destinationBinding: 'owner', freshnessCursor: 'k8a' }, payload: {
    ...base.payload, messageEgress: { mode: 'required', contract: 'conversation-turn/v1', contentType: 'text/markdown', maxBytes: 65536 },
  } }, connector, dreaming: false, watches: { catalog: CATALOG, facts: () => facts, dryRun, hostBranches: [] }, ...rest };
  bot = new BotCollaboration(fixture.server, fixture.ledger, options);
  fixture.ledger.transaction(s => { stateOf(s.application).team.bots.main!.autonomy = 'auto'; });
  return { connector, run, dryRun };
}
const taskOf = (id: string) => bot.core.intent(id)!.taskId;
async function running(id: string) {
  await vi.waitFor(() => expect(fixture.adapter.sessions.has(taskOf(id))).toBe(true), { timeout: 5000 });
  return fixture.adapter.sessions.get(taskOf(id))!;
}
async function finish(id: string, document: unknown = {}) {
  await (await running(id)).finish(document);
  await vi.waitFor(async () => { await bot.drain(); expect(bot.snapshot().turns[id]?.conclusion).toBeDefined(); }, { timeout: 5000 });
}
const instruction = (id: string) => String(fixture.ledger.snapshot().executions[taskOf(id)]!.input.payload.instruction);
const context = (id: string) => JSON.parse(instruction(id).split('\n\nContextPack:\n')[1]!);
const schemaOf = (id: string) => bot.snapshot().schemas[id]!;
type Branch = { properties: { action: { const: string } } };
const branches = (id: string) => {
  const items = (schemaOf(id).properties!.confirmable_action as { items: Branch & { oneOf?: Branch[] } }).items;
  return (items.oneOf ?? [items]).map(branch => branch.properties.action.const);
};
function hit(seq: number, watchId: string, fields: Partial<WatchInboxHit> = {}): WatchInboxHit {
  return { generation: 1, seq, watchId, version: 1, checkedAt: 1_796_001_000_000 + seq, asOf: 1_796_001_000_000, value: 379 - seq, previous: 381, ...fields };
}
const workThread = (requestId = 'watch-work') => bot.openThread('main', { requestId, title: 'Watch setup' });
/** A watch created through its card on an executor thread, as the Bot proposes it and the owner confirms it. */
async function createWatch(): Promise<{ watchId: string; threadId: string }> {
  const work = await workThread(`create-${Math.random()}`);
  const turn = await bot.input(`create-${Math.random()}`, 'Tell me when Tencent drops below 380', { threadId: work });
  await finish(turn, { confirmable_action: [{ action: 'watch_create', summary: 'Watch Tencent below 380', draft: { config: CONFIG } }] });
  const card = await vi.waitFor(() => { const row = Object.values(bot.snapshot().cards).find(c => c.turnId === turn); expect(row).toBeDefined(); return row!; });
  await bot.decide(card.id, 'confirmed');
  await vi.waitFor(async () => { await bot.drain(); expect(bot.snapshot().cards[card.id]!.conclusion).toBe('succeeded'); });
  // The card's result returns to the proposing thread as one Turn; the Bot's writer finishes it first.
  await finish(hash(['action_result', card.id]));
  return { watchId: card.watch!.watchId, threadId: card.watch!.threadId };
}

it('D9: a connected Bot sees its watches and the watch branches, and a dry-run card writes the watch and its thread only after the connector succeeds', async () => {
  const { connector, run, dryRun } = await setup();
  const work = await workThread();
  const turn = await bot.input('ask', 'Tell me when Tencent drops below 380', { threadId: work });
  await running(turn);
  expect(branches(turn)).toEqual(['send_message', 'watch_create']);
  expect(instruction(turn)).toContain('prefer a watch to a scheduled routine');
  expect(instruction(turn)).toContain('Propose watch_create');
  expect(context(turn).watches).toEqual({
    connection: 'connected',
    watches: [],
    sources: [
      expect.objectContaining({ id: 'hk-quote', unit: 'HKD', tz: 'Asia/Hong_Kong', channel: expect.objectContaining({ mode: 'do_alarm_pull', cadence: '1m' }), secrets: [{ name: 'QUOTE_KEY', state: 'in_worker' }] }),
      expect.objectContaining({ id: 'hk-push', unit: 'HKD', tz: 'Asia/Hong_Kong', channel: { mode: 'signed_vendor_push', vendor: 'hk-alerts' }, secrets: [{ name: 'PUSH_HMAC_SECRET', state: 'missing' }] }),
    ],
  });
  await finish(turn, { confirmable_action: [{ action: 'watch_create', summary: 'Watch Tencent below 380', draft: { config: CONFIG } }] });

  // The card appears only after the dry run, with its reading and the usage estimate.
  const card = await vi.waitFor(() => { const row = Object.values(bot.snapshot().cards).find(c => c.turnId === turn); expect(row).toBeDefined(); return row!; });
  expect(dryRun).toHaveBeenCalledWith(CONFIG, expect.any(AbortSignal));
  expect(card.watch).toMatchObject({ version: 1, state: 'active', config: CONFIG, preview: { value: 392.4, satisfied: false, usage: { checksPerDay: 68, warn: false } } });
  expect(bot.snapshot().watches!.checks).toEqual({});
  expect(bot.watchRows()).toEqual([]);

  await bot.decide(card.id, 'confirmed');
  await vi.waitFor(async () => { await bot.drain(); expect(bot.snapshot().cards[card.id]!.conclusion).toBe('succeeded'); });
  expect(run).toHaveBeenCalledTimes(1);
  // ADR-058 D4: K8's watch branches run under their own deadline.
  expect(connector.started).toEqual([expect.objectContaining({ id: card.id, action: 'watch_create' })]);
  expect(connector.started[0]!.deadlineAt).toBeLessThanOrEqual(Date.now() + WATCH_RUN_DEADLINE_MS);
  expect(connector.started[0]!.deadlineAt).toBeGreaterThan(Date.now() + WATCH_RUN_DEADLINE_MS - 10_000);
  await finish(hash(['action_result', card.id]));
  const [watch] = bot.watchRows();
  expect(watch).toMatchObject({ id: card.watch!.watchId, botId: 'main', version: 1, state: 'active', config: CONFIG, threadId: watchThreadId('main', card.watch!.watchId) });
  // The standing thread exists from the settle; its first Turn waits for the first hit.
  expect(bot.threads('main').find(t => t.id === watch!.threadId)).toMatchObject({ origin: 'watch', title: 'Tencent below 380', state: 'open' });
  expect(Object.values(bot.snapshot().turns).filter(t => t.threadId === watch!.threadId)).toEqual([]);
  expect(fixture.ledger.snapshot().outbox[`projection:${hash(`watch:${watch!.id}:1:active`)}`]).toBeDefined();
  facts = { ...facts, status: { readAt: 1_796_002_000_000, watches: [{ watchId: watch!.id, version: 1, state: 'active', health: 'ok', lastCheckedAt: 1_796_001_900_000,
    nextCheckAt: 1_796_002_200_000, lastValue: 391, lastAsOf: 1_796_001_890_000, lastError: null, pendingHits: 0 }] } };
  expect(bot.threadStatus(watch!.threadId)).toMatchObject({ status: 'idle', reason: { kind: 'watch', state: 'active', health: 'ok', lastCheckedAt: 1_796_001_900_000,
    nextCheckAt: 1_796_002_200_000 } });
  // The Bot now sees its watch and can update, pause, resume or remove it.
  const next = await bot.input('next', 'And now?', { threadId: work });
  await running(next);
  expect(branches(next)).toEqual(['send_message', 'watch_create', 'watch_update', 'watch_pause', 'watch_resume', 'watch_remove']);
  expect(context(next).watches.watches).toEqual([expect.objectContaining({ id: watch!.id, title: 'Tencent below 380', version: 1, state: 'active',
    status: expect.objectContaining({ lastValue: 391, readAt: 1_796_002_000_000 }) })]);
});

it('D7: hits become one watch Turn per watch (ask_user, open_thread, status_note), a resend is a no-op, and hits after the freeze wait for the next Turn', async () => {
  await setup();
  const { watchId, threadId } = await createWatch();
  expect(await bot.recordWatchHits('bind1', [hit(1, watchId), hit(2, watchId)])).toBe(2);
  // The ack was lost: the same page again changes nothing.
  expect(await bot.recordWatchHits('bind1', [hit(1, watchId), hit(2, watchId)])).toBe(0);
  const turns = () => Object.values(bot.snapshot().turns).filter(t => t.threadId === threadId);
  await vi.waitFor(() => expect(turns()).toHaveLength(1));
  const [first] = turns();
  expect(first).toMatchObject({ source: 'watch', authority: 'bot', root: first!.id, threadId });
  expect(first!.request).toContain('Watch hit: Tencent below 380');
  expect(first!.request).toContain('data as of 2026-');
  expect(first!.request).toContain('Asia/Hong_Kong');
  expect(first!.request.match(/^- /gm)).toHaveLength(2);
  await running(first!.id);
  // Replies, questions, or opening an analysis thread (ADR-059 D7 / ADR-057 D2): no confirmable effect can follow from the hit's data.
  expect(Object.keys(schemaOf(first!.id).properties!).sort()).toEqual(['ask_user', 'open_thread', 'status_note']);
  expect(instruction(first!.id)).not.toContain('confirmable_action');
  expect(instruction(first!.id)).not.toContain('prefer a watch');
  // A hit while the Turn runs waits; it does not change the frozen request.
  expect(await bot.recordWatchHits('bind1', [hit(3, watchId)])).toBe(1);
  expect(turns()).toHaveLength(1);
  await finish(first!.id, { ask_user: { question: 'Sell?', answerKind: 'text' } });
  await vi.waitFor(() => expect(turns()).toHaveLength(2));
  expect(turns()[1]!.request.match(/^- /gm)).toHaveLength(1);
  expect(bot.threadStatus(threadId)).toMatchObject({ status: 'needs_you' });
  // Hit rows leave the ledger once their Turn ends; the projection stays.
  expect(Object.values(bot.snapshot().watches!.hits).map(h => h.seq)).toEqual([3]);
});

it('D7: a hit of an older version or of an unknown watch starts no Turn', async () => {
  await setup();
  const { watchId, threadId } = await createWatch();
  expect(await bot.recordWatchHits('bind1', [hit(1, watchId, { version: 0 + 2 }), hit(2, 'unknown')])).toBe(2);
  await bot.drain();
  expect(Object.values(bot.snapshot().turns).filter(t => t.threadId === threadId)).toEqual([]);
  const outbox = fixture.ledger.snapshot().outbox;
  const disposition = (seq: number) => (Object.values(outbox).find(row => (row as { value?: { seq?: number; disposition?: string } }).value?.seq === seq
    && (row as { value?: { disposition?: string } }).value?.disposition) as { value: { disposition: string } } | undefined)?.value.disposition;
  expect([disposition(1), disposition(2)]).toEqual(['superseded', 'unknown_watch']);
});

it('D9: a failed dry run or a missing secret makes no card, and the next Turn of the thread sees why', async () => {
  const dryRun = vi.fn(async (): Promise<WatchDryRunResult> => ({ ok: false, code: 'source_http_error', message: 'HTTP 404' }));
  await setup({}, dryRun);
  const work = await workThread();
  const turn = await bot.input('ask', 'Watch it', { threadId: work });
  await finish(turn, { confirmable_action: [{ action: 'watch_create', summary: 'Watch', draft: { config: CONFIG } }] });
  await vi.waitFor(() => expect(bot.snapshot().rejected.map(r => r.reason)).toEqual(['watch_dry_run_failed:source_http_error']));
  expect(Object.values(bot.snapshot().cards)).toEqual([]);

  facts = { connection: 'connected', secrets: { QUOTE_KEY: 'in_custody' }, bots: ['main'] };
  const second = await bot.input('again', 'Try again', { threadId: work });
  await running(second);
  expect(context(second).rejectedActions.map((r: { reason: string }) => r.reason)).toEqual(['watch_dry_run_failed:source_http_error']);
  expect(context(second).watches.sources[0].secrets).toEqual([{ name: 'QUOTE_KEY', state: 'in_custody' }]);
  await finish(second, { confirmable_action: [{ action: 'watch_create', summary: 'Watch', draft: { config: CONFIG } }] });
  expect(bot.snapshot().rejected.at(-1)).toMatchObject({ reason: 'watch_secret_missing:QUOTE_KEY', threadId: work });
  expect(dryRun).toHaveBeenCalledTimes(1);
});

it('D1: the ninth watch of a Bot is refused', async () => {
  await setup();
  fixture.ledger.transaction(s => {
    const state = stateOf(s.application);
    state.watches = { rows: {}, hits: {}, checks: {}, cursors: {} };
    for (let i = 0; i < 8; i += 1) state.watches.rows[`w${i}`] = { id: `w${i}`, botId: 'main', threadId: `t${i}`, version: 1, config: CONFIG, state: 'paused', createdAt: 0 };
  });
  const work = await workThread();
  const turn = await bot.input('ask', 'One more', { threadId: work });
  await finish(turn, { confirmable_action: [{ action: 'watch_create', summary: 'Watch', draft: { config: CONFIG } }] });
  expect(bot.snapshot().rejected.map(r => r.reason)).toEqual(['watch_limit']);
});

it('D9: removing a watch closes its thread, and its thread does not close while the watch is live', async () => {
  await setup();
  const { watchId, threadId } = await createWatch();
  await expect(bot.closeThread(threadId)).rejects.toMatchObject({ code: 'watch_open' });
  await bot.setWatchState(watchId, 'paused');
  expect(bot.watchRows()[0]).toMatchObject({ state: 'paused', version: 1 });
  expect(bot.threadStatus(threadId)).toMatchObject({ status: 'idle', reason: { kind: 'watch', state: 'paused' } });
  await bot.setWatchState(watchId, 'removed');
  expect(bot.watchRows()[0]).toMatchObject({ state: 'removed' });
  expect(bot.threadStatus(threadId)).toMatchObject({ status: 'resolved' });
  // A hit already in the inbox for the removed watch is recorded and starts no Turn.
  expect(await bot.recordWatchHits('bind1', [hit(1, watchId)])).toBe(1);
  await bot.drain();
  expect(Object.values(bot.snapshot().turns).filter(t => t.threadId === threadId)).toEqual([]);
  await expect(bot.setWatchState(watchId, 'active')).rejects.toMatchObject({ code: 'watch_not_found' });
});

it('D9: without a connection the Bot gets the guidance to connect and no watch branch', async () => {
  await setup();
  facts = { connection: 'none', secrets: {}, bots: ['main'] };
  const work = await workThread();
  const turn = await bot.input('ask', 'Watch Tencent', { threadId: work });
  await running(turn);
  expect(branches(turn)).toEqual(['send_message']);
  expect(instruction(turn)).toContain('With connection none');
  expect(context(turn).watches.connection).toBe('none');
});

it('a Bot the owner has not let use watches sees a Host without watches, and its hit Turns still run', async () => {
  await setup({ watches: { catalog: CATALOG, facts: () => facts, dryRun: vi.fn(async () => DRY_RUN), hostBranches: ['send_message'] } });
  const { watchId, threadId } = await createWatch();
  facts = { ...facts, bots: [] };
  const work = await workThread();
  const turn = await bot.input('ask', 'Watch Tencent', { threadId: work });
  await running(turn);
  // Neither K8's watch branches nor the Host's own Cloudflare branch: no confirmable_action at all here.
  expect(schemaOf(turn).properties!.confirmable_action).toBeUndefined();
  expect(instruction(turn)).not.toContain('Watches:');
  expect(context(turn).watches).toBeUndefined();
  await finish(turn);
  expect(await bot.recordWatchHits('bind1', [hit(1, watchId)])).toBe(1);
  await bot.drain();
  const hitTurn = Object.values(bot.snapshot().turns).find(t => t.threadId === threadId)!;
  await running(hitTurn.id);
  expect(context(hitTurn.id).watches.watches.map((w: { id: string }) => w.id)).toEqual([watchId]);
});

it('a watch proposal frozen before the owner turned the Bot off is refused watch_not_enabled', async () => {
  await setup();
  const work = await workThread();
  const turn = await bot.input('ask', 'Watch it', { threadId: work });
  await running(turn);
  facts = { ...facts, bots: [] };
  await finish(turn, { confirmable_action: [{ action: 'watch_create', summary: 'Watch', draft: { config: CONFIG } }] });
  expect(bot.snapshot().rejected.map(r => r.reason)).toEqual(['watch_not_enabled']);
  expect(Object.values(bot.snapshot().cards)).toEqual([]);
});

it('D6: a domain with a live watch does not move to Topology H', async () => {
  await setup();
  const { watchId } = await createWatch();
  await bot.freezeForSwitch(fixture.deviceId, 0);
  await bot.drain();
  await bot.core.flushProjections(async () => {});
  await expect(bot.exportForSwitch([{ deviceId: fixture.deviceId, expectedRevision: 1 }])).rejects.toMatchObject({ reason: 'watch_topology_unsupported' });
  await bot.abortSwitch(fixture.deviceId, 1);
  await bot.setWatchState(watchId, 'removed');
  await bot.freezeForSwitch(fixture.deviceId, 2);
  await bot.drain();
  await bot.core.flushProjections(async () => {});
  await expect(bot.exportForSwitch([{ deviceId: fixture.deviceId, expectedRevision: 3 }])).resolves.toMatchObject({ source: 'L' });
});

it('D9: setOffer checks the new offer beside the watch branches at the Bot limit, and a refused offer changes nothing', async () => {
  await setup();
  const full = Array.from({ length: CONFIRMABLE_MAX }, (_, n) => ({ action: `a${n}`, draft: DEFAULT_CONFIRMABLE[0].draft, runDeadlineMs: 60_000 }));
  await expect(bot.setOffer({ confirmable: full })).rejects.toThrow(`An offer with its watch branches has at most ${CONFIRMABLE_MAX} confirmable actions`);
  const work = await workThread();
  const turn = await bot.input('ask', 'Watch Tencent', { threadId: work });
  await running(turn);
  expect(branches(turn)).toContain('send_message');
});

it('a signed_vendor_push watch opens its confirmation card immediately without a dry run and delivers hits into a watch Turn', async () => {
  const { dryRun, run } = await setup();
  const main = await bot.input('push-request', 'Watch Tencent push', { threadId: bot.mainThreadId() });
  const open = { localId: 'new_thread_1', title: 'Tencent push watch', request: 'Propose the Tencent push watch', provider: 'default', reason: 'Watch setup' };
  await finish(main, { open_thread: [open] });
  const threadId = botThreadId(taskOf(main), open.localId);
  const blocked = await vi.waitFor(() => {
    const turn = Object.values(bot.snapshot().turns).find(t => t.threadId === threadId && t.source === 'thread_open');
    expect(turn).toBeDefined();
    return turn!.id;
  });

  // Missing currentSecret blocks card creation; optional previousSecret is NOT required.
  await finish(blocked, { confirmable_action: [{ action: 'watch_create', summary: 'Push watch', draft: { config: PUSH_CONFIG } }] });
  expect(bot.snapshot().rejected.map(r => r.reason)).toEqual(['watch_secret_missing:PUSH_HMAC_SECRET']);
  expect(Object.values(bot.snapshot().cards)).toEqual([]);
  expect(dryRun).not.toHaveBeenCalled();

  facts = { ...facts, secrets: { QUOTE_KEY: 'in_worker', PUSH_HMAC_SECRET: 'in_worker' } };
  const turn = await bot.input('push-ok', 'Watch Tencent push now', { threadId });
  await finish(turn, { confirmable_action: [{ action: 'watch_create', summary: 'Push watch', draft: { config: PUSH_CONFIG } }] });
  expect(dryRun).not.toHaveBeenCalled();
  const card = Object.values(bot.snapshot().cards).find(c => c.turnId === turn);
  expect(card).toBeDefined();
  expect(card!.watch).toMatchObject({
    version: 1,
    state: 'active',
    config: PUSH_CONFIG,
    preview: { pushPath: '/v1/push/hk-push', vendor: 'hk-alerts', usage: { pushWatchCount: 1, checksPerDay: 0 } },
  });

  await bot.decide(card!.id, 'confirmed');
  await vi.waitFor(async () => { await bot.drain(); expect(bot.snapshot().cards[card!.id]!.conclusion).toBe('succeeded'); });
  expect(run).toHaveBeenCalledTimes(1);
  await finish(hash(['action_result', card!.id]));

  const [watch] = bot.watchRows();
  expect(watch!.config).toEqual(PUSH_CONFIG);

  // Fill the shared push target with existing watches, using peer Bots to stay within the per-Bot limit.
  fixture.ledger.transaction(s => {
    const state = stateOf(s.application);
    const now = Date.now();
    for (let i = 0; i < WATCH_PUSH_FANOUT_MAX - 1; i += 1) {
      const botId = `push-peer-${Math.floor(i / BOT_WATCH_MAX)}`;
      if (i % BOT_WATCH_MAX === 0) {
        state.team.bots[botId] = { ...state.team.bots.main!, id: botId, name: botId, mainBot: false, execution: template(fixture.deviceId, botId) };
        addMainThread(state, botId, now);
      }
      applyWatchWrite(state, botId, { watchId: `peer-watch-${i}`, version: 1, config: PUSH_CONFIG, state: 'active' }, now, () => {}, () => {});
    }
  });
  const over = await bot.input('push-over', 'Create another watch for the same push source', { threadId });
  await finish(over, { confirmable_action: [{ action: 'watch_create', summary: 'Another push watch', draft: { config: PUSH_CONFIG } }] });
  expect(bot.snapshot().rejected.at(-1)).toMatchObject({ reason: 'watch_push_fanout_limit', threadId });
  expect(Object.values(bot.snapshot().cards).some(c => c.turnId === over)).toBe(false);
  expect(dryRun).not.toHaveBeenCalled();

  expect(await bot.recordWatchHits('bind1', [hit(1, watch!.id, { value: 375, previous: null })])).toBe(1);
  await vi.waitFor(() => expect(Object.values(bot.snapshot().turns).filter(t => t.threadId === watch!.threadId)).toHaveLength(1));
  const [hitTurn] = Object.values(bot.snapshot().turns).filter(t => t.threadId === watch!.threadId);
  await running(hitTurn!.id);
  expect(Object.keys(schemaOf(hitTurn!.id).properties!).sort()).toEqual(['ask_user', 'open_thread', 'status_note']);
  expect(hitTurn!.request).toContain('Asia/Hong_Kong');
});
