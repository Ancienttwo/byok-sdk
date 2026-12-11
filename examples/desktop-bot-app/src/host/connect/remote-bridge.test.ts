import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { describe, expect, it, vi } from 'vitest';
import { BRIDGE_VERSION, buildBridgeContract } from '../../bridge/protocol.ts';
import * as phoneContract from './phone-contract.ts';
import {
  PHONE_REMOTE_METHODS,
  REMOTE_BRIDGE_METHODS,
  createPhoneRemoteBridge,
  createRemoteBridge,
  sanitizePhoneBridgeEvent,
  sanitizePhoneCallResult,
  scopeRemoteBridgeHost,
  type RemoteBridgeEvent,
} from './remote-bridge.ts';

const runningStatus = () => ({ state: 'running', pid: 1, activeWork: 0 }) as const;

describe('remote bridge lifetime & per-caller abort', () => {
  it('cancels only the aborted caller in-flight call without affecting sibling callers', async () => {
    let resolveA!: (value: { threadId: string }) => void;
    let resolveB!: (value: { threadId: string }) => void;
    const call = vi.fn((params: unknown) => {
      const requestId = (params as { requestId: string }).requestId;
      return new Promise<{ threadId: string }>(resolve => {
        if (requestId === 'a') resolveA = resolve;
        else resolveB = resolve;
      });
    });
    const handlers = new Proxy({}, { get: () => call }) as Parameters<typeof createRemoteBridge>[0];
    const hostShutdown = new AbortController();
    const { host, drain } = createRemoteBridge(handlers, runningStatus, hostShutdown.signal);

    const callerA = new AbortController();
    const callerB = new AbortController();
    const pendingA = host.call('thread.open', { requestId: 'a', botId: 'b1', title: 'A' }, { signal: callerA.signal });
    const pendingB = host.call('thread.open', { requestId: 'b', botId: 'b1', title: 'B' }, { signal: callerB.signal });

    callerA.abort(new Error('caller A detached'));
    await expect(pendingA).resolves.toMatchObject({ ok: false, code: 'method_failed', message: 'caller A detached' });

    resolveB({ threadId: 't-b' });
    await expect(pendingB).resolves.toEqual({ ok: true, result: { threadId: 't-b' } });

    resolveA({ threadId: 't-a' });
    await drain();
  });

  it('isolates scoped consumers so detaching one drops only its listener and calls until Host shutdown', async () => {
    let resolveAdapter!: (value: { turnId: string }) => void;
    const handler = vi.fn((params: unknown) => {
      const actionId = (params as { actionId?: string } | undefined)?.actionId;
      if (actionId === 'adapter') {
        return new Promise<{ turnId: string }>(resolve => { resolveAdapter = resolve; });
      }
      return { turnId: 'ok' };
    });
    const handlers = new Proxy({}, { get: () => handler }) as Parameters<typeof createRemoteBridge>[0];
    const hostShutdown = new AbortController();
    const bridge = createRemoteBridge(handlers, runningStatus, hostShutdown.signal);

    const adapterDetach = new AbortController();
    const adapterHost = scopeRemoteBridgeHost(bridge.host, AbortSignal.any([hostShutdown.signal, adapterDetach.signal]));
    const mobileHost = scopeRemoteBridgeHost(bridge.host, hostShutdown.signal);

    const adapterEvents: RemoteBridgeEvent[] = [];
    const mobileEvents: RemoteBridgeEvent[] = [];
    adapterHost.subscribe(event => adapterEvents.push(event));
    mobileHost.subscribe(event => mobileEvents.push(event));

    const adapterCall = adapterHost.call('thread.send', { actionId: 'adapter', botId: 'b', threadId: 't', text: 'hi' });
    adapterDetach.abort(new Error('adapter failed'));
    await expect(adapterCall).resolves.toMatchObject({ ok: false, code: 'method_failed', message: 'adapter failed' });
    await expect(adapterHost.call('status', undefined)).resolves.toMatchObject({ ok: false, code: 'method_failed' });

    bridge.changed();
    expect(adapterEvents).toHaveLength(1);
    expect(mobileEvents.map(event => event.kind)).toEqual(['state', 'changed']);
    await expect(mobileHost.call('thread.send', { actionId: 'mobile', botId: 'b', threadId: 't', text: 'hi' }))
      .resolves.toEqual({ ok: true, result: { turnId: 'ok' } });

    hostShutdown.abort();
    await expect(mobileHost.call('status', undefined)).resolves.toMatchObject({ ok: false, code: 'method_failed' });
    bridge.changed();
    expect(mobileEvents).toHaveLength(2);

    resolveAdapter({ turnId: 'late' });
    await bridge.drain();
  });
});

