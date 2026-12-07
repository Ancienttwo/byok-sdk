/**
 * The watch bridge domain (ADR-059 D9, D10, D14; ADR-058 D7): Settings › Connectors › Cloudflare. The owner connects
 * Cloudflare, proves the Editor token, writes data secrets into the Worker, rotates the inbox key, updates the Worker's
 * template, disconnects, and
 * pauses, resumes or removes a watch. Tokens and secrets are entered through `keys.submit` (`watch_credential`), never
 * here. Methods are named `watch.<verb>`; the Host handlers live in `src/host/watch/domain.ts`.
 */
import type { BridgeDomain } from '../domain.ts';
import type { WatchView } from '../../host/watch/types.ts';

export type { WatchConnectionView, WatchRowView, WatchView } from '../../host/watch/types.ts';

export interface WatchMethods {
  /** The connection, the credential presence, the watches and the usage; null when this build ships no watch template. */
  'watch.view': { params: undefined; result: WatchView | null };
  /** Reads the Worker's `/v1/status` again. */
  'watch.refresh': { params: undefined; result: WatchView };
  /** `cloudflare_connect` with the one-time Admin token custody holds; the token is gone afterwards. */
  'watch.connect': { params: { accountId: string }; result: WatchView };
  'watch.verifyEditor': { params: undefined; result: WatchView };
  'watch.putSecret': { params: { name: string }; result: WatchView };
  'watch.deleteSecret': { params: { name: string }; result: WatchView };
  'watch.rotateInboxKey': { params: undefined; result: WatchView };
  /** `cloudflare_upgrade_template` (ADR-059 D5): seal, drain, deploy this app's template as the next generation, rewrite the watches. */
  'watch.upgradeTemplate': { params: undefined; result: WatchView };
  /** Writes back the watches a template switch has not restored yet; never switches again. */
  'watch.restoreWatches': { params: undefined; result: WatchView };
  'watch.disconnect': { params: undefined; result: WatchView };
  /** The owner's press is the confirmation (ADR-059 D9). */
  'watch.setState': { params: { watchId: string; state: 'active' | 'paused' | 'removed' }; result: WatchView };
}

export const WATCH_DOMAIN = {
  renderer: ['watch.view', 'watch.refresh', 'watch.connect', 'watch.verifyEditor', 'watch.putSecret', 'watch.deleteSecret', 'watch.rotateInboxKey', 'watch.upgradeTemplate', 'watch.restoreWatches', 'watch.disconnect', 'watch.setState'],
  main: [],
  shellToHost: [],
} as const satisfies BridgeDomain<WatchMethods>;
