/**
 * The watch bridge domain (ADR-059 D9, D10, D14; ADR-058 D5): Settings › Connectors › Cloudflare. The owner signs in
 * with `cf auth login --no-browser` (device-code) or `cf auth login`, checks status via `cf auth whoami`, connects a
 * watch Worker, writes and deletes data-source secrets, rotates the inbox key, updates the Worker's template,
 * disconnects, signs out, and pauses, resumes or removes a watch. Data-source secrets are entered through
 * `keys.submit` (`watch_credential`), never here; Cloudflare account credentials stay inside `cf`.
 */
import type { BridgeDomain } from '../domain.ts';
import type { WatchLoginParams, WatchView } from '../../host/watch/types.ts';

export type {
  CloudflareAccountInfo, CloudflareAuthState, CloudflareLoginEvent, CloudflareLoginState,
  WatchConnectionView, WatchLoginParams, WatchRowView, WatchView,
} from '../../host/watch/types.ts';

/**
 * Where the renderer may open a `cf auth login` verification link or the Workers dashboard link (`links.ts` checks the
 * exact origin): Cloudflare's own sign-in and dashboard pages.
 */
export const CLOUDFLARE_LINK_ORIGINS: readonly string[] = Object.freeze([
  'https://dash.cloudflare.com',
  'https://cloudflare.com',
  'https://www.cloudflare.com',
]);

export interface WatchMethods {
  /** The connection, `cf auth whoami` state, login challenge, watches and usage; null when this build ships no watch template. */
  'watch.view': { params: undefined; result: WatchView | null };
  /** Reads `cf auth whoami` and the Worker's `/v1/status` again. */
  'watch.refresh': { params: undefined; result: WatchView };
  /** Starts `cf auth login --no-browser` (default device-code) or `cf auth login` and emits `watch.auth` events. */
  'watch.login': { params: WatchLoginParams | undefined; result: WatchView };
  /** Cancels an in-progress `cf auth login`. */
  'watch.cancelLogin': { params: undefined; result: WatchView };
  /** Signs out of Cloudflare via `cf auth logout` and refreshes `cf auth whoami`. */
  'watch.logout': { params: undefined; result: WatchView };
  /** `cloudflare_connect`: deploys the watch Worker through `cf` using `cf`'s native sign-in. */
  'watch.connect': { params: { accountId: string }; result: WatchView };
  'watch.putSecret': { params: { name: string }; result: WatchView };
  'watch.deleteSecret': { params: { name: string }; result: WatchView };
  'watch.rotateInboxKey': { params: undefined; result: WatchView };
  /** `cloudflare_upgrade_template` (ADR-059 D5): seal, drain, deploy this app's template as the next generation via `cf`, rewrite the watches. */
  'watch.upgradeTemplate': { params: undefined; result: WatchView };
  /** Writes back the watches a template switch has not restored yet; never switches again. */
  'watch.restoreWatches': { params: undefined; result: WatchView };
  'watch.disconnect': { params: undefined; result: WatchView };
  /** The owner's press is the confirmation (ADR-059 D9). */
  'watch.setState': { params: { watchId: string; state: 'active' | 'paused' | 'removed' }; result: WatchView };
}

export const WATCH_DOMAIN = {
  renderer: [
    'watch.view', 'watch.refresh', 'watch.login', 'watch.cancelLogin', 'watch.logout', 'watch.connect',
    'watch.putSecret', 'watch.deleteSecret', 'watch.rotateInboxKey', 'watch.upgradeTemplate', 'watch.restoreWatches',
    'watch.disconnect', 'watch.setState',
  ],
  main: [],
  shellToHost: [],
} as const satisfies BridgeDomain<WatchMethods>;
