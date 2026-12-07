import { describe, expect, it } from 'vitest';
import {
  WATCH_CHECKS_PER_ALARM,
  WATCH_INBOX_PER_WATCH,
  WATCH_PUSH_MAX_CLOCK_SKEW_SEC_DEFAULT,
  WATCH_PUSH_REPLAY_WINDOW_SEC_DEFAULT,
  parseWatchDryRunResult,
  parseWatchInboxAckResult,
  parseWatchInboxPage,
  parseWatchStatus,
  type WatchConfig,
  type WatchPullConfig,
  type WatchSourceDescriptor,
} from '@byok-sdk/protocol/watch';
import { WATCH_SECRETS } from '../env';
import { ADMIN_KEY, CLOSE, INBOX_KEY, KEYED, QUOTE, TICKER, fakeSocket, harness, hkt } from './fake-do.test-support';
import { WATCH_HUB_ROWS_MAX } from './hub';
import { jsonNumberSource } from './source';

const quote = jsonNumberSource(QUOTE, { url: 'https://quotes.example/v1/{symbol}', pointer: '/price' });
const close = jsonNumberSource(CLOSE, { url: 'https://quotes.example/close/{symbol}', pointer: '/price' });
const ticker = jsonNumberSource(TICKER, { url: 'https://ticker.example/{pair}', pointer: '/price' });
const keyed = jsonNumberSource(KEYED, { url: 'https://keyed.example/{pair}', pointer: '/price', secretHeader: { header: 'x-api-key', secret: 'QUOTE_API_KEY' } });
const SOURCES = [quote, close, ticker, keyed];
const MIN = 60_000;

function quoteConfig(overrides: Partial<WatchPullConfig> = {}): WatchPullConfig {
  return {
    title: 'Tencent below 380', source: { id: 'hk-quote', params: { symbol: '00700' } },
    condition: { op: 'lt', value: 380 }, every: '5m', window: 'source', sustain: 1, cooldown: '15m', ...overrides,
  };
}
function tickerConfig(overrides: Partial<WatchPullConfig> = {}): WatchPullConfig {
  return {
    title: 'BTC below 100', source: { id: 'ticker', params: { pair: 'BTCUSD' } },
    condition: { op: 'lt', value: 100 }, every: '1m', window: 'source', sustain: 1, cooldown: '15m', ...overrides,
  };
}
const put = (version: number, config: WatchConfig, state: 'active' | 'paused' = 'active') => ({ version, config, state });

describe('Signed push configuration admission (ADR-063)', () => {
  const descriptor: WatchSourceDescriptor = {
    ...TICKER, secrets: ['ALERT_KEY'],
    channel: {
      mode: 'signed_vendor_push', vendor: 'ticker-alerts',
      auth: { scheme: 'hmac-sha256', currentSecret: 'ALERT_KEY' }, eventIdStrategy: 'vendor_event_id',
      replayWindowSec: WATCH_PUSH_REPLAY_WINDOW_SEC_DEFAULT, maxClockSkewSec: WATCH_PUSH_MAX_CLOCK_SKEW_SEC_DEFAULT,
    },
  };
  const read = () => { throw new Error('push source was read'); };
  const config: WatchConfig = {
    title: 'BTC below 100', source: { id: 'ticker', params: { pair: 'BTCUSD' } },
    condition: { op: 'lt', value: 100 }, sustain: 1, cooldown: '15m',
  };

  it('admits 32 matching rows and rejects the next write without arming an alarm', async () => {
    const h = harness([{ descriptor, read }], hkt('2026-12-24', '10:02'));
    for (let i = 0; i < 32; i += 1) {
      const result = await h.put(`w${i}`, put(1, config, i === 0 ? 'paused' : 'active'));
      expect(result.status).toBe(200);
      expect(result.body.nextCheckAt).toBeNull();
    }
    expect(h.state().alarm).toBeNull();
    expect((await h.put('w0', put(2, config, 'paused'))).status).toBe(200);
    expect((await h.put('other', put(1, { ...config, source: { id: 'ticker', params: { pair: 'ETHUSD' } } }))).status).toBe(200);
    expect(await h.put('overflow', put(1, config))).toMatchObject({ status: 409, body: { error: 'watch_push_fanout_limit' } });
  });

  it('rejects a push dry run before reading the source', async () => {
    const h = harness([{ descriptor, read }], hkt('2026-12-24', '10:02'));
    expect(await h.call('POST', '/v1/dry-run', { body: { config } })).toMatchObject({
      status: 400, body: { error: 'watch_dry_run_unsupported' },
    });
  });
});

