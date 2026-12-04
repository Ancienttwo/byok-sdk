/**
 * This app's watch Worker template (ADR-059 D5): the entry module that `scripts/package/watch-template.mjs` bundles for
 * workerd and the Host deploys through the custody role. It imports nothing but the sources and the SDK template.
 */
import { createWatchWorker } from '@byok-sdk/watch-worker';
import { WATCH_SOURCES } from './sources.ts';

const { worker, WatchHub } = createWatchWorker({ sources: WATCH_SOURCES });
export default worker;
export { WatchHub };
