import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { z } from 'zod';
import type { OAuthLoginMode } from '../../bridge/domains/oauth.ts';
import type { RoleLocale } from '../conversation/catalog.ts';
import { listenEphemeralLoopback } from '../loopback-port.ts';

const OPEN_URL = promisify(execFile);
const CONNECTED: Record<RoleLocale, string> = {
  en: 'Connected. You can go back to the app.',
  'zh-Hans': '已连接，可以回到 App 了',
  'zh-Hant': '已連接，可以回到 App 了',
};
const CALLBACK = '/oauth/callback';
const nonempty = z.string().min(1);
const token = z.object({
  access_token: nonempty, expires_in: z.number().positive(), scope: z.string().optional(),
  refresh_token: nonempty.optional(),
});
const consent = token.extend({ id_token: nonempty.optional(), scope: z.string(), refresh_token: nonempty });
export type OAuthConsent = z.infer<typeof consent>;
type Account = { readonly subject: string; readonly email: string };
type Accept = (grant: OAuthConsent, account: Account) => Promise<void>;

const deviceCode = z.looseObject({
  device_code: nonempty, user_code: nonempty,
  expires_in: z.number().int().positive(), interval: z.number().int().positive(),
});
const providerError = z.object({
  error: z.union([z.string(), z.object({ message: z.string() })]).optional(),
  error_description: z.string().optional(), error_code: z.string().optional(),
});

export class OAuthHttpError extends Error {
  constructor(readonly status: number, readonly oauthCode: string | undefined, message: string) {
    super(message);
  }
}

export async function oauthFailure(response: Response, provider: string): Promise<OAuthHttpError> {
  const decoded = providerError.safeParse(await response.json().catch(() => undefined));
  const error = decoded.data?.error;
  const oauthCode = typeof error === 'string' ? error : decoded.data?.error_code;
  return new OAuthHttpError(response.status, oauthCode, decoded.data?.error_description
    ?? (typeof error === 'object' ? error.message : oauthCode) ?? `${provider} returned HTTP ${response.status}`);
}

async function readTokenReply<T>(response: Response, schema: z.ZodType<T>, provider: string): Promise<T> {
  const parsed = schema.safeParse(await response.json().catch(() => undefined));
  if (!parsed.success) throw new Error(`${provider} returned an invalid token response`);
  return parsed.data;
}

async function openBrowser(url: string): Promise<void> {
  const platform = process.platform;
  const options = { windowsHide: true, timeout: 30_000 };
  if (platform === 'win32') await OPEN_URL('rundll32.exe', ['url.dll,FileProtocolHandler', url], options);
  else await OPEN_URL(platform === 'darwin' ? '/usr/bin/open' : 'xdg-open', [url], options);
}

export interface OAuthOptions {
  readonly openBrowser?: (url: string) => Promise<void>;
  readonly wait?: (ms: number, signal: AbortSignal) => Promise<void>;
}

interface Provider {
  readonly name: string;
  readonly authorize: string;
  readonly token: string;
  readonly deviceCode: string;
  readonly revoke?: string;
  readonly verificationField: 'verification_url' | 'verification_uri';
  readonly redirectHost: '127.0.0.1' | 'localhost';
  readonly authorizeParams: Readonly<Record<string, string>>;
  client(mode: OAuthLoginMode): { client_id: string; client_secret?: string };
  readAccount(grant: OAuthConsent, signal: AbortSignal): Account | Promise<Account>;
}

export class NativeOAuth {
  constructor(private readonly provider: Provider, private readonly options: OAuthOptions) {}