describe('WatchHub alarm scheduling (ADR-059 D4)', () => {
  it('sets the alarm only while a watch is due and deletes it when idle', async () => {
    const h = harness(SOURCES, hkt('2026-12-24', '10:02'));
    expect(h.state().alarm).toBeNull();
    const created = await h.put('w1', put(1, quoteConfig()));
    expect(created.status).toBe(200);
    expect(created.body.nextCheckAt).toBe(hkt('2026-12-24', '10:05'));
    expect(h.state().alarm).toBe(hkt('2026-12-24', '10:05'));

    expect((await h.put('w1', put(1, quoteConfig(), 'paused'))).body.nextCheckAt).toBeNull();
    expect(h.state().alarm).toBeNull();
    await h.put('w1', put(1, quoteConfig()));
    expect(h.state().alarm).toBe(hkt('2026-12-24', '10:05'));
    expect((await h.remove('w1')).status).toBe(204);
    expect(h.state().alarm).toBeNull();
    expect(h.calls).toHaveLength(0);
  });

  it(`runs at most ${WATCH_CHECKS_PER_ALARM} checks per alarm and re-alarms at once for the rest`, async () => {
    const start = Date.UTC(2026, 11, 24, 0, 0, 30);
    const h = harness(SOURCES, start);
    for (let i = 0; i < 45; i += 1) await h.put(`w${i}`, put(1, tickerConfig({ source: { id: 'ticker', params: { pair: `P${i}` } } })));
    const due = Date.UTC(2026, 11, 24, 0, 1);
    expect(h.state().alarm).toBe(due);

    await h.fire();
    expect(h.calls).toHaveLength(WATCH_CHECKS_PER_ALARM);
    expect(h.state().alarm).toBe(due);
    await h.fire();
    expect(h.calls).toHaveLength(45);
    expect(h.state().alarm).toBe(due + MIN);
    const status = parseWatchStatus((await h.status()).body);
    expect(status.usage.checks).toBe(45);
    expect(status.usage.alarms).toBe(2);
    expect(status.watches.every(w => w.lastCheckedAt === due && w.nextCheckAt === due + MIN)).toBe(true);
  });

  it('skips the lunch break, weekends and listed holidays', async () => {
    const h = harness(SOURCES, hkt('2026-12-24', '11:57'));
    await h.put('w1', put(1, quoteConfig({ condition: { op: 'gt', value: 1000 } })));
    expect(h.state().alarm).toBe(hkt('2026-12-24', '12:00'));
    await h.fire();
    expect(h.state().alarm).toBe(hkt('2026-12-24', '13:00'));
    await h.fire();
    expect(h.state().alarm).toBe(hkt('2026-12-24', '13:05'));

    // Thursday's last check; Friday 25th is a holiday, then the weekend.
    h.now = hkt('2026-12-24', '15:56');
    await h.put('w1', put(1, quoteConfig({ condition: { op: 'gt', value: 1000 } }), 'paused'));
    await h.put('w1', put(1, quoteConfig({ condition: { op: 'gt', value: 1000 } })));
    expect(h.state().alarm).toBe(hkt('2026-12-24', '16:00'));
    await h.fire();
    expect(h.state().alarm).toBe(hkt('2026-12-28', '09:30'));
    expect(h.calls).toHaveLength(3);
  });

  it('stops with calendar_expired when the holiday table runs out', async () => {
    const h = harness(SOURCES, hkt('2026-12-31', '15:57'));
    await h.put('w1', put(1, quoteConfig({ condition: { op: 'gt', value: 1000 } })));
    expect(h.state().alarm).toBe(hkt('2026-12-31', '16:00'));
    await h.fire();
    let [row] = parseWatchStatus((await h.status()).body).watches;
    expect(row).toMatchObject({ health: 'calendar_expired', nextCheckAt: null, lastCheckedAt: hkt('2026-12-31', '16:00') });
    expect(h.state().alarm).toBeNull();

    h.now = hkt('2027-01-04', '10:00');
    await h.put('w2', put(1, quoteConfig()));
    [, row] = parseWatchStatus((await h.status()).body).watches;
    expect(row).toMatchObject({ watchId: 'w2', health: 'calendar_expired', nextCheckAt: null });
    expect(h.state().alarm).toBeNull();
  });

  it('checks a daily source once per trading day, after its release', async () => {
    const h = harness(SOURCES, hkt('2026-12-24', '10:00'));
    await h.put('d1', put(1, { ...quoteConfig({ source: { id: 'hk-close', params: { symbol: '00700' } } }), every: 'release' }));
    expect(h.state().alarm).toBe(hkt('2026-12-24', '18:00'));
    await h.fire();
    expect(h.calls.map(c => c.url)).toEqual(['https://quotes.example/close/00700']);
    expect(h.state().alarm).toBe(hkt('2026-12-28', '18:00'));
  });
});

