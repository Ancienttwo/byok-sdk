import { z } from 'zod';
import { MICROSOFT_SERVICE_SCOPES, type MicrosoftMethods, type MicrosoftService } from '../../bridge/domains/microsoft.ts';
import { BridgeError } from '../../bridge/protocol.ts';
import type { HostContext, HostDomain } from '../domains.ts';
import { MICROSOFT_UNAVAILABLE } from './service.ts';

const connect = z.strictObject({
  mode: z.enum(['browser', 'device-code']).optional(),
  services: z.array(z.enum(Object.keys(MICROSOFT_SERVICE_SCOPES) as MicrosoftService[])),
  locale: z.enum(['en', 'zh-Hans', 'zh-Hant']).optional(),
});

export async function createMicrosoftDomain({ microsoft }: Pick<HostContext, 'microsoft'>): Promise<HostDomain<MicrosoftMethods>> {
  const noParams = (params: unknown) => { if (params != null) throw new BridgeError('invalid_params', 'This Microsoft method takes no params'); };
  return {
    handlers: {
      'microsoft.view': params => {
        noParams(params);
        return microsoft?.view() ?? MICROSOFT_UNAVAILABLE;
      },
      'microsoft.connect': params => {
        const result = connect.safeParse(params);
        if (!result.success) throw new BridgeError('invalid_params', 'microsoft.connect needs Microsoft services and an optional mode and locale');
        return microsoft?.connect(result.data) ?? MICROSOFT_UNAVAILABLE;
      },
      'microsoft.cancel': async params => {
        noParams(params);
        return microsoft ? microsoft.cancel() : MICROSOFT_UNAVAILABLE;
      },
      'microsoft.disconnect': async params => {
        noParams(params);
        return microsoft ? microsoft.disconnect() : MICROSOFT_UNAVAILABLE;
      },
    },
    close: async () => { await microsoft?.cancel(); },
  };
}
