import { describe, expect, it, vi } from 'vitest';
import type { WatchAdminPut, WatchConfig } from '@byok-sdk/protocol/watch';
import {
  CLOUDFLARE_DISCONNECT_LINKS,
  connectWatchWorker,
  deleteWatchSecret,
  putWatchSecret,
  removeWatch,
  resumeWatchGeneration,
  rotateWatchInboxKey,
  sealWatchGeneration,
  upgradeWatchTemplate,
  verifyWatchEditorToken,
  watchTemplateDigest,
  WatchCustodyError,
  writeWatch,
} from '../custody.js';
import { generateWatchInboxKey, watchInboxKeyHash } from '../inbox.js';
import { WATCH_HUB_BINDING, WATCH_HUB_CLASS, WATCH_HUB_MIGRATION_TAG, WATCH_SECRETS, WATCH_VARS } from '../env.js';

const ACCOUNT = '0123456789abcdef0123456789abcdef';
const TOKEN = 'cfat_ZyX9wVuTsRqPoNmLkJiHgFeDcBa0123456789ab';
const BINDING_ID = 'abcd1234';
const SCRIPT = `byok-watch-${BINDING_ID}`;
const TEMPLATE = { bytes: new TextEncoder().encode('export default { fetch() { return new Response("ok"); } };'), compatibilityDate: '2026-11-01' };

interface Recorded { method: string; url: string; headers: Headers; body: RequestInit["body"] }

const envelope = (result: unknown) => new Response(JSON.stringify({ success: true, errors: [], messages: [], result }), { status: 200 });
const failure = (status: number, errors: { code: number; message: string }[]) => new Response(JSON.stringify({ success: false, errors, messages: [], result: null }), { status });