describe('WatchHub checks and the inbox (ADR-059 D2, D5, D6)', () => {
  it('records a failed read on the row without touching the condition state', async () => {
    const h = harness(SOURCES, Date.UTC(2026, 11, 24, 0, 0, 30));
    await h.put('w1', put(1, tickerConfig({ condition: { op: 'crosses', value: 100, direction: 'down' } })));
    h.respondWith(() => Response.json({ price: 120 }));
    await h.fire();
    h.respondWith(() => new Response('nope', { status: 502 }));
    await h.fire();
    const [row] = parseWatchStatus((await h.status()).body).watches;
    expect(row).toMatchObject({ health: 'source_error', lastError: 'source_http_error', lastValue: 120, nextCheckAt: Date.UTC(2026, 11, 24, 0, 3) });
    // The armed state from the 120 reading survived the failure: the next reading below fires.
    h.respondWith(() => Response.json({ price: 99 }));
    await h.fire();
    const page = parseWatchInboxPage((await h.inbox()).body, 0);
    expect(page.hits.map(x => [x.value, x.previous])).toEqual([[99, 120]]);
    expect(parseWatchStatus((await h.status()).body).watches[0]).toMatchObject({ health: 'ok', lastError: null });
  });

  it(`stops a watch at ${WATCH_INBOX_PER_WATCH} pending hits with inbox_full and resumes it after an ack`, async () => {
    const h = harness(SOURCES, Date.UTC(2026, 11, 24, 0, 0, 30));
    await h.put('w1', put(1, tickerConfig({ every: '5m' })));
    h.respondWith((_, n) => Response.json({ price: n % 2 === 1 ? 99 : 101 }));
    for (let i = 0; i < 2000 && h.state().alarm !== null; i += 1) await h.fire();
    const stopped = parseWatchStatus((await h.status()).body).watches[0]!;
    expect(stopped).toMatchObject({ health: 'inbox_full', nextCheckAt: null, pendingHits: WATCH_INBOX_PER_WATCH });
    expect(h.state().alarm).toBeNull();

    const page = parseWatchInboxPage((await h.inbox()).body, 0);
    expect(page.hits.map(x => x.seq)).toEqual(Array.from({ length: 16 }, (_, i) => i + 1));
    expect(page).toMatchObject({ bindingId: 'bind0001', generation: 1, latestSeq: 16 });
    expect(page.hits.every(x => x.generation === 1 && x.watchId === 'w1' && x.version === 1)).toBe(true);

    const acked = parseWatchInboxAckResult((await h.ack(16)).body);
    expect(acked).toEqual({ through: 16, pending: 0 });
    const resumed = parseWatchStatus((await h.status()).body).watches[0]!;
    expect(resumed.health).toBe('ok');
    expect(resumed.nextCheckAt).toBeGreaterThan(h.now);
    expect(h.state().alarm).toBe(resumed.nextCheckAt);
  });

  it('acks idempotently and keeps seqs monotonic after the inbox drained', async () => {
    const h = harness(SOURCES, Date.UTC(2026, 11, 24, 0, 0, 30));
    await h.put('w1', put(1, tickerConfig()));
    h.respondWith(() => Response.json({ price: 99 }));
    await h.fire();
    expect((await h.inbox()).body.latestSeq).toBe(1);
    expect((await h.ack(1)).body).toEqual({ through: 1, pending: 0 });
    const before = h.dump();
    expect((await h.ack(1)).body).toEqual({ through: 1, pending: 0 });
    expect(h.dump()).toBe(before);
    expect((await h.ack(2)).status).toBe(400);

    h.respondWith(() => Response.json({ price: 101 }));
    await h.fire();
    h.now += 20 * MIN;
    h.respondWith(() => Response.json({ price: 98 }));
    await h.put('w1', put(1, tickerConfig(), 'paused'));
    await h.put('w1', put(1, tickerConfig()));
    await h.fire();
    const page = parseWatchInboxPage((await h.inbox(1)).body, 1);
    expect(page.hits.map(x => [x.seq, x.value, x.previous])).toEqual([[2, 98, 101]]);
    expect(page.latestSeq).toBe(2);
  });

  it('rings the doorbell with latestSeq only, after an alarm that inserted hits', async () => {
    const h = harness(SOURCES, Date.UTC(2026, 11, 24, 0, 0, 30));
    const socket = fakeSocket();
    h.state().acceptWebSocket(socket);
    await h.put('w1', put(1, tickerConfig()));
    h.respondWith(() => Response.json({ price: 101 }));
    await h.fire();
    expect(socket.sent).toEqual([]);
    h.respondWith(() => Response.json({ price: 99 }));
    await h.fire();
    expect(socket.sent).toEqual(['{"latestSeq":1}']);
  });

  it('keeps the pending hits of a deleted watch', async () => {
    const h = harness(SOURCES, Date.UTC(2026, 11, 24, 0, 0, 30));
    await h.put('w1', put(1, tickerConfig()));
    h.respondWith(() => Response.json({ price: 99 }));
    await h.fire();
    expect((await h.remove('w1')).status).toBe(204);
    expect((await h.remove('w1')).status).toBe(204);
    expect(parseWatchStatus((await h.status()).body).watches).toEqual([]);
    const page = parseWatchInboxPage((await h.inbox()).body, 0);
    expect(page.hits).toHaveLength(1);
    expect(page.hits[0]).toMatchObject({ watchId: 'w1', version: 1, value: 99 });
    expect((await h.ack(1)).body).toEqual({ through: 1, pending: 0 });
  });

  it('drops a reading whose watch changed while the read was in flight', async () => {
    const h = harness(SOURCES, Date.UTC(2026, 11, 24, 0, 0, 30));
    await h.put('w1', put(1, tickerConfig()));
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    h.respondWith(async () => { await gate; return Response.json({ price: 99 }); });
    const firing = h.fire();
    await new Promise(resolve => setImmediate(resolve));
    await h.put('w1', put(1, tickerConfig(), 'paused'));
    release();
    await firing;
    expect(parseWatchStatus((await h.status()).body).watches[0]).toMatchObject({ state: 'paused', lastCheckedAt: null, nextCheckAt: null });
    expect((await h.inbox()).body.hits).toEqual([]);
    expect(h.state().alarm).toBeNull();
  });
});

