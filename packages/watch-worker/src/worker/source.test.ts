import { afterEach, describe, expect, it, vi } from 'vitest';
import type { webcrypto } from 'node:crypto';
import { ADMIN_KEY, KEYED, PUSH_DESCRIPTOR, PUSH_PATH, PUSH_SECRET, PUSH_URL, TEST_PUSH_CHANNEL, TICKER, harness, pushOptions } from './fake-do.test-support';
import { WATCH_SOURCE_TIMEOUT_MS, WatchCheckFailure, jsonNumberPullChannel, readWatchSource, type JsonNumberPullChannelSpec, type WatchSourceBinding } from './source';

type PullBinding = Extract<WatchSourceBinding, { pull: object }>;

function bindPull(descriptor: PullBinding['descriptor'], spec: JsonNumberPullChannelSpec): PullBinding {
  const pull = jsonNumberPullChannel(spec);
  pull.validate?.(descriptor);
  return { descriptor, pull };
}

const NOW = Date.UTC(2026, 11, 24, 2);
const SPEC: JsonNumberPullChannelSpec = { url: 'https://data.example/q/{pair}', pointer: '/price' };

async function read(source: PullBinding, respond: (url: string, init: RequestInit | undefined) => Response | Promise<Response>, env: Record<string, unknown> = {}) {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return respond(String(input), init);
  }) as typeof fetch;
  return { outcome: await readWatchSource(source, { pair: 'BTC/USD' }, env, fetcher, NOW), calls };
}

/** A response whose body streams `chunks` with no content-length. */
function streamed(chunks: string[]): Response {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({
    start(controller) { for (const c of chunks) controller.enqueue(encoder.encode(c)); controller.close(); },
  }));
}

describe('jsonNumberPullChannel construction (ADR-059 D5)', () => {
  const build = (spec: Partial<JsonNumberPullChannelSpec>, descriptor: PullBinding['descriptor'] = TICKER) => () => bindPull(descriptor, { ...SPEC, ...spec });

  it('accepts a declared https url whose placeholders are exactly the params', () => {
    expect(build({})).not.toThrow();
    expect(build({ url: 'https://data.example/q?pair={pair}&v=1' })).not.toThrow();
  });

  it('refuses urls that would let a config choose the host or skip a param', () => {
    expect(build({ url: 'http://data.example/q/{pair}' })).toThrow(/https/);
    expect(build({ url: 'https://{pair}.example/q' })).toThrow(/origin/);
    expect(build({ url: 'https://data.example:{pair}/q' })).toThrow();
    expect(build({ url: 'https://data.example/q' })).toThrow(/no url placeholder/);
    expect(build({ url: 'https://data.example/q/{pair}/{other}' })).toThrow(/not a param/);
    expect(build({ url: 'https://data.example/q/{pair-x}' })).toThrow(/placeholders/);
  });

  it('refuses bad pointers and a secret the descriptor does not declare', () => {
    expect(build({ pointer: 'price' })).toThrow(/pointer/);
    expect(build({ pointer: '/a~2b' })).toThrow(/escape/);
    expect(build({ asOfUnit: 's' })).toThrow(/asOfPointer/);
    expect(build({ secretHeader: { header: 'x-api-key', secret: 'QUOTE_API_KEY' } })).toThrow(/descriptor.secrets/);
    expect(build({ secretHeader: { header: 'x api', secret: 'QUOTE_API_KEY' } }, KEYED)).toThrow(/header/);
    expect(build({ secretHeader: { header: 'x-api-key', secret: 'QUOTE_API_KEY' } }, KEYED)).not.toThrow();
  });
});

