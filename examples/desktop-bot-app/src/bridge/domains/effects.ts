/**
 * The effects bridge domain: the external-operations settings, the live session leases and the stored screenshots
 * (ADR-058 D5, D8, D9). Methods are named `effects.<verb>`; the Host handlers live in `src/host/effects/domain.ts`.
 */
import type { BridgeDomain } from '../domain.ts';
import type { CloseSessionParams, EffectShotView, EffectsSaveResult, EffectsSettings, EffectsView } from '../../host/effects/types.ts';

export type {
  CloseSessionParams, EffectShotView, EffectsPathRefusal, EffectsPathRefusalCode, EffectsSaveResult, EffectsSessionView, EffectsSettings,
  EffectsSettingsField, EffectsView,
} from '../../host/effects/types.ts';

export interface EffectsMethods {
  /** The registered backend paths and the live sessions. */
  'effects.settings': { params: undefined; result: EffectsView };
  /** Replaces the whole settings document once every path passes its check; a refused path names its field. */
  'effects.saveSettings': { params: EffectsSettings; result: EffectsSaveResult };
  /** The owner ends a Bot's browser session or the desktop session from Preview; its observation is gone. */
  'effects.closeSession': { params: CloseSessionParams; result: null };
  /** One stored screenshot's canonical PNG, or null once it was deleted. */
  'effects.shot': { params: { id: string }; result: EffectShotView | null };
}

export const EFFECTS_DOMAIN = {
  renderer: ['effects.settings', 'effects.saveSettings', 'effects.closeSession', 'effects.shot'],
  main: [],
  shellToHost: [],
} as const satisfies BridgeDomain<EffectsMethods>;