describe('WatchHub generations (ADR-059 D5)', () => {
  const tick = () => new Promise(resolve => setImmediate(resolve));
  /** Waits until the hub has stored its seal, so the seal request is past the Worker's key check and inside the hub. */
  const sealStored = async (h: ReturnType<typeof harness>) => {
    for (let i = 0; i < 1000 && (h.state().db.prepare('SELECT sealed FROM meta').get() as { sealed: number }).sealed === 0; i += 1) await tick();
  };

  it('seals: no alarm and no new check, rows still writable; resume checks again from the kept due times', async () => {
    const h = harness(SOURCES, Date.UTC(2026, 11, 24, 0, 0, 30));
    await h.put('w1', put(1, tickerConfig()));
    const due = Date.UTC(2026, 11, 24, 0, 1);
    expect(h.state().alarm).toBe(due);
    expect(await h.seal(1)).toEqual({ status: 200, body: { generation: 1, sealed: true, latestSeq: 0, pending: 0 } });
    expect(h.state().alarm).toBeNull();
    expect((await h.seal(1)).body).toEqual({ generation: 1, sealed: true, latestSeq: 0, pending: 0 });
    expect((await h.put('w2', put(1, tickerConfig({ source: { id: 'ticker', params: { pair: 'ETHUSD' } } })))).status).toBe(200);
    expect(h.state().alarm).toBeNull();
    h.now = due + 5 * MIN;
    await h.hub().alarm();
    expect(h.calls).toHaveLength(0);
    expect(h.state().alarm).toBeNull();

    expect((await h.resume(1)).body).toEqual({ generation: 1, sealed: false, latestSeq: 0, pending: 0 });
    expect(h.state().alarm).toBe(due);
    h.respondWith(() => Response.json({ price: 99 }));
    await h.fire();
    expect(h.calls).toHaveLength(2);
    expect(parseWatchInboxPage((await h.inbox()).body, 0).hits.map(x => x.watchId)).toEqual(['w1', 'w2']);
  });

  it('lets a check already reading at the seal commit its hit before the seal answers', async () => {
    const h = harness(SOURCES, Date.UTC(2026, 11, 24, 0, 0, 30));
    await h.put('w1', put(1, tickerConfig()));
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    h.respondWith(async () => { await gate; return Response.json({ price: 99 }); });
    const socket = fakeSocket();
    h.state().acceptWebSocket(socket);
    const firing = h.fire();
    await tick();
    let answered = false;
    const sealing = h.seal(1).then(r => { answered = true; return r; });
    await sealStored(h);
    for (let i = 0; i < 20; i += 1) await tick();
    expect(answered).toBe(false);
    release();
    await firing;
    expect((await sealing).body).toEqual({ generation: 1, sealed: true, latestSeq: 1, pending: 1 });
    expect(socket.sent).toEqual(['{"latestSeq":1}']);
    expect(h.state().alarm).toBeNull();
    expect((await h.ack(1)).body).toEqual({ through: 1, pending: 0 });
    expect((await h.seal(1)).body).toEqual({ generation: 1, sealed: true, latestSeq: 1, pending: 0 });
  });

  it('answers a seal or resume naming another generation with its own state and changes nothing', async () => {
    const h = harness(SOURCES, Date.UTC(2026, 11, 24, 0, 0, 30));
    await h.put('w1', put(1, tickerConfig()));
    const before = h.dump();
    expect((await h.seal(2)).body).toEqual({ generation: 1, sealed: false, latestSeq: 0, pending: 0 });
    expect((await h.resume(2)).body).toEqual({ generation: 1, sealed: false, latestSeq: 0, pending: 0 });
    expect(h.dump()).toBe(before);
    expect(h.state().alarm).toBe(Date.UTC(2026, 11, 24, 0, 1));
    expect(await h.call('POST', '/v1/generation/seal', { key: ADMIN_KEY, body: { generation: 0 } })).toMatchObject({ status: 400, body: { error: 'bad_request' } });
  });

  it('cleans up a sealed and drained hub after the switch, and never checks it again', async () => {
    const h = harness(SOURCES, hkt('2026-12-24', '10:02'));
    await h.put('w1', put(1, quoteConfig()));
    await h.seal(1);
    const old = h.state();
    // cloudflare_upgrade_template redeploys with the next generation; the vars of every instance change with it.
    h.env['BYOK_WATCH_GENERATION'] = '2';
    h.now = hkt('2026-12-24', '10:05');
    await h.hub().alarm();
    expect(h.calls).toHaveLength(0);
    expect(old.alarm).toBeNull();
    expect(old.db.prepare('SELECT COUNT(*) AS n FROM watches').get()).toEqual({ n: 0 });
    // The Worker now routes to the generation 2 hub, which starts empty.
    const status = await h.status();
    expect(status.body.generation).toBe(2);
    expect(status.body.watches).toEqual([]);
    expect(h.gets.at(-1)).toBe(`${h.env['BYOK_WATCH_BINDING_ID']}:2`);
  });

  it('keeps every row of a hub switched away from without seal and drain, and serves it again when its generation returns', async () => {
    const h = harness(SOURCES, Date.UTC(2026, 11, 24, 0, 0, 30));
    await h.put('w1', put(1, tickerConfig()));
    h.respondWith(() => Response.json({ price: 99 }));
    await h.fire();
    const old = h.state();
    h.env['BYOK_WATCH_GENERATION'] = '2';
    old.alarm = Date.UTC(2026, 11, 24, 0, 2);
    h.now = Date.UTC(2026, 11, 24, 0, 2);
    await h.hub().alarm();
    expect(h.calls).toHaveLength(1);
    expect(old.alarm).toBeNull();
    expect(old.db.prepare('SELECT COUNT(*) AS n FROM watches').get()).toEqual({ n: 1 });
    expect(old.db.prepare('SELECT COUNT(*) AS n FROM inbox').get()).toEqual({ n: 1 });
    // Redeploying generation 1 recovers the hub with its unacknowledged hit.
    h.env['BYOK_WATCH_GENERATION'] = '1';
    const page = parseWatchInboxPage((await h.inbox()).body, 0);
    expect(page).toMatchObject({ generation: 1, latestSeq: 1 });
    expect(page.hits.map(x => x.value)).toEqual([99]);
  });
});