describe('PHONE_REMOTE_METHODS gate & thread.act restriction', () => {
  it('enforces the exact 13 PHONE_REMOTE_METHODS and denies all other bridge methods with setupHint', async () => {
    expect(PHONE_REMOTE_METHODS).toEqual([
      'status', 'board.view',
      'thread.report', 'thread.markViewed',
      'activity.cards', 'activity.card',
      'thread.open', 'thread.send', 'thread.cancel',
      'thread.decideCard', 'activity.approve', 'activity.reject',
      'thread.act',
    ]);
    expect(PHONE_REMOTE_METHODS).toHaveLength(13);

    const handler = vi.fn(async () => null);
    const handlers = new Proxy({}, { get: () => handler }) as Parameters<typeof createRemoteBridge>[0];
    const { host } = createRemoteBridge(handlers, runningStatus, new AbortController().signal);
    const phone = createPhoneRemoteBridge(host);

    const { coreMethods, mainMethods, hostMethods } = buildBridgeContract();
    const phoneAllowed = new Set<string>(PHONE_REMOTE_METHODS);
    for (const method of [...new Set([...coreMethods, ...mainMethods, ...hostMethods])]) {
      if (!phoneAllowed.has(method)) {
        await expect(phone.call(method, undefined)).resolves.toMatchObject({
          ok: false,
          code: 'remote_method_forbidden',
          setupHint: expect.stringMatching(/^(desktop|settings|bot)\b/),
        });
      }
    }

    for (const excluded of [
      'thread.cancelCard', 'bot.save', 'bot.setAutonomy', 'bot.archive',
      'routine.list', 'routine.setLifecycle',
      'group.list', 'group.save',
      'watch.view', 'watch.setState',
      'usage.view',
      'thread.clear', 'thread.rename', 'thread.close', 'thread.reopen', 'thread.forward', 'thread.retryReportBlock',
      'keys.submit', 'keys.list', 'settings.get', 'settings.device',
    ]) {
      await expect(phone.call(excluded, {})).resolves.toMatchObject({
        ok: false,
        code: 'remote_method_forbidden',
        setupHint: expect.any(String),
      });
    }
    expect(REMOTE_BRIDGE_METHODS.filter(method => !phoneAllowed.has(method))).toHaveLength(27);
    await expect(phone.call('constructor', undefined)).resolves.toMatchObject({ ok: false, code: 'unknown_method' });
    expect(handler).not.toHaveBeenCalled();
  });

  it('restricts thread.act on phones to Ask answers and refuses widget actions with remote_method_forbidden', async () => {
    const actHandler = vi.fn(async () => null);
    const handlers = new Proxy({}, { get: () => actHandler }) as Parameters<typeof createRemoteBridge>[0];
    const { host } = createRemoteBridge(handlers, runningStatus, new AbortController().signal);
    const phone = createPhoneRemoteBridge(host);

    await expect(phone.call('thread.act', {
      botId: 'writer', itemKey: 'w1', action: 'submit', actionKey: 'k1', values: { ok: true },
    })).resolves.toMatchObject({ ok: false, code: 'remote_method_forbidden', setupHint: 'desktop' });
    await expect(phone.call('thread.act', {
      botId: 'writer', itemKey: 'q1', action: 'custom', actionKey: 'k2', values: {},
    })).resolves.toMatchObject({ ok: false, code: 'remote_method_forbidden', setupHint: 'desktop' });
    expect(actHandler).not.toHaveBeenCalled();

    const askParams = {
      botId: 'writer', itemKey: 'q1', action: 'answer', actionKey: 'k3', values: { answer: 'Proceed' },
    };
    await expect(phone.call('thread.act', askParams)).resolves.toEqual({ ok: true, result: null });
    expect(actHandler).toHaveBeenCalledExactlyOnceWith(askParams);
  });
});

