/**
 * Where one sign-in stands: `starting` until the login program prints its link, `waiting` while the person signs in
 * in the browser, `verifying` after they pasted a code, then `signedIn`, `failed` or `cancelled`.
 */
export type SignInPhase = 'starting' | 'waiting' | 'verifying' | 'signedIn' | 'failed' | 'cancelled';

export interface SignInView {
  readonly sessionId: string;
  readonly runtime: string;
  readonly phase: SignInPhase;
  /** The sign-in page, once the login program printed it; always on the AI's `AGENT_SIGN_IN_ORIGINS`. */
  readonly url?: string;
  /** A one-time code the person types on that page (device sign-in). */
  readonly userCode?: string;
  /** The program asks for a code the browser shows when it cannot hand the sign-in back by itself. */
  readonly needsCode?: boolean;
  /** When the Host gives up waiting (ISO time). */
  readonly expiresAt: string;
  /** Why a `failed` sign-in failed, in the app's words: `not_installed`, `timeout`, `exited`, `no_link`. */
  readonly error?: string;
}

/** One account of an AI. `accountId` null is the account the AI's own app is signed in to (#2885 adds managed ones). */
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

export type SignInChange =
  | ({ readonly ok: true } & SignInView)
  | { readonly ok: false; readonly code: 'not_installed' | 'unsupported' | 'no_session' | 'busy'; readonly message: string };