describe('signed push at the Worker edge (ADR-063)', () => {
  const payload = (recipient?: string) => JSON.stringify({ params: { pair: 'BTCUSD' }, value: 42, asOf: NOW, eventId: 'tick-1', recipient });

  it.each(['hmac-sha256', 'ed25519', 'ecdsa-p256'] as const)('authenticates %s and keeps rejected traffic out of the Hub', async scheme => {
    const hmac = scheme === 'hmac-sha256';
    const bindingUrl = scheme === 'ed25519';
    const recipient = bindingUrl ? PUSH_URL : 'fixture-recipient';
    const wrongRecipient = bindingUrl ? PUSH_URL.replace('.example.', '.other.') : 'other-recipient';
    const auth = hmac
      ? { scheme, currentSecret: 'ALERT_KEY' } as const
      : { scheme, keyScope: 'global', recipientBinding: bindingUrl ? 'signed_binding_url' : { secret: 'ALERT_RECIPIENT' } } as const;
    const algorithm = scheme === 'ecdsa-p256' ? { name: 'ECDSA', namedCurve: 'P-256' } : { name: 'Ed25519' };
    const keys = hmac ? undefined : await crypto.subtle.generateKey(algorithm, true, ['sign', 'verify']) as webcrypto.CryptoKeyPair;
    const publicKeys = keys && { k1: JSON.stringify(await crypto.subtle.exportKey('jwk', keys.publicKey)) };

    async function options(body: string, timestamp: number, key = PUSH_SECRET) {
      if (!keys) return pushOptions(body, timestamp, key);
      const signing = scheme === 'ecdsa-p256' ? { name: 'ECDSA', hash: 'SHA-256' } : algorithm;
      const signature = await crypto.subtle.sign(signing, keys.privateKey, Buffer.from(`${timestamp}.${body}`));
      return { body, key: null, headers: { 'x-time': String(timestamp), 'x-signature': Buffer.from(signature).toString('hex'), 'x-key-id': 'k1' } };
    }

    const push = { ...TEST_PUSH_CHANNEL, publicKeys };
    const descriptor = {
      ...PUSH_DESCRIPTOR,
      secrets: hmac ? ['ALERT_KEY'] : bindingUrl ? [] : ['ALERT_RECIPIENT'],
      channel: { ...PUSH_DESCRIPTOR.channel, auth },
    };
    const h = harness([{ descriptor, push }], NOW, { ALERT_KEY: PUSH_SECRET, ALERT_RECIPIENT: recipient });
    const valid = await options(payload(recipient), NOW);
    const tampered = { ...valid, body: valid.body.replace('42', '43') };
    expect(await h.call('POST', PUSH_PATH, tampered)).toMatchObject({ status: 401, body: { error: 'invalid_signature' } });
    if (hmac) {
      expect(await h.call('POST', PUSH_PATH, await options(payload(), NOW, 'another-endpoint-key'))).toMatchObject({
        status: 401, body: { error: 'invalid_signature' },
      });
    } else {
      expect(await h.call('POST', PUSH_PATH, await options(payload(wrongRecipient), NOW))).toMatchObject({
        status: 401, body: { error: 'recipient_mismatch' },
      });
    }
    const stale = NOW - descriptor.channel.replayWindowSec * 1000 - 1;
    expect(await h.call('POST', PUSH_PATH, await options(payload(recipient), stale))).toMatchObject({
      status: 401, body: { error: 'timestamp_out_of_window' },
    });
    expect(h.gets).toEqual([]);
    expect(await h.call('POST', PUSH_PATH, valid)).toEqual({ status: 200, body: { accepted: true, matched: 0 } });
    expect(h.gets).toHaveLength(1);
    expect(h.calls).toEqual([]);
  });

  it('looks up the optional previous HMAC slot without allowing it to replace a missing current slot', async () => {
    const descriptor = { ...PUSH_DESCRIPTOR, channel: { ...PUSH_DESCRIPTOR.channel, auth: {
      scheme: 'hmac-sha256', currentSecret: 'ALERT_KEY', previousSecret: 'OLD_ALERT_KEY',
    } as const } };
    const h = harness([{ descriptor, push: TEST_PUSH_CHANNEL }], NOW, { OLD_ALERT_KEY: PUSH_SECRET });
    const event = pushOptions(payload(), NOW);
    expect(await h.call('POST', PUSH_PATH, event)).toMatchObject({ status: 503, body: { error: 'secret_missing' } });
    expect(h.gets).toEqual([]);
    h.env.ALERT_KEY = 'fixture-new-key';
    expect(await h.call('POST', PUSH_PATH, event)).toMatchObject({ status: 200, body: { accepted: true } });
  });

  it('refuses a signed-push route outside its declared method, source, size and payload contract', async () => {
    const descriptor = { ...PUSH_DESCRIPTOR, maxBytes: 128 };
    const h = harness([{ descriptor, push: TEST_PUSH_CHANNEL }, bindPull(KEYED, SPEC)], NOW, { ALERT_KEY: PUSH_SECRET });
    const rejects = [
      ['GET', PUSH_PATH, {}, 405, 'method_not_allowed'],
      ['POST', '/v1/push/unknown', {}, 404, 'not_found'],
      ['POST', `/v1/push/${KEYED.id}`, {}, 404, 'not_found'],
      ['POST', '/__byok/ingest-push', { key: ADMIN_KEY }, 404, 'not_found'],
      ['POST', PUSH_PATH, { key: ADMIN_KEY, body: payload() }, 401, 'unauthorized'],
      ['POST', PUSH_PATH, pushOptions('x'.repeat(129), NOW), 413, 'payload_too_large'],
      ['POST', PUSH_PATH, { ...pushOptions(payload(), NOW), headers: { 'content-length': '129' } }, 413, 'payload_too_large'],
      ['POST', PUSH_PATH, pushOptions('not-json', NOW), 400, 'source_not_json'],
      ['POST', PUSH_PATH, pushOptions(payload().replace('pair', 'nope'), NOW), 400, 'watch_params_invalid'],
      ['POST', PUSH_PATH, pushOptions(payload().replace('42', '"42"'), NOW), 400, 'source_not_number'],
      ['POST', PUSH_PATH, pushOptions(payload().replace(String(NOW), '1'), NOW), 400, 'source_not_number'],
      ['POST', PUSH_PATH, pushOptions(payload().replace('tick-1', ''), NOW), 400, 'bad_request'],
    ] as const;
    for (const [method, path, options, status, error] of rejects) {
      expect(await h.call(method, path, options)).toMatchObject({ status, body: { error } });
    }
    expect(h.gets).toEqual([]);
    expect(h.calls).toEqual([]);
  });
});

