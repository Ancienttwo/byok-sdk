import type { RuntimeAccounts } from '@byok-sdk/client';
import { z } from 'zod';
import type { AgentsMethods } from '../../bridge/domains/agents.ts';
import { BridgeError } from '../../bridge/protocol.ts';
import type { HostContext, HostDomain } from '../domains.ts';
import type { AgentsView } from './types.ts';

const runtimeId = z.string().min(1).max(64);
const sessionId = z.string().min(1).max(128);
/** A code a browser shows for a login program to finish with: printable, one line. */
const code = z.string().trim().regex(/^[\x21-\x7e]{1,512}$/);

function params<T>(schema: z.ZodType<T>, raw: unknown): T {
  const result = schema.safeParse(raw);
  if (!result.success) throw new BridgeError('invalid_params', 'Invalid sign-in parameters');
  return result.data;
}

/** The daemon's accounts (ADR-066) as Settings › AI accounts shows them: the default sign-in first, then managed ones. */
export function agentsView(accounts: Pick<RuntimeAccounts, 'view'>): AgentsView {
  return {
    runtimes: accounts.view().map(entry => ({
      runtime: entry.runtime,
      accounts: [
        { accountId: null, signIn: entry.default.signIn },
        ...entry.accounts.map(account => ({ accountId: account.id, signIn: account.signIn })),
      ],
    })),
  };
}

/**
 * The `agents` domain: one-button sign-in to each AI. The daemon runs the AI's own login program (ADR-066 D3) and
 * reports each phase; the Host only forwards the calls and tells the renderer when a sign-in changed.
 */
export function agentsDomain(context: Pick<HostContext, 'daemon' | 'changed'>): HostDomain<AgentsMethods> {
  const accounts = context.daemon.accounts;
  const unsubscribe = accounts.subscribe(() => context.changed());
  return {
    handlers: {
      'agents.view': () => agentsView(accounts),
      'agents.signInStart': raw => accounts.signIn(params(z.strictObject({ runtime: runtimeId }), raw).runtime, { kind: 'default' }),
      'agents.signInCancel': raw => accounts.cancelSignIn(params(z.strictObject({ sessionId }), raw).sessionId),
      'agents.signInSubmitCode': raw => {
        const parsed = params(z.strictObject({ sessionId, code }), raw);
        return accounts.submitSignInCode(parsed.sessionId, parsed.code);
      },
    },
    // The daemon stops its login programs when it shuts down.
    close: async () => unsubscribe(),
  };
}

export async function createAgentsDomain(context: HostContext): Promise<HostDomain<AgentsMethods>> {
  return agentsDomain(context);
}