  async #accept(response: Response, signal: AbortSignal, accept: Accept): Promise<void> {
    const grant = await readTokenReply(response, consent, this.provider.name);
    signal.throwIfAborted();
    await accept(grant, await this.provider.readAccount(grant, signal));
  }

  async #post(url: string, params: Record<string, string>, signal: AbortSignal): Promise<Response> {
    const response = await fetch(url, {
      method: 'POST', body: new URLSearchParams(params), redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    });
    if (!response.ok) throw await oauthFailure(response, this.provider.name);
    return response;
  }

  async refresh(mode: OAuthLoginMode, refreshToken: string, signal: AbortSignal) {
    const response = await this.#post(this.provider.token, {
      ...this.provider.client(mode), grant_type: 'refresh_token', refresh_token: refreshToken,
    }, signal);
    return readTokenReply(response, token, this.provider.name);
  }

  get canRevoke(): boolean { return this.provider.revoke !== undefined; }

  async revoke(refreshToken: string, signal: AbortSignal): Promise<void> {
    if (this.provider.revoke === undefined) return;
    try {
      await this.#post(this.provider.revoke, { token: refreshToken }, signal);
    } catch (error) {
      if (!(error instanceof OAuthHttpError) || error.oauthCode !== 'invalid_token') throw error;
    }
  }

  async browser(
    scope: string, locale: RoleLocale, signal: AbortSignal, accept: Accept,
  ): Promise<void> {
    const verifier = randomBytes(32).toString('base64url');
    const state = randomBytes(32).toString('base64url');
    const client = this.provider.client('browser');
    let complete!: () => void;
    let fail!: (error: unknown) => void;
    const result = new Promise<void>((resolve, reject) => { complete = resolve; fail = reject; });
    let handling = false;
    const abort = () => { if (!handling) fail(signal.reason); };
    const listener = await listenEphemeralLoopback((request, response) => {
      const url = URL.parse(request.url ?? '/', listener.url);
      if (request.method !== 'GET' || request.headers.host !== callback.host || url?.pathname !== CALLBACK || handling) {
        response.writeHead(404).end();
        return;
      }
      handling = true;
      const headers = { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
      const replyToBrowser = (status: number, text: string) => new Promise<void>(resolve => {
        if (response.destroyed) { resolve(); return; }
        response.once('close', resolve);
        response.writeHead(status, headers).end(text, resolve);
      });
      const finish = async () => {
        try {
          if (url.searchParams.get('state') !== state) throw new Error(`${this.provider.name} sign-in state did not match`);
          const code = url.searchParams.get('code');
          if (!code) throw new Error(`${this.provider.name} sign-in was not authorized`);
          const reply = await this.#post(this.provider.token, {
            ...client, grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri,
          }, signal);
          await this.#accept(reply, signal, accept);
          await replyToBrowser(200, CONNECTED[locale]);
          complete();
        } catch (error) {
          await replyToBrowser(400, `${this.provider.name} sign-in did not complete.`);
          fail(error);
        }
      };
      void finish();
    });
    const callback = new URL(CALLBACK, listener.url);
    callback.hostname = this.provider.redirectHost;
    const redirectUri = callback.href;
    const url = new URL(this.provider.authorize);
    url.search = new URLSearchParams({
      client_id: client.client_id, redirect_uri: redirectUri, response_type: 'code', scope,
      state, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
      ...this.provider.authorizeParams,
    }).toString();
    signal.addEventListener('abort', abort, { once: true });
    try {
      signal.throwIfAborted();
      void (this.options.openBrowser ?? openBrowser)(url.href).catch(error => { if (!handling) fail(error); });
      await result;
    } finally {
      signal.removeEventListener('abort', abort);
      await listener.close();
    }
  }

  async device(
    scope: string, signal: AbortSignal, challenge: (url: string, code: string) => void, accept: Accept,
  ): Promise<void> {
    const client = this.provider.client('device-code');
    const reply = await this.#post(this.provider.deviceCode, { client_id: client.client_id, scope }, signal);
    const field = this.provider.verificationField;
    const ticket = deviceCode.parse(await reply.json());
    challenge(nonempty.parse(ticket[field]), ticket.user_code);
    const polling = AbortSignal.any([signal, AbortSignal.timeout(ticket.expires_in * 1000)]);
    const wait = this.options.wait ?? ((ms, cancel) => sleep(ms, undefined, { signal: cancel }));
    let interval = ticket.interval * 1000;
    for (;;) {
      await wait(interval, polling);
      try {
        const response = await this.#post(this.provider.token, {
          ...client, device_code: ticket.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        }, polling);
        await this.#accept(response, polling, accept);
        return;
      } catch (error) {
        if (!(error instanceof OAuthHttpError)) throw error;
        if (error.oauthCode === 'slow_down') interval += 5000;
        else if (error.oauthCode !== 'authorization_pending') throw error;
      }
    }
  }
}
