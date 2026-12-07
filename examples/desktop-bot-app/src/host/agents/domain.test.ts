import { SIGN_IN_ARGS, SIGN_IN_ORIGINS, type Daemon, type RuntimeAccounts, type RuntimeAccountsView } from '@byok-sdk/client';
import { describe, expect, it } from 'vitest';
import { AGENT_SIGN_IN_ORIGINS } from '../../bridge/domains/agents.ts';
import { agentsDomain } from './domain.ts';

const signIn = { sessionId: 's1', runtime: 'claude', accountId: null, phase: 'starting' as const, expiresAt: '2026-12-07T12:10:00.000Z' };

function fakeAccounts() {
  const calls: unknown[][] = [];
  const listeners = new Set<() => void>();
  const views: RuntimeAccountsView[] = [
    {
      runtime: 'claude', multiple: true, default: { signIn }, adding: null,
      accounts: [{ id: '00000000-0000-4000-8000-000000000001', runtime: 'claude', label: 'Work', paused: false, identity: { email: 'w@example.com' }, createdAt: '2026-12-07T00:00:00.000Z', signIn: null }],
    },
    { runtime: 'agy', multiple: false, default: { signIn: null }, adding: null, accounts: [] },
  ];
  const accounts = {
    view: () => views,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    signIn: async (...args: unknown[]) => { calls.push(['signIn', ...args]); return { ok: true, ...signIn }; },
    cancelSignIn: (...args: unknown[]) => { calls.push(['cancel', ...args]); return { ok: true, ...signIn, phase: 'cancelled' }; },
    submitSignInCode: (...args: unknown[]) => { calls.push(['code', ...args]); return { ok: true, ...signIn, phase: 'verifying' }; },
  } as unknown as RuntimeAccounts;
  return { accounts, calls, listeners };
}

describe('agents domain', () => {
  it("gives the renderer the daemon's sign-in pages for the same AIs", () => {
    expect(AGENT_SIGN_IN_ORIGINS).toEqual(SIGN_IN_ORIGINS);
    expect(Object.keys(AGENT_SIGN_IN_ORIGINS).sort()).toEqual(Object.keys(SIGN_IN_ARGS).sort());
  });

  it("serves the daemon's accounts, forwards sign-ins, and tells the renderer when one changed", async () => {
    const { accounts, calls, listeners } = fakeAccounts();
    let changed = 0;
    const domain = agentsDomain({ daemon: { accounts } as unknown as Daemon, changed: () => { changed += 1; } });

    const view = await domain.handlers['agents.view'](undefined);
    expect(view.runtimes.map(entry => [entry.runtime, entry.accounts.map(account => account.accountId)])).toEqual([
      ['claude', [null, '00000000-0000-4000-8000-000000000001']],
      ['agy', [null]],
    ]);
    expect(view.runtimes[0]!.accounts[0]!.signIn).toMatchObject({ phase: 'starting' });

    expect(await domain.handlers['agents.signInStart']({ runtime: 'claude' })).toMatchObject({ ok: true });
    expect(await domain.handlers['agents.signInSubmitCode']({ sessionId: 's1', code: '  abc#def ' })).toMatchObject({ phase: 'verifying' });
    expect(await domain.handlers['agents.signInCancel']({ sessionId: 's1' })).toMatchObject({ phase: 'cancelled' });
    expect(calls).toEqual([['signIn', 'claude', { kind: 'default' }], ['code', 's1', 'abc#def'], ['cancel', 's1']]);
    expect(() => domain.handlers['agents.signInSubmitCode']({ sessionId: 'x', code: 'two words' })).toThrow('Invalid sign-in parameters');
    expect(() => domain.handlers['agents.signInStart']({ runtime: 'claude', extra: 1 })).toThrow('Invalid sign-in parameters');

    for (const listener of listeners) listener();
    expect(changed).toBe(1);
    await domain.close?.();
    expect(listeners.size).toBe(0);
  });
});
