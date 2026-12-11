import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { z } from 'zod';
import type { BrandConfig } from '../../../brand.config.ts';
import type { GoogleLoginMode } from '../../bridge/domains/google.ts';
import type { RoleLocale } from '../conversation/catalog.ts';
import { listenEphemeralLoopback } from '../loopback-port.ts';

export type GoogleOAuthClients = NonNullable<BrandConfig['googleOAuth']>;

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
const consent = token.extend({ id_token: nonempty, scope: z.string(), refresh_token: nonempty });
export type GoogleConsent = z.infer<typeof consent>;

const deviceCode = z.object({
  device_code: nonempty, user_code: nonempty, verification_url: nonempty,
  expires_in: z.number().int().positive(), interval: z.number().int().positive(),
});
const googleError = z.object({
  error: z.union([z.string(), z.object({ message: z.string() })]).optional(),
  error_description: z.string().optional(), error_code: z.string().optional(),
});

export class GoogleHttpError extends Error {
  constructor(readonly status: number, readonly oauthCode: string | undefined, message: string) {
    super(message);
  }
}

export async function googleFailure(response: Response): Promise<GoogleHttpError> {
  const decoded = googleError.safeParse(await response.json().catch(() => undefined));
  const error = decoded.data?.error;
  const oauthCode = typeof error === 'string' ? error : decoded.data?.error_code;
  return new GoogleHttpError(response.status, oauthCode, decoded.data?.error_description
    ?? (typeof error === 'object' ? error.message : oauthCode) ?? `Google returned HTTP ${response.status}`);
}

async function readTokenReply<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  const parsed = schema.safeParse(await response.json().catch(() => undefined));
  if (!parsed.success) throw new Error('Google returned an invalid token response');
  return parsed.data;
}

async function openBrowser(url: string): Promise<void> {
  const platform = process.platform;
  const options = { windowsHide: true, timeout: 30_000 };
  if (platform === 'win32') await OPEN_URL('rundll32.exe', ['url.dll,FileProtocolHandler', url], options);
  else await OPEN_URL(platform === 'darwin' ? '/usr/bin/open' : 'xdg-open', [url], options);
}

export interface GoogleOAuthOptions {
  readonly clients: GoogleOAuthClients;
  /** Test endpoint and timing overrides. */
  readonly origin?: string;
  readonly openBrowser?: (url: string) => Promise<void>;
  readonly wait?: (ms: number, signal: AbortSignal) => Promise<void>;
}

export class GoogleOAuth {
  readonly #options: GoogleOAuthOptions;

  constructor(options: GoogleOAuthOptions) { this.#options = options; }

  #client(mode: GoogleLoginMode): { client_id: string; client_secret?: string } {
    const clients = this.#options.clients;
    if (mode === 'device-code') return { client_id: clients.deviceClientId, client_secret: clients.deviceClientSecret };
    return clients.desktopClientSecret === undefined ? { client_id: clients.desktopClientId }
      : { client_id: clients.desktopClientId, client_secret: clients.desktopClientSecret };
  }

  async #post(path: string, params: Record<string, string>, signal: AbortSignal): Promise<Response> {
    const response = await fetch(new URL(path, this.#options.origin ?? 'https://oauth2.googleapis.com'), {
      method: 'POST', body: new URLSearchParams(params), redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    });
    if (!response.ok) throw await googleFailure(response);
    return response;
  }

  async refresh(mode: GoogleLoginMode, refreshToken: string, signal: AbortSignal) {
    const response = await this.#post('/token', {
      ...this.#client(mode), grant_type: 'refresh_token', refresh_token: refreshToken,
    }, signal);
    return readTokenReply(response, token);
  }

  async revoke(refreshToken: string, signal: AbortSignal): Promise<void> {
    try {
      await this.#post('/revoke', { token: refreshToken }, signal);
    } catch (error) {
      if (!(error instanceof GoogleHttpError) || error.oauthCode !== 'invalid_token') throw error;
    }
  }

  async browser(
    scope: string, locale: RoleLocale, signal: AbortSignal, accept: (grant: GoogleConsent) => Promise<void>,
  ): Promise<void> {
    const verifier = randomBytes(32).toString('base64url');
    const state = randomBytes(32).toString('base64url');
    const client = this.#client('browser');
    let complete!: () => void;
    let fail!: (error: unknown) => void;
    const result = new Promise<void>((resolve, reject) => { complete = resolve; fail = reject; });
    let handling = false;
    const abort = () => { if (!handling) fail(signal.reason); };
    const listener = await listenEphemeralLoopback((request, response) => {
      const url = URL.parse(request.url ?? '/', listener.url);
      if (request.method !== 'GET' || request.headers.host !== new URL(listener.url).host || url?.pathname !== CALLBACK || handling) {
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
          if (url.searchParams.get('state') !== state) throw new Error('Google sign-in state did not match');
          const code = url.searchParams.get('code');
          if (!code) throw new Error('Google sign-in was not authorized');
          const reply = await this.#post('/token', {
            ...client, grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri,
          }, signal);
          await accept(await readTokenReply(reply, consent));
          await replyToBrowser(200, CONNECTED[locale]);
          complete();
        } catch (error) {
          await replyToBrowser(400, 'Google sign-in did not complete.');
          fail(error);
        }
      };
      void finish();
    });
    const redirectUri = `${listener.url}${CALLBACK}`;
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search = new URLSearchParams({
      client_id: client.client_id, redirect_uri: redirectUri, response_type: 'code', scope,
      state, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
      access_type: 'offline', prompt: 'consent',
    }).toString();
    signal.addEventListener('abort', abort, { once: true });
    try {
      signal.throwIfAborted();
      void (this.#options.openBrowser ?? openBrowser)(url.href).catch(error => { if (!handling) fail(error); });
      await result;
    } finally {
      signal.removeEventListener('abort', abort);
      await listener.close();
    }
  }

  async device(
    scope: string, signal: AbortSignal, challenge: (url: string, code: string) => void, accept: (grant: GoogleConsent) => Promise<void>,
  ): Promise<void> {
    const client = this.#client('device-code');
    const reply = await this.#post('/device/code', { client_id: client.client_id, scope }, signal);
    const ticket = deviceCode.parse(await reply.json());
    challenge(ticket.verification_url, ticket.user_code);
    const polling = AbortSignal.any([signal, AbortSignal.timeout(ticket.expires_in * 1000)]);
    const wait = this.#options.wait ?? ((ms, cancel) => sleep(ms, undefined, { signal: cancel }));
    let interval = ticket.interval * 1000;
    for (;;) {
      await wait(interval, polling);
      try {
        const response = await this.#post('/token', {
          ...client, device_code: ticket.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        }, polling);
        await accept(await readTokenReply(response, consent));
        return;
      } catch (error) {
        if (!(error instanceof GoogleHttpError)) throw error;
        if (error.oauthCode === 'slow_down') interval += 5000;
        else if (error.oauthCode !== 'authorization_pending') throw error;
      }
    }
  }
}
