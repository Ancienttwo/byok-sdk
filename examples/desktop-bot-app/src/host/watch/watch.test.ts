import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InMemorySecretStore } from '@byok-sdk/keys';
import type { CardStart, Watch, WatchState } from '@byok-sdk/bot-collaboration/host-kit';
import { checkWatchCatalog, watchManagedSecrets, type WatchConfig, type WatchInboxHit, type WatchSourceDescriptor } from '@byok-sdk/protocol/watch';
import { watchTemplateDigest, type WatchTemplate } from '@byok-sdk/watch-worker/custody';
import { runCustody } from '../../custody/child.ts';
import { credentialEntry, ADMIN_KEY_ENTRY, WATCH_CREDENTIAL_NAMESPACE, type CloudflareCustodyRequest } from '../../watch/custody/protocol.ts';
import { parseCloudflareCustodyRequest, runCloudflareCustody, runCloudflareCustodyCommand } from '../../watch/custody/role.ts';
import { WATCH_CATALOG } from '../../watch/sources.ts';
import { hostOffer, type ConversationWatches } from '../k8/conversation.ts';
import { watchBindingFile, watchBindingStore, type ConnectedBinding } from './binding.ts';
import type { AskCustody } from './custody-process.ts';
import { CLOUDFLARE_PUT_SECRET, WatchService, type WatchK8Port } from './service.ts';

const ACCOUNT = '0123456789abcdef0123456789abcdef';
const ADMIN_TOKEN = 'cf-admin-token-value-0123456789';
const EDITOR_TOKEN = 'cf-editor-token-value-0123456789';
const DATA_KEY = 'data-key-value-0123456789';
/** A keyed source beside the shipped keyless one: the data-key flow a fork's own sources use. */
const DATA_SECRET = 'DATA_API_KEY';
const PUSH_SECRET = 'PUSH_HMAC_KEY';
const PUSH_SECRET_OLD = 'PUSH_HMAC_KEY_OLD';
const KEYED: WatchSourceDescriptor = {
  id: 'keyed', label: 'Keyed quote', unit: 'USD', params: { symbol: { type: 'string', maxLength: 12, description: 'Symbol' } },
  tz: 'UTC', channel: { mode: 'do_alarm_pull', cadence: '1m', calendar: { days: ['mon', 'tue', 'wed', 'thu', 'fri'], sessions: [{ from: '00:00', to: '24:00' }], holidays: { through: 2027, dates: [] } } },
  secrets: [DATA_SECRET],
};
const PUSH_SOURCE: WatchSourceDescriptor = {
  id: 'vendor-hook', label: 'Vendor hook', unit: 'USD', tz: 'UTC',
  params: { account: { type: 'string', maxLength: 24, description: 'Account' } },
  channel: {
    mode: 'signed_vendor_push',
    vendor: 'acme',
    auth: { scheme: 'hmac-sha256', currentSecret: PUSH_SECRET, previousSecret: PUSH_SECRET_OLD },
    replayWindowSec: 300,
    maxClockSkewSec: 60,
    eventIdStrategy: 'vendor_event_id',
  },
  secrets: [PUSH_SECRET],
};
const CATALOG = [...WATCH_CATALOG, KEYED];
const TEMPLATE: WatchTemplate = { bytes: new TextEncoder().encode('export default {};'), compatibilityDate: '2026-11-25' };
const CONFIG: WatchConfig = {
  title: 'EUR/USD above 1.2', source: { id: 'fx-rate', params: { base: 'EUR', quote: 'USD' } }, condition: { op: 'gt', value: 1.2 },
  every: 'release', window: 'source', sustain: 1, cooldown: '1d',
};
const WATCH_ID = 'a'.repeat(64);

const hex = async (text: string) => Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))).toString('hex');
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
const envelope = (result: unknown) => json({ success: true, errors: [], messages: [], result });

/**
 * The Cloudflare API and the deployed Worker in one `fetch`: the upload records the hashes the Worker checks keys against,
 * and the Worker serves `watch-inbox.v1`, status, dry runs and the admin routes.
 */
class World {
  digest = '';
  inboxKeyHash = '';
  adminKeyHash = '';
  bindingId = '';
  workerSecrets = new Map<string, string>();
  inbox: WatchInboxHit[] = [];
  latestSeq = 0;
  events: string[] = [];
  watches = new Map<string, { version: number; state: string }>();
  tokens: string[] = [];
  generation = 1;
  sealed = false;
  /** Answers (or throws for) a Cloudflare API call before the fake does: a failure the test injects. */
  cloudflare: ((method: string, route: string) => Response | undefined) | undefined;

