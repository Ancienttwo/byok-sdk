/**
 * The effects bridge domain: the browser use and computer use switches with their programs' state, the live session
 * leases and the stored screenshots (ADR-058 D5, D6, D7). Methods are named `effects.<verb>`; the Host handlers live in `src/host/effects/domain.ts`.
 */
import type { BridgeDomain } from '../domain.ts';
import type { CloseSessionParams, EffectShotView, EffectsBackend, EffectsView, SetEnabledParams } from '../../host/effects/types.ts';

export type {
  CloseSessionParams, EffectShotView, EffectsBackend, EffectsSessionView, EffectsSettings, EffectsView, SetEnabledParams, ToolState,
} from '../../host/effects/types.ts';

export interface EffectsMethods {
  /** The switches, each kind's programs' state and the live sessions. */
  'effects.settings': { params: undefined; result: EffectsView };
  /** Turns browser use or computer use on or off; on installs its programs in the background when they are missing. */
  'effects.setEnabled': { params: SetEnabledParams; result: EffectsView };
  /** Installs a switched-on kind's programs again after a failed install. */
  'effects.retryInstall': { params: { backend: EffectsBackend }; result: EffectsView };
  /** The owner ends a Bot's browser session or the desktop session from Preview; its observation is gone. */
  'effects.closeSession': { params: CloseSessionParams; result: null };
  /** One stored screenshot's canonical PNG, or null once it was deleted. */
  'effects.shot': { params: { id: string }; result: EffectShotView | null };
}

export const EFFECTS_DOMAIN = {
  renderer: ['effects.settings', 'effects.setEnabled', 'effects.retryInstall', 'effects.closeSession', 'effects.shot'],
  main: [],
  shellToHost: [],
} as const satisfies BridgeDomain<EffectsMethods>;