function fakeCloudflare(route: (r: Recorded) => Response | undefined = () => undefined) {
  const requests: Recorded[] = [];
  const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const r: Recorded = { method: init?.method ?? 'GET', url: String(input), headers: new Headers(init?.headers), body: init?.body };
    requests.push(r);
    const override = route(r);
    if (override) return override;
    const path = r.url.replace(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}`, '');
    if (r.method === 'GET' && path === '/workers/subdomain') return envelope({ subdomain: 'acme' });
    if (r.method === 'POST' && path === `/workers/scripts/${SCRIPT}/subdomain`) return envelope({ enabled: true, previews_enabled: false });
    return envelope({ id: SCRIPT });
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, requests };
}

function metadataOf(r: Recorded): Record<string, unknown> {
  expect(r.body).toBeInstanceOf(FormData);
  return JSON.parse((r.body as FormData).get('metadata') as string) as Record<string, unknown>;
}

async function textOf(r: Recorded): Promise<string> {
  if (r.body instanceof FormData) {
    const parts: string[] = [];
    for (const [, value] of r.body.entries()) parts.push(typeof value === 'string' ? value : await value.text());
    return parts.join('\n');
  }
  return String(r.body ?? '');
}

const hex = async (s: string) => Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))).toString('hex');

describe('connectWatchWorker', () => {
  it('uploads the template with the first migration, vars and hashed secrets, enables workers.dev and resolves the URL', async () => {
    const cf = fakeCloudflare();
    const inboxKey = generateWatchInboxKey();
    const inboxKeyHash = await watchInboxKeyHash(inboxKey);
    const { receipt, adminKey } = await connectWatchWorker({ accountId: ACCOUNT, apiToken: TOKEN, fetch: cf.fetch }, { bindingId: BINDING_ID, template: TEMPLATE, inboxKeyHash });
    const digest = await watchTemplateDigest(TEMPLATE.bytes);
    expect(digest).toBe(await hex(new TextDecoder().decode(TEMPLATE.bytes)));

    expect(cf.requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      `GET https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/workers/subdomain`,
      `PUT https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/workers/scripts/${SCRIPT}`,
      `POST https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/workers/scripts/${SCRIPT}/subdomain`,
    ]);
    expect(cf.requests.every((r) => r.headers.get('authorization') === `Bearer ${TOKEN}`)).toBe(true);

    const upload = cf.requests[1]!;
    const metadata = metadataOf(upload);
    expect(metadata).toEqual({
      main_module: 'worker.js',
      compatibility_date: '2026-11-01',
      bindings: [
        { type: 'durable_object_namespace', name: WATCH_HUB_BINDING, class_name: WATCH_HUB_CLASS },
        { type: 'plain_text', name: WATCH_VARS.bindingId, text: BINDING_ID },
        { type: 'plain_text', name: WATCH_VARS.generation, text: '1' },
        { type: 'plain_text', name: WATCH_VARS.templateDigest, text: digest },
        { type: 'secret_text', name: WATCH_SECRETS.inboxKeyHash, text: inboxKeyHash },
        { type: 'secret_text', name: WATCH_SECRETS.adminKeyHash, text: await hex(adminKey) },
      ],
      migrations: { new_tag: WATCH_HUB_MIGRATION_TAG, new_sqlite_classes: [WATCH_HUB_CLASS] },
    });
    const module = (upload.body as FormData).get('worker.js') as File;
    expect(module.type).toBe('application/javascript+module');
    expect(module.name).toBe('worker.js');
    expect(new Uint8Array(await module.arrayBuffer())).toEqual(TEMPLATE.bytes);
    expect(JSON.parse(String(cf.requests[2]!.body))).toEqual({ enabled: true, previews_enabled: false });

    expect(receipt).toEqual({ scriptName: SCRIPT, url: `https://${SCRIPT}.acme.workers.dev`, templateDigest: digest, generation: 1, deployedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) });
    expect(adminKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const receiptJson = JSON.stringify(receipt);
    for (const secret of [TOKEN, adminKey, inboxKey]) expect(receiptJson).not.toContain(secret);
    // Only hashes reach Cloudflare.
    const sent = (await Promise.all(cf.requests.map(textOf))).join('\n');
    expect(sent).not.toContain(adminKey);
    expect(sent).not.toContain(inboxKey);
  });

  it('refuses a malformed inbox key hash before any request', async () => {
    const cf = fakeCloudflare();
    await expect(connectWatchWorker({ accountId: ACCOUNT, apiToken: TOKEN, fetch: cf.fetch }, { bindingId: BINDING_ID, template: TEMPLATE, inboxKeyHash: generateWatchInboxKey() }))
      .rejects.toMatchObject({ code: 'input_invalid' });
    expect(cf.requests).toHaveLength(0);
  });

  it('reports a missing workers.dev subdomain before it uploads anything', async () => {
    const cf = fakeCloudflare((r) => (r.url.endsWith('/workers/subdomain') ? failure(404, [{ code: 10007, message: 'workers.dev subdomain not found' }]) : undefined));
    await expect(connectWatchWorker({ accountId: ACCOUNT, apiToken: TOKEN, fetch: cf.fetch }, { bindingId: BINDING_ID, template: TEMPLATE, inboxKeyHash: 'c'.repeat(64) }))
      .rejects.toMatchObject({ code: 'cloudflare_subdomain_missing' });
    expect(cf.requests.map((r) => r.method)).toEqual(['GET']);
  });

  it('keeps a 4xx upload refusal, which created nothing, and reports any failure that may follow a landed upload as connect_incomplete', async () => {
    const run = (cf: ReturnType<typeof fakeCloudflare>) => connectWatchWorker({ accountId: ACCOUNT, apiToken: TOKEN, fetch: cf.fetch }, { bindingId: BINDING_ID, template: TEMPLATE, inboxKeyHash: 'c'.repeat(64) });
    await expect(run(fakeCloudflare((r) => (r.method === 'PUT' ? failure(403, [{ code: 10000, message: 'Authentication error' }]) : undefined))))
      .rejects.toMatchObject({ code: 'cloudflare_unauthorized', status: 403 });
    const cases: [string, (r: Recorded) => Response | undefined][] = [
      ['an upload with no answer', (r) => { if (r.method === 'PUT') throw new TypeError('socket hang up'); return undefined; }],
      ['an upload answered 5xx', (r) => (r.method === 'PUT' ? failure(502, []) : undefined)],
      ['a route that fails after the upload', (r) => (r.method === 'POST' ? failure(500, []) : undefined)],
    ];
    for (const [, respond] of cases) {
      const error = await run(fakeCloudflare(respond)).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(WatchCustodyError);
      expect(error).toMatchObject({ code: 'connect_incomplete' });
      expect((error as Error).message).toContain(SCRIPT);
    }
  });

  it('never echoes the token or the admin key in an error', async () => {
    let adminKeyHash = '';
    const cf = fakeCloudflare((r) => {
      if (r.method !== 'PUT') return undefined;
      const bindings = metadataOf(r).bindings as { name: string; text: string }[];
      adminKeyHash = bindings.find((b) => b.name === WATCH_SECRETS.adminKeyHash)!.text;
      return failure(400, [{ code: 10021, message: `Uncaught Error near "${TOKEN}" secret ${adminKeyHash} at worker.js:1` }]);
    });
    const error = await connectWatchWorker({ accountId: ACCOUNT, apiToken: TOKEN, fetch: cf.fetch }, { bindingId: BINDING_ID, template: TEMPLATE, inboxKeyHash: 'c'.repeat(64) }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WatchCustodyError);
    expect(error).toMatchObject({ code: 'cloudflare_api_error', status: 400 });
    const dump = `${(error as Error).message} ${JSON.stringify(error)}`;
    expect(dump).toContain('10021');
    expect(dump).not.toContain(TOKEN);
    expect(dump).not.toContain(adminKeyHash);
    expect(dump).not.toContain(ACCOUNT);
  });
});

