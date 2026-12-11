/**
 * The types of the in-app browser (ADR-0073) that the browser bridge domain (`src/bridge/domains/browser.ts`) carries.
 * One browser for every Bot: the effects runner's agent-browser Chrome with the shared profile (D1). Each page is a
 * right-panel tab whose picture the NSH WebView shows through the Host's loopback viewer page (D2).
 * Pure types: the renderer and the NSH app import them.
 */

/** Who drives a page right now (D4). `user` holds until the person hands it back; the runner refuses Bot actions then. */
export type BrowserControl = 'bot' | 'user' | 'idle';

/** Who opened the page: a Bot's thread, or the person (`+`, a chat link). */
export type BrowserOpener =
  | { readonly kind: 'bot'; readonly botId: string; readonly threadId: string | null; readonly threadTitle: string | null }
  | { readonly kind: 'user' };

export interface BrowserTabView {
  /** The Host's id for the page; stable while it is open. */
  readonly id: string;
  /** The page's address; empty for a new tab. */
  readonly url: string;
  /** The page's title; empty until it loads. */
  readonly title: string;
  readonly opener: BrowserOpener;
  readonly control: BrowserControl;
  /** A page artifact in the clean session without the person's sign-ins (D7). */
  readonly clean: boolean;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  /** Set while a thread waits for the person on this page (sign-in, code, payment): the plain reason to show. */
  readonly needsYou: string | null;
  /** The viewer page for this tab: `<viewerOrigin>/view?tab=<id>&t=<token>`. Hand it to the WebView `src`. */
  readonly viewerUrl: string;
}

export interface BrowserView {
  /**
   * `off`: the browser-use switch is off (no page tabs, no `+`). `unavailable`: this computer cannot show pages (Linux
   * without WebKitGTK); links open in the default browser. `starting`: Chrome or the viewer is starting. `ready`.
   */
  readonly state: 'off' | 'unavailable' | 'starting' | 'ready';
  /** `http://127.0.0.1:<port>` for this Host run: the only origin the WebView's `allowOrigin` gets. Null unless ready. */
  readonly viewerOrigin: string | null;
  /** Open pages, oldest first. */
  readonly tabs: readonly BrowserTabView[];
  /** True until the person imported sign-ins or chose Not now: the new-tab page shows the import card (D6). */
  readonly importOffered: boolean;
}

export type BrowserNavigation = { readonly url: string } | 'back' | 'forward' | 'reload';

export interface BrowserNavigateParams {
  readonly tabId: string;
  readonly to: BrowserNavigation;
}

export type BrowserImportSourceId = 'chrome' | 'edge' | 'brave' | 'chromium' | 'firefox';

export interface BrowserImportSource {
  readonly id: BrowserImportSourceId;
  /** Shown as is ("Chrome", "Edge"). */
  readonly name: string;
  /** False when it is not installed or cannot be read on this system (Chromium browsers on Windows). */
  readonly available: boolean;
}

/** Mail, banks and sign-in providers are listed first and start unchecked (D6). */
export type BrowserSiteCategory = 'mail' | 'bank' | 'signin';

export interface BrowserImportSite {
  /** The registrable domain the cookies belong to, e.g. `github.com`. */
  readonly domain: string;
  /** A readable name when the Host knows one ("GitHub"), else the domain. */
  readonly name: string;
  readonly category: BrowserSiteCategory | null;
}

export interface BrowserImportParams {
  readonly source: BrowserImportSourceId;
  readonly domains: readonly string[];
}

export interface BrowserImportResult {
  /** Sites whose sign-ins came in. */
  readonly imported: number;
  /** Set when the system refused (the person chose Deny on the keychain prompt): plain words to show. */
  readonly refused: string | null;
}
