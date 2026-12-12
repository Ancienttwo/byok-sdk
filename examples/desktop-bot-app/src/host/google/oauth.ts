import { z } from 'zod';
import type { BrandConfig } from '../../../brand.config.ts';
import { NativeOAuth, oauthFailure, type OAuthOptions } from '../oauth/native.ts';

export type GoogleOAuthClients = NonNullable<BrandConfig['googleOAuth']>;

interface GoogleOAuthOptions extends OAuthOptions {
  readonly clients: GoogleOAuthClients;
  readonly origin?: string;
}

const identity = z.object({ email: z.email(), sub: z.string().min(1) });

export class GoogleOAuth extends NativeOAuth {
  constructor({ clients, origin = 'https://oauth2.googleapis.com', ...options }: GoogleOAuthOptions) {
    super({
      name: 'Google',
      authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
      token: new URL('/token', origin).href,
      deviceCode: new URL('/device/code', origin).href,
      revoke: new URL('/revoke', origin).href,
      verificationField: 'verification_url',
      redirectHost: '127.0.0.1',
      authorizeParams: { access_type: 'offline', prompt: 'consent' },
      client: mode => mode === 'device-code'
        ? { client_id: clients.deviceClientId, client_secret: clients.deviceClientSecret }
        : clients.desktopClientSecret === undefined ? { client_id: clients.desktopClientId }
          : { client_id: clients.desktopClientId, client_secret: clients.desktopClientSecret },
      readAccount: grant => {
        if (grant.id_token === undefined) throw new Error('Google returned an invalid token response');
        // The ID token came straight from Google's TLS token endpoint (OIDC Core 3.1.3.7).
        const claims = Buffer.from(grant.id_token.split('.')[1] ?? '', 'base64url').toString('utf8');
        let value: unknown;
        try { value = JSON.parse(claims); } catch { throw new Error('Google returned an invalid identity token'); }
        const decoded = identity.safeParse(value);
        if (!decoded.success) throw new Error('Google returned an invalid identity token');
        return { subject: decoded.data.sub, email: decoded.data.email };
      },
    }, options);
  }
}

export const googleFailure = (response: Response) => oauthFailure(response, 'Google');