/** A deployed Worker's admin routes answering every generation route with `state`; records each request. */
function fakeWorker(state: { generation: number; sealed: boolean; latestSeq: number; pending: number }) {
  const requests: Recorded[] = [];
  const adminKey = generateWatchInboxKey();
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    requests.push({ method: init?.method ?? 'GET', url: String(input), headers: new Headers(init?.headers), body: init?.body });
    return new Response(JSON.stringify(state), { status: 200 });
  }) as typeof globalThis.fetch;
  return { admin: { url: `https://${SCRIPT}.acme.workers.dev`, adminKey, fetch }, requests };
}

describe('upgradeWatchTemplate', () => {
  const access = (cf: ReturnType<typeof fakeCloudflare>) => ({ accountId: ACCOUNT, apiToken: TOKEN, fetch: cf.fetch });

  it('seals the old generation, then re-uploads with the new generation and digest, keeps secrets and sends no migration', async () => {
    const cf = fakeCloudflare();
    const worker = fakeWorker({ generation: 1, sealed: true, latestSeq: 3, pending: 0 });
    const template = { ...TEMPLATE, bytes: new TextEncoder().encode('export default {};'), mainModule: 'index.mjs' };
    const receipt = await upgradeWatchTemplate(access(cf), worker.admin, { bindingId: BINDING_ID, template, generation: 2 });
    expect(worker.requests.map(r => `${r.method} ${r.url}`)).toEqual([`POST https://${SCRIPT}.acme.workers.dev/v1/generation/seal`]);
    expect(JSON.parse(String(worker.requests[0]!.body))).toEqual({ generation: 1 });
    expect(worker.requests[0]!.headers.get('authorization')).toBe(`Bearer ${worker.admin.adminKey}`);
    const digest = await watchTemplateDigest(template.bytes);
    expect(cf.requests).toHaveLength(1);
    expect(cf.requests[0]!.method).toBe('PUT');
    const metadata = metadataOf(cf.requests[0]!);
    expect(metadata).toEqual({
      main_module: 'index.mjs',
      compatibility_date: '2026-11-01',
      bindings: [
        { type: 'durable_object_namespace', name: WATCH_HUB_BINDING, class_name: WATCH_HUB_CLASS },
        { type: 'plain_text', name: WATCH_VARS.bindingId, text: BINDING_ID },
        { type: 'plain_text', name: WATCH_VARS.generation, text: '2' },
        { type: 'plain_text', name: WATCH_VARS.templateDigest, text: digest },
      ],
      keep_bindings: ['secret_text'],
    });
    expect((cf.requests[0]!.body as FormData).get('index.mjs')).toBeInstanceOf(File);
    expect(receipt).toEqual({ scriptName: SCRIPT, templateDigest: digest, generation: 2, deployedAt: expect.any(String) });
    for (const secret of [TOKEN, worker.admin.adminKey]) expect(JSON.stringify(receipt)).not.toContain(secret);
  });

  it('refuses to switch while the old generation holds unacknowledged hits', async () => {
    const cf = fakeCloudflare();
    const worker = fakeWorker({ generation: 1, sealed: true, latestSeq: 4, pending: 1 });
    await expect(upgradeWatchTemplate(access(cf), worker.admin, { bindingId: BINDING_ID, template: TEMPLATE, generation: 2 }))
      .rejects.toMatchObject({ code: 'generation_not_drained' });
    expect(cf.requests).toHaveLength(0);
  });

  it('uploads again when an earlier attempt already landed, and refuses an unrelated generation', async () => {
    const landed = fakeCloudflare();
    const receipt = await upgradeWatchTemplate(access(landed), fakeWorker({ generation: 2, sealed: false, latestSeq: 0, pending: 0 }).admin, { bindingId: BINDING_ID, template: TEMPLATE, generation: 2 });
    expect(receipt.generation).toBe(2);
    expect(landed.requests).toHaveLength(1);
    const other = fakeCloudflare();
    await expect(upgradeWatchTemplate(access(other), fakeWorker({ generation: 4, sealed: false, latestSeq: 0, pending: 0 }).admin, { bindingId: BINDING_ID, template: TEMPLATE, generation: 2 }))
      .rejects.toMatchObject({ code: 'generation_mismatch' });
    expect(other.requests).toHaveLength(0);
  });

  it('refuses generation 1, which only connect writes', async () => {
    const cf = fakeCloudflare();
    const worker = fakeWorker({ generation: 1, sealed: true, latestSeq: 0, pending: 0 });
    await expect(upgradeWatchTemplate(access(cf), worker.admin, { bindingId: BINDING_ID, template: TEMPLATE, generation: 1 }))
      .rejects.toMatchObject({ code: 'input_invalid' });
    expect(cf.requests).toHaveLength(0);
    expect(worker.requests).toHaveLength(0);
  });

  it('maps a refused Editor token to cloudflare_unauthorized', async () => {
    const cf = fakeCloudflare(() => failure(400, [{ code: 10000, message: 'Authentication error' }]));
    await expect(upgradeWatchTemplate(access(cf), fakeWorker({ generation: 1, sealed: true, latestSeq: 0, pending: 0 }).admin, { bindingId: BINDING_ID, template: TEMPLATE, generation: 2 }))
      .rejects.toMatchObject({ code: 'cloudflare_unauthorized' });
  });
});

