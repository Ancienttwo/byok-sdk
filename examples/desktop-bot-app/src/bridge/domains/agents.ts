import type { BridgeDomain } from '../domain.ts';
import type { AgentsView, SignInChange } from '../../host/agents/types.ts';

export type { AgentAccountView, AgentRuntimeAccounts, AgentsView, SignInChange, SignInPhase, SignInView } from '../../host/agents/types.ts';

/**
 * One-button AI sign-in (plain-app redesign, owner 2026-12-07): the Host runs the AI's own login program, reads its
 * link and one-time code, and reports each phase; the person never types a command. Names agreed with #2885
 * (multi-account), which adds managed accounts behind the same calls.
 */
export interface AgentsMethods {
  'agents.view': { params: undefined; result: AgentsView };
  'agents.signInStart': { params: { runtime: string }; result: SignInChange };
  'agents.signInCancel': { params: { sessionId: string }; result: SignInChange };
  'agents.signInSubmitCode': { params: { sessionId: string; code: string }; result: SignInChange };
}

/**
 * The sign-in pages each AI's login program may send the person to: the Host reports only a link on its AI's list, and
 * the renderer opens only such a link.
 */
export const AGENT_SIGN_IN_ORIGINS: Readonly<Record<string, readonly string[]>> = {
  claude: ['https://claude.ai', 'https://console.anthropic.com', 'https://platform.claude.com'],
  codex: ['https://auth.openai.com'],
  agy: ['https://accounts.google.com'],
};

export const AGENTS_DOMAIN = {
  renderer: ['agents.view', 'agents.signInStart', 'agents.signInCancel', 'agents.signInSubmitCode'],
  main: [],
  shellToHost: [],
} as const satisfies BridgeDomain<AgentsMethods>;
