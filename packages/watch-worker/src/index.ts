/**
 * The watch Worker template (ADR-059 D5), deployed into the end user's own
 * Cloudflare account. A downstream template is:
 *
 * ```ts
 * const { worker, WatchHub } = createWatchWorker({ sources });
 * export default worker;
 * export { WatchHub };
 * ```
 *
 * Bundles for workerd: no node builtin and no `cloudflare:workers` import.
 */
import type { WatchSourceBinding } from './worker/source.js';
import { createWatchRuntime, type WatchWorker } from './worker/worker.js';

export { WatchCheckFailure, jsonNumberPullChannel } from './worker/source.js';
export type { JsonNumberPullChannelSpec, WatchPullChannel, WatchSourceBinding, WatchSourceIo, WatchSourceReading } from './worker/source.js';
export type { WatchPushChannel, WatchPushSignature } from './worker/push.js';
export type { WatchWorker, WatchWorkerHandler } from './worker/worker.js';
export type { WatchHubClass, WatchHubInstance } from './worker/hub.js';
export type { WatchWorkerEnv } from './worker/cf-types.js';

/**
 * The Worker and its `WatchHub` Durable Object class (SQLite backend) over
 * the template's sources, whose descriptors form the catalog: checked once
 * here with `checkWatchCatalog`, which throws on a bad catalog.
 */
export function createWatchWorker(options: { readonly sources: readonly WatchSourceBinding[] }): WatchWorker {
  return createWatchRuntime(options.sources, { now: () => Date.now(), fetch: (input, init) => fetch(input, init) });
}
