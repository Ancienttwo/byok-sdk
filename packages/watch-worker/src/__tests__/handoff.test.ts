/**
 * The generation handoff of a template upgrade end to end (ADR-059 D5): the
 * Worker and its hubs (fake Durable Object storage), the Host's inbox reader
 * committing into a K8-like ledger, and the custody role's seal, resume and
 * upgrade against a scripted Cloudflare API whose upload switches the
 * Worker's generation var. Every hit must reach the ledger exactly once.
 */
import { describe, expect, it } from 'vitest';
import type { WatchConfig, WatchInboxHit } from '@byok-sdk/protocol/watch';
import { resumeWatchGeneration, sealWatchGeneration, upgradeWatchTemplate, writeWatch, type WatchWorkerAdmin } from '../custody.js';
import { createWatchInboxReader, generateWatchInboxKey, watchInboxKeyHash, type WatchInboxReader } from '../inbox.js';
import { WATCH_SECRETS, WATCH_VARS } from '../env.js';
import { BINDING_ID, TEMPLATE_DIGEST, TICKER, harness } from '../worker/fake-do.test-support.js';
import { jsonNumberPullChannel } from '../worker/source.js';

const ticker = { descriptor: TICKER, pull: jsonNumberPullChannel({ url: 'https://ticker.example/{pair}', pointer: '/price' }) };
const ORIGIN = `https://byok-watch-${BINDING_ID}.acct.workers.dev`;
const ACCOUNT = '0123456789abcdef0123456789abcdef';
const TEMPLATE = { bytes: new TextEncoder().encode('export default {};'), compatibilityDate: '2026-11-01' };
const MIN = 60_000;
const CONFIG: WatchConfig = {
  title: 'BTC below 100', source: { id: 'ticker', params: { pair: 'BTCUSD' } },
  condition: { op: 'lt', value: 100 }, every: '1m', window: 'source', sustain: 1, cooldown: '15m',
};
const tick = () => new Promise(resolve => setImmediate(resolve));

async function setup() {
  const inboxKey = generateWatchInboxKey();
  const adminKey = generateWatchInboxKey();
  const h = harness([ticker], Date.UTC(2026, 11, 24, 0, 0, 30), {
    [WATCH_SECRETS.inboxKeyHash]: await watchInboxKeyHash(inboxKey),
    [WATCH_SECRETS.adminKeyHash]: await watchInboxKeyHash(adminKey),
  });
  /** Any client's request, sent to the Worker as is. */
  const toWorker = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    return h.request(init?.method ?? 'GET', `${url.pathname}${url.search}`, { key: null, headers: init?.headers as Record<string, string>, body: init?.body ?? undefined });
  }) as typeof fetch;
  const admin: WatchWorkerAdmin = { url: ORIGIN, adminKey, fetch: toWorker };

  /** The Host's ledger: one entry per hit identity, and every commit call. */
  const ledger = new Map<string, WatchInboxHit>();
  const commits: string[] = [];
  const reader = (generation: number): WatchInboxReader => createWatchInboxReader({
    binding: { url: ORIGIN, bindingId: BINDING_ID, generation, templateDigest: TEMPLATE_DIGEST },
    inboxKey,
    fetch: toWorker,
    async commit(hits) {
      for (const hit of hits) {
        const id = `${hit.generation}:${hit.seq}`;
        commits.push(id);
        if (!ledger.has(id)) ledger.set(id, hit);
      }
    },
  });

  /** The Cloudflare API. An upload sets the generation var unless `lost` says it never lands; `answer` false loses its answer. */
  let upload: { lands: boolean; answers: boolean } = { lands: true, answers: true };
  let uploads = 0;
  const cloudflare = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'PUT' && url.endsWith(`/workers/scripts/byok-watch-${BINDING_ID}`)) {
      uploads += 1;
      if (upload.lands) {
        const metadata = JSON.parse((init.body as FormData).get('metadata') as string) as { bindings: Array<{ name: string; text?: string }> };
        h.env[WATCH_VARS.generation] = metadata.bindings.find(b => b.name === WATCH_VARS.generation)!.text;
      }
      if (!upload.answers) throw new Error('connection reset');
      return new Response(JSON.stringify({ success: true, errors: [], messages: [], result: {} }), { status: 200 });
    }
    return new Response(JSON.stringify({ success: false, errors: [{ code: 7003, message: 'no route' }], messages: [], result: null }), { status: 404 });
  }) as typeof fetch;
  const access = { accountId: ACCOUNT, apiToken: 'cfat_ZyX9wVuTsRqPoNmLkJiHgFeDcBa0123456789ab', fetch: cloudflare };
  const upgrade = (generation: number) => upgradeWatchTemplate(access, admin, { bindingId: BINDING_ID, template: TEMPLATE, generation });

  return {
    h, admin, ledger, commits, reader, upgrade,
    get uploads() { return uploads; },
    uploadWill(next: { lands: boolean; answers: boolean }) { upload = next; },
    hubName: (generation: number) => `${BINDING_ID}:${generation}`,
  };
}

/** Moves past the cooldown and produces one hit on the hub of `generation`: a reading above the threshold re-arms, then one below hits. */
async function nextHit(t: Awaited<ReturnType<typeof setup>>, generation: number): Promise<void> {
  t.h.now += 20 * MIN;
  t.h.respondWith(() => Response.json({ price: 101 }));
  await t.h.fire(t.hubName(generation));
  t.h.respondWith(() => Response.json({ price: 99 }));
  await t.h.fire(t.hubName(generation));
}

