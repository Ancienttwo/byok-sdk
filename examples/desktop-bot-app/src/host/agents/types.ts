import type { SignInView } from '@byok-sdk/client';

export type { SignInChange, SignInError, SignInPhase, SignInView } from '@byok-sdk/client';

/**
 * One account of an AI: `accountId` null is the AI's own default sign-in (the one its app uses), a string a managed
 * account the daemon keeps in its own folder (ADR-066).
 */
export interface AgentAccountView {
  readonly accountId: string | null;
  /** The latest sign-in of this account this Host run, until another starts. */
  readonly signIn: SignInView | null;
}

export interface AgentRuntimeAccounts {
  readonly runtime: string;
  readonly accounts: readonly AgentAccountView[];
}

/** Every AI the app can sign in to by itself, with its accounts. */
export interface AgentsView {
  readonly runtimes: readonly AgentRuntimeAccounts[];
}
