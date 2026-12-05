/**
 * The watch Worker template embedded in the Host bundle (`scripts/package/watch-template.mjs`). The Host computes its
 * `templateDigest` from these bytes and the custody role deploys the same bytes (ADR-059 D5).
 */
import type { WatchTemplate } from '@byok-sdk/watch-worker/custody';

declare const BYOK_WATCH_TEMPLATE: string | undefined;
declare const BYOK_WATCH_TEMPLATE_COMPATIBILITY_DATE: string | undefined;

/** The embedded template, or undefined outside a Host bundle (source runs and tests inject one). */
export function embeddedWatchTemplate(): WatchTemplate | undefined {
  if (typeof BYOK_WATCH_TEMPLATE !== 'string' || typeof BYOK_WATCH_TEMPLATE_COMPATIBILITY_DATE !== 'string') return undefined;
  return { bytes: new Uint8Array(Buffer.from(BYOK_WATCH_TEMPLATE, 'base64')), compatibilityDate: BYOK_WATCH_TEMPLATE_COMPATIBILITY_DATE };
}
