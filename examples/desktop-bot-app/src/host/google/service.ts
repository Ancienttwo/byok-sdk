import type { SecretStore } from '@byok-sdk/keys';
import { z } from 'zod';
import {
  GOOGLE_SERVICE_SCOPES, type GoogleConnect, type GoogleLogin, type GoogleLoginEvent, type GoogleLoginMode,
  type GoogleService, type GoogleView,
} from '../../bridge/domains/google.ts';
import { BridgeError } from '../../bridge/protocol.ts';
import type { RoleLocale } from '../conversation/catalog.ts';
import { parseHostExternalUrl } from '../external-url.ts';
import type { HostStore, StoredGoogleAccount } from '../store/store.ts';
import { GoogleHttpError, type GoogleConsent, type GoogleOAuth } from './oauth.ts';

const subject = z.string().min(1);
const credentialSchema = z.strictObject({ refreshToken: z.string().min(1), mode: z.enum(['browser', 'device-code']) });
type Credential = z.infer<typeof credentialSchema>;
const identity = z.object({ email: z.email(), sub: subject });
const services = Object.keys(GOOGLE_SERVICE_SCOPES) as GoogleService[];
const granted = (scope: string, service: GoogleService): boolean => scope.split(/\s+/).includes(GOOGLE_SERVICE_SCOPES[service]);
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);

function decodeSecret<T>(text: string, schema: z.ZodType<T>, message: string): T {
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new Error(message); }
  const decoded = schema.safeParse(value);
  if (!decoded.success) throw new Error(message);
  return decoded.data;
}

export class GoogleConsentRequired extends Error {}

export const GOOGLE_UNAVAILABLE: GoogleView = {
  state: 'unavailable', email: null, services: { drive: false }, login: null,
};

interface AccessToken { readonly value: string; readonly expiresAt: number }
interface Attempt { readonly controller: AbortController; login: GoogleLogin | null; done: Promise<void> }
export interface GoogleAccess {
  readonly locale: RoleLocale;
  request(input: URL, init?: RequestInit): Promise<Response>;
}

interface GoogleServiceOptions {
  readonly oauth: GoogleOAuth;
  readonly secrets: SecretStore<string>;
  readonly credentialName: string;
  readonly store: HostStore;
  readonly externalOrigins: readonly string[];
  readonly shutdownSignal: AbortSignal;
  readonly changed: () => void;
  readonly onAuthEvent: (event: GoogleLoginEvent) => void;
  readonly now?: () => number;
}

export class GoogleConnection {
  readonly #options: GoogleServiceOptions;
  readonly #now: () => number;
  #attempt?: Attempt;
  #access?: AccessToken;
  #operations: Promise<unknown> = Promise.resolve();

  constructor(options: GoogleServiceOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
  }

  view(): GoogleView {
    const account = this.#options.store.googleAccount();
    return {
      state: this.#attempt ? 'signing_in' : account?.expired ? 'expired' : account ? 'connected' : 'none',
      email: account?.email ?? null,
      services: Object.fromEntries(services.map(service => [service, granted(account?.scopes ?? '', service)])) as GoogleView['services'],
      login: this.#attempt?.login ?? null,
    };
  }

  connect({ mode = 'browser', services: requested, locale = 'en' }: GoogleConnect): GoogleView {
    if (this.#attempt) return this.view();
    const controller = new AbortController();
    const attempt: Attempt = { controller, login: mode === 'browser' ? { mode } : null, done: Promise.resolve() };
    this.#attempt = attempt;
    attempt.done = this.#run(async () => {
      let event: GoogleLoginEvent;
      try {
        const signal = AbortSignal.any([controller.signal, this.#options.shutdownSignal]);
        signal.throwIfAborted();
        const prior = this.#options.store.googleAccount();
        const scope = ['openid', 'email', ...services.filter(
          service => requested.includes(service) || granted(prior?.scopes ?? '', service),
        ).map(service => GOOGLE_SERVICE_SCOPES[service])].join(' ');
        let email = '';
        const accept = async (grant: GoogleConsent) => {
          signal.throwIfAborted();
          // The ID token came straight from Google's token endpoint over TLS, so its claims need no signature check (OIDC Core 3.1.3.7).
          const data = decodeSecret(Buffer.from(grant.id_token.split('.')[1] ?? '', 'base64url').toString('utf8'), identity, 'Google returned an invalid identity token');
          const credential: Credential = { mode, refreshToken: grant.refresh_token };
          await this.#options.secrets.set(this.#options.credentialName, JSON.stringify(credential));
          this.#options.store.setGoogleAccount({ subject: data.sub, email: data.email, scopes: grant.scope, locale });
          this.#cache(grant);
          email = data.email;
        };
        if (mode === 'browser') {
          await this.#options.oauth.browser(scope, locale, AbortSignal.any([signal, AbortSignal.timeout(10 * 60_000)]), accept);
        } else {
          await this.#options.oauth.device(scope, signal, (url, userCode) => {
            const verificationUrl = parseHostExternalUrl(url, this.#options.externalOrigins);
            if (!verificationUrl) throw new Error('Google gave an invalid device sign-in link');
            attempt.login = { mode, verificationUrl, userCode };
            this.#emit({ state: 'challenge', verificationUrl, userCode });
          }, accept);
        }
        event = { state: 'succeeded', email };
      } catch (error) {
        event = controller.signal.aborted || this.#options.shutdownSignal.aborted ? { state: 'cancelled' }
          : { state: 'failed', code: error instanceof GoogleHttpError ? error.oauthCode ?? 'google_failed' : 'google_failed', message: messageOf(error) };
      }
      this.#attempt = undefined;
      this.#emit(event);
    });
    this.#emit({ state: 'starting' });
    return this.view();
  }