  readonly fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const auth = new Headers(init?.headers).get('authorization')?.replace(/^Bearer /, '') ?? '';
    if (url.hostname === 'api.cloudflare.com') {
      this.tokens.push(auth);
      const route = url.pathname.replace(`/client/v4/accounts/${ACCOUNT}`, '');
      this.events.push(`${method} ${route}`);
      const injected = this.cloudflare?.(method, route);
      if (injected) return injected;
      if (method === 'PUT' && /^\/workers\/scripts\/[^/]+$/.test(route)) {
        const metadata = JSON.parse((init!.body as FormData).get('metadata') as string) as { bindings: { type: string; name: string; text?: string }[] };
        for (const binding of metadata.bindings) {
          if (binding.name === 'BYOK_WATCH_INBOX_KEY_SHA256') this.inboxKeyHash = binding.text!;
          if (binding.name === 'BYOK_WATCH_ADMIN_KEY_SHA256') this.adminKeyHash = binding.text!;
          if (binding.name === 'BYOK_WATCH_BINDING_ID') this.bindingId = binding.text!;
          if (binding.name === 'BYOK_WATCH_GENERATION' && Number(binding.text) !== this.generation) {
            // A template switch: the next generation is a new, empty hub (ADR-059 D5).
            this.generation = Number(binding.text);
            this.sealed = this.generation > 1;
            this.watches.clear();
            this.inbox = [];
          }
        }
        this.digest = await watchTemplateDigest(TEMPLATE.bytes);
        return envelope({ id: route });
      }
      if (method === 'PUT' && route.endsWith('/secrets')) {
        const body = JSON.parse(String(init!.body)) as { name: string; text: string };
        if (body.name === 'BYOK_WATCH_INBOX_KEY_SHA256') this.inboxKeyHash = body.text;
        else this.workerSecrets.set(body.name, body.text);
        return envelope({ name: body.name });
      }
      if (method === 'DELETE' && /\/secrets\/[^/]+$/.test(route)) {
        const name = decodeURIComponent(route.split('/').pop()!);
        this.workerSecrets.delete(name);
        return envelope({});
      }
      if (method === 'POST' && route.endsWith('/subdomain')) return envelope({ enabled: true });
      if (method === 'GET' && route === '/workers/subdomain') return envelope({ subdomain: 'acme' });
      if (method === 'GET' && route.endsWith('/script-settings')) return envelope({});
      return json({ success: false, errors: [{ code: 10000, message: 'unexpected' }], messages: [], result: null }, 404);
    }
    const hash = await hex(auth);
    if (url.pathname.startsWith('/v1/generation/')) {
      if (hash !== this.adminKeyHash) return json({ error: 'unauthorized', message: 'no' }, 401);
      const { generation } = JSON.parse(String(init!.body)) as { generation: number };
      const route = url.pathname.split('/').pop();
      this.events.push(`${route} ${generation}`);
      if (generation === this.generation) this.sealed = route === 'seal';
      return json({ generation: this.generation, sealed: this.sealed, latestSeq: this.latestSeq, pending: this.inbox.length });
    }
    if (url.pathname.startsWith('/v1/watches/')) {
      if (hash !== this.adminKeyHash) return json({ error: 'unauthorized', message: 'no' }, 401);
      const watchId = url.pathname.split('/').pop()!;
      this.events.push(`${method} watch ${watchId}`);
      if (method === 'DELETE') { this.watches.delete(watchId); return new Response(null, { status: 204 }); }
      const put = JSON.parse(String(init!.body)) as { version: number; state: string };
      this.watches.set(watchId, put);
      return json(this.run(watchId));
    }
    if (hash !== this.inboxKeyHash) return json({ error: 'unauthorized', message: 'no' }, 401);
    if (url.pathname === '/v1/status') {
      return json({ inboxProtocol: 1, templateDigest: this.digest, bindingId: this.bindingId, generation: this.generation, day: '2026-12-04',
        usage: { checks: 3, rowWrites: 4, alarms: 3 }, watches: [...this.watches.keys()].map(id => this.run(id)) });
    }
    if (url.pathname === '/v1/inbox') {
      const after = Number(url.searchParams.get('after'));
      return json({ inboxProtocol: 1, bindingId: this.bindingId, generation: this.generation, hits: this.inbox.filter(hit => hit.seq > after), latestSeq: this.latestSeq });
    }
    if (url.pathname === '/v1/inbox/ack') {
      const { through } = JSON.parse(String(init!.body)) as { through: number };
      this.events.push(`ack ${through}`);
      this.inbox = this.inbox.filter(hit => hit.seq > through);
      return json({ through, pending: this.inbox.length });
    }
    if (url.pathname === '/v1/dry-run') return json({ ok: true, value: 1.21, asOf: 1_764_806_400_000, checkedAt: 1_764_850_000_000, satisfied: true, nextCheckAt: null });
    return json({ error: 'not_found', message: 'no' }, 404);
  }) as typeof fetch;

  run(watchId: string) {
    const watch = this.watches.get(watchId)!;
    return { watchId, version: watch.version, state: watch.state, health: 'ok', lastCheckedAt: 1_764_850_000_000, nextCheckAt: null,
      lastValue: 1.19, lastAsOf: 1_764_806_400_000, lastError: null, pendingHits: 0 };
  }

  hit(seq: number): WatchInboxHit {
    const hit = { generation: this.generation, seq, watchId: WATCH_ID, version: 1, checkedAt: 1_764_850_000_000, asOf: 1_764_806_400_000, value: 1.21, previous: 1.19 };
    this.inbox.push(hit);
    this.latestSeq = seq;
    return hit;
  }
}

let root: string;
let world: World;
let secrets: InMemorySecretStore<string>;
let requests: CloudflareCustodyRequest[];
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'byok-watch-'));
  world = new World();
  secrets = new InMemorySecretStore<string>();
  requests = [];
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

/** The custody role in process: the same request check and operations, the OS store replaced by memory. */
const custody: AskCustody = async request => {
  const checked = parseCloudflareCustodyRequest(JSON.parse(JSON.stringify(request)));
  requests.push(checked);
  return runCloudflareCustody(checked, {
    secrets: secrets.scope(WATCH_CREDENTIAL_NAMESPACE), template: TEMPLATE, sourceSecrets: [DATA_SECRET], fetch: world.fetch,
  }) as never;
};
const scoped = () => secrets.scope(WATCH_CREDENTIAL_NAMESPACE);