describe('WatchHub admin writes (ADR-059 D1, D5)', () => {
  it('refuses stale versions and a changed config under the same version', async () => {
    const h = harness(SOURCES, Date.UTC(2026, 11, 24, 0, 0, 30));
    expect((await h.put('w1', put(2, tickerConfig()))).status).toBe(200);
    expect(await h.put('w1', put(1, tickerConfig()))).toMatchObject({ status: 409, body: { error: 'version_stale' } });
    expect(await h.put('w1', put(2, tickerConfig({ title: 'Other' })))).toMatchObject({ status: 409, body: { error: 'version_stale' } });
    h.respondWith(() => Response.json({ price: 150 }));
    await h.fire();
    expect(parseWatchStatus((await h.status()).body).watches[0]!.lastValue).toBe(150);
    // A same-version state change keeps the run state; a new version resets it.
    await h.put('w1', put(2, tickerConfig(), 'paused'));
    await h.put('w1', put(2, tickerConfig()));
    expect(parseWatchStatus((await h.status()).body).watches[0]!.lastValue).toBe(150);
    const next = await h.put('w1', put(3, tickerConfig({ title: 'Other' })));
    expect(next.body).toMatchObject({ version: 3, lastValue: null, lastCheckedAt: null, health: 'ok' });
  });

  it('refuses invalid configs with the checkWatchConfig code and malformed bodies', async () => {
    const h = harness(SOURCES, Date.UTC(2026, 11, 24, 0, 0, 30));
    expect(await h.put('w1', put(1, { ...tickerConfig(), source: { id: 'nope', params: {} } }))).toMatchObject({ status: 400, body: { error: 'watch_source_unknown' } });
    expect(await h.put('w1', put(1, tickerConfig({ every: '1d', window: { from: '09:00', to: '08:00' } })))).toMatchObject({ status: 400, body: { error: 'watch_window_invalid' } });
    expect(await h.put('w1', { version: 0, config: tickerConfig(), state: 'active' })).toMatchObject({ status: 400, body: { error: 'bad_request' } });
    expect(await h.put('w1', { version: 1, config: tickerConfig(), state: 'active', extra: 1 })).toMatchObject({ status: 400, body: { error: 'bad_request' } });
    expect((await h.call('PUT', '/v1/watches/bad.id', { key: ADMIN_KEY, body: put(1, tickerConfig()) })).status).toBe(404);
  });

  it(`refuses a watch past ${WATCH_HUB_ROWS_MAX} rows`, async () => {
    const h = harness(SOURCES, Date.UTC(2026, 11, 24, 0, 0, 30));
    for (let i = 0; i < WATCH_HUB_ROWS_MAX; i += 1) await h.put(`w${i}`, put(1, tickerConfig(), 'paused'));
    expect(await h.put('extra', put(1, tickerConfig(), 'paused'))).toMatchObject({ status: 409, body: { error: 'watch_limit' } });
    expect((await h.put('w0', put(2, tickerConfig()))).status).toBe(200);
  });
});

