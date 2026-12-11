import { z } from 'zod';
import { NativeOAuth, type OAuthOptions } from '../oauth/native.ts';
import { GRAPH_ORIGIN, graphReply, graphUrl } from './graph.ts';

const account = z.object({ id: z.string().min(1), mail: z.email() });

interface MicrosoftOAuthOptions extends OAuthOptions {
  readonly clientId: string;
  /** The token and Graph endpoints can run on loopback in tests. */
  readonly origin?: string;
  readonly graphOrigin?: string;
}

export class MicrosoftOAuth extends NativeOAuth {
  constructor({ clientId, origin = 'https://login.microsoftonline.com', graphOrigin = GRAPH_ORIGIN, ...options }: MicrosoftOAuthOptions) {
    const endpoint = (name: string) => new URL(`/common/oauth2/v2.0/${name}`, origin).href;
    super({
      name: 'Microsoft',
      authorize: endpoint('authorize'),
      token: endpoint('token'),
      deviceCode: endpoint('devicecode'),
      verificationField: 'verification_uri',
      redirectHost: 'localhost',
      authorizeParams: { prompt: 'consent' },
      client: () => ({ client_id: clientId }),
      readAccount: async (grant, signal) => {
        const response = await fetch(graphUrl('/me?$select=id,mail', graphOrigin), {
          headers: { Authorization: `Bearer ${grant.access_token}` }, redirect: 'error',
          signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
        });
        const { id, mail } = await graphReply(response, account);
        return { subject: id, email: mail };
      },
    }, options);
  }
}