function fakeK8(rows: Watch[] = []) {
  const committed: WatchInboxHit[][] = [];
  const cards = new Map<string, { watchId: string; version: number; config: WatchConfig; state: WatchState }>();
  const port: WatchK8Port & { committed: typeof committed; cards: typeof cards; states: [string, WatchState][]; offers: number } = {
    committed, cards, states: [], offers: 0,
    recordWatchHits: async (_bindingId, hits) => { committed.push([...hits]); world.events.push(`commit ${hits.map(h => h.seq).join(',')}`); return hits.length; },
    watchRows: () => rows,
    setWatchState: async (watchId, state) => { port.states.push([watchId, state]); },
    watchCard: cardId => cards.get(cardId) as never,
    hitTurns: () => 2,
    offerChanged: async () => { port.offers += 1; },
  };
  return port;
}

async function service(k8 = fakeK8()) {
  const store = watchBindingStore(watchBindingFile(root));
  const watches = await WatchService.create({
    store, binding: await store.read(), template: TEMPLATE, catalog: CATALOG, custody, changed: () => {}, fetch: world.fetch,
    // The doorbell never rings here: the reader drains when it starts and on `drain()`.
    openDoorbell: () => ({ addEventListener: () => {}, close: () => {} }),
  });
  await watches.bind(k8);
  return { watches, k8, store };
}

async function connected(k8 = fakeK8()) {
  await scoped().set(credentialEntry('cloudflare_admin_token'), ADMIN_TOKEN);
  const made = await service(k8);
  await made.watches.connect(ACCOUNT);
  return made;
}

describe('catalog', () => {
  it('ships one valid, keyless example source', () => {
    expect(checkWatchCatalog(WATCH_CATALOG)).toBe(WATCH_CATALOG);
    expect(WATCH_CATALOG.map(source => source.id)).toEqual(['fx-rate']);
    expect(WATCH_CATALOG.flatMap(source => source.secrets)).toEqual([]);
    expect(checkWatchCatalog(CATALOG)).toBe(CATALOG);
  });
});

describe('Cloudflare custody role', () => {
  it('connects with the Admin token once, keeps the admin key and answers without a credential', async () => {
    await scoped().set(credentialEntry('cloudflare_admin_token'), ADMIN_TOKEN);
    const result = await custody({ op: 'connect', accountId: ACCOUNT, bindingId: 'abcd1234', inboxKeyHash: 'f'.repeat(64) });
    expect(result).toMatchObject({ scriptName: 'byok-watch-abcd1234', url: 'https://byok-watch-abcd1234.acme.workers.dev', generation: 1 });
    expect(world.tokens.every(token => token === ADMIN_TOKEN)).toBe(true);
    // ADR-058 D7: the Admin token is deleted; the admin key stays, and only its hash reached the Worker.
    expect(await scoped().has(credentialEntry('cloudflare_admin_token'))).toBe(false);
    const adminKey = (await scoped().get(ADMIN_KEY_ENTRY))!;
    expect(world.adminKeyHash).toBe(await hex(adminKey));
    expect(JSON.stringify(result)).not.toContain(adminKey);
  });

  it('refuses to write a secret the catalog does not name, and one custody does not hold', async () => {
    await scoped().set(credentialEntry('cloudflare_editor_token'), EDITOR_TOKEN);
    await expect(custody({ op: 'put_secret', accountId: ACCOUNT, bindingId: 'abcd1234', name: 'OTHER_KEY' })).rejects.toMatchObject({ code: 'custody_request_invalid' });
    await expect(custody({ op: 'put_secret', accountId: ACCOUNT, bindingId: 'abcd1234', name: DATA_SECRET })).rejects.toMatchObject({ code: 'watch_secret_missing' });
  });

  it('refuses requests with any field it does not know', () => {
    expect(() => parseCloudflareCustodyRequest({ op: 'disconnect', token: 'x' })).toThrow(/Cloudflare custody request/);
    expect(() => parseCloudflareCustodyRequest({ op: 'connect', accountId: 'nope', bindingId: 'abcd1234', inboxKeyHash: 'f'.repeat(64) })).toThrow();
  });

  it('prints one receipt line and exits 1 on a refusal', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    let text = '';
    output.on('data', chunk => { text += String(chunk); });
    input.end(JSON.stringify({ op: 'verify_editor', accountId: ACCOUNT, bindingId: 'abcd1234' }));
    const code = await runCloudflareCustodyCommand(input, output, () => ({ secrets: scoped(), template: TEMPLATE, sourceSecrets: [], fetch: world.fetch }));
    expect(code).toBe(1);
    expect(JSON.parse(text)).toEqual({ ok: false, code: 'cloudflare_editor_token_missing', message: expect.any(String) });
  });
});

describe('keys custody child', () => {
  it('stores a watch credential where the Cloudflare role reads it, and answers with its name only', async () => {
    const input = new PassThrough();
    input.end(JSON.stringify({ op: 'watch_credential', credential: `source:${DATA_SECRET}`, secret: ` ${DATA_KEY} ` }));
    const result = await runCustody(input, path.join(root, 'keys.db'), secrets as never);
    expect(result).toEqual({ status: { credential: `source:${DATA_SECRET}`, stored: true } });
    expect(await scoped().get(credentialEntry(`source:${DATA_SECRET}`))).toBe(DATA_KEY);
  });

  it('refuses a credential name outside the watch credentials', async () => {
    const input = new PassThrough();
    input.end(JSON.stringify({ op: 'watch_credential', credential: 'source:lower', secret: 'x' }));
    await expect(runCustody(input, path.join(root, 'keys.db'), secrets as never)).rejects.toMatchObject({ code: 'custody_request_invalid' });
  });
});