describe('template upgrade handoff (ADR-059 D5)', () => {
  it('delivers a hit written next to the last empty read exactly once', async () => {
    const t = await setup();
    await writeWatch(t.admin, 'w1', { version: 1, config: CONFIG, state: 'active' });
    const old = t.reader(1);

    // A check is reading when the Host's drain finds the inbox empty.
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    t.h.respondWith(async () => { await gate; return Response.json({ price: 99 }); });
    const firing = t.h.fire();
    await tick();
    expect(await old.drain()).toBe(0);

    // The seal waits for that check, which writes its hit after the empty read.
    let sealed = false;
    const sealing = sealWatchGeneration(t.admin, { generation: 1 }).then(state => { sealed = true; return state; });
    for (let i = 0; i < 1000 && (t.h.state().db.prepare('SELECT sealed FROM meta').get() as { sealed: number }).sealed === 0; i += 1) await tick();
    for (let i = 0; i < 20; i += 1) await tick();
    expect(sealed).toBe(false);
    release();
    await firing;
    expect(await sealing).toEqual({ generation: 1, sealed: true, latestSeq: 1, pending: 1 });

    // Sealed: no new check, and no switch while the late hit is unacknowledged.
    t.h.now += 10 * MIN;
    await t.h.hub().alarm();
    expect(t.h.calls).toHaveLength(1);
    await expect(t.upgrade(2)).rejects.toMatchObject({ code: 'generation_not_drained' });
    expect(t.uploads).toBe(0);

    // The final drain commits and acks it; only then does the switch go through.
    expect(await old.drain()).toBe(1);
    expect(await t.upgrade(2)).toMatchObject({ generation: 2 });
    expect(t.h.env[WATCH_VARS.generation]).toBe('2');
    await expect(old.drain()).rejects.toMatchObject({ code: 'watch_inbox_generation_mismatch' });

    // A late alarm of the old hub checks nothing and only now cleans up.
    await t.h.hub().alarm();
    expect(t.h.calls).toHaveLength(1);
    expect(t.h.state().db.prepare('SELECT COUNT(*) AS n FROM watches').get()).toEqual({ n: 0 });

    // The role rewrites the ledger's watches into generation 2, whose hits have their own identity.
    await writeWatch(t.admin, 'w1', { version: 1, config: CONFIG, state: 'active' });
    t.h.respondWith(() => Response.json({ price: 98 }));
    expect(t.h.state(t.hubName(2)).alarm).toBeNull();
    await resumeWatchGeneration(t.admin, { generation: 2 });
    await t.h.fire(t.hubName(2));
    expect(await t.reader(2).drain()).toBe(1);
    expect([...t.ledger.keys()]).toEqual(['1:1', '2:1']);
    expect(t.commits).toEqual(['1:1', '2:1']);
    expect(t.ledger.get('1:1')!.value).toBe(99);
  });

  it('recovers from an interrupted deploy and delivers every hit exactly once when it is retried', async () => {
    const t = await setup();
    await writeWatch(t.admin, 'w1', { version: 1, config: CONFIG, state: 'active' });
    const old = t.reader(1);
    t.h.respondWith(() => Response.json({ price: 99 }));
    await t.h.fire();

    // Attempt 1: sealed and drained, but the upload never lands.
    await sealWatchGeneration(t.admin, { generation: 1 });
    expect(await old.drain()).toBe(1);
    t.uploadWill({ lands: false, answers: false });
    await expect(t.upgrade(2)).rejects.toMatchObject({ code: 'cloudflare_unreachable' });
    expect(t.h.env[WATCH_VARS.generation]).toBe('1');

    // Recovery: the old generation resumes and keeps checking and delivering.
    expect(await resumeWatchGeneration(t.admin, { generation: 1 })).toEqual({ generation: 1, sealed: false, latestSeq: 1, pending: 0 });
    expect(t.h.state().alarm).not.toBeNull();
    await nextHit(t, 1);
    expect(await old.drain()).toBe(1);

    // Attempt 2: the upload lands but its answer is lost.
    await nextHit(t, 1);
    await sealWatchGeneration(t.admin, { generation: 1 });
    expect(await old.drain()).toBe(1);
    t.uploadWill({ lands: true, answers: false });
    await expect(t.upgrade(2)).rejects.toMatchObject({ code: 'cloudflare_unreachable' });
    expect(t.h.env[WATCH_VARS.generation]).toBe('2');
    // Resuming generation 1 is refused: the Worker already serves generation 2.
    await expect(resumeWatchGeneration(t.admin, { generation: 1 })).rejects.toMatchObject({ code: 'generation_mismatch' });

    // Attempt 3 finishes the switch by uploading again.
    t.uploadWill({ lands: true, answers: true });
    expect(await t.upgrade(2)).toMatchObject({ generation: 2 });
    expect(t.uploads).toBe(3);
    await writeWatch(t.admin, 'w1', { version: 1, config: CONFIG, state: 'active' });
    await resumeWatchGeneration(t.admin, { generation: 2 });
    t.h.respondWith(() => Response.json({ price: 97 }));
    await t.h.fire(t.hubName(2));
    expect(await t.reader(2).drain()).toBe(1);

    expect([...t.ledger.keys()]).toEqual(['1:1', '1:2', '1:3', '2:1']);
    expect(t.commits).toEqual(['1:1', '1:2', '1:3', '2:1']);
    // The old hub was sealed and drained before the switch, so nothing of it is left behind.
    await t.h.hub().alarm();
    expect(t.h.state().db.prepare('SELECT COUNT(*) AS n FROM inbox').get()).toEqual({ n: 0 });
  });
});