describe('Worker routes and keys (ADR-059 D6)', () => {
  it('lets the inbox key reach only the Host routes and the admin key only the watch writes', async () => {
    const h = harness(SOURCES, Date.UTC(2026, 11, 24, 0, 0, 30));
    const body = put(1, tickerConfig());
    expect(await h.call('PUT', '/v1/watches/w1', { key: INBOX_KEY, body })).toMatchObject({ status: 401, body: { error: 'unauthorized' } });
    expect(await h.call('DELETE', '/v1/watches/w1', { key: INBOX_KEY })).toMatchObject({ status: 401, body: { error: 'unauthorized' } });
    for (const path of ['/v1/generation/seal', '/v1/generation/resume']) {
      expect(await h.call('POST', path, { key: INBOX_KEY, body: { generation: 1 } })).toMatchObject({ status: 401, body: { error: 'unauthorized' } });
    }
    for (const [method, path] of [['GET', '/v1/inbox'], ['POST', '/v1/inbox/ack'], ['GET', '/v1/status'], ['POST', '/v1/dry-run'], ['GET', '/v1/doorbell']] as const) {
      expect(await h.call(method, path, { key: ADMIN_KEY, body: method === 'POST' ? {} : undefined })).toMatchObject({ status: 401, body: { error: 'unauthorized' } });
      expect((await h.call(method, path, { key: null, body: method === 'POST' ? {} : undefined })).status).toBe(401);
      expect((await h.call(method, path, { key: `${INBOX_KEY}x`, body: method === 'POST' ? {} : undefined })).status).toBe(401);
    }
    expect((await h.call('GET', '/v1/status', { headers: { authorization: `Basic ${INBOX_KEY}` }, key: null })).status).toBe(401);
    expect(h.gets).toEqual([]);
    expect((await h.call('GET', '/v1/status')).status).toBe(200);
    expect((await h.put('w1', body)).status).toBe(200);
    expect(h.gets).toEqual(['bind0001:1', 'bind0001:1']);
  });

  it('answers unknown routes, wrong methods and a missing deployment', async () => {
    const h = harness(SOURCES, Date.UTC(2026, 11, 24, 0, 0, 30));
    expect(await h.call('GET', '/v1/nope')).toMatchObject({ status: 404, body: { error: 'not_found' } });
    expect(await h.call('POST', '/v1/status')).toMatchObject({ status: 405, body: { error: 'method_not_allowed' } });
    expect(await h.call('GET', '/v1/inbox?after=-1')).toMatchObject({ status: 400, body: { error: 'bad_request' } });
    const broken = harness(SOURCES, Date.UTC(2026, 11, 24), { [WATCH_SECRETS.adminKeyHash]: undefined });
    expect(await broken.call('GET', '/v1/status')).toMatchObject({ status: 503, body: { error: 'not_configured' } });
  });

  it('reports status in the watch-inbox.v1 shape with UTC-day counters', async () => {
    const h = harness(SOURCES, Date.UTC(2026, 11, 24, 23, 58, 30));
    await h.put('w1', put(1, tickerConfig()));
    await h.fire();
    const today = parseWatchStatus((await h.status()).body);
    expect(today).toMatchObject({ templateDigest: 'a'.repeat(64), bindingId: 'bind0001', generation: 1, day: '2026-12-24' });
    expect(today.usage.checks).toBe(1);
    expect(today.usage.rowWrites).toBeGreaterThan(0);
    h.now = Date.UTC(2026, 11, 25, 0, 0, 10);
    expect(parseWatchStatus((await h.status()).body)).toMatchObject({ day: '2026-12-25', usage: { checks: 0, rowWrites: 0, alarms: 0 } });
    await h.fire();
    expect(parseWatchStatus((await h.status()).body).usage).toMatchObject({ checks: 1, alarms: 1 });
  });
});

