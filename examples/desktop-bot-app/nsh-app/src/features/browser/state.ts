import { batch, resource, signal, untracked } from "nsh";
import type {
  BrowserImportResult,
  BrowserImportSite,
  BrowserImportSourceId,
  BrowserNavigation,
  BrowserTabView,
  BrowserView,
} from "../../../../src/bridge/domains/browser.ts";
import { bridge } from "../../bridge.ts";
import { openAllowedExternalUrl } from "../../links.ts";
import { hostReady, leavePagePane, route, showPagePane, shownPageId, stateHintCount } from "../../store.ts";

/**
 * The in-app browser's state in the renderer (ADR-0073, DESIGN.md §35). One `browser.view` read while the Bots page
 * shows (a chat link needs to know whether pages can open in the panel): again on each Host state hint, after each
 * action here, and every second while a web page shows (its title, address and who drives it change on their own).
 */
const POLL_MS = 1000;
const reloadSignal = signal(0);
const pollSignal = signal(0);
let pollTimer: ReturnType<typeof setInterval> | undefined;

export const browserView = resource(
  () => (hostReady() && route().mode === "bots" ? { tick: stateHintCount() + reloadSignal() + pollSignal() } : false),
  async (): Promise<BrowserView> => await bridge.call("browser.view", undefined),
);

/** Reads `browser.view` every second while `on`: the right panel shows a web page. */
export function pollBrowserView(on: boolean): void {
  if (on && pollTimer === undefined) pollTimer = setInterval(() => pollSignal.update((n) => n + 1), POLL_MS);
  if (!on && pollTimer !== undefined) {
    clearInterval(pollTimer);
    pollTimer = undefined;
  }
}

const reloadBrowserView = () => reloadSignal.update((n) => n + 1);

/** Pages can show: the browser-use switch is on and this computer shows web views. Otherwise no page tabs and no `+`. */
export const browserShown = (): boolean => {
  const state = browserView()?.state;
  return state === "ready" || state === "starting";
};

/** The open pages, oldest first; none while pages cannot show. */
export const pageTabs = (): readonly BrowserTabView[] => (browserShown() ? browserView()?.tabs ?? [] : []);

/** The page the right panel shows, while it is still open. */
export const shownPage = (): BrowserTabView | null => {
  const id = shownPageId();
  return id === null ? null : pageTabs().find((tab) => tab.id === id) ?? null;
};

/** The viewer origin the WebView may show (`allowOrigin`); null until the browser is ready. */
export const viewerOrigin = (): string | null => browserView()?.viewerOrigin ?? null;

/** What the last browser action failed with, in plain words; null after a success. */
const actionErrorSignal = signal<string | null>(null);
export const browserActionError = () => actionErrorSignal();

async function act<T>(run: () => Promise<T>): Promise<T | null> {
  try {
    const result = await run();
    actionErrorSignal.set(null);
    return result;
  } catch (error) {
    actionErrorSignal.set(error instanceof Error ? error.message : String(error));
    return null;
  } finally {
    reloadBrowserView();
  }
}

/** Opens a page in the right panel: `url` from a chat link, none for `+` (a new tab, with the import card the first time). */
export async function openPage(url?: string): Promise<void> {
  const tab = await act(() => bridge.call("browser.open", url === undefined ? {} : { url }));
  if (tab === null) return;
  const view = untracked(browserView);
  if (view !== undefined) browserView.mutate({ ...view, tabs: [...view.tabs.filter((each) => each.id !== tab.id), tab] });
  showPagePane(tab.id);
}

/**
 * A link pressed in the conversation (ADR-0073 D5): a web page opens in the right panel while pages can show there;
 * with Cmd (Ctrl) held, or while they cannot, it goes through the `links.ts` gate to the default browser.
 */
export function openChatLink(url: string, elsewhere: boolean): void {
  const web = URL.canParse(url) && ["https:", "http:"].includes(new URL(url).protocol);
  if (!elsewhere && web && untracked(browserShown)) void openPage(url);
  else void openAllowedExternalUrl(url);
}

/** A page tab's ✕: the page closes; while it showed, the tab before it shows, else Threads. */
export async function closePage(tabId: string): Promise<void> {
  const before = untracked(pageTabs);
  const beforeIndex = before.findIndex((tab) => tab.id === tabId);
  const preferred = before[beforeIndex - 1]?.id ?? before[beforeIndex + 1]?.id ?? null;
  const closed = await act(async () => {
    await bridge.call("browser.close", { tabId });
    return true;
  });
  if (closed !== true) return;
  batch(() => {
    const view = untracked(browserView);
    const remaining = (view?.tabs ?? []).filter((tab) => tab.id !== tabId);
    const next = (preferred === null ? undefined : remaining.find((tab) => tab.id === preferred)) ?? remaining.at(-1) ?? null;
    if (untracked(shownPageId) === tabId) {
      if (next === null) leavePagePane(tabId);
      else showPagePane(next.id);
    }
    if (view !== undefined) browserView.mutate({ ...view, tabs: remaining });
  });
}

