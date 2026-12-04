import { WATCH_ROUTES, isWatchId } from '@byok-sdk/protocol/watch';

/**
 * The route table of a bound Worker (ADR-059 D6), read by both the Worker's
 * key check and the Durable Object's dispatch, so the two never disagree on
 * which key reaches which route.
 *
 * - The inbox key reaches exactly the five `watch-inbox.v1`/Host routes: read,
 *   ack, status, dry run and doorbell.
 * - The admin key reaches exactly the watch writes.
 */
export type WatchRouteName = 'inbox' | 'ack' | 'status' | 'dryRun' | 'doorbell' | 'putWatch' | 'deleteWatch';
export type WatchKeyClass = 'inbox' | 'admin';

export type WatchRouteMatch =
  | { readonly route: WatchRouteName; readonly key: WatchKeyClass; readonly watchId?: string }
  | { readonly miss: 404 | 405 };

const FIXED: Readonly<Record<string, { readonly method: string; readonly route: WatchRouteName }>> = {
  [WATCH_ROUTES.inbox]: { method: 'GET', route: 'inbox' },
  [WATCH_ROUTES.ack]: { method: 'POST', route: 'ack' },
  [WATCH_ROUTES.status]: { method: 'GET', route: 'status' },
  [WATCH_ROUTES.dryRun]: { method: 'POST', route: 'dryRun' },
  [WATCH_ROUTES.doorbell]: { method: 'GET', route: 'doorbell' },
};

export function matchWatchRoute(method: string, pathname: string): WatchRouteMatch {
  const fixed = Object.hasOwn(FIXED, pathname) ? FIXED[pathname] : undefined;
  if (fixed) return method === fixed.method ? { route: fixed.route, key: 'inbox' } : { miss: 405 };
  const prefix = `${WATCH_ROUTES.watches}/`;
  if (pathname.startsWith(prefix)) {
    const watchId = pathname.slice(prefix.length);
    if (!isWatchId(watchId)) return { miss: 404 };
    if (method === 'PUT') return { route: 'putWatch', key: 'admin', watchId };
    if (method === 'DELETE') return { route: 'deleteWatch', key: 'admin', watchId };
    return { miss: 405 };
  }
  return { miss: 404 };
}
