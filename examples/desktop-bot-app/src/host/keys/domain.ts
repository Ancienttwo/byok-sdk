/** The Host side of the keys bridge domain (`src/bridge/domains/keys.ts`). Owned by A6 #1810. */
import type { KeysMethods } from '../../bridge/domains/keys.ts';
import type { HostDomain, HostContext } from '../domains.ts';
import { findMagpie } from './magpie.ts';

/** The Host never sees a key: it only rereads the keys store, and which watch credentials exist, when main reports a custody receipt. */
export async function createKeysDomain(context: HostContext): Promise<HostDomain<KeysMethods>> {
  return {
    handlers: {
      'keys.magpie': async () => await findMagpie(),
      'keys.profilesChanged': async () => {
        await context.profiles.changed();
        // A Cloudflare token or data secret may have been saved (ADR-058 D7): the watches reread which ones custody holds.
        await context.watches?.credentialsChanged();
        return null;
      },
    },
  };
}
