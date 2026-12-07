/** The Host side of the effects bridge domain (`src/bridge/domains/effects.ts`). */
import type { EffectsMethods } from '../../bridge/domains/effects.ts';
import { BridgeError } from '../../bridge/protocol.ts';
import type { HostDomain, HostContext } from '../domains.ts';
import { isRecord } from '../settings/mcp-store.ts';
import type { CloseSessionParams, EffectsBackend, SetEnabledParams } from './types.ts';

const invalid = (message: string) => new BridgeError('invalid_params', message);
const isBackend = (value: unknown): value is EffectsBackend => value === 'browser' || value === 'desktop';

function setEnabledParams(params: unknown): SetEnabledParams {
  if (isRecord(params) && Object.keys(params).length === 2 && isBackend(params.backend) && typeof params.enabled === 'boolean') {
    return { backend: params.backend, enabled: params.enabled };
  }
  throw invalid("effects.setEnabled needs { backend: 'browser' | 'desktop', enabled: boolean }");
}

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
      'effects.setEnabled': params => effects.setEnabled(setEnabledParams(params)),
      'effects.retryInstall': params => {
        if (!isRecord(params) || Object.keys(params).length !== 1 || !isBackend(params.backend)) {
          throw invalid("effects.retryInstall needs { backend: 'browser' | 'desktop' }");
        }
        return effects.retryInstall(params.backend);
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