describe('generation seal and resume', () => {
  it('posts the generation with the admin key and returns the hub state', async () => {
    const worker = fakeWorker({ generation: 3, sealed: true, latestSeq: 9, pending: 2 });
    expect(await sealWatchGeneration(worker.admin, { generation: 3 })).toEqual({ generation: 3, sealed: true, latestSeq: 9, pending: 2 });
    await resumeWatchGeneration(worker.admin, { generation: 3 });
    expect(worker.requests.map(r => `${r.method} ${r.url.replace(worker.admin.url, '')} ${String(r.body)}`))
      .toEqual(['POST /v1/generation/seal {"generation":3}', 'POST /v1/generation/resume {"generation":3}']);
  });

  it('reports a Worker serving another generation as generation_mismatch', async () => {
    const worker = fakeWorker({ generation: 4, sealed: false, latestSeq: 0, pending: 0 });
    await expect(sealWatchGeneration(worker.admin, { generation: 3 })).rejects.toMatchObject({ code: 'generation_mismatch' });
    await expect(resumeWatchGeneration(worker.admin, { generation: 3 })).rejects.toMatchObject({ code: 'generation_mismatch' });
    await expect(sealWatchGeneration(worker.admin, { generation: 0 })).rejects.toMatchObject({ code: 'input_invalid' });
  });

  it('refuses a malformed generation state', async () => {
    const fetch = (async () => new Response(JSON.stringify({ generation: 3, sealed: 'yes', latestSeq: 0, pending: 0 }), { status: 200 })) as typeof globalThis.fetch;
    await expect(sealWatchGeneration({ url: `https://${SCRIPT}.acme.workers.dev`, adminKey: generateWatchInboxKey(), fetch }, { generation: 3 }))
      .rejects.toMatchObject({ code: 'worker_route_error' });
  });
});

