import { z } from 'zod';
import { GOOGLE_SERVICE_SCOPES, type GoogleMethods, type GoogleService } from '../../bridge/domains/google.ts';
import { BridgeError } from '../../bridge/protocol.ts';
import type { HostContext, HostDomain } from '../domains.ts';
import { GOOGLE_UNAVAILABLE } from './service.ts';

const connect = z.strictObject({
  mode: z.enum(['browser', 'device-code']).optional(),
  services: z.array(z.enum(Object.keys(GOOGLE_SERVICE_SCOPES) as GoogleService[])),
  locale: z.enum(['en', 'zh-Hans', 'zh-Hant']).optional(),
});

export async function createGoogleDomain({ google }: Pick<HostContext, 'google'>): Promise<HostDomain<GoogleMethods>> {
  const noParams = (params: unknown) => { if (params != null) throw new BridgeError('invalid_params', 'This Google method takes no params'); };
  return {
    handlers: {
      'google.view': params => {
        noParams(params);
        return google?.view() ?? GOOGLE_UNAVAILABLE;
      },
      'google.connect': params => {
        const result = connect.safeParse(params);
        if (!result.success) throw new BridgeError('invalid_params', 'google.connect needs Google services and an optional mode and locale');
        return google?.connect(result.data) ?? GOOGLE_UNAVAILABLE;
      },
      'google.cancel': async params => {
        noParams(params);
        return google ? google.cancel() : GOOGLE_UNAVAILABLE;
      },
      'google.disconnect': async params => {
        noParams(params);
        return google ? google.disconnect() : GOOGLE_UNAVAILABLE;
      },
    },
    close: async () => { await google?.cancel(); },
  };
}
