/**
 * The browser bridge domain's Host handlers (ADR-0073, #3054). This file is the slot the Host slice fills: until it
 * lands, the browser reports `unavailable`, so the app opens links in the default browser and offers no page tabs.
 */
import type { BrowserMethods } from '../../bridge/domains/browser.ts';
import { BridgeError } from '../../bridge/protocol.ts';
import type { HostDomain } from '../domains.ts';

const notBuilt = async (): Promise<never> => { throw new BridgeError('method_failed', 'The in-app browser is not built yet'); };

export async function createBrowserDomain(): Promise<HostDomain<BrowserMethods>> {
  return {
    handlers: {
      'browser.view': async () => ({ state: 'unavailable', viewerOrigin: null, tabs: [], importOffered: false }),
      'browser.open': notBuilt,
      'browser.navigate': notBuilt,
      'browser.close': notBuilt,
      'browser.setControl': notBuilt,
      'browser.importSources': notBuilt,
      'browser.importSites': notBuilt,
      'browser.import': notBuilt,
      'browser.dismissImport': notBuilt,
      'browser.clearData': notBuilt,
    },
  };
}