  async cancel(): Promise<GoogleView> {
    this.#attempt?.controller.abort();
    await this.#attempt?.done;
    return this.view();
  }

  async disconnect(): Promise<GoogleView> {
    await this.cancel();
    return this.#run(async () => {
      const credential = await this.#credential();
      if (credential) {
        await this.#options.oauth.revoke(credential.refreshToken, this.#options.shutdownSignal);
        this.#access = undefined;
        await this.#options.secrets.delete(this.#options.credentialName);
      }
      this.#options.store.clearGoogleAccount();
      this.#options.changed();
      return this.view();
    });
  }

  async use<T>(service: GoogleService, operation: (access: GoogleAccess) => Promise<T>): Promise<T> {
    return this.#run(async () => {
      const account = this.#options.store.googleAccount();
      if (account?.expired) throw new BridgeError('google_expired', 'Reconnect your Google account to continue.');
      if (!account || !granted(account.scopes, service)) throw new GoogleConsentRequired();
      const getAccess = async () => {
        if (this.#access && this.#access.expiresAt > this.#now()) return this.#access.value;
        const credential = await this.#credential();
        if (!credential) throw this.#expire();
        try {
          const token = await this.#options.oauth.refresh(credential.mode, credential.refreshToken, this.#options.shutdownSignal);
          if (token.refresh_token) {
            await this.#options.secrets.set(this.#options.credentialName, JSON.stringify({ ...credential, refreshToken: token.refresh_token }));
          }
          if (token.scope !== undefined && token.scope !== account.scopes) {
            this.#options.store.setGoogleAccount({ ...account, scopes: token.scope });
            this.#options.changed();
            if (!granted(token.scope, service)) throw new GoogleConsentRequired();
          }
          return this.#cache(token);
        } catch (error) {
          if (error instanceof GoogleHttpError && error.oauthCode === 'invalid_grant') throw this.#expire();
          throw error;
        }
      };
      const request = async (url: URL, init?: RequestInit) => {
        const send = async () => {
          const headers = new Headers(init?.headers);
          headers.set('Authorization', `Bearer ${await getAccess()}`);
          return fetch(url, { ...init, headers, signal: this.#options.shutdownSignal, redirect: 'error' });
        };
        const response = await send();
        if (response.status !== 401) return response;
        await response.body?.cancel();
        this.#access = undefined;
        return send();
      };
      await getAccess();
      return operation({ locale: account.locale, request });
    });
  }

  #expire(): BridgeError {
    this.#access = undefined;
    this.#options.store.expireGoogleAccount();
    this.#options.changed();
    return new BridgeError('google_expired', 'Reconnect your Google account to continue.');
  }

  async #credential(): Promise<Credential | undefined> {
    const secret = await this.#options.secrets.get(this.#options.credentialName);
    return secret === undefined ? undefined : decodeSecret(secret, credentialSchema, 'The stored Google credential could not be read');
  }

  #cache(token: { access_token: string; expires_in: number }): string {
    this.#access = { value: token.access_token, expiresAt: this.#now() + token.expires_in * 1000 };
    return this.#access.value;
  }

  #emit(event: GoogleLoginEvent): void {
    this.#options.changed();
    this.#options.onAuthEvent(event);
  }

  // Serialize account changes with Drive writes so a disconnect cannot publish stale file mappings afterward.
  #run<T>(operation: () => Promise<T>): Promise<T> {
    const pending = this.#operations.then(operation);
    this.#operations = pending.catch(() => {});
    return pending;
  }
}