describe('WatchService', () => {
  it('has no connection, no branch and no secret in the Worker before connecting', async () => {
    const { watches } = await service();
    expect(watches.facts()).toEqual({ connection: 'none', secrets: { [DATA_SECRET]: 'missing' } });
    expect(watches.confirmable()).toEqual([]);
    expect(watches.view().connection).toEqual({ state: 'none' });
  });

  it('connects: the record holds the inbox key whose hash the Worker checks, the file is private, and hits commit before their ack', async () => {
    world.hit(1);
    world.hit(2);
    const { watches, k8 } = await connected();
    const binding = (await watchBindingStore(watchBindingFile(root)).read()) as ConnectedBinding;
    expect(binding).toMatchObject({ state: 'connected', accountId: ACCOUNT, generation: 1, secretsInWorker: [] });
    expect(world.inboxKeyHash).toBe(await hex(binding.inboxKey));
    expect((await stat(watchBindingFile(root))).mode & 0o777).toBe(0o600);
    // ADR-059 D6: the Host never sends its inbox key to custody, only its hash.
    expect(JSON.stringify(requests)).not.toContain(binding.inboxKey);
    await vi.waitFor(() => expect(world.events).toContain('ack 2'));
    expect(world.events.indexOf('commit 1,2')).toBeLessThan(world.events.indexOf('ack 2'));
    expect(k8.committed.flat().map(hit => hit.seq)).toEqual([1, 2]);
    await vi.waitFor(() => expect(watches.facts().status?.watches).toEqual([]));
    expect(watches.facts().connection).toBe('connected');
    expect(k8.offers).toBeGreaterThan(0);
    await watches.close();
  });

  it('moves a data secret from missing to in_custody to in_worker, offering cloudflare_put_secret only in between', async () => {
    const { watches } = await connected();
    expect(watches.facts().secrets[DATA_SECRET]).toBe('missing');
    await scoped().set(credentialEntry(`source:${DATA_SECRET}`), DATA_KEY);
    await scoped().set(credentialEntry('cloudflare_editor_token'), EDITOR_TOKEN);
    await watches.credentialsChanged();
    expect(watches.facts().secrets[DATA_SECRET]).toBe('in_custody');
    expect(watches.confirmable().map(spec => spec.action)).toEqual([CLOUDFLARE_PUT_SECRET]);
    await watches.putSecret(DATA_SECRET);
    expect(world.workerSecrets.get(DATA_SECRET)).toBe(DATA_KEY);
    expect(watches.facts().secrets[DATA_SECRET]).toBe('in_worker');
    expect(watches.confirmable()).toEqual([]);
    await watches.close();
  });

  it('runs a confirmed watch card through custody and settles it with the Worker receipt', async () => {
    const k8 = fakeK8();
    const { watches } = await connected(k8);
    k8.cards.set('card-1', { watchId: WATCH_ID, version: 1, config: CONFIG, state: 'active' });
    const settled: unknown[] = [];
    const start = watches.connector({ owner: () => ({ botId: 'b', turnId: 't' }), settle: async (id, outcome) => { settled.push([id, outcome]); } });
    const card: CardStart = { id: 'card-1', action: 'watch_create', draft: {}, deadlineAt: Date.now() + 60_000 };
    expect(start({ ...card, action: 'browser_run' }, new AbortController().signal)).toBe(false);
    expect(start(card, new AbortController().signal)).toBe(true);
    await vi.waitFor(() => expect(settled).toEqual([['card-1', { result: { watchId: WATCH_ID, version: 1, state: 'active' } }]]));
    expect(world.watches.get(WATCH_ID)).toMatchObject({ version: 1, state: 'active' });
    await watches.close();
  });

  it('pauses a watch in the Worker before K8, and refuses while the Worker runs another template', async () => {
    const row: Watch = { id: WATCH_ID, botId: 'b', threadId: 'th', version: 1, config: CONFIG, state: 'active', createdAt: 1 };
    const k8 = fakeK8([row]);
    const { watches } = await connected(k8);
    world.watches.set(WATCH_ID, { version: 1, state: 'active' });
    await watches.setWatchState(WATCH_ID, 'paused');
    expect(world.watches.get(WATCH_ID)?.state).toBe('paused');
    expect(k8.states).toEqual([[WATCH_ID, 'paused']]);
    expect(watches.view().watches).toMatchObject([{ id: WATCH_ID, title: CONFIG.title, health: 'ok', hitTurns: 2 }]);

    world.digest = 'e'.repeat(64);
    await watches.refresh();
    expect(watches.facts().connection).toBe('upgrade_needed');
    expect(watches.view().connection).toMatchObject({ state: 'upgrade_needed' });
    await expect(watches.setWatchState(WATCH_ID, 'active')).rejects.toMatchObject({ code: 'watch_upgrade_needed' });
    await watches.close();
  });

  it('resumes the new generation after sealing, draining, switching, and restoring every ledger watch', async () => {
    const row: Watch = { id: WATCH_ID, botId: 'b', threadId: 'th', version: 3, config: CONFIG, state: 'paused', createdAt: 1 };
    const second = { ...row, id: 'b'.repeat(64), threadId: 'th2', state: 'active' } as const;
    const k8 = fakeK8([row, second]);
    const { watches, store } = await connected(k8);
    await scoped().set(credentialEntry('cloudflare_editor_token'), EDITOR_TOKEN);
    await watches.verifyEditor();
    world.watches.set(WATCH_ID, { version: 3, state: 'paused' });
    world.digest = 'e'.repeat(64);
    await watches.refresh();
    expect(watches.view().connection).toMatchObject({ state: 'upgrade_needed', generation: 1 });
    world.hit(7);
    world.events.length = 0;

    await watches.upgradeTemplate();
    // The deploy seals again and switches only from a sealed, drained generation; the watches follow on the new hub.
    expect(world.events).toEqual([
      'seal 1', 'commit 7', 'ack 7', 'seal 1', `PUT /workers/scripts/byok-watch-${world.bindingId}`,
      `PUT watch ${WATCH_ID}`, `PUT watch ${second.id}`, 'resume 2',
    ]);
    expect(world.generation).toBe(2);
    expect(world.watches.get(WATCH_ID)).toMatchObject({ version: 3, state: 'paused' });
    expect(((await store.read()) as ConnectedBinding).generation).toBe(2);
    await watches.refresh();
    expect(watches.view().connection).toMatchObject({ state: 'connected', generation: 2 });
    // The next generation's seqs start again at 1; its reader (here, after a restart) reads it from cursor 0.
    await watches.close();
    world.hit(1);
    const restarted = await service(k8);
    await vi.waitFor(() => expect(k8.committed.flat().map(hit => `${hit.generation}:${hit.seq}`)).toEqual(['1:7', '2:1']));
    await restarted.watches.close();
  });

  it('keeps a watch that failed to write back after a switch in the record, and writes only it again after a restart', async () => {
    const rows: Watch[] = [
      { id: WATCH_ID, botId: 'b', threadId: 'th', version: 1, config: CONFIG, state: 'active', createdAt: 1 },
      { id: 'b'.repeat(64), botId: 'b', threadId: 'th2', version: 2, config: CONFIG, state: 'paused', createdAt: 2 },
    ];
    const k8 = fakeK8(rows);
    const { watches, store } = await connected(k8);
    await scoped().set(credentialEntry('cloudflare_editor_token'), EDITOR_TOKEN);
    await watches.verifyEditor();
    world.digest = 'e'.repeat(64);
    await watches.refresh();
    // The first watch's write back to the new hub fails once.
    const realFetch = world.fetch;
    let failing = true;
    (world as { fetch: typeof fetch }).fetch = (async (input, init) => {
      if (failing && String(input).endsWith(`/v1/watches/${WATCH_ID}`)) throw new TypeError('socket hang up');
      return realFetch(input, init);
    }) as typeof fetch;
    await expect(watches.upgradeTemplate()).rejects.toMatchObject({ code: 'watch_restore_failed' });
    expect(world.generation).toBe(2);
    expect(world.events).not.toContain('resume 2');
    expect(world.sealed).toBe(true);
    expect(world.watches.has('b'.repeat(64))).toBe(true);
    expect(world.watches.has(WATCH_ID)).toBe(false);
    expect(((await store.read()) as ConnectedBinding)).toMatchObject({ generation: 2, restoring: [WATCH_ID] });
    expect(watches.view().watches.find(watch => watch.id === WATCH_ID)?.restoring).toBe(true);
    expect(watches.view().connection).toMatchObject({ generation: 2 });
    await watches.close();

    // After a restart the Host writes back only the missing watch; it does not switch again.
    failing = false;
    world.events.length = 0;
    const restarted = await service(k8);
    await vi.waitFor(async () => expect(((await store.read()) as ConnectedBinding).restoring).toBeUndefined());
    expect(world.watches.get(WATCH_ID)).toMatchObject({ version: 1, state: 'active' });
    expect(world.events.filter(event => !event.startsWith('commit') && !event.startsWith('ack'))).toEqual([`PUT watch ${WATCH_ID}`, 'resume 2']);
    expect(world.generation).toBe(2);
    // The store write resolves before the service adopts the binding, so the view can trail the store by a tick.
    await vi.waitFor(() => expect(restarted.watches.view().watches.every(watch => !watch.restoring)).toBe(true));
    await restarted.watches.close();
  });

  it('retries an unconfirmed resume after restart without rewriting the restored watches', async () => {
    const row: Watch = { id: WATCH_ID, botId: 'b', threadId: 'th', version: 1, config: CONFIG, state: 'active', createdAt: 1 };
    const k8 = fakeK8([row]);
    const { watches, store } = await connected(k8);
    await scoped().set(credentialEntry('cloudflare_editor_token'), EDITOR_TOKEN);
    await watches.verifyEditor();
    world.digest = 'e'.repeat(64);
    await watches.refresh();
    const realFetch = world.fetch;
    let loseResumeReceipt = true;
    (world as { fetch: typeof fetch }).fetch = (async (input, init) => {
      const response = await realFetch(input, init);
      if (loseResumeReceipt && String(input).endsWith('/v1/generation/resume')) throw new TypeError('socket hang up');
      return response;
    }) as typeof fetch;

    await expect(watches.upgradeTemplate()).rejects.toMatchObject({ code: 'watch_restore_failed' });
    expect(world.sealed).toBe(false);
    expect(await store.read()).toMatchObject({ generation: 2, restoring: [] });
    await watches.close();

    loseResumeReceipt = false;
    world.events.length = 0;
    const restarted = await service(k8);
    await vi.waitFor(async () => expect(((await store.read()) as ConnectedBinding).restoring).toBeUndefined());
    expect(world.events).toEqual(['resume 2']);
    await restarted.watches.close();
  });

  it('resumes the old generation when the deploy is refused, and finishes a switch whose receipt was lost', async () => {
    const { watches, store } = await connected();
    await scoped().set(credentialEntry('cloudflare_editor_token'), EDITOR_TOKEN);
    await watches.verifyEditor();
    world.digest = 'e'.repeat(64);
    await watches.refresh();
    world.cloudflare = (method, route) => (method === 'PUT' && /^\/workers\/scripts\/[^/]+$/.test(route)
      ? json({ success: false, errors: [{ code: 10000, message: 'Authentication error' }], messages: [], result: null }, 403)
      : undefined);
    await expect(watches.upgradeTemplate()).rejects.toMatchObject({ code: 'cloudflare_unauthorized' });
    expect(world.events).toContain('resume 1');
    expect(world.sealed).toBe(false);
    expect(world.generation).toBe(1);
    expect(((await store.read()) as ConnectedBinding).generation).toBe(1);

    // The upload lands but its answer is lost: the Host still names generation 1, the Worker serves 2.
    let lost = true;
    world.cloudflare = (method, route) => {
      if (lost && method === 'PUT' && /^\/workers\/scripts\/[^/]+$/.test(route)) {
        lost = false;
        world.generation = 2; world.sealed = true; world.watches.clear(); world.inbox = [];
        throw new TypeError('socket hang up');
      }
      return undefined;
    };
    await watches.upgradeTemplate();
    expect(world.generation).toBe(2);
    expect(world.events).toContain('resume 2');
    expect(world.sealed).toBe(false);
    expect(((await store.read()) as ConnectedBinding).generation).toBe(2);
    await watches.refresh();
    expect(watches.view().connection).toMatchObject({ state: 'connected', generation: 2 });
    await watches.close();
  });

  it('rotates the inbox key: the old key is refused and the reader goes on with the new one', async () => {
    const { watches } = await connected();
    await scoped().set(credentialEntry('cloudflare_editor_token'), EDITOR_TOKEN);
    const before = ((await watchBindingStore(watchBindingFile(root)).read()) as ConnectedBinding).inboxKey;
    await watches.rotateInboxKey();
    const after = ((await watchBindingStore(watchBindingFile(root)).read()) as ConnectedBinding).inboxKey;
    expect(after).not.toBe(before);
    expect(world.inboxKeyHash).toBe(await hex(after));
    await watches.refresh();
    expect(watches.view().lastError).toBeNull();
    await watches.close();
  });

  it('disconnects: custody deletes the tokens and the admin key, the Host deletes its record and inbox key', async () => {
    const { watches, k8 } = await connected();
    await scoped().set(credentialEntry('cloudflare_editor_token'), EDITOR_TOKEN);
    await scoped().set(credentialEntry(`source:${DATA_SECRET}`), DATA_KEY);
    await watches.disconnect();
    await expect(readFile(watchBindingFile(root))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await scoped().has(ADMIN_KEY_ENTRY)).toBe(false);
    expect(await scoped().has(credentialEntry('cloudflare_editor_token'))).toBe(false);
    // The owner's data secret stays theirs for the next connection.
    expect(await scoped().has(credentialEntry(`source:${DATA_SECRET}`))).toBe(true);
    expect(watches.facts().connection).toBe('none');
    expect(k8.offers).toBeGreaterThan(1);
    await watches.close();
  });

  it('fills a new Worker from the ledger when the owner connects again after a disconnect', async () => {
    const rows: Watch[] = [
      { id: WATCH_ID, botId: 'b', threadId: 'th', version: 3, config: CONFIG, state: 'active', createdAt: 1 },
      { id: 'b'.repeat(64), botId: 'b', threadId: 'th2', version: 2, config: CONFIG, state: 'removed', createdAt: 2 },
    ];
    const { watches, store } = await connected(fakeK8(rows));
    await watches.disconnect();
    // The owner deleted the old Worker; the new one starts with an empty hub.
    world.watches.clear();
    await scoped().set(credentialEntry('cloudflare_admin_token'), ADMIN_TOKEN);
    await watches.connect(ACCOUNT);
    expect(world.watches.get(WATCH_ID)).toMatchObject({ version: 3, state: 'active' });
    expect(world.watches.has('b'.repeat(64))).toBe(false);
    expect(((await store.read()) as ConnectedBinding).restoring).toBeUndefined();
    expect(watches.view().watches.every(watch => !watch.restoring)).toBe(true);
    await watches.close();
  });

  it('offers cloudflare_put_secret after a restart when custody still holds a data secret', async () => {
    const first = await connected();
    await scoped().set(credentialEntry(`source:${DATA_SECRET}`), DATA_KEY);
    await first.watches.close();
    const k8 = fakeK8();
    const { watches } = await service(k8);
    expect(watches.confirmable().map(spec => spec.action)).toEqual([CLOUDFLARE_PUT_SECRET]);
    // K8 built its offer before bind read the presence; bind asks it to rebuild.
    expect(k8.offers).toBeGreaterThan(0);
    await watches.close();
  });

  it('keeps a refused connect from leaving a record, so the owner can retry', async () => {
    const { watches } = await service();
    await expect(watches.connect(ACCOUNT)).rejects.toMatchObject({ code: 'cloudflare_admin_token_missing' });
    expect(watches.view().connection).toEqual({ state: 'none' });
    expect(watches.view().lastError).toMatchObject({ code: 'cloudflare_admin_token_missing' });
  });

  it('keeps the binding id when the Worker was created but the connect failed after it, across a restart, and starts no second Worker', async () => {
    await scoped().set(credentialEntry('cloudflare_admin_token'), ADMIN_TOKEN);
    world.cloudflare = (method, route) => {
      if (method === 'POST' && route.endsWith('/subdomain')) throw new TypeError('socket hang up');
      return undefined;
    };
    const first = await service();
    await expect(first.watches.connect(ACCOUNT)).rejects.toMatchObject({ code: 'connect_incomplete' });
    const uploads = () => world.events.filter(event => /^PUT \/workers\/scripts\/[^/]+$/.test(event));
    expect(uploads()).toHaveLength(1);
    const scriptName = `byok-watch-${world.bindingId}`;
    expect(uploads()[0]).toBe(`PUT /workers/scripts/${scriptName}`);
    expect(first.watches.view().connection).toEqual({ state: 'interrupted', accountId: ACCOUNT, scriptName });
    expect(first.watches.view().lastError?.message).toContain(scriptName);
    await first.watches.close();

    // The Host restarts: the record still names the Worker the owner has to find, and a connect is refused.
    world.cloudflare = undefined;
    const second = await service();
    expect(second.watches.view().connection).toEqual({ state: 'interrupted', accountId: ACCOUNT, scriptName });
    await expect(second.watches.connect(ACCOUNT)).rejects.toMatchObject({ code: 'watch_already_connected' });
    expect(uploads()).toHaveLength(1);

    // Once the owner deleted it, Disconnect clears the record and a new connect is a new binding.
    await second.watches.disconnect();
    expect(second.watches.view().connection).toEqual({ state: 'none' });
    await scoped().set(credentialEntry('cloudflare_admin_token'), ADMIN_TOKEN);
    await second.watches.connect(ACCOUNT);
    expect(uploads()).toHaveLength(2);
    expect(uploads()[1]).not.toBe(`PUT /workers/scripts/${scriptName}`);
    await second.watches.close();
  });

  it('clears the record when Cloudflare refused the upload, which created nothing', async () => {
    await scoped().set(credentialEntry('cloudflare_admin_token'), ADMIN_TOKEN);
    world.cloudflare = (method, route) => (method === 'PUT' && /^\/workers\/scripts\/[^/]+$/.test(route)
      ? new Response(JSON.stringify({ success: false, errors: [{ code: 10000, message: 'Authentication error' }] }), { status: 403 })
      : undefined);
    const { watches } = await service();
    await expect(watches.connect(ACCOUNT)).rejects.toMatchObject({ code: 'cloudflare_unauthorized' });
    expect(watches.view().connection).toEqual({ state: 'none' });
    await watches.close();
  });

  it('survives an active watch whose source was removed, projects remaining valid usage, and populates upgradeImpact only on upgrade_needed', async () => {
    const removedSourceConfig: WatchConfig = {
      title: 'Legacy feed above 10',
      source: { id: 'removed-source', params: {} },
      condition: { op: 'gt', value: 10 },
      every: '5m',
      window: 'source',
      sustain: 1,
      cooldown: '1h',
    };
    const keyedConfig: WatchConfig = {
      title: 'Keyed quote above 50',
      source: { id: 'keyed', params: { symbol: 'AAPL' } },
      condition: { op: 'gt', value: 50 },
      every: '1h',
      window: 'source',
      sustain: 1,
      cooldown: '1h',
    };
    const removedId = 'c'.repeat(64);
    const keyedId = 'd'.repeat(64);
    const deletedId = 'e'.repeat(64);
    const rows: Watch[] = [
      { id: WATCH_ID, botId: 'b', threadId: 'th1', version: 1, config: CONFIG, state: 'active', createdAt: 1 },
      { id: removedId, botId: 'b', threadId: 'th2', version: 1, config: removedSourceConfig, state: 'active', createdAt: 2 },
      { id: keyedId, botId: 'b', threadId: 'th3', version: 1, config: keyedConfig, state: 'paused', createdAt: 3 },
      { id: deletedId, botId: 'b', threadId: 'th4', version: 1, config: removedSourceConfig, state: 'removed', createdAt: 4 },
    ];
    const k8 = fakeK8(rows);
    const store = watchBindingStore(watchBindingFile(root));
    await scoped().set(credentialEntry('cloudflare_admin_token'), ADMIN_TOKEN);
    const watches = await WatchService.create({
      store,
      binding: await store.read(),
      template: TEMPLATE,
      catalog: CATALOG,
      custody,
      changed: () => {},
      fetch: world.fetch,
      openDoorbell: () => ({ addEventListener: () => {}, close: () => {} }),
      now: () => Date.parse('2026-12-04T12:00:00Z'),
    });
    await watches.bind(k8);
    expect(watches.view().upgradeImpact).toBeNull();
    // Valid active watch (fx-rate, daily release = 1 check/day) still projects; removed-source watch does not throw.
    expect(watches.view().usage.projected.checksPerDay).toBe(1);

    await watches.connect(ACCOUNT);
    await vi.waitFor(() => expect(watches.facts().connection).toBe('connected'));
    expect(watches.view().upgradeImpact).toBeNull();
    expect(watches.view().usage.projected.checksPerDay).toBe(1);

    // Switch Worker digest to trigger upgrade_needed; upgradeImpact reflects non-removed watches.
    world.digest = 'f'.repeat(64);
    await watches.refresh();
    const view = watches.view();
    expect(view.connection).toMatchObject({ state: 'upgrade_needed' });
    expect(view.usage.projected.checksPerDay).toBe(1);
    expect(view.upgradeImpact).toEqual({
      totalWatches: 3,
      affectedCount: 2,
      breakingCount: 1,
      actionRequiredCount: 1,
      recoveredCount: 0,
      items: [
        {
          watchId: removedId,
          title: removedSourceConfig.title,
          sourceId: 'removed-source',
          state: 'active',
          severity: 'breaking',
          reasons: ['source_removed'],
          configMessage: expect.any(String),
          missingSecrets: [],
          pendingSecrets: [],
        },
        {
          watchId: keyedId,
          title: keyedConfig.title,
          sourceId: 'keyed',
          state: 'paused',
          severity: 'action_required',
          reasons: ['secret_missing'],
          missingSecrets: [DATA_SECRET],
          pendingSecrets: [],
        },
      ],
    });
    await watches.close();
  });

  it('exposes signed_vendor_push endpoint URLs, optional rotation secrets, and deleteSecret through custody (ADR-063 D2.3)', async () => {
    const pushCatalog = [...CATALOG, PUSH_SOURCE];
    const managedSecrets = [...new Set(pushCatalog.flatMap(watchManagedSecrets))];
    const pushCustody: AskCustody = async request => {
      const checked = parseCloudflareCustodyRequest(JSON.parse(JSON.stringify(request)));
      requests.push(checked);
      return runCloudflareCustody(checked, {
        secrets: secrets.scope(WATCH_CREDENTIAL_NAMESPACE), template: TEMPLATE, sourceSecrets: managedSecrets, fetch: world.fetch,
      }) as never;
    };
    const pushConfig: WatchConfig = {
      title: 'Vendor payout above 500',
      source: { id: 'vendor-hook', params: { account: 'acct_1' } },
      condition: { op: 'gt', value: 500 },
      sustain: 1,
      cooldown: '1h',
    };
    const k8 = fakeK8([{ id: WATCH_ID, botId: 'b', threadId: 'th', version: 1, config: pushConfig, state: 'active', createdAt: 1 }]);
    const store = watchBindingStore(watchBindingFile(root));
    await scoped().set(credentialEntry('cloudflare_admin_token'), ADMIN_TOKEN);
    const watches = await WatchService.create({
      store, binding: await store.read(), template: TEMPLATE, catalog: pushCatalog, custody: pushCustody,
      changed: () => {}, fetch: world.fetch, openDoorbell: () => ({ addEventListener: () => {}, close: () => {} }),
    });
    await watches.bind(k8);
    expect(watches.view().pushEndpoints).toEqual([]);
    expect(watches.view().usage.projected.pushWatchCount).toBe(1);

    await watches.connect(ACCOUNT);
    expect(watches.view().pushEndpoints).toEqual([{
      sourceId: 'vendor-hook',
      label: 'Vendor hook',
      vendor: 'acme',
      url: `https://byok-watch-${world.bindingId}.acme.workers.dev/v1/push/vendor-hook`,
    }]);
    expect(watches.view().secrets).toEqual([
      { name: DATA_SECRET, state: 'missing' },
      { name: PUSH_SECRET, state: 'missing' },
      { name: PUSH_SECRET_OLD, state: 'missing', optional: true },
    ]);

    await scoped().set(credentialEntry('cloudflare_editor_token'), EDITOR_TOKEN);
    await scoped().set(credentialEntry(`source:${PUSH_SECRET_OLD}`), 'retired-secret-value');
    await watches.credentialsChanged();
    await watches.putSecret(PUSH_SECRET_OLD);
    expect(world.workerSecrets.get(PUSH_SECRET_OLD)).toBe('retired-secret-value');
    expect(watches.facts().secrets[PUSH_SECRET_OLD]).toBe('in_worker');

    await watches.deleteSecret(PUSH_SECRET_OLD);
    expect(world.workerSecrets.has(PUSH_SECRET_OLD)).toBe(false);
    expect(await scoped().has(credentialEntry(`source:${PUSH_SECRET_OLD}`))).toBe(false);
    expect(watches.facts().secrets[PUSH_SECRET_OLD]).toBe('missing');
    await watches.close();
  });
});

describe('hostOffer', () => {
  const watches = (connectedNow: boolean): ConversationWatches => ({
    options: undefined as never, connected: () => connectedNow, confirmable: () => [], connector: () => () => false,
  });
  it('offers confirmable_action with no Host branch while watches are connected, and not otherwise', () => {
    const effects = { offer: { confirmable: () => [], choices: () => ({}) } as never, connector: () => ({ start: async () => {} }) as never };
    const offer = (connectedNow: boolean | undefined) => hostOffer({ effects, timeZones: ['UTC'], ...(connectedNow === undefined ? {} : { watches: watches(connectedNow) }) });
    for (const off of [offer(undefined), offer(false)]) {
      expect(off.actions?.turn).not.toContain('confirmable_action');
      expect(off.confirmable).toBeUndefined();
    }
    const on = offer(true);
    expect(on.actions?.turn).toContain('confirmable_action');
    expect(on.confirmable).toEqual([]);
    expect(on.timeZones).toEqual(['UTC']);
  });
});