describe('outbound phone sanitizer', () => {
  it('refuses or strips verification URLs, OAuth/device-code challenges, and bearer tokens from RPC replies', async () => {
    const challengeReply = sanitizePhoneCallResult({
      ok: true,
      result: {
        state: 'challenge',
        mode: 'device-code',
        verificationUrl: 'https://dash.cloudflare.com/oauth2/device',
        userCode: 'ABCD-1234',
      } as never,
    });
    expect(challengeReply).toMatchObject({ ok: false, code: 'method_failed' });

    const leakedReply = sanitizePhoneCallResult({
      ok: true,
      result: {
        threadId: 't1',
        nestedChallenge: {
          state: 'challenge',
          mode: 'device-code',
          verificationUrl: 'https://dash.cloudflare.com/oauth2/device?user_code=QWER-1234',
          userCode: 'QWER-1234',
        },
        accessToken: 'secret-access-token',
        bearer: 'Bearer super-secret-token',
        note: 'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.signature123 and https://www.google.com/device and byok_mcp_k1.secret2',
        safeUrl: 'https://example.com/docs/report',
      } as never,
    });
    expect(leakedReply.ok).toBe(true);
    const serialized = JSON.stringify(leakedReply);
    expect(serialized).not.toContain('dash.cloudflare.com/oauth2/device');
    expect(serialized).not.toContain('www.google.com/device');
    expect(serialized).not.toContain('QWER-1234');
    expect(serialized).not.toContain('secret-access-token');
    expect(serialized).not.toContain('super-secret-token');
    expect(serialized).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(serialized).not.toContain('byok_mcp_k1.secret2');
    expect(serialized).toContain('https://example.com/docs/report');
    expect(serialized).toContain('"threadId":"t1"');

    const failedReply = sanitizePhoneCallResult({
      ok: false,
      code: 'method_failed',
      message: 'Failed with Bearer tok-abc-1234 at https://accounts.feishu.cn/device?user_code=AUTH-CODE',
    });
    expect(failedReply).toEqual({
      ok: false,
      code: 'method_failed',
      message: 'Failed with Bearer [REDACTED] at [REDACTED]',
    });
  });

  it('drops auth push events and sanitizes pushed RemoteBridgeEvents', async () => {
    expect(sanitizePhoneBridgeEvent({
      event: 'watch.auth',
      auth: { state: 'challenge', mode: 'device-code', verificationUrl: 'https://dash.cloudflare.com/oauth2/device', userCode: 'ABCD-1234' },
    })).toBeNull();
    expect(sanitizePhoneBridgeEvent({
      event: 'google.auth',
      auth: { state: 'challenge', verificationUrl: 'https://www.google.com/device', userCode: 'ABCD-1234' },
    })).toBeNull();
    expect(sanitizePhoneBridgeEvent({ kind: 'watch.auth', verificationUrl: 'https://dash.cloudflare.com/oauth2/device' })).toBeNull();

    const sanitizedDraft = sanitizePhoneBridgeEvent({
      kind: 'draft',
      botId: 'b1',
      threadId: 't1',
      turnId: 'turn1',
      revision: 1,
      draft: {
        text: 'Sign in at https://dash.cloudflare.com/oauth2/device with Bearer secret-bearer-99',
        state: 'open',
      },
      verificationUrl: 'https://dash.cloudflare.com/oauth2/device',
    });
    expect(sanitizedDraft).toEqual({
      kind: 'draft',
      botId: 'b1',
      threadId: 't1',
      turnId: 'turn1',
      revision: 1,
      draft: {
        text: 'Sign in at [REDACTED] with Bearer [REDACTED]',
        state: 'open',
      },
    });
    expect(JSON.stringify(sanitizedDraft)).not.toContain('verificationUrl');

    const { host, emit } = createRemoteBridge({} as Parameters<typeof createRemoteBridge>[0], runningStatus, new AbortController().signal);
    const phone = createPhoneRemoteBridge(host);
    const seen: RemoteBridgeEvent[] = [];
    phone.subscribe(event => seen.push(event));
    emit({ event: 'watch.auth', auth: { state: 'challenge', verificationUrl: 'https://dash.cloudflare.com/oauth2/device', userCode: 'ABCD-1234' } } as unknown as RemoteBridgeEvent);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toEqual({ kind: 'state', state: runningStatus() });
  });
});

describe('Node-free phone contract export', () => {
  it('exports PHONE_REMOTE_METHODS and BRIDGE_VERSION with zero node: builtins in bundle closure', async () => {
    expect(phoneContract.PHONE_REMOTE_METHODS).toBe(PHONE_REMOTE_METHODS);
    expect(phoneContract.BRIDGE_VERSION).toBe(BRIDGE_VERSION);

    const manifest = JSON.parse(readFileSync(fileURLToPath(new URL('../../../package.json', import.meta.url)), 'utf8')) as {
      exports?: Record<string, { types?: string; default?: string }>;
    };
    expect(manifest.exports?.['./phone-contract']).toEqual({
      types: './src/host/connect/phone-contract.ts',
      default: './src/host/connect/phone-contract.ts',
    });

    const entry = fileURLToPath(new URL('./phone-contract.ts', import.meta.url));
    const result = await build({
      entryPoints: [entry],
      bundle: true,
      write: false,
      metafile: true,
      platform: 'neutral',
      format: 'esm',
      mainFields: ['module', 'main'],
    });
    const inputs = Object.keys(result.metafile.inputs);
    expect(inputs.some(file => file.startsWith('node:'))).toBe(false);
    const bundledCode = result.outputFiles[0]!.text;
    expect(bundledCode).not.toMatch(/['"]node:/);
  });
});
