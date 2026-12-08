import { buildRuntimeEnvironment, type RuntimeEnvironmentPolicy } from '@byok-sdk/client';
import { z } from 'zod';
import type { AgentsMethods } from '../../bridge/domains/agents.ts';
import { BridgeError } from '../../bridge/protocol.ts';
import type { HostContext, HostDomain } from '../domains.ts';
import { SIGN_IN_ARGS, SignInSessions, type SignInSpawn } from './sign-in.ts';

const runtimeId = z.string().min(1).max(64);
const sessionId = z.string().min(1).max(128);
/** A code a browser shows for a login program to finish with: printable, one line. */
const code = z.string().trim().regex(/^[\x21-\x7e]{1,512}$/);

function params<T>(schema: z.ZodType<T>, raw: unknown): T {
  const result = schema.safeParse(raw);
  if (!result.success) throw new BridgeError('invalid_params', 'Invalid sign-in parameters');
  return result.data;
}

/**
 * The `agents` domain: one-button sign-in to each AI. The AI's login program comes from the daemon's runtime read, the
 * same one Settings › AI accounts shows; a runtime the read found no program for cannot sign in.
 */
/** The policy compose.ts gives the claude, codex and agy adapters; a sign-in runs under the same environment. */
const LOGIN_SHELL: RuntimeEnvironmentPolicy = { base: 'login-shell' };

export function agentsDomain(
  context: Pick<HostContext, 'daemon' | 'changed'>,
  overrides: { spawn?: SignInSpawn; environment?: (runtime: string) => Promise<Readonly<Record<string, string>>> } = {},
): HostDomain<AgentsMethods> {
  const { spawn } = overrides;
  const sessions = new SignInSessions({
    executable: runtime => context.daemon.status().runtimes.find(entry => entry.id === runtime && entry.present)?.executablePath,
    environment: overrides.environment ?? (async () => (await buildRuntimeEnvironment(LOGIN_SHELL)).env),
    changed: () => context.changed(),
    ...(spawn === undefined ? {} : { spawn }),
  });
  return {
    handlers: {
      'agents.view': () => ({
        runtimes: Object.keys(SIGN_IN_ARGS).map(runtime => ({
          runtime,
          accounts: [{ accountId: null, signIn: sessions.latest(runtime) }],
        })),
      }),
      'agents.signInStart': raw => sessions.start(params(z.strictObject({ runtime: runtimeId }), raw).runtime),
      'agents.signInCancel': raw => sessions.cancel(params(z.strictObject({ sessionId }), raw).sessionId),
      'agents.signInSubmitCode': raw => {
        const parsed = params(z.strictObject({ sessionId, code }), raw);
        return sessions.submitCode(parsed.sessionId, parsed.code);
      },
    },
    close: async () => sessions.close(),
  };
}

export async function createAgentsDomain(context: HostContext): Promise<HostDomain<AgentsMethods>> {
  return agentsDomain(context);
}
