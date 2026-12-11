/**
 * The browser bridge domain: the in-app browser's pages, the person/Bot hand-over and importing sign-ins (ADR-0073).
 * Methods are named `browser.<verb>`; the Host handlers live in `src/host/browser/domain.ts`.
 */
import type { BridgeDomain } from '../domain.ts';
import type {
  BrowserImportParams, BrowserImportResult, BrowserImportSite, BrowserImportSource, BrowserImportSourceId,
  BrowserNavigateParams, BrowserTabView, BrowserView,
} from '../../host/browser/types.ts';

export type {
  BrowserControl, BrowserImportParams, BrowserImportResult, BrowserImportSite, BrowserImportSource, BrowserImportSourceId,
  BrowserNavigateParams, BrowserNavigation, BrowserOpener, BrowserSiteCategory, BrowserTabView, BrowserView,
} from '../../host/browser/types.ts';

export interface BrowserMethods {
  /** The browser's state and open pages. The renderer reads it again every second while a page tab shows. */
  'browser.view': { params: undefined; result: BrowserView };
  /** The person opens a page: `url` from a chat link, none for `+` (a new tab). */
  'browser.open': { params: { url?: string }; result: BrowserTabView };
  'browser.navigate': { params: BrowserNavigateParams; result: null };
  'browser.close': { params: { tabId: string }; result: null };
  /** `user` = the person takes the page (Pause, Let me do it, or any input in the viewer); `bot` = Hand back. */
  'browser.setControl': { params: { tabId: string; control: 'user' | 'bot' }; result: null };
  'browser.importSources': { params: undefined; result: { sources: readonly BrowserImportSource[] } };
  /** The sites a source holds sign-ins for. Reads only cookie domains, so it never asks for the keychain. */
  'browser.importSites': { params: { source: BrowserImportSourceId }; result: { sites: readonly BrowserImportSite[] } };
  /** Imports the chosen sites' sign-ins into the shared profile. macOS asks once for the source's Safe Storage key. */
  'browser.import': { params: BrowserImportParams; result: BrowserImportResult };
  /** Not now on the import card. */
  'browser.dismissImport': { params: undefined; result: null };
  /** Settings › Browser and computer › Clear browsing data: every sign-in, cookie and cache of the shared profile. */
  'browser.clearData': { params: undefined; result: null };
}

export const BROWSER_DOMAIN = {
  renderer: [
    'browser.view', 'browser.open', 'browser.navigate', 'browser.close', 'browser.setControl',
    'browser.importSources', 'browser.importSites', 'browser.import', 'browser.dismissImport', 'browser.clearData',
  ],
  main: [],
  shellToHost: [],
} as const satisfies BridgeDomain<BrowserMethods>;