describe('jsonNumberPullChannel reads', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('GETs the encoded url without following redirects and reads the pointer', async () => {
    const source = bindPull(TICKER, SPEC);
    const { outcome, calls } = await read(source, () => Response.json({ price: 42.5 }));
    expect(outcome).toEqual({ ok: true, reading: { value: 42.5, asOf: NOW } });
    expect(calls[0]!.url).toBe('https://data.example/q/BTC%2FUSD');
    expect(calls[0]!.init).toMatchObject({ method: 'GET', redirect: 'manual' });
  });

  it('resolves RFC 6901 escapes and array indexes', async () => {
    const source = bindPull(TICKER, { ...SPEC, pointer: '/a~1b/m~0n/1' });
    expect((await read(source, () => Response.json({ 'a/b': { 'm~n': [1, 7] } }))).outcome).toEqual({ ok: true, reading: { value: 7, asOf: NOW } });
    const root = bindPull(TICKER, { ...SPEC, pointer: '' });
    expect((await read(root, () => Response.json(3))).outcome).toMatchObject({ ok: true, reading: { value: 3 } });
  });

  it('reads asOf in ms, seconds or ISO 8601', async () => {
    const at = Date.UTC(2026, 11, 24, 1, 59);
    for (const [unit, raw] of [['ms', at], ['s', at / 1000], ['iso', new Date(at).toISOString()]] as const) {
      const source = bindPull(TICKER, { ...SPEC, asOfPointer: '/t', asOfUnit: unit });
      expect((await read(source, () => Response.json({ price: 1, t: raw }))).outcome).toEqual({ ok: true, reading: { value: 1, asOf: at } });
    }
    const source = bindPull(TICKER, { ...SPEC, asOfPointer: '/t', asOfUnit: 'iso' });
    expect((await read(source, () => Response.json({ price: 1, t: 'yesterday' }))).outcome).toMatchObject({ ok: false, code: 'source_not_number' });
  });

  it('maps every failure to its check error', async () => {
    const source = bindPull(TICKER, SPEC);
    expect((await read(source, () => new Response('x', { status: 500 }))).outcome).toMatchObject({ ok: false, code: 'source_http_error' });
    expect((await read(source, () => new Response(null, { status: 302, headers: { location: 'https://evil.example/' } }))).outcome).toMatchObject({ ok: false, code: 'source_http_error' });
    expect((await read(source, () => new Response('<html>'))).outcome).toMatchObject({ ok: false, code: 'source_not_json' });
    expect((await read(source, () => Response.json({ price: '42' }))).outcome).toMatchObject({ ok: false, code: 'source_not_number' });
    expect((await read(source, () => Response.json({ other: 1 }))).outcome).toMatchObject({ ok: false, code: 'source_not_number' });
    expect((await read(source, () => { throw new TypeError('network down'); })).outcome).toMatchObject({ ok: false, code: 'source_failed' });
  });

  it('stops reading past maxBytes, declared or streamed', async () => {
    const small: PullBinding['descriptor'] = { ...TICKER, maxBytes: 16 };
    const source = bindPull(small, SPEC);
    const big = JSON.stringify({ price: 1, pad: 'x'.repeat(64) });
    expect((await read(source, () => new Response(big, { headers: { 'content-length': String(big.length) } }))).outcome).toMatchObject({ ok: false, code: 'source_too_large' });
    expect((await read(source, () => streamed(['{"price":1,', '"pad":"xxxxxxxxxx"}']))).outcome).toMatchObject({ ok: false, code: 'source_too_large' });
    expect((await read(source, () => streamed(['{"price"', ':12}']))).outcome).toEqual({ ok: true, reading: { value: 12, asOf: NOW } });
  });

  it('sends only a declared secret, and fails with secret_missing before any request', async () => {
    const source = bindPull(KEYED, { ...SPEC, secretHeader: { header: 'x-api-key', secret: 'QUOTE_API_KEY' } });
    const missing = await read(source, () => Response.json({ price: 1 }));
    expect(missing.outcome).toMatchObject({ ok: false, code: 'secret_missing' });
    expect(missing.calls).toHaveLength(0);
    const present = await read(source, () => Response.json({ price: 1 }), { QUOTE_API_KEY: 'k' });
    expect(present.outcome.ok).toBe(true);
    expect(new Headers(present.calls[0]!.init!.headers).get('x-api-key')).toBe('k');
  });

  it('exposes to a source only the secrets its descriptor declares', async () => {
    const seen: Array<string | undefined> = [];
    const source: PullBinding = { descriptor: KEYED, pull: { read: async (_, io) => { seen.push(io.secret('QUOTE_API_KEY'), io.secret('OTHER')); return { value: 1, asOf: io.now }; } } };
    await readWatchSource(source, {}, { QUOTE_API_KEY: 'k', OTHER: 'o' }, fetch, NOW);
    expect(seen).toEqual(['k', undefined]);
  });

  it(`times out at ${WATCH_SOURCE_TIMEOUT_MS} ms even when the source ignores the signal`, async () => {
    vi.useFakeTimers();
    const source: PullBinding = { descriptor: TICKER, pull: { read: () => new Promise(() => {}) } };
    const pending = readWatchSource(source, {}, {}, fetch, NOW);
    await vi.advanceTimersByTimeAsync(WATCH_SOURCE_TIMEOUT_MS);
    expect(await pending).toMatchObject({ ok: false, code: 'source_timeout' });
  });

  it('refuses readings that are not finite numbers with epoch-ms asOf', async () => {
    const of = (reading: unknown): PullBinding => ({ descriptor: TICKER, pull: { read: async () => reading as never } });
    expect(await readWatchSource(of({ value: Number.NaN, asOf: NOW }), {}, {}, fetch, NOW)).toMatchObject({ ok: false, code: 'source_not_number' });
    expect(await readWatchSource(of({ value: 1, asOf: 1.5 }), {}, {}, fetch, NOW)).toMatchObject({ ok: false, code: 'source_failed' });
    const thrower: PullBinding = { descriptor: TICKER, pull: { read: async () => { throw new WatchCheckFailure('source_not_json', 'custom'); } } };
    expect(await readWatchSource(thrower, {}, {}, fetch, NOW)).toEqual({ ok: false, code: 'source_not_json', message: 'custom' });
  });
});