describe('secrets', () => {
  it('writes a data-source secret and returns a receipt without its value', async () => {
    const cf = fakeCloudflare();
    const value = 'quotes-fixture-value-9f8e7d6c5b4a3210';
    const receipt = await putWatchSecret({ accountId: ACCOUNT, apiToken: TOKEN, fetch: cf.fetch }, { bindingId: BINDING_ID, name: 'QUOTES_API_KEY', value });
    expect(cf.requests[0]!.url).toBe(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/workers/scripts/${SCRIPT}/secrets`);
    expect(cf.requests[0]!.method).toBe('PUT');
    expect(JSON.parse(String(cf.requests[0]!.body))).toEqual({ name: 'QUOTES_API_KEY', text: value, type: 'secret_text' });
    expect(receipt).toEqual({ scriptName: SCRIPT, name: 'QUOTES_API_KEY', writtenAt: expect.any(String) });
    for (const secret of [TOKEN, value]) expect(JSON.stringify(receipt)).not.toContain(secret);
  });

  it('refuses names reserved for the template', async () => {
    const cf = fakeCloudflare();
    for (const name of [WATCH_SECRETS.inboxKeyHash, WATCH_SECRETS.adminKeyHash, 'BYOK_WATCH_ANYTHING']) {
      await expect(putWatchSecret({ accountId: ACCOUNT, apiToken: TOKEN, fetch: cf.fetch }, { bindingId: BINDING_ID, name, value: 'x' }))
        .rejects.toMatchObject({ code: 'secret_name_reserved' });
    }
    expect(cf.requests).toHaveLength(0);
  });

  it('scrubs the secret value from a Cloudflare error', async () => {
    const value = 'quotes-fixture-value-9f8e7d6c5b4a3210';
    const cf = fakeCloudflare(() => failure(400, [{ code: 10056, message: `binding value ${value} rejected` }]));
    const error = await putWatchSecret({ accountId: ACCOUNT, apiToken: TOKEN, fetch: cf.fetch }, { bindingId: BINDING_ID, name: 'QUOTES_API_KEY', value }).catch((e: unknown) => e);
    expect(JSON.stringify(error) + (error as Error).message).not.toContain(value);
  });

  it('deletes the named data-source secret using the supplied Editor token', async () => {
    const cf = fakeCloudflare(() => envelope(null));
    const name = 'QUOTES_PREVIOUS_KEY';
    const receipt = await deleteWatchSecret({ accountId: ACCOUNT, apiToken: TOKEN, fetch: cf.fetch }, { bindingId: BINDING_ID, name });
    expect(cf.requests).toHaveLength(1);
    const [request] = cf.requests;
    expect(request).toMatchObject({
      method: 'DELETE',
      url: `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/workers/scripts/${SCRIPT}/secrets/${name}`,
      body: undefined,
    });
    expect(request!.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(receipt).toEqual({ scriptName: SCRIPT, name, deletedAt: expect.any(String) });
  });

  it.each([
    ['BYOK_WATCH_ANYTHING', 'secret_name_reserved'],
    ['../QUOTES_API_KEY', 'input_invalid'],
  ])('refuses to delete %s before calling Cloudflare', async (name, code) => {
    const cf = fakeCloudflare();
    await expect(deleteWatchSecret({ accountId: ACCOUNT, apiToken: TOKEN, fetch: cf.fetch }, { bindingId: BINDING_ID, name }))
      .rejects.toMatchObject({ code });
    expect(cf.requests).toHaveLength(0);
  });

  it.each([
    [404, 'cloudflare_api_error'],
    [403, 'cloudflare_unauthorized'],
  ])('surfaces a Cloudflare %i when deleting a secret', async (status, code) => {
    const cf = fakeCloudflare(() => failure(status, []));
    await expect(deleteWatchSecret({ accountId: ACCOUNT, apiToken: TOKEN, fetch: cf.fetch }, { bindingId: BINDING_ID, name: 'QUOTES_PREVIOUS_KEY' }))
      .rejects.toMatchObject({ code, status });
  });

  it('rotates the inbox key hash', async () => {
    const cf = fakeCloudflare();
    const inboxKey = generateWatchInboxKey();
    const inboxKeyHash = await watchInboxKeyHash(inboxKey);
    const receipt = await rotateWatchInboxKey({ accountId: ACCOUNT, apiToken: TOKEN, fetch: cf.fetch }, { bindingId: BINDING_ID, inboxKeyHash });
    expect(JSON.parse(String(cf.requests[0]!.body))).toEqual({ name: WATCH_SECRETS.inboxKeyHash, text: inboxKeyHash, type: 'secret_text' });
    expect(receipt).toEqual({ scriptName: SCRIPT, rotatedAt: expect.any(String) });
    for (const secret of [TOKEN, inboxKey]) expect(JSON.stringify(receipt)).not.toContain(secret);
  });
});

describe('verifyWatchEditorToken', () => {
  it('reads the script settings', async () => {
    const cf = fakeCloudflare();
    expect(await verifyWatchEditorToken({ accountId: ACCOUNT, apiToken: TOKEN, fetch: cf.fetch }, { bindingId: BINDING_ID })).toEqual({ scriptName: SCRIPT, ok: true });
    expect(`${cf.requests[0]!.method} ${cf.requests[0]!.url}`).toBe(`GET https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/workers/scripts/${SCRIPT}/script-settings`);
  });

  it('reports a token that does not reach the script', async () => {
    const cf = fakeCloudflare(() => failure(403, [{ code: 10001, message: 'Unable to authenticate request' }]));
    await expect(verifyWatchEditorToken({ accountId: ACCOUNT, apiToken: TOKEN, fetch: cf.fetch }, { bindingId: BINDING_ID }))
      .rejects.toMatchObject({ code: 'cloudflare_unauthorized', status: 403 });
  });

  it('reports an unreachable API without the request', async () => {
    const fetch = (async () => { throw new Error(`proxy refused Bearer ${TOKEN}`); }) as typeof globalThis.fetch;
    const error = await verifyWatchEditorToken({ accountId: ACCOUNT, apiToken: TOKEN, fetch }, { bindingId: BINDING_ID }).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'cloudflare_unreachable' });
    expect((error as Error).message).not.toContain(TOKEN);
    expect((error as Error).cause).toBeUndefined();
  });

  it('refuses a binding id that cannot name a script', async () => {
    await expect(verifyWatchEditorToken({ accountId: ACCOUNT, apiToken: TOKEN, fetch: fakeCloudflare().fetch }, { bindingId: 'Bad_Id' }))
      .rejects.toMatchObject({ code: 'input_invalid' });
  });
});

describe('admin routes', () => {
  const adminKey = generateWatchInboxKey();
  const url = `https://${SCRIPT}.acme.workers.dev`;
  const put: WatchAdminPut = { version: 3, config: { title: 't' } as unknown as WatchConfig, state: 'paused' };

  it('writes and removes a watch with the admin key', async () => {
    const requests: Recorded[] = [];
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      requests.push({ method: init?.method ?? 'GET', url: String(input), headers: new Headers(init?.headers), body: init?.body });
      return new Response(JSON.stringify({ watchId: 'w1', version: 3, state: 'paused' }), { status: 200 });
    }) as typeof globalThis.fetch;
    const written = await writeWatch({ url, adminKey, fetch }, 'w1', put);
    const removed = await removeWatch({ url, adminKey, fetch }, 'w1');
    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([`PUT ${url}/v1/watches/w1`, `DELETE ${url}/v1/watches/w1`]);
    expect(requests.every((r) => r.headers.get('authorization') === `Bearer ${adminKey}`)).toBe(true);
    expect(JSON.parse(String(requests[0]!.body))).toEqual(put);
    expect(requests[1]!.body).toBeUndefined();
    expect(written).toEqual({ watchId: 'w1', version: 3, state: 'paused' });
    expect(removed).toEqual({ watchId: 'w1', removed: true });
    for (const receipt of [written, removed]) expect(JSON.stringify(receipt)).not.toContain(adminKey);
  });

  it('surfaces the Worker route error code without the admin key', async () => {
    const fetch = (async () => new Response(JSON.stringify({ error: 'version_stale', message: `stale for ${adminKey}` }), { status: 409 })) as typeof globalThis.fetch;
    const error = await writeWatch({ url, adminKey, fetch }, 'w1', put).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'worker_route_error', status: 409, routeError: 'version_stale' });
    expect((error as Error).message).not.toContain(adminKey);
  });

  it('refuses a malformed watch id or Worker URL before any request', async () => {
    const fetch = vi.fn() as unknown as typeof globalThis.fetch;
    await expect(removeWatch({ url, adminKey, fetch }, '../status')).rejects.toMatchObject({ code: 'input_invalid' });
    await expect(removeWatch({ url: `${url}/v1`, adminKey, fetch }, 'w1')).rejects.toMatchObject({ code: 'input_invalid' });
    expect(fetch).not.toHaveBeenCalled();
  });
});

it('links the dashboard pages of cloudflare_disconnect and makes no call', () => {
  expect(Object.values(CLOUDFLARE_DISCONNECT_LINKS).every((u) => u.startsWith('https://dash.cloudflare.com/'))).toBe(true);
});
