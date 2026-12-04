import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WatchSourceDescriptor } from '@byok-sdk/protocol/watch';
import { KEYED, TICKER } from './fake-do.test-support';
import { WATCH_SOURCE_TIMEOUT_MS, WatchCheckFailure, jsonNumberSource, readWatchSource, type JsonNumberSourceSpec, type WatchSource } from './source';

const NOW = Date.UTC(2026, 11, 24, 2);
const SPEC: JsonNumberSourceSpec = { url: 'https://data.example/q/{pair}', pointer: '/price' };

async function read(source: WatchSource, respond: (url: string, init: RequestInit | undefined) => Response | Promise<Response>, env: Record<string, unknown> = {}) {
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

describe('jsonNumberSource construction (ADR-059 D5)', () => {
  const build = (spec: Partial<JsonNumberSourceSpec>, descriptor: WatchSourceDescriptor = TICKER) => () => jsonNumberSource(descriptor, { ...SPEC, ...spec });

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

describe('jsonNumberSource reads', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('GETs the encoded url without following redirects and reads the pointer', async () => {
    const source = jsonNumberSource(TICKER, SPEC);
    const { outcome, calls } = await read(source, () => Response.json({ price: 42.5 }));
    expect(outcome).toEqual({ ok: true, reading: { value: 42.5, asOf: NOW } });
    expect(calls[0]!.url).toBe('https://data.example/q/BTC%2FUSD');
    expect(calls[0]!.init).toMatchObject({ method: 'GET', redirect: 'manual' });
  });

  it('resolves RFC 6901 escapes and array indexes', async () => {
    const source = jsonNumberSource(TICKER, { ...SPEC, pointer: '/a~1b/m~0n/1' });
    expect((await read(source, () => Response.json({ 'a/b': { 'm~n': [1, 7] } }))).outcome).toEqual({ ok: true, reading: { value: 7, asOf: NOW } });
    const root = jsonNumberSource(TICKER, { ...SPEC, pointer: '' });
    expect((await read(root, () => Response.json(3))).outcome).toMatchObject({ ok: true, reading: { value: 3 } });
  });

  it('reads asOf in ms, seconds or ISO 8601', async () => {
    const at = Date.UTC(2026, 11, 24, 1, 59);
    for (const [unit, raw] of [['ms', at], ['s', at / 1000], ['iso', new Date(at).toISOString()]] as const) {
      const source = jsonNumberSource(TICKER, { ...SPEC, asOfPointer: '/t', asOfUnit: unit });
      expect((await read(source, () => Response.json({ price: 1, t: raw }))).outcome).toEqual({ ok: true, reading: { value: 1, asOf: at } });
    }
    const source = jsonNumberSource(TICKER, { ...SPEC, asOfPointer: '/t', asOfUnit: 'iso' });
    expect((await read(source, () => Response.json({ price: 1, t: 'yesterday' }))).outcome).toMatchObject({ ok: false, code: 'source_not_number' });
  });

  it('maps every failure to its check error', async () => {
    const source = jsonNumberSource(TICKER, SPEC);
    expect((await read(source, () => new Response('x', { status: 500 }))).outcome).toMatchObject({ ok: false, code: 'source_http_error' });
    expect((await read(source, () => new Response(null, { status: 302, headers: { location: 'https://evil.example/' } }))).outcome).toMatchObject({ ok: false, code: 'source_http_error' });
    expect((await read(source, () => new Response('<html>'))).outcome).toMatchObject({ ok: false, code: 'source_not_json' });
    expect((await read(source, () => Response.json({ price: '42' }))).outcome).toMatchObject({ ok: false, code: 'source_not_number' });
    expect((await read(source, () => Response.json({ other: 1 }))).outcome).toMatchObject({ ok: false, code: 'source_not_number' });
    expect((await read(source, () => { throw new TypeError('network down'); })).outcome).toMatchObject({ ok: false, code: 'source_failed' });
  });

  it('stops reading past maxBytes, declared or streamed', async () => {
    const small: WatchSourceDescriptor = { ...TICKER, maxBytes: 16 };
    const source = jsonNumberSource(small, SPEC);
    const big = JSON.stringify({ price: 1, pad: 'x'.repeat(64) });
    expect((await read(source, () => new Response(big, { headers: { 'content-length': String(big.length) } }))).outcome).toMatchObject({ ok: false, code: 'source_too_large' });
    expect((await read(source, () => streamed(['{"price":1,', '"pad":"xxxxxxxxxx"}']))).outcome).toMatchObject({ ok: false, code: 'source_too_large' });
    expect((await read(source, () => streamed(['{"price"', ':12}']))).outcome).toEqual({ ok: true, reading: { value: 12, asOf: NOW } });
  });

  it('sends only a declared secret, and fails with secret_missing before any request', async () => {
    const source = jsonNumberSource(KEYED, { ...SPEC, secretHeader: { header: 'x-api-key', secret: 'QUOTE_API_KEY' } });
    const missing = await read(source, () => Response.json({ price: 1 }));
    expect(missing.outcome).toMatchObject({ ok: false, code: 'secret_missing' });
    expect(missing.calls).toHaveLength(0);
    const present = await read(source, () => Response.json({ price: 1 }), { QUOTE_API_KEY: 'k' });
    expect(present.outcome.ok).toBe(true);
    expect(new Headers(present.calls[0]!.init!.headers).get('x-api-key')).toBe('k');
  });

  it('exposes to a source only the secrets its descriptor declares', async () => {
    const seen: Array<string | undefined> = [];
    const source: WatchSource = { descriptor: KEYED, read: async (_, io) => { seen.push(io.secret('QUOTE_API_KEY'), io.secret('OTHER')); return { value: 1, asOf: io.now }; } };
    await readWatchSource(source, {}, { QUOTE_API_KEY: 'k', OTHER: 'o' }, fetch, NOW);
    expect(seen).toEqual(['k', undefined]);
  });

  it(`times out at ${WATCH_SOURCE_TIMEOUT_MS} ms even when the source ignores the signal`, async () => {
    vi.useFakeTimers();
    const source: WatchSource = { descriptor: TICKER, read: () => new Promise(() => {}) };
    const pending = readWatchSource(source, {}, {}, fetch, NOW);
    await vi.advanceTimersByTimeAsync(WATCH_SOURCE_TIMEOUT_MS);
    expect(await pending).toMatchObject({ ok: false, code: 'source_timeout' });
  });

  it('refuses readings that are not finite numbers with epoch-ms asOf', async () => {
    const of = (reading: unknown): WatchSource => ({ descriptor: TICKER, read: async () => reading as never });
    expect(await readWatchSource(of({ value: Number.NaN, asOf: NOW }), {}, {}, fetch, NOW)).toMatchObject({ ok: false, code: 'source_not_number' });
    expect(await readWatchSource(of({ value: 1, asOf: 1.5 }), {}, {}, fetch, NOW)).toMatchObject({ ok: false, code: 'source_failed' });
    const thrower: WatchSource = { descriptor: TICKER, read: async () => { throw new WatchCheckFailure('source_not_json', 'custom'); } };
    expect(await readWatchSource(thrower, {}, {}, fetch, NOW)).toEqual({ ok: false, code: 'source_not_json', message: 'custom' });
  });
});