export async function navigatePage(tabId: string, to: BrowserNavigation): Promise<void> {
  await act(() => bridge.call("browser.navigate", { tabId, to }));
}

/** `user`: the person takes the page (Pause, Let me do it); `bot`: Hand back to the Bot (ADR-0073 D4). */
export async function setPageControl(tabId: string, control: "user" | "bot"): Promise<void> {
  const view = untracked(browserView);
  if (view !== undefined) {
    browserView.mutate({
      ...view,
      tabs: view.tabs.map((tab) => (tab.id === tabId ? { ...tab, control, needsYou: control === "bot" ? null : tab.needsYou } : tab)),
    });
  }
  await act(() => bridge.call("browser.setControl", { tabId, control }));
}

/**
 * Turns what the person typed in the address field into an address: a URL as typed (`https://` added to a bare host),
 * else a web search for the words.
 */
export function addressFromInput(input: string): string | null {
  const text = input.trim();
  if (text === "") return null;
  if (/^https?:\/\//i.test(text)) return URL.canParse(text) ? text : null;
  if (!/\s/.test(text) && /^[^.\s]+(\.[^.\s]+)+(\/.*)?$/.test(text) && URL.canParse(`https://${text}`)) return `https://${text}`;
  return `https://www.google.com/search?q=${encodeURIComponent(text)}`;
}

/** The address split for the address field: host in the foreground colour, the rest muted, and whether it is https. */
export function addressParts(url: string): { secure: boolean; host: string; rest: string } | null {
  if (url === "" || !URL.canParse(url)) return null;
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  const rest = `${parsed.pathname === "/" ? "" : parsed.pathname}${parsed.search}`;
  return { secure: parsed.protocol === "https:", host: parsed.host, rest };
}

/** A page tab's title: the page's own, else its host, else New tab. */
export function pageTitle(tab: Pick<BrowserTabView, "title" | "url">, newTab: string): string {
  if (tab.title.trim() !== "") return tab.title.trim();
  return addressParts(tab.url)?.host ?? newTab;
}

// The import card (D6) ----------------------------------------------------------------------------------------------

/** The import card's sites for one source, read when the card shows or the source changes. */
export const importSourceSignal = signal<BrowserImportSourceId | null>(null);

/** How many import cards show: the sources are read while one does. */
const importCardsSignal = signal(0);

/** An import card shows until the returned release runs. */
export function holdImportCard(): () => void {
  importCardsSignal.update((n) => n + 1);
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    importCardsSignal.update((n) => n - 1);
  };
}

export const importSources = resource(
  () => (hostReady() && importCardsSignal() > 0 ? { tick: 0 } : false),
  async () => (await bridge.call("browser.importSources", undefined)).sources,
);

export const importSites = resource(
  () => {
    const source = importSourceSignal();
    return hostReady() && source !== null ? { source } : false;
  },
  async ({ source }): Promise<readonly BrowserImportSite[]> => (await bridge.call("browser.importSites", { source })).sites,
);

export async function importSignIns(source: BrowserImportSourceId, domains: readonly string[]): Promise<BrowserImportResult | null> {
  return await act(() => bridge.call("browser.import", { source, domains }));
}

export async function dismissImport(): Promise<void> {
  const view = untracked(browserView);
  if (view !== undefined) browserView.mutate({ ...view, importOffered: false });
  await act(() => bridge.call("browser.dismissImport", undefined));
}

export async function clearBrowserData(): Promise<boolean> {
  return (await act(async () => {
    await bridge.call("browser.clearData", undefined);
    return true;
  })) === true;
}

/**
 * The sites of the import card in its order: mail, banks and sign-in providers first (unchecked at first), then the
 * rest; each filtered by the search text against its name and domain.
 */
export function importGroups(sites: readonly BrowserImportSite[], query: string): {
  careful: BrowserImportSite[];
  other: BrowserImportSite[];
} {
  const needle = query.trim().toLowerCase();
  const match = (site: BrowserImportSite) =>
    needle === "" || site.name.toLowerCase().includes(needle) || site.domain.toLowerCase().includes(needle);
  const shown = sites.filter(match);
  return { careful: shown.filter((site) => site.category !== null), other: shown.filter((site) => site.category === null) };
}

/** The domains checked at first: every site that is not mail, a bank or a sign-in provider. */
export const defaultImportChoice = (sites: readonly BrowserImportSite[]): ReadonlySet<string> =>
  new Set(sites.filter((site) => site.category === null).map((site) => site.domain));