describe('POST /v1/dry-run (ADR-059 D9)', () => {
  it('reads once in the Worker and never touches the Durable Object', async () => {
    const h = harness(SOURCES, hkt('2026-12-24', '10:02'));
    h.respondWith(() => Response.json({ price: 370 }));
    const ok = await h.call('POST', '/v1/dry-run', { body: { config: quoteConfig() } });
    expect(ok.status).toBe(200);
    expect(parseWatchDryRunResult(ok.body)).toEqual({ ok: true, value: 370, asOf: h.now, checkedAt: h.now, satisfied: true, nextCheckAt: hkt('2026-12-24', '10:05') });
    const crosses = await h.call('POST', '/v1/dry-run', { body: { config: quoteConfig({ condition: { op: 'crosses', value: 380, direction: 'down' } }) } });
    expect(crosses.body.satisfied).toBe(false);
    expect(h.calls).toHaveLength(2);
    expect(h.gets).toEqual([]);
  });

  it('answers failures as a 200 result body', async () => {
    const h = harness(SOURCES, hkt('2026-12-24', '10:02'));
    h.respondWith(() => new Response('down', { status: 503 }));
    expect((await h.call('POST', '/v1/dry-run', { body: { config: quoteConfig() } })).body).toMatchObject({ ok: false, code: 'source_http_error' });
    expect((await h.call('POST', '/v1/dry-run', { body: { config: { ...quoteConfig(), source: { id: 'x', params: {} } } } })).body).toMatchObject({ ok: false, code: 'watch_source_unknown' });
    const keyedConfig = tickerConfig({ source: { id: 'keyed', params: { pair: 'BTCUSD' } } });
    expect((await h.call('POST', '/v1/dry-run', { body: { config: keyedConfig } })).body).toMatchObject({ ok: false, code: 'secret_missing' });
    h.now = hkt('2027-01-04', '10:00');
    const expired = await h.call('POST', '/v1/dry-run', { body: { config: quoteConfig() } });
    expect(parseWatchDryRunResult(expired.body)).toMatchObject({ ok: false, code: 'calendar_expired' });
    expect(h.calls).toHaveLength(1);
    expect((await h.call('POST', '/v1/dry-run', { body: 'not json' })).status).toBe(400);
    expect(h.gets).toEqual([]);
  });

  it('sends a declared data secret to the declared host only', async () => {
    const h = harness(SOURCES, hkt('2026-12-24', '10:02'), { QUOTE_API_KEY: 'k-123' });
    h.respondWith(() => Response.json({ price: 5 }));
    const keyedConfig = tickerConfig({ source: { id: 'keyed', params: { pair: 'BTC/USD?x' } } });
    expect((await h.call('POST', '/v1/dry-run', { body: { config: keyedConfig } })).body).toMatchObject({ ok: true, value: 5 });
    expect(h.calls[0]!.url).toBe('https://keyed.example/BTC%2FUSD%3Fx');
    expect(h.calls[0]!.headers.get('x-api-key')).toBe('k-123');
  });

  it('registers zero-wake ping/pong auto-response and evicts prior doorbell sockets with 4409 REPLACED', async () => {
    const g = globalThis as Record<string, unknown>;
    const prevAutoPair = g.WebSocketRequestResponsePair;
    const prevWsPair = g.WebSocketPair;
    class FakeAutoPair { constructor(readonly request: string, readonly response: string) {} }
    class FakeWsPair { 0 = fakeSocket(); 1 = fakeSocket(); }
    g.WebSocketRequestResponsePair = FakeAutoPair;
    g.WebSocketPair = FakeWsPair;
    try {
      const h = harness(SOURCES, Date.UTC(2026, 11, 24, 0, 0, 30));
      const state = h.state();
      expect(state.autoResponse).toEqual({ request: '{"type":"ping"}', response: '{"type":"pong"}' });

      const prior = fakeSocket();
      state.acceptWebSocket(prior);
      // Force hub initialization and upgrade directly against the DO (Node's Response forbids status 101,
      // so test that #doorbell closes `prior` with 4409 REPLACED right before constructing the 101 Response).
      await h.status();
      await h.hub().fetch(new Request('https://hub/v1/doorbell', { headers: { upgrade: 'websocket' } })).catch(() => undefined);
      expect(prior.closed).toEqual({ code: 4409, reason: 'REPLACED' });
      expect(state.getWebSockets()).toHaveLength(1);
      expect(state.getWebSockets()[0]).not.toBe(prior);
    } finally {
      if (prevAutoPair === undefined) delete g.WebSocketRequestResponsePair; else g.WebSocketRequestResponsePair = prevAutoPair;
      if (prevWsPair === undefined) delete g.WebSocketPair; else g.WebSocketPair = prevWsPair;
    }
  });
});
