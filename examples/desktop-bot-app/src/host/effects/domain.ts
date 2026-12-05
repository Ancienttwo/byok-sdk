/** The Host side of the effects bridge domain (`src/bridge/domains/effects.ts`). */
import type { EffectsMethods } from '../../bridge/domains/effects.ts';
import { BridgeError } from '../../bridge/protocol.ts';
import type { HostDomain, HostContext } from '../domains.ts';
import { isRecord } from '../settings/mcp-store.ts';
import { effectsSettingsShape } from './settings.ts';
import type { CloseSessionParams } from './types.ts';

const invalid = (message: string) => new BridgeError('invalid_params', message);

function closeSessionParams(params: unknown): CloseSessionParams {
  if (isRecord(params) && Object.keys(params).length === 1) {
    if (typeof params.botId === 'string' && params.botId !== '') return { botId: params.botId };
    if (params.desktop === true) return { desktop: true };
  }
  throw invalid('effects.closeSession needs { botId: string } or { desktop: true }');
}

/** The service is the Host's (`HostContext.effects`); this domain only checks the params and serves it. */
export async function createEffectsDomain(context: HostContext): Promise<HostDomain<EffectsMethods>> {
  const effects = context.effects;
  return {
    handlers: {
      'effects.settings': params => {
        if (params != null) throw invalid('effects.settings takes no params');
        return effects.view();
      },
      'effects.saveSettings': params => {
        let settings;
        try {
          settings = effectsSettingsShape(params);
        } catch (error) {
          throw invalid((error as Error).message);
        }
        return effects.saveSettings(settings);
      },
      'effects.closeSession': async params => {
        await effects.closeSession(closeSessionParams(params));
        return null;
      },
      'effects.shot': params => {
        if (!isRecord(params) || Object.keys(params).length !== 1 || typeof params.id !== 'string' || params.id === '') {
          throw invalid('effects.shot needs { id: string }');
        }
        return effects.shot(params.id);
      },
    },
  };
}
