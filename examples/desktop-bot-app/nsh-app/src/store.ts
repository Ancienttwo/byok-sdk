import { formatListTime, formatNumber, t } from "./i18n.ts";
import brand from "../../brand.config.ts";
import { bridgeErrorText, errorText, restartSeconds, turnConclusionText } from "./statusCopy.ts";
import { ByokShell } from "byok-nsh-adapter";
import { appInfo, batch, computed, effect, lifecycle, resource, setColorScheme, signal, untracked } from "nsh";
import type { WindowRef } from "nsh/desktop";
import type { BotConnectorsView, BotConnectorView, BotResourcesView, PageRef, SaveBotParams } from "../../src/bridge/domains/bot.ts";
import type { ActivityCard } from "../../src/host/activity/cards.ts";
import type { BotProfile, ReportRead } from "../../src/host/store/types.ts";
import type { BotView, ConversationItem, ThreadView } from "../../src/host/conversation/view.ts";
import type { ThreadStatus } from "../../src/host/threads/project.ts";
import type {
  DeviceParams, DeviceView, DreamingSetting, HostSettings, ProviderConfiguration, ProvidersView,
} from "../../src/host/settings/types.ts";
import type {
  SkillFolderParams, LoginItemView, RemoveSkillParams, RemoveToolsetParams, SaveToolsetParams, SkillsLibraryView,
  SkillsMutationResult, ToolsetMutationResult, ToolsetRegistryView,
} from "../../src/bridge/domains/settings.ts";
import type { ComputerAccess, ShellView } from "../../src/bridge/domains/shell.ts";
import type { BotAutonomyView } from "../../src/host/autonomy/view.ts";
import type { GroupSummary, GroupView, TopicView } from "../../src/host/groups/view.ts";
import type { RoutineView } from "../../src/host/routines/view.ts";
import type { CloudflareLoginEvent, WatchView } from "../../src/bridge/domains/watch.ts";
import type { DriveSaved, DriveSaveTarget, DriveView } from "../../src/bridge/domains/drive.ts";
import type { GoogleLoginEvent, GoogleView } from "../../src/bridge/domains/google.ts";
import type { AgentAccountChange, AgentsView, SignInChange } from "../../src/bridge/domains/agents.ts";
import type {
  CatalogInstallItem, CatalogInstallKind, ToolsAddResult, ToolsCatalogView, ToolsImportResult, ToolsScanView,
} from "../../src/bridge/domains/tools.ts";
import type { ConnectView } from "../../src/bridge/domains/connect.ts";
import type { UsageView } from "../../src/bridge/domains/usage.ts";
import type { PermissionRulesView } from "../../src/bridge/domains/permissions.ts";
import type { CloseSessionParams, EffectShotView, EffectsBackend, EffectsView } from "../../src/host/effects/types.ts";
import type { ConfirmationRequest } from "./features/conversation/widgets/actions.ts";
import type { PanelTab } from "./features/conversation/widgets/catalog.ts";
import type { BridgeMethods, SupervisedHostState } from "../../src/bridge/protocol.ts";
import { BridgeCallError, bridge, toBridgeCallError } from "./bridge.ts";

export type AppearanceMode = "light" | "dark" | "system";
export type InspectorTab = "threads" | "library" | "preview" | "settings" | "memory";
/** What the right panel's memory tab shows (owner 2026-12-08, board P-EditBotMemory): `MEMORY.md`, the notes, or one note. */
export type MemoryTabView = { readonly kind: "resident" } | { readonly kind: "notes" } | { readonly kind: "note"; readonly name: string };
/** The sections of a Bot's settings tab (owner 2026-12-07, board P-EditBot). */
export type BotSettingsSection = "profile" | "tools" | "memory" | "files";
/**
 * What the right panel shows (DESIGN.md §12, §23): one of its tabs, `thread`, a thread's own conversation in its
 * closable tab (owner 2026-12-08: "the right panel holds the thread's chat"), or `document`, an opened widget's or
 * report's detail panel in its own closable tab, or `page`, a web page of the in-app browser (ADR-0073, DESIGN.md §35).
 */
export type InspectorPane = InspectorTab | "document" | "page";
export type SettingsPage =
  | "general" | "agents" | "agents/pi" | "skills" | "connectors" | "abilities" | "updates"
  | "device" | "mcp" | "apps";
/** The window's one route (DESIGN.md §16). `gallery` exists in development builds only. */
export type Route =
  | { readonly mode: "bots" }
  | { readonly mode: "settings"; readonly page: SettingsPage }
  | { readonly mode: "gallery" };

/**
 * The settings navigation (DESIGN.md §21, plain-app redesign 2026-12-07): groups split by a hairline, everyday pages
 * first, then what the app connects to, then updates; the last group, Advanced, holds what only a technical person
 * needs. `agents/pi` is reached from AI accounts. Connections holds the product account; Advanced › Use from other apps
 * holds the MCP server other apps use, shown only when the build has one.
 */
export const SETTINGS_NAV: readonly { readonly advanced: boolean; readonly pages: readonly SettingsPage[] }[] = [
  { advanced: false, pages: ["general", "agents"] },
  { advanced: false, pages: ["skills", "connectors", "abilities"] },
  { advanced: false, pages: ["updates"] },
  { advanced: true, pages: ["device", "mcp", "apps"] },
];
/** The settings pages in navigation order. */
export const SETTINGS_PAGES: readonly SettingsPage[] = SETTINGS_NAV.flatMap((group) => group.pages);
/** The right panel's tabs in `mod+alt+1..3` order (DESIGN.md §23). */
export const INSPECTOR_TABS: readonly Exclude<InspectorTab, "settings" | "memory">[] = ["threads", "library", "preview"];
/** Below this window width (points) the inspector closes by itself. */
export const INSPECTOR_MIN_WINDOW_WIDTH = 1100;

/** Outcome of the app-startup `ByokShell.start`: Keys bridge calls wait for `started`. */
export type ShellStart =
  | { readonly status: "pending" }
  | { readonly status: "started" }
  | { readonly status: "failed"; readonly error: BridgeCallError };

const liveHostStateSignal = signal<SupervisedHostState | null>(null);
const previewHostStateSignal = signal<SupervisedHostState | null>(null);
const powerErrorSignal = signal<string | null>(null);
const quittingSignal = signal(false);
const recoveryBusySignal = signal(false);
const stateHintCountSignal = signal(0);
const appearanceSignal = signal<AppearanceMode>("system");
const routeSignal = signal<Route>({ mode: "bots" });
const inspectorSignal = signal<InspectorTab | "page" | null>(null);
/** The web page the right panel shows while `inspector()` is `page` (ADR-0073 D5): its Host tab id. */
const pageIdSignal = signal<string | null>(null);
const sidebarFoldedSignal = signal(false);
/** Preview is a closable tab: shown once opened (`mod+alt+3`, Show in Preview) until its ✕ closes it. */
const previewTabOpenSignal = signal(false);
/** The selected Bot's settings are a closable tab: shown once opened (Edit Bot…, `mod+e`) until its ✕ closes it. */
const botSettingsTabOpenSignal = signal(false);
const botSettingsSectionSignal = signal<BotSettingsSection>("profile");
/** The selected Bot's memory, a note list or a note, as a closable tab beside its settings, with the Bot it opened for; null while closed. */
const memoryTabSignal = signal<{ readonly botId: string | null; readonly view: MemoryTabView } | null>(null);
/** The toolset shown in Settings › MCP's detail pane; null shows the first one the registry lists. */
const settingsToolsetSignal = signal<string | null>(null);
/** The open Technical details disclosures of the settings pages, by key (`device`, `agent:<id>`, `mcp:<id>`). */
const settingsDetailsSignal = signal<ReadonlySet<string>>(new Set());
const windowWidthSignal = signal(0);
const botQuerySignal = signal("");
const botSearchRequestsSignal = signal(0);
const newThreadOpenSignal = signal(false);
const botSheetSignal = signal<BotSheet | null>(null);
const archiveConfirmSignal = signal<string | null>(null);
const headerCommandSignal = signal<{ readonly running: "clear" | "stop" | null; readonly error: string | null }>({
  running: null,
  error: null,
});
const onboardingDismissedSignal = signal(false);
const onboardingHeldSignal = signal(false);
const shellStartSignal = signal<ShellStart>({ status: "pending" });
const selectedBotIdSignal = signal<string | null>(null);
/**
 * The thread the right panel's Threads tab shows (owner 2026-12-08, DESIGN.md §23, as Claude Projects' Threads panel):
 * null shows the list, a thread id shows its conversation there under ‹ Back. The centre always shows the Bot's `main`,
 * so both read side by side.
 */
const panelThreadIdSignal = signal<string | null>(null);
/** The panel thread's last read: undefined before the first one lands, null once the Bot no longer lists the thread. */
const panelThreadViewSignal = signal<ThreadView | null | undefined>(undefined);
/** The thread whose message field last had the focus (Stop Turn's thread); null is the Bot's `main`. */
const composerThreadSignal = signal<string | null>(null);
/** The overview (All, the board) shows in the centre instead of a Bot. */
const boardShownSignal = signal(true);
/**
 * The Bot of the thread the right panel shows over the overview (owner 2026-12-10): a thread opens there while the centre
 * stays on the overview; null while the panel lists every Bot's threads.
 */
const overviewPanelBotSignal = signal<string | null>(null);
/** The overview's right panel shows one Bot's threads and artifacts; null shows every Bot's. */
const overviewBotFilterSignal = signal<string | null>(null);
const overviewReloadSignal = signal(0);
/** The Resolved groups shown open, by list key (`board`, or a Bot id). */
/** Thread groups the owner opened or closed, by `listKey|status`; the rest show their default (all open but Resolved). */
const groupOpenSignal = signal<ReadonlyMap<string, boolean>>(new Map());
const k8ReloadSignal = signal(0);
const k8BusyRereadSignal = signal(0);
const botMemoryReloadSignal = signal(0);
const unfoldedBotsSignal = signal<ReadonlySet<string>>(new Set());
const activityReloadSignal = signal(0);
const watchReloadSignal = signal(0);
const providersReloadSignal = signal(0);
/** The latest `watch.auth` push of the Host's `cf auth login` (ADR-058 D5); null before one arrived. */
const watchAuthSignal = signal<CloudflareLoginEvent | null>(null);
const googleReloadSignal = signal(0);
const driveSavedReloadSignal = signal(0);
/** The latest `google.auth` push of the Google sign-in (ADR-0075); null before one arrived. */
const googleAuthSignal = signal<GoogleLoginEvent | null>(null);
const effectsReloadSignal = signal(0);
const connectReloadSignal = signal(0);
const agentsReloadSignal = signal(0);
const usageReloadSignal = signal(0);
const permissionsReloadSignal = signal(0);
const approvalDecisionsSignal = signal<ReadonlyMap<string, ApprovalDecision>>(new Map());
const dreamingSavingSignal = signal(false);
const routinesReloadSignal = signal(0);
const autonomyReloadSignal = signal(0);
const resourcesReloadSignal = signal(0);
const groupsReloadSignal = signal(0);
const groupRereadSignal = signal(0);
let groupRereadTimer: ReturnType<typeof setTimeout> | undefined;
/** The group the centre shows, or null; a group shows instead of All and of any Bot thread. */
const selectedGroupIdSignal = signal<string | null>(null);
/** The group's topic the centre shows, or null for the group's topic list. */
const selectedTopicIdSignal = signal<string | null>(null);
/** The open group dialog: a new group, or the edit of one. */
const groupSheetSignal = signal<GroupSheet | null>(null);
/** The post being sent per group or topic, so a retry after a lost reply reuses its action id and adds no second post. */
const pendingGroupPosts = new Map<string, { readonly actionId: string; readonly text: string }>();

/**
 * The open New Bot sheet (#2699): a new, empty Bot under a UI-made id (one per sheet, so a retried Create is the same
 * command). An existing Bot's settings are a right-panel tab.
 */
export interface BotSheet {
  readonly profile: BotProfile;
}

/** One approval decision's state: the decision running, or the Host's refusal of the last attempt. */
export interface ApprovalDecision {
  readonly running: "approve" | "reject" | null;
  readonly error: string | null;
}

/** How soon `board.view` is read again while some Bot is busy: a runtime or profile catching up reaches no Host hint. */
export const BUSY_REREAD_MS = 1500;
let busyRereadTimer: ReturnType<typeof setTimeout> | undefined;
let signInRereadTimer: ReturnType<typeof setTimeout> | undefined;

let mainWindowRef: WindowRef | null = null;

/** Latest live Host supervisor state mirrored from Rust (null before first state arrives). */
export const hostState = () => liveHostStateSignal();

/** Isolated preview Host state used exclusively inside the Foundations Gallery showcase. */
export const previewHostState = () => previewHostStateSignal();

/** Latest keep-awake acquisition error message from Rust, if any. */
export const powerError = () => powerErrorSignal();

/** True once app shutdown drain has started. */
export const isQuitting = () => quittingSignal();

/** True while S1 store restore/start-fresh recovery is running or handing over to restart. */
export const isRecoveryBusy = () => recoveryBusySignal();

/** Counter incremented on each 50 ms coalesced Host state hint. */
export const stateHintCount = () => stateHintCountSignal();

/** Latest `ByokShell.start` outcome (`pending` until startup or a retry settles). */
export const shellStart = () => shellStartSignal();

/** True once the shell started and the live supervised Host reports `running`. */
export const hostReady = () =>
  shellStartSignal().status === "started" && liveHostStateSignal()?.state === "running";

/** A Host state that takes the whole window (#2701). */
export type HostGate = "starting" | "restarting" | "stopped" | "failed";

/**
 * What the whole window shows in place of the app while the Host does not run: `starting` until the first Host state
 * arrives (unless the start itself failed: then no supervisor runs and the app shows Offline), else the Host's own
 * state; null while it runs.
 */
export const hostGate = (): HostGate | null => {
  const current = liveHostStateSignal();
  if (current === null) {
    return shellStartSignal().status === "failed" ? null : "starting";
  }
  return current.state === "running" ? null : current.state;
};

/**
 * The app's one `board.view` load for the selected Bot and its `main` (the centre): it starts once the Host runs and
 * reloads on each Host state hint, on a Bot switch, on `reloadBoardView`, and after {@link BUSY_REREAD_MS} while the
 * last read said `busy` and the Conversation section shows (`armBusyReread`).
 * Module-scoped, so a section switch neither drops nor repeats it and no screen polls on its own. The resource keeps
 * its last value while it loads again and after a failure, so a failed read leaves the last snapshot on screen.
 */
export const boardView = resource(
  () => {
    if (!hostReady()) return false;
    const botId = selectedBotId();
    return { botId, tick: stateHintCount() + k8ReloadSignal() + k8BusyRereadSignal() };
  },
  async (source, info) => {
    clearTimeout(busyRereadTimer);
    const snapshot = await bridge.call("board.view", { botId: source.botId, threadId: null });
    if (!info.signal.aborted) {
      armBusyReread(snapshot.busy);
      // Drop the Bots the snapshot no longer lists, so the set does not grow with every Bot ever seen.
      const live = new Set(snapshot.bots.map((bot) => bot.id));
      unfoldedBotsSignal.update((current) =>
        [...current].every((id) => live.has(id)) ? current : new Set([...current].filter((id) => live.has(id))),
      );
    }
    return snapshot;
  },
);

/**
 * Schedules the next busy reread, only while Bots mode shows: the Bot list and transcript are what follow a runtime or
 * profile catching up. Leaving it cancels it; the route stays out of `boardView`'s source, so a route change never reads
 * `board.view` by itself.
 */
function armBusyReread(busy: boolean): void {
  clearTimeout(busyRereadTimer);
  if (busy && untracked(() => routeSignal().mode) === "bots") {
    busyRereadTimer = setTimeout(() => k8BusyRereadSignal.update((n) => n + 1), BUSY_REREAD_MS);
  }
}

/**
 * The Bot the centre and the right panel are about: the selected one; over the overview, the Bot of the thread the right
 * panel shows (null while it lists every Bot's); the same while a group shows.
 */
export const selectedBotId = () => (allBotsPanel() ? overviewPanelBotSignal() : selectedBotIdSignal());

/**
 * The right panel is about every Bot: the overview or a group shows in the centre (ADR-0077). Its Threads and Library
 * list every Bot's, and a thread opens there under ‹ Back while the centre stays.
 */
export const allBotsPanel = () => boardShownSignal() || selectedGroupIdSignal() !== null;

/** The Bot whose `main` the centre shows: the selected one, unless the overview or a group shows. */
export const centreBotId = () => (allBotsPanel() ? null : selectedBotId());

/** The thread the right panel's Threads tab shows; null while it shows the list. */
export const panelThreadId = () => panelThreadIdSignal();

/** The panel thread's conversation, as last read: undefined before its first read lands, null once the Bot no longer lists it. */
export const panelThreadView = (): ThreadView | null | undefined => panelThreadViewSignal();

/** The right panel's thread goes: another Bot, All or a group shows, so it and every document leave with it. */
function leavePanelThread(): void {
  panelThreadIdSignal.set(null);
  panelThreadViewSignal.set(undefined);
  composerThreadSignal.set(null);
  widgetDetailSignal.set(null);
  docTabsSignal.set([]);
}

/**
 * Selects `botId` as the centre's Bot: a different Bot than the one the right panel showed takes the panel's thread with
 * it. Call it before the overview leaves, so the panel's Bot is still the one it showed.
 */
function setSelectedBot(botId: string | null): void {
  if (untracked(selectedBotId) !== botId) leavePanelThread();
  selectedBotIdSignal.set(botId);
}

/** All (the board) shows in the centre (DESIGN.md §23). */
export const boardShown = () => boardShownSignal();

/**
 * The panel thread's conversation (owner 2026-12-08): `board.view` for that thread, read when it opens and on the same
 * reloads as {@link boardView}. Each read lands in {@link panelThreadView} while that thread still shows.
 */
export const panelThreadRead = resource(
  () => {
    const botId = selectedBotId();
    const threadId = panelThreadIdSignal();
    if (!hostReady() || botId === null || threadId === null) return false;
    return { botId, threadId, tick: stateHintCount() + k8ReloadSignal() + k8BusyRereadSignal() };
  },
  async (source, info) => {
    const snapshot = await bridge.call("board.view", { botId: source.botId, threadId: source.threadId });
    const thread = snapshot.thread !== undefined && snapshot.thread.threadId === source.threadId ? snapshot.thread : null;
    if (!info.signal.aborted && untracked(panelThreadIdSignal) === source.threadId) panelThreadViewSignal.set(thread);
    return thread;
  },
);

/** Selects the Bot whose `main` `boardView` reads. */
export function selectBot(id: string | null): void {
  batch(() => {
    setSelectedBot(id);
    selectedGroupIdSignal.set(null);
    boardShownSignal.set(false);
  });
}

/** Shows the overview: what every Bot does and what needs the owner (DESIGN.md §23). */
export function openBoard(): void {
  batch(() => {
    if (routeSignal().mode !== "bots") navigate({ mode: "bots" });
    botSheetSignal.set(null);
    selectedGroupIdSignal.set(null);
    boardShownSignal.set(true);
    leavePanelThread();
    overviewPanelBotSignal.set(null);
  });
}

/** Makes `botId` the Bot of the overview's right panel: a thread of another Bot leaves it first. */
function setOverviewPanelBot(botId: string | null): void {
  if (untracked(overviewPanelBotSignal) !== botId) leavePanelThread();
  overviewPanelBotSignal.set(botId);
}

/** Whether the right panel is about every Bot (the overview or a group shows), read untracked. */
const overviewShown = () => untracked(allBotsPanel);

/**
 * Opens one thread of a Bot, from a thread row, a thread card, the activity pill or a sent `@` message: the centre
 * shows the Bot's `main` (null), and any other thread opens in the right panel's Threads tab (owner 2026-12-08), where
 * the owner talks to it directly.
 */
export function openThread(botId: string, threadId: string | null): void {
  const main = untracked(() => boardView()?.bots.find((bot) => bot.id === botId)?.mainThreadId);
  const panel = threadId !== null && threadId !== main;
  batch(() => {
    if (routeSignal().mode !== "bots") navigate({ mode: "bots" });
    botSheetSignal.set(null);
    // Over the overview or a group a thread opens in the right panel and the centre stays (owner 2026-12-10); `main` is the Bot's page.
    if (panel && overviewShown()) {
      setOverviewPanelBot(botId);
      showPanelThread(threadId);
      return;
    }
    setSelectedBot(botId);
    selectedGroupIdSignal.set(null);
    boardShownSignal.set(false);
    if (panel) showPanelThread(threadId);
  });
}

/** Shows the thread `threadId` of the selected Bot in the right panel's Threads tab, opening the panel on that tab. */
export function showPanelThread(threadId: string): void {
  batch(() => {
    if (routeSignal().mode !== "bots") navigate({ mode: "bots" });
    setPanelThread(threadId);
    leaveWidgetDetailInInspector({ tab: "threads" });
    inspectorSignal.set("threads");
  });
}

/** ‹ Back: the Threads tab shows its list again (over the overview, every Bot's), and the thread's documents leave with it. */
export function backToThreadList(): void {
  batch(() => {
    setPanelThread(null);
    if (untracked(boardShownSignal)) overviewPanelBotSignal.set(null);
  });
}

/** Makes `threadId` the panel thread (read from now on) without showing the Threads tab; the one before leaves. */
function setPanelThread(threadId: string | null): void {
  const current = untracked(panelThreadIdSignal);
  if (current === threadId) return;
  batch(() => {
    if (current !== null) forgetPanelThread(current);
    panelThreadIdSignal.set(threadId);
    panelThreadViewSignal.set(undefined);
  });
}

/** A thread that leaves the panel: its documents go, and Stop Turn goes back to `main`. */
function forgetPanelThread(threadId: string): void {
  if (untracked(composerThreadSignal) === threadId) composerThreadSignal.set(null);
  const docs = untracked(docTabsSignal);
  if (docs.some((doc) => doc.threadId === threadId)) docTabsSignal.set(docs.filter((doc) => doc.threadId !== threadId));
  if (untracked(widgetDetailSignal)?.threadId === threadId) widgetDetailSignal.set(null);
}

/** Whether group `status` of list `key` (`board`, or a Bot id) shows its threads: open unless closed, Resolved closed unless opened. */
export const groupOpen = (key: string, status: ThreadStatus) => groupOpenSignal().get(`${key}|${status}`) ?? status !== "resolved";

export function setGroupOpen(key: string, status: ThreadStatus, open: boolean): void {
  groupOpenSignal.update((current) => new Map(current).set(`${key}|${status}`, open));
}

/** Reads `board.view` again (the Retry of a failed read). */
export function reloadBoardView(): void {
  k8ReloadSignal.update((n) => n + 1);
}

/**
 * The selected Bot's one `bot.memory` read. It runs only while Bots mode shows that Bot (the inspector's Memory tab, or
 * the Memory tab of its Bot sheet), and again on each Host state hint and on `reloadBotMemory`. The value names
 * its Bot: the resource keeps the last value while the next Bot's read runs.
 */
export const botMemory = resource(
  () => {
    const botId = selectedBotId();
    return hostReady() && routeSignal().mode === "bots" && botId !== null
      ? { botId, tick: stateHintCount() + botMemoryReloadSignal() }
      : false;
  },
  async (source) => ({ botId: source.botId, memory: await bridge.call("bot.memory", { botId: source.botId }) }),
);

/**
 * #2704: opens the Bot's `MEMORY.md` in the system's own editor (the memory tab's Edit). The shell asks the Host for the
 * path, so the app names only the Bot.
 */
export function editBotMemoryElsewhere(botId: string): Promise<null> {
  return bridge.call("shell.openMemory", { botId });
}

/**
 * What the memory tab shows for the selected Bot; null while it is closed. A note belongs to the Bot it opened for, so
 * once another Bot is selected the tab lists that Bot's notes instead.
 */
export function memoryTab(): MemoryTabView | null {
  const state = memoryTabSignal();
  if (state === null) return null;
  return state.view.kind === "note" && state.botId !== selectedBotId() ? { kind: "notes" } : state.view;
}

/** Opens the memory tab on `view` beside the Bot's settings (查看, a note in the list), and shows it. */
export function openMemoryTab(view: MemoryTabView): void {
  batch(() => {
    memoryTabSignal.set({ botId: untracked(selectedBotId), view });
    showInspectorTab("memory");
  });
}

/** The memory tab's ✕: takes the tab away; while it showed, the settings tab shows if open, else Threads. */
export function closeMemoryTab(): void {
  batch(() => {
    memoryTabSignal.set(null);
    if (untracked(inspectorSignal) === "memory") inspectorSignal.set(untracked(botSettingsTabOpenSignal) ? "settings" : "threads");
  });
}

/** The note the memory tab shows, read with `bot.memory`'s `note` while that tab shows it. */
export const botMemoryNote = resource(
  () => {
    const view = memoryTab(), botId = selectedBotId();
    return hostReady() && view?.kind === "note" && inspectorSignal() === "memory" && botId !== null
      ? { botId, name: view.name, tick: stateHintCount() + botMemoryReloadSignal() } : false;
  },
  async (source) => ({ botId: source.botId, memory: await bridge.call("bot.memory", { botId: source.botId, note: source.name }) }),
);

/** Reads `bot.memory` again (the Retry of a failed read). */
export function reloadBotMemory(): void {
  botMemoryReloadSignal.update((n) => n + 1);
}

/** Whether the rows above the latest clear show for `botId`; kept per Bot across Bot and section switches. */
export const historyUnfolded = (botId: string) => unfoldedBotsSignal().has(botId);

/** Shows or hides the rows above the latest clear for `botId`. */
export function setHistoryUnfolded(botId: string, unfolded: boolean): void {
  unfoldedBotsSignal.update((current) => {
    const next = new Set(current);
    if (unfolded) {
      next.add(botId);
    } else {
      next.delete(botId);
    }
    return next;
  });
}

/**
 * Settings › Connectors › Cloudflare (ADR-059 D9, D10, D14): the one `watch.view` load while that page shows, and again on
 * each Host state hint, so a hit, a status read or a custody result shows without a reload. Null: this build ships no
 * watch Worker template.
 */
export const watchView = resource(
  () => {
    const route = routeSignal();
    return hostReady() && route.mode === "settings" && route.page === "connectors"
      ? { tick: stateHintCount() + watchReloadSignal() }
      : false;
  },
  async (): Promise<WatchView | null> => await bridge.call("watch.view", undefined),
);

const onConnectorsPage = () => {
  const route = routeSignal();
  return route.mode === "settings" && route.page === "connectors";
};

/**
 * The device's Google connection (ADR-0075), read once the Host runs, after each sign-in push or change, and on each
 * Host state hint while Settings › Connections shows. Settings shows the Google rows from it; a report offers 存到
 * Google Drive only while Drive is granted. `unavailable`: this build ships no Google client, so nothing Google shows.
 */
export const googleView = resource(
  () => (hostReady() ? { tick: googleReloadSignal() + (onConnectorsPage() ? stateHintCount() : 0) } : false),
  async (): Promise<GoogleView> => await bridge.call("google.view", undefined),
);

/** Whether 存到 Google Drive is offered now. */
export const driveConnected = () => {
  const view = googleView();
  return view?.state === "connected" && view.services.drive;
};

/** Settings › Connections › Google Drive's detail: the app folder, how many files are saved and when last. */
export const driveView = resource(
  () => (driveConnected() && onConnectorsPage() ? { tick: googleReloadSignal() + driveSavedReloadSignal() } : false),
  async (): Promise<DriveView> => await bridge.call("drive.view", undefined),
);

/** The selected Bot's artifacts already in Drive (`drive.saved`), for the saved marks on report cards and the Library. */
export const driveSaved = resource(
  () => {
    const botId = selectedBotId();
    return botId !== null && driveConnected() ? { botId, tick: driveSavedReloadSignal() } : false;
  },
  async (source) => ({ botId: source.botId, saved: await bridge.call("drive.saved", { botId: source.botId }) }),
);

/** The Drive copy of one of the selected Bot's artifacts in one form (a report's PDF or its tables), if it was saved. */
export function driveSavedFor(botId: string, key: string, kind?: DriveSaved["kind"]): DriveSaved | undefined {
  const value = driveSaved();
  return value?.botId === botId ? value.saved.find((saved) => saved.key === key && (kind === undefined || saved.kind === kind)) : undefined;
}

/** Saves one artifact to the owner's Drive (the same artifact again updates its Drive file) and refreshes the marks. */
export async function saveToDrive(botId: string, target: DriveSaveTarget): Promise<DriveSaved> {
  const saved = await bridge.call("drive.save", { botId, target });
  driveSavedReloadSignal.update((n) => n + 1);
  return saved;
}

/** Reads `google.view` again (Retry, and after connect, cancel or disconnect). */
export function reloadGoogleView(): void {
  googleReloadSignal.update((n) => n + 1);
}

/** The latest `google.auth` push (the sign-in's device code, or why it failed). */
export const googleAuth = () => googleAuthSignal();

/** Clears the last Google sign-in push when a new sign-in starts. */
export function clearGoogleAuth(): void {
  googleAuthSignal.set(null);
}

/**
 * Settings › Connect apps (ADR-065 D2) and first run (#2984): the one `connect.view` load while any Settings page or
 * first run shows, and again on each Host state hint, so a device approval, a relay change or a new inbound call shows
 * without a reload.
 */
export const connectView = resource(
  () =>
    hostReady() && (routeSignal().mode === "settings" || showOnboarding())
      ? { tick: stateHintCount() + connectReloadSignal() }
      : false,
  async (): Promise<ConnectView> => await bridge.call("connect.view", undefined),
);

/** Reads `connect.view` once and updates `connectView`, for first run when deciding whether to show the account step. */
export async function readConnectView(): Promise<ConnectView> {
  const view = await bridge.call("connect.view", undefined);
  connectView.mutate(view);
  return view;
}

/**
 * Settings › AI accounts' one-button sign-ins (`agents.view`): read while the page shows and again on each Host state
 * hint, so the link, the code and each phase of a sign-in the Host runs show as they come. A test shell without the
 * domain answers null: the page then offers no sign-in button.
 */
export const agentsView = resource(
  () => {
    const route = routeSignal();
    return hostReady() && route.mode === "settings" && route.page === "agents"
      ? { tick: stateHintCount() + agentsReloadSignal() }
      : false;
  },
  async (_source, info): Promise<AgentsView | null> => {
    clearTimeout(signInRereadTimer);
    const view = await bridge.call("agents.view", undefined);
    // While a sign-in runs, read again on a timer too: the login program ends on its own time, and a missed hint
    // must not leave the panel open.
    const running = view?.runtimes.some((entry) =>
      [...entry.accounts.map((account) => account.signIn), entry.adding]
        .some((signIn) => signIn !== null && SIGN_IN_RUNNING.has(signIn.phase)),
    );
    if (!info.signal.aborted && running === true) {
      signInRereadTimer = setTimeout(() => agentsReloadSignal.update((n) => n + 1), BUSY_REREAD_MS);
    }
    return view;
  },
);

const SIGN_IN_RUNNING: ReadonlySet<string> = new Set(["starting", "waiting", "verifying"]);

/** Renames, pauses or removes one of an AI's other accounts (#2885), then reads the view again. */
export async function changeAgentAccount(
  runtime: string,
  accountId: string,
  change: { label: string } | { paused: boolean } | { remove: true },
): Promise<AgentAccountChange> {
  try {
    if ("label" in change) return await bridge.call("agents.rename", { runtime, accountId, label: change.label });
    if ("paused" in change) return await bridge.call("agents.setPaused", { runtime, accountId, paused: change.paused });
    return await bridge.call("agents.remove", { runtime, accountId });
  } finally {
    agentsReloadSignal.update((n) => n + 1);
  }
}

/**
 * Starts, cancels or finishes a sign-in, then reads the view again (the Host's hint also does). `start` signs in the
 * AI's own account, or with `accountId` one of its other accounts again; `add` signs in another account (#2885).
 */
export async function signInAgent(
  action: { start: string; accountId?: string } | { add: string } | { cancel: string } | { sessionId: string; code: string },
): Promise<SignInChange> {
  try {
    if ("start" in action) {
      return await bridge.call("agents.signInStart", action.accountId === undefined
        ? { runtime: action.start } : { runtime: action.start, accountId: action.accountId });
    }
    if ("add" in action) return await bridge.call("agents.signInStart", { runtime: action.add, add: true });
    if ("cancel" in action) return await bridge.call("agents.signInCancel", { sessionId: action.cancel });
    return await bridge.call("agents.signInSubmitCode", action);
  } finally {
    agentsReloadSignal.update((n) => n + 1);
  }
}

/** Reads `connect.view` again (Retry, and after a Connect mutation). */
export function reloadConnectView(): void {
  connectReloadSignal.update((n) => n + 1);
}

/** How often the sidebar's usage line reads `usage.view` again: each AI's quota is read at most hourly (owner 2026-12-07). */
export const USAGE_REREAD_MS = 60 * 60_000;
let usageRereadTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * `usage.view` (ADR-065 D3) for the sidebar's usage line and popover once the Host runs, again every hour, and again on
 * entering AI accounts. The Host keeps a 60 s cache; Refresh calls `usage.refresh` and puts its answer here.
 */
export const usageView = resource(
  // Only the Host, Refresh/Retry, the hourly timer and entering AI accounts (`navigate`) read again: other route
  // changes must not, or each page switch past the Host's 60 s cache would ask every AI for its quota.
  () => (hostReady() ? { tick: usageReloadSignal() } : false),
  async (_source, info): Promise<UsageView | null> => {
    clearTimeout(usageRereadTimer);
    try {
      return await bridge.call("usage.view", undefined);
    } finally {
      // A failed read tries again on the same hour, so one bridge error does not stop the line updating.
      if (!info.signal.aborted) usageRereadTimer = setTimeout(reloadUsageView, USAGE_REREAD_MS);
    }
  },
);

/**
 * Bypasses the Host's cache and shows the fresh read: one AI's quota for its Check again on AI accounts, else every
 * AI's quota and the product meter (the usage popover's Refresh).
 */
export async function refreshUsage(runtimeId?: string): Promise<void> {
  usageView.mutate(await bridge.call("usage.refresh", runtimeId === undefined ? { target: "all" } : { target: "runtime", runtimeId }));
}

/** Reads `usage.view` again (Retry). */
export function reloadUsageView(): void {
  usageReloadSignal.update((n) => n + 1);
}

/**
 * Settings › What Bots can do (ADR-065 D4): `permissions.view` while the page shows, and again on each Host state hint, so a
 * toolset or effects change made elsewhere shows here.
 */
export const permissionsView = resource(
  () => {
    const route = routeSignal();
    return hostReady() && route.mode === "settings" && route.page === "abilities"
      ? { tick: stateHintCount() + permissionsReloadSignal() }
      : false;
  },
  async (): Promise<PermissionRulesView> => await bridge.call("permissions.view", undefined),
);

/** Reads `permissions.view` again (Retry, and after a revision conflict). */
export function reloadPermissionsView(): void {
  permissionsReloadSignal.update((n) => n + 1);
}

/** Whether Settings › What Bots can do or the right panel's Preview shows: the views that read the effects state. */
const effectsShown = () => {
  const route = routeSignal();
  return route.mode === "settings" ? route.page === "abilities" : route.mode === "bots" && inspector() === "preview";
};

/**
 * Browser and computer use (ADR-058, DESIGN.md §26): the one `effects.settings` load while a Bot's conversation or
 * Settings › What Bots can do shows, and again on each Host state hint and on `reloadEffectsView`. It carries the
 * two switches, each kind's programs' state, the open sessions, and each thread's browser and computer steps (Preview,
 * and the thread header's link to it).
 */
export const effectsView = resource(
  () => {
    if (!hostReady()) return false;
    const route = routeSignal();
    const shows = route.mode === "settings" ? route.page === "abilities" : route.mode === "bots";
    return shows ? { tick: stateHintCount() + effectsReloadSignal() } : false;
  },
  async (): Promise<EffectsView> => await bridge.call("effects.settings", undefined),
);

/**
 * The AIs this computer can give a Bot's tasks to (ADR-064 D3–D6): each model's name, the owner's order and choices, and
 * which are out of quota. Loaded once the Host is ready, again on `reloadProvidersView`, and on each state hint while
 * Settings shows. Thread rows read the names from it. Null where the Host answers none.
 */
export const providersView = resource(
  () => (hostReady() ? { tick: providersReloadSignal() + (routeSignal().mode === "settings" ? stateHintCount() : 0) } : false),
  async (): Promise<ProvidersView | null> => await bridge.call("settings.providers", undefined),
);

/** Reads `settings.providers` again (Retry). */
export function reloadProvidersView(): void {
  providersReloadSignal.update((n) => n + 1);
}

/** Saves the owner's AI order and choices (`settings.setProviders`); the Host answers the new view. */
export async function saveProviders(configuration: ProviderConfiguration): Promise<void> {
  providersView.mutate(await bridge.call("settings.setProviders", { configuration }));
}

/**
 * The composer's model pick for `botId`'s new threads (ADR-064 D6): a model inside the harness of the Bot's coordinator,
 * with an optional effort, or null for "auto". The Host refuses a model in another harness, so main's own session and
 * cache never move.
 */
export async function setThreadModel(botId: string, pick: { model: string; effort?: string } | null): Promise<void> {
  const view = providersView();
  if (!view) throw new Error("The AI list is not loaded yet");
  const { threadModel: _old, ...rest } = view.configuration.bots?.[botId] ?? {};
  const bot = pick === null ? rest : { ...rest, threadModel: pick };
  await saveProviders({ ...view.configuration, bots: { ...view.configuration.bots, [botId]: bot } });
}

/** The composer's current pick for `botId`'s new threads; undefined means "auto". */
export function threadModel(botId: string): { model: string; effort?: string } | undefined {
  return providersView()?.configuration.bots?.[botId]?.threadModel;
}

/** Lets an AI that ran out of quota take tasks again before its reset (`settings.clearProviderExhaustion`). */
export async function clearProviderExhaustion(deviceId: string, provider: string): Promise<void> {
  providersView.mutate(await bridge.call("settings.clearProviderExhaustion", { deviceId, provider }));
}

/** An AI's name by its model key; one this computer no longer lists reads as "an AI", never its key. */
export function providerLabel(key: string): string {
  return providersView()?.models.find((model) => model.id === key)?.label ?? t("threads.ai.unknown");
}

/** The latest `watch.auth` push (Settings › Connections › Cloudflare shows a failed sign-in's reason from it). */
export const watchAuth = () => watchAuthSignal();

/** Clears the last sign-in push when a new sign-in starts. */
export function clearWatchAuth(): void {
  watchAuthSignal.set(null);
}

/** Reads `effects.settings` again (Retry, and after a session close). */
export function reloadEffectsView(): void {
  effectsReloadSignal.update((n) => n + 1);
}

/** Turns browser use or computer use on or off (`effects.setEnabled`); on starts its programs' install. */
export async function setEffectsEnabled(backend: EffectsBackend, enabled: boolean): Promise<void> {
  effectsView.mutate(await bridge.call("effects.setEnabled", { backend, enabled }));
}

/** Installs a kind's programs again after a failed install (`effects.retryInstall`). */
export async function retryEffectsInstall(backend: EffectsBackend): Promise<void> {
  effectsView.mutate(await bridge.call("effects.retryInstall", { backend }));
}

const computerAccessTick = signal(0);
let computerAccessHolders = 0;
let computerAccessTimer: ReturnType<typeof setInterval> | undefined;
/** How often a shown checklist reads the permissions again: System Settings tells the app nothing when the owner flips them. */
const COMPUTER_ACCESS_POLL_MS = 2000;

/**
 * What macOS allows this app for computer use (`shell.computerAccess`, ADR-058 D7), while the effects views show; null
 * on other platforms. It is read again every two seconds while a view holds the poll (`holdComputerAccessPoll`), so a
 * switch flipped in System Settings shows here without a reload.
 */
export const computerAccess = resource(
  () => (hostReady() && effectsShown() ? { tick: computerAccessTick() } : false),
  async (): Promise<ComputerAccess | null> => await bridge.call("shell.computerAccess", undefined),
);

/** Keeps `computerAccess` polling until the returned release runs; the last release stops the timer. */
export function holdComputerAccessPoll(): () => void {
  computerAccessHolders += 1;
  if (computerAccessTimer === undefined) {
    computerAccessTimer = setInterval(() => computerAccessTick.update((n) => n + 1), COMPUTER_ACCESS_POLL_MS);
  }
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    computerAccessHolders -= 1;
    if (computerAccessHolders === 0) {
      clearInterval(computerAccessTimer);
      computerAccessTimer = undefined;
    }
  };
}

/** Reads the permissions now, past the poll: a switch just turned on decides on what macOS says at that moment. */
export async function readComputerAccess(): Promise<ComputerAccess | null> {
  const access = await bridge.call("shell.computerAccess", undefined);
  computerAccess.mutate(access);
  return access;
}

/**
 * Lists the app in System Settings' Accessibility or Screen Recording pane and opens it
 * (`shell.requestComputerAccess`), so the owner only flips the app's switch there.
 */
export async function requestComputerAccess(kind: "accessibility" | "screenRecording"): Promise<void> {
  const access = await bridge.call("shell.requestComputerAccess", { kind });
  computerAccess.mutate(access);
}

/** Opens the system settings page where the person allows voice input (`shell.openVoiceSettings`, ADR-0074). */
export async function openVoiceSettings(): Promise<void> {
  await bridge.call("shell.openVoiceSettings", undefined);
}

/** Ends one session (`effects.closeSession`): its next card starts fresh (ADR-058 D5). */
export async function closeEffectsSession(params: CloseSessionParams): Promise<void> {
  await bridge.call("effects.closeSession", params);
  reloadEffectsView();
}

/** One canonical screenshot (`effects.shot`, ADR-058 D8). */
export async function readEffectShot(id: string): Promise<EffectShotView | null> {
  return await bridge.call("effects.shot", { id });
}

/** The owner confirms or declines a pending card (`thread.decideCard`, ADR-058 D1). */
export async function decideCard(cardId: string, decision: "confirmed" | "rejected"): Promise<null> {
  return await bridge.call("thread.decideCard", { cardId, decision });
}

/** The owner stops a confirmed card (`thread.cancelCard`, ADR-058 D4). */
export async function cancelCard(cardId: string): Promise<null> {
  return await bridge.call("thread.cancelCard", { cardId });
}

/** Reads `watch.view` again (Retry, and after a credential was saved through keys custody). */
export function reloadWatchView(): void {
  watchReloadSignal.update((n) => n + 1);
}

/** Reads the working rows' `activity.card`s again (after an approval decision). */
function reloadWorkingCards(): void {
  activityReloadSignal.update((n) => n + 1);
}

const decisionKey = (taskId: string, approvalId: string) => `${taskId}\n${approvalId}`;

/** The running or refused decision on one approval; kept in the store, so a recycled List cell neither drops nor repeats it. */
export const approvalDecision = (taskId: string, approvalId: string): ApprovalDecision | undefined =>
  approvalDecisionsSignal().get(decisionKey(taskId, approvalId));

function setApprovalDecision(key: string, decision: ApprovalDecision | null): void {
  approvalDecisionsSignal.update((current) => {
    const next = new Map(current);
    if (decision === null) {
      next.delete(key);
    } else {
      next.set(key, decision);
    }
    return next;
  });
}

/**
 * Approves or rejects exactly this pending approval (`activity.approve` / `activity.reject`) from the conversation's
 * approval card. The Host answers a decision made elsewhere first with `StaleApprovalError`; either way the working
 * cards and the conversation load again, so they show the decided state, and a refusal stays on the approval until the
 * next attempt.
 */
export async function decideApproval(taskId: string, approvalId: string, decision: "approve" | "reject"): Promise<void> {
  const key = decisionKey(taskId, approvalId);
  if (untracked(() => approvalDecisionsSignal().get(key)?.running)) {
    return;
  }
  setApprovalDecision(key, { running: decision, error: null });
  try {
    await bridge.call(decision === "approve" ? "activity.approve" : "activity.reject", { taskId, approvalId });
    setApprovalDecision(key, null);
  } catch (error) {
    setApprovalDecision(key, { running: null, error: toBridgeCallError(error).code });
  }
  batch(() => {
    reloadWorkingCards();
    reloadBoardView();
  });
}

/**
 * The task ids of the working rows shown, from the latest views: the centre's `main` and the right panel's thread. K8
 * gives a Turn a new one when it runs it again.
 */
const workingTaskIds = (): readonly string[] =>
  [mainThread(), panelThreadView() ?? undefined].flatMap((conversation) =>
    conversation === undefined
      ? []
      : conversation.items.flatMap((item) => (item.kind === "working" && item.taskId !== undefined ? [item.taskId] : [])),
  );

/**
 * The `activity.card` of each working row of the selected Bot (the work card's steps and commands, #2697 D4), by task
 * id. It loads while Bots mode shows a working row, and again with each `board.view` read, Host state hint and decision.
 * A failed read keeps the last cards; the work card then shows no steps.
 */
export const workingCards = resource(
  () => {
    const ids = workingTaskIds();
    if (!hostReady() || routeSignal().mode !== "bots" || ids.length === 0) return false;
    return { ids, view: boardView(), thread: panelThreadRead(), tick: stateHintCount() + activityReloadSignal() };
  },
  async (source): Promise<ReadonlyMap<string, ActivityCard>> => {
    const cards = await Promise.all(source.ids.map((taskId) => bridge.call("activity.card", { taskId })));
    return new Map(cards.map((card) => [card.taskId, card]));
  },
);

/** The loaded card of `taskId`, if any. */
export const workingCard = (taskId: string): ActivityCard | undefined => workingCards()?.get(taskId);

const clockSignal = signal(Date.now());
let clockHolders = 0;
let clockTimer: ReturnType<typeof setInterval> | undefined;

/** Wall time, moved once a second while some view holds the clock (`holdClock`): the work card's elapsed time. */
export const clockNow = () => clockSignal();

/** Keeps `clockNow` ticking once a second until the returned release runs; the last release stops the timer. */
export function holdClock(): () => void {
  clockHolders += 1;
  if (clockTimer === undefined) {
    clockSignal.set(Date.now());
    clockTimer = setInterval(() => clockSignal.set(Date.now()), 1000);
  }
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    clockHolders -= 1;
    if (clockHolders === 0) {
      clearInterval(clockTimer);
      clockTimer = undefined;
    }
  };
}

const shownDetailsSignal = signal<ReadonlySet<string>>(new Set());

/** Whether a conversation disclosure (a work card's commands, an approval's technical details) is open, by its key. */
export const detailsShown = (key: string) => shownDetailsSignal().has(key);

export function setDetailsShown(key: string, shown: boolean): void {
  shownDetailsSignal.update((current) => {
    const next = new Set(current);
    if (shown) next.add(key);
    else next.delete(key);
    return next;
  });
}

const composerFocusedSignal = signal(false);
/** The approvals whose card already took the focus once, so a recycled or remounted card does not take it again. */
const focusedApprovals = new Set<string>();

/** The message field has the keyboard focus: an arriving approval card then leaves the focus there. */
export const composerFocused = () => composerFocusedSignal();

/** A message field took or lost the focus; one that took it makes its thread (`threadId`) Stop Turn's. */
export function setComposerFocused(focused: boolean, threadId?: string): void {
  batch(() => {
    composerFocusedSignal.set(focused);
    if (focused && threadId !== undefined) {
      const main = untracked(selectedBot)?.mainThreadId;
      composerThreadSignal.set(threadId === main ? null : threadId);
    }
  });
}

/** True the first time an approval card asks: it then moves the focus to its reject button (DESIGN.md §17). */
export function claimApprovalFocus(approvalId: string): boolean {
  if (focusedApprovals.has(approvalId) || untracked(composerFocusedSignal)) return false;
  focusedApprovals.add(approvalId);
  return true;
}

/** Reads the daemon's status and the SDK doctor (`settings.device`). Pass `{ checkAuth: true }` to re-probe login state. */
export async function readDevice(params?: DeviceParams): Promise<DeviceView> {
  return await bridge.call("settings.device", params);
}

/** Reads the Host settings (`settings.get`). */
export async function readHostSettings(): Promise<HostSettings> {
  return await bridge.call("settings.get", undefined);
}

let dreamingSaveInFlight: Promise<HostSettings> | null = null;

/** True while a dreaming save runs; kept across section switches, so a remounted Settings sees it too. */
export const dreamingSaving = () => dreamingSavingSignal();

/** Saves the dreaming switch and model order; K8 reads them when the Host next starts (`settings.setDreaming`). */
export async function saveDreaming(setting: DreamingSetting): Promise<HostSettings> {
  const saving = bridge.call("settings.setDreaming", setting);
  dreamingSaveInFlight = saving;
  dreamingSavingSignal.set(true);
  try {
    return await saving;
  } finally {
    dreamingSaveInFlight = null;
    dreamingSavingSignal.set(false);
  }
}

/**
 * Resolves once no dreaming save runs. A `settings.get` waits for it: the Host serves both at once and renames the
 * file last, so a read during a save can return the value before it, and the save's reply belongs to a form that a
 * Refresh or a section switch already replaced. The save's own outcome reaches the form that started it.
 */
export async function dreamingSaveSettled(): Promise<void> {
  if (dreamingSaveInFlight !== null) {
    await Promise.allSettled([dreamingSaveInFlight]);
  }
}

/** Creates (under a UI-made id, reused on retry) or edits a Bot (`bot.save`). */
export async function saveBot(profile: SaveBotParams): Promise<null> {
  const refusal = await bridge.call("bot.save", profile);
  if (refusal !== null) throw new BridgeCallError(refusal.code, refusal.message);
  return null;
}

/** Archives a Bot for good (`bot.archive`). */
export async function archiveBot(id: string): Promise<null> {
  return await bridge.call("bot.archive", { id });
}

/** One send keyed by the UI's action id, reused on retry (`thread.send`); it names its thread. */
export async function sendMessage(
  params: BridgeMethods["thread.send"]["params"],
): Promise<BridgeMethods["thread.send"]["result"]> {
  return await bridge.call("thread.send", params);
}

const pendingClears = new Map<string, string>();

/**
 * Clears one thread's context: its later Turns no longer see the messages above (`thread.clear`). The action id stays
 * with the thread until the Host confirms the clear, so a retry after a lost reply, also after a thread switch, adds no
 * second clear.
 */
export async function clearContext(botId: string, threadId: string): Promise<null> {
  let actionId = pendingClears.get(threadId);
  if (actionId === undefined) {
    actionId = crypto.randomUUID();
    pendingClears.set(threadId, actionId);
  }
  await bridge.call("thread.clear", { actionId, botId, threadId });
  if (pendingClears.get(threadId) === actionId) {
    pendingClears.delete(threadId);
  }
  return null;
}

const pendingOpens = new Map<string, string>();

/**
 * Opens an owner thread of the Bot (`thread.open`, ADR-057 D7) and shows it. The request id stays with the Bot and title
 * until the Host answers, so a retry after a lost reply opens no second thread.
 */
export async function openNewThread(botId: string, title: string): Promise<string> {
  const key = JSON.stringify([botId, title]);
  let requestId = pendingOpens.get(key);
  if (requestId === undefined) {
    requestId = crypto.randomUUID();
    pendingOpens.set(key, requestId);
  }
  const { threadId } = await bridge.call("thread.open", { requestId, botId, title });
  pendingOpens.delete(key);
  batch(() => {
    openThread(botId, threadId);
    // The Threads tab lists the new thread at once; the centre's `main` read holds the Bot's groups.
    reloadBoardView();
  });
  return threadId;
}

/** Closes a thread (`thread.close`): K8 disposes of the work still open in it (ADR-057 D4a). */
export async function closeThread(threadId: string): Promise<null> {
  return await bridge.call("thread.close", { threadId });
}

/** Renames a thread (`thread.rename`); K8 refuses `main` and a title outside 1 to 80 characters. */
export async function renameThread(threadId: string, title: string): Promise<null> {
  const result = await bridge.call("thread.rename", { threadId, title });
  reloadBoardView();
  return result;
}

/** Reopens a closed thread (`thread.reopen`); nothing its close disposed of comes back. */
export async function reopenThread(threadId: string): Promise<null> {
  return await bridge.call("thread.reopen", { threadId });
}

/** The owner saw a thread now (`thread.markViewed`, ADR-057 D6): it stops being ready for review. */
export async function markThreadViewed(threadId: string): Promise<null> {
  return await bridge.call("thread.markViewed", { threadId });
}

/** Forwards an input or reply of a thread to another thread (`thread.forward`, ADR-057 D4b), then shows that thread. */
export async function forwardItem(params: BridgeMethods["thread.forward"]["params"]): Promise<string> {
  const { turnId } = await bridge.call("thread.forward", params);
  batch(() => {
    openThread(params.toBotId, params.toThreadId);
    reloadBoardView();
  });
  return turnId;
}

/** Cancels one open Turn (`thread.cancel`). */
export async function cancelTurn(turnId: string): Promise<BridgeMethods["thread.cancel"]["result"]> {
  return await bridge.call("thread.cancel", { turnId });
}

type ActParams = BridgeMethods["thread.act"]["params"];
/** What the reader entered: an answer's text, or a widget's choices and field values by id. */
type ItemDraftValues = Readonly<Record<string, string | boolean>>;

interface ItemActionDraft {
  readonly values: ItemDraftValues;
  readonly running: boolean;
  readonly error: string | null;
}

const itemActionDrafts = signal<ReadonlyMap<string, ItemActionDraft>>(new Map());

/**
 * By item key, then by action: the key of each action that the Host may already have committed, kept for that action's
 * retry, also across revisions. Another action of the item gets its own key, because the Host refuses a key that another
 * action used, and a success retires only its own action's key: the Host keeps the binding of an action whose input it
 * never bound to a Turn, and refuses a new key for it. Nothing draws these keys, so they are not a signal.
 */
const retainedActionKeys = new Map<string, Map<string, string>>();

function retainActionKey(itemKey: string, action: string, actionKey: string): void {
  const keys = retainedActionKeys.get(itemKey) ?? new Map<string, string>();
  retainedActionKeys.set(itemKey, keys.set(action, actionKey));
}

function retireActionKey(itemKey: string, action: string): void {
  const keys = retainedActionKeys.get(itemKey);
  keys?.delete(action);
  if (keys?.size === 0) retainedActionKeys.delete(itemKey);
}

export const itemActionDraft = (itemKey: string): ItemActionDraft | undefined => itemActionDrafts().get(itemKey);

/**
 * The conversation's one open widget confirmation. The Transcript that shows it clears it when it unmounts, so a
 * section or Bot switch never brings it back.
 */
const widgetConfirmationSignal = signal<ConfirmationRequest | null>(null);

export const widgetConfirmation = () => widgetConfirmationSignal();

export function setWidgetConfirmation(request: ConfirmationRequest | null): void {
  widgetConfirmationSignal.set(request);
}

function setItemActionDraft(itemKey: string, draft: ItemActionDraft | null): void {
  itemActionDrafts.update((current) => {
    const next = new Map(current);
    if (draft === null) next.delete(itemKey);
    else next.set(itemKey, draft);
    return next;
  });
}

export function setItemActionValues(itemKey: string, values: ItemDraftValues): void {
  const draft = itemActionDraft(itemKey);
  if (draft?.running) return;
  setItemActionDraft(itemKey, { values, running: false, error: draft?.error ?? null });
}

/**
 * Retains a submission key while the Host may already have committed the action. The draft keeps what the reader
 * entered: a widget sends values of another shape than its draft (ADR-053 D7.5).
 */
export async function actOnItem(params: Omit<ActParams, "actionKey">): Promise<void> {
  const { itemKey, action } = params;
  const draft = itemActionDraft(itemKey);
  if (draft?.running) return;
  const actionKey = retainedActionKeys.get(itemKey)?.get(action) ?? crypto.randomUUID();
  retainActionKey(itemKey, action, actionKey);
  const running: ItemActionDraft = { values: draft?.values ?? {}, running: true, error: null };
  setItemActionDraft(itemKey, running);
  try {
    await bridge.call("thread.act", { ...params, actionKey });
    retireActionKey(itemKey, action);
    setItemActionDraft(itemKey, null);
  } catch (cause) {
    const { code } = toBridgeCallError(cause);
    if (code === "invalid_params") retireActionKey(itemKey, action);
    setItemActionDraft(itemKey, { ...running, running: false, error: code });
  }
}

/** Active appearance override selected in the UI shell. */
export const appearance = () => appearanceSignal();

/** The window's route (no hidden mounted trees). */
export const route = () => routeSignal();

/**
 * What the inspector shows, or null while it is closed: a widget's detail panel while one is open in a window at least
 * {@link INSPECTOR_MIN_WINDOW_WIDTH} wide, else its open tab. The tab stays underneath the panel, so closing the panel
 * returns to it, or closes an inspector that the panel opened.
 */
export const inspector = (): InspectorPane | null => (widgetDetailInInspector() ? "document" : inspectorSignal());

/**
 * The left sidebar is folded away (owner 2026-12-11): the page header's button folds it on a Bots page; Settings keeps
 * its navigation, so the sidebar always shows there.
 */
export const sidebarHidden = () => route().mode === "bots" && sidebarFoldedSignal();

/** Folds the left sidebar away, or brings it back (the page header's sidebar button). */
export function toggleSidebar(): void {
  sidebarFoldedSignal.set(!untracked(sidebarHidden));
}

/** The inspector column shows: it is open on a Bots page (DESIGN.md §16). */
export const inspectorShown = () => route().mode === "bots" && inspector() !== null;

/** Whether the right panel lists its Preview tab. */
export const previewTabOpen = () => previewTabOpenSignal();

/** Whether the right panel lists the selected Bot's settings tab. */
export const botSettingsTabOpen = () => botSettingsTabOpenSignal();

/** The section the Bot settings tab shows. */
export const botSettingsSection = () => botSettingsSectionSignal();

export function setBotSettingsSection(section: BotSettingsSection): void {
  botSettingsSectionSignal.set(section);
}

/** A transcript item that opens the detail panel: a widget (`w<n>`) or a report (`r<n>`). */
export type DetailItem = Extract<ConversationItem, { kind: "widget" | "report" }>;

/**
 * The detail panel of a widget or a report (#2702 D11, ADR-056 D8): which item (its transcript key, `w<n>` or `r<n>`)
 * and tab, the selected panel of each `tabs` node of a report by its element id,
 * and the way back to the opener (Expand, Open report). It closes through `open`, so its `Sheet` leaves with its
 * opener still mounted; the transcript forgets it when the item leaves or the transcript unmounts.
 */
export interface WidgetDetail {
  readonly botId: string;
  /** The thread whose transcript holds the item: the centre's `main` or a right-panel thread. */
  readonly threadId: string;
  readonly itemKey: string;
  readonly tab: PanelTab;
  readonly reportTabs: Readonly<Record<string, string>>;
  /** The value of each report filter, by filter id; absent: its `defaultValue` (ADR-056 D16). */
  readonly reportFilters: Readonly<Record<string, string>>;
  readonly open: boolean;
  readonly restoreFocus: () => void;
}

const widgetDetailSignal = signal<WidgetDetail | null>(null);

/**
 * The documents open in the right panel, as a browser's tabs (owner 2026-12-05, DESIGN.md §23): each a widget's or a
 * report's detail panel of the shown thread, with its own panel state, in the order they opened. `widgetDetail()` is
 * the one that shows; another keeps its state here until it shows again or its ✕ closes it.
 */
export type DocTab = Omit<WidgetDetail, "open">;

/** The right panel keeps at most this many documents; opening another closes the oldest. */
export const DOC_TABS_MAX = 8;

const docTabsSignal = signal<readonly DocTab[]>([]);

export const docTabs = () => docTabsSignal();

export const widgetDetail = () => widgetDetailSignal();

const sameDoc = (a: Pick<DocTab, "botId" | "itemKey">, b: Pick<DocTab, "botId" | "itemKey">) =>
  a.botId === b.botId && a.itemKey === b.itemKey;

/** Changes the shown document's state, and its tab's copy of it. */
function updateShownDoc(change: (current: WidgetDetail) => WidgetDetail): void {
  const current = untracked(widgetDetailSignal);
  if (current === null) return;
  const next = change(current);
  batch(() => {
    widgetDetailSignal.set(next);
    docTabsSignal.update((docs) => docs.map((doc) => (sameDoc(doc, next) ? { ...doc, ...withoutOpen(next) } : doc)));
  });
}

function withoutOpen(detail: WidgetDetail): DocTab {
  const { open: _open, ...doc } = detail;
  return doc;
}

/** True while the open detail panel shows in the inspector column: Bots mode, and a window at least 1100 pt wide. */
export const widgetDetailInInspector = () =>
  widgetDetailSignal()?.open === true &&
  routeSignal().mode === "bots" &&
  windowWidthSignal() >= INSPECTOR_MIN_WINDOW_WIDTH;

/** The item of the shown document, from its thread's view (the right panel's document tab reads it here). */
export function widgetDetailItem(): DetailItem | null {
  const detail = widgetDetailSignal();
  return detail === null ? null : docItem(detail);
}

/** A document's item, from its thread's view; null once the thread no longer holds it. */
export function docItem(doc: Pick<DocTab, "botId" | "threadId" | "itemKey">): DetailItem | null {
  const conversation = conversationOf(doc.threadId);
  if (conversation === undefined || conversation.botId !== doc.botId) return null;
  return (
    conversation.items.find(
      (item): item is DetailItem => (item.kind === "widget" || item.kind === "report") && item.key === doc.itemKey,
    ) ?? null
  );
}

/**
 * Expand or Open report: opens the detail panel of the item `itemKey` on `tab`; `restoreFocus` gives the focus back to
 * its opener on close.
 */
export function openWidgetDetail(botId: string, threadId: string, itemKey: string, tab: PanelTab, restoreFocus: () => void): void {
  const docs = untracked(docTabsSignal);
  const kept = docs.find((doc) => sameDoc(doc, { botId, itemKey }));
  const doc: DocTab = kept === undefined
    ? { botId, threadId, itemKey, tab, reportTabs: {}, reportFilters: {}, restoreFocus }
    : { ...kept, tab, restoreFocus };
  batch(() => {
    docTabsSignal.set(kept === undefined ? [...docs, doc].slice(-DOC_TABS_MAX) : docs.map((each) => (each === kept ? doc : each)));
    widgetDetailSignal.set({ ...doc, open: true });
  });
}

/** A document's tab: shows that document in the right panel. */
export function showDocTab(botId: string, itemKey: string): void {
  const doc = untracked(docTabsSignal).find((each) => sameDoc(each, { botId, itemKey }));
  if (doc === undefined) return;
  batch(() => {
    if (routeSignal().mode !== "bots") navigate({ mode: "bots" });
    widgetDetailSignal.set({ ...doc, open: true });
  });
}

/**
 * A document tab's ✕, and the shown document's own Close: forgets the document. Closing the one that shows in the
 * right panel shows its neighbour (the next, else the previous), as a browser does; without one, the tab under the
 * documents shows again and the focus goes back to the document's opener, as before. In a `Sheet` (a narrow window) it
 * only closes the sheet.
 */
export function closeDocTab(botId: string, itemKey: string): void {
  const docs = untracked(docTabsSignal);
  const at = docs.findIndex((doc) => sameDoc(doc, { botId, itemKey }));
  if (at === -1) return;
  const rest = docs.filter((_, index) => index !== at);
  const current = untracked(widgetDetailSignal);
  const shown = current !== null && current.open && sameDoc(current, { botId, itemKey });
  const neighbour = rest[at] ?? rest[at - 1];
  batch(() => {
    docTabsSignal.set(rest);
    if (!shown) return;
    if (neighbour !== undefined && untracked(widgetDetailInInspector)) widgetDetailSignal.set({ ...neighbour, open: true });
    else endWidgetDetail("close");
  });
}

/** Forgets the documents of a thread whose item its transcript no longer holds (a clear folded it, the Host dropped it). */
export function pruneDocTabs(botId: string, threadId: string, holds: (itemKey: string) => boolean): void {
  const docs = untracked(docTabsSignal);
  const gone = docs.filter((doc) => doc.botId === botId && doc.threadId === threadId && !holds(doc.itemKey));
  if (gone.length === 0) return;
  const current = untracked(widgetDetailSignal);
  batch(() => {
    docTabsSignal.set(docs.filter((doc) => !gone.includes(doc)));
    if (current !== null && gone.some((doc) => sameDoc(doc, current))) widgetDetailSignal.set(null);
  });
}

export function setWidgetDetailTab(tab: PanelTab): void {
  updateShownDoc((current) => ({ ...current, tab }));
}


/** Selects the panel `panelId` of the report's `tabs` node `tabsId`. */
export function setReportTab(tabsId: string, panelId: string): void {
  updateShownDoc((current) => ({ ...current, reportTabs: { ...current.reportTabs, [tabsId]: panelId } }));
}

/** Sets the report filter `filterId` to `value`: the view shows what that value selects (ADR-056 D16). */
export function setReportFilter(filterId: string, value: string): void {
  updateShownDoc((current) => ({ ...current, reportFilters: { ...current.reportFilters, [filterId]: value } }));
}

/** One report read (ADR-056 D7): which report at which rev the payload was asked for. */
export interface ReportReadKey {
  readonly botId: string;
  readonly itemKey: string;
  readonly rev: number;
}

const sameReportRead = (a: ReportReadKey | null, b: ReportReadKey | null) =>
  a === b || (a !== null && b !== null && a.botId === b.botId && a.itemKey === b.itemKey && a.rev === b.rev);

/** The report whose payload the full view shows; a new rev of it, or another report, reads again. */
const reportRequestSignal = signal<ReportReadKey | null>(null, { equals: sameReportRead });

/** A `thread.report` answer under the key it was read for. */
export interface KeyedReportRead extends ReportReadKey {
  readonly read: ReportRead;
}

/**
 * The one cached `thread.report` read, by `(botId, itemKey, rev)` (ADR-056 D8). The full view asks for its report with
 * `requestReport`; the value names its key, because the resource keeps the last value while the next one loads.
 */
export const reportRead = resource(
  () => reportRequestSignal(),
  async (key): Promise<KeyedReportRead> => ({
    ...key,
    read: await bridge.call("thread.report", { botId: key.botId, itemKey: key.itemKey }),
  }),
);

/** Asks for the payload of `key`'s report; the same key again reads nothing. */
export function requestReport(key: ReportReadKey): void {
  reportRequestSignal.set(key);
}

/** The cached payload of `key`, or undefined while it loads, after a failure, or for another key. */
export function reportPayloadOf(key: ReportReadKey): ReportRead | undefined {
  const value = reportRead();
  return value !== undefined && sameReportRead(value, key) ? value.read : undefined;
}

/** A block retry's state: running, or the bridge code of its refusal. */
export interface ReportBlockRetry {
  readonly running: boolean;
  readonly error: string | null;
}

/** By `<itemKey>:<blockId>`. */
const reportBlockRetriesSignal = signal<ReadonlyMap<string, ReportBlockRetry>>(new Map());

export const reportBlockRetry = (itemKey: string, blockId: string): ReportBlockRetry | undefined =>
  reportBlockRetriesSignal().get(`${itemKey}:${blockId}`);

function setReportBlockRetry(key: string, state: ReportBlockRetry | null): void {
  reportBlockRetriesSignal.update((current) => {
    const next = new Map(current);
    if (state === null) next.delete(key);
    else next.set(key, state);
    return next;
  });
}

/**
 * Runs one failed or unavailable block again (`thread.retryReportBlock`, ADR-056 D4). The answer is the report's rev; the
 * conversation reads `board.view` again, and its new rev reads the payload again.
 */
export async function retryReportBlock(botId: string, itemKey: string, blockId: string): Promise<void> {
  const key = `${itemKey}:${blockId}`;
  if (untracked(() => reportBlockRetriesSignal().get(key))?.running) return;
  setReportBlockRetry(key, { running: true, error: null });
  try {
    await bridge.call("thread.retryReportBlock", { botId, itemKey, blockId });
    setReportBlockRetry(key, null);
    reloadBoardView();
  } catch (cause) {
    setReportBlockRetry(key, { running: false, error: toBridgeCallError(cause).code });
  }
}

/**
 * Whether the keyboard focus is inside the detail panel in the inspector column (the pane's `onFocusIn` / `onFocusOut`,
 * false again once the pane unmounts). Not a signal: nothing draws from it; only the panel's closing reads it.
 */
let widgetDetailFocused = false;

export function noteWidgetDetailFocus(inside: boolean): void {
  widgetDetailFocused = inside;
}

/**
 * What closed the detail panel: its own Close button or the `Sheet`'s dismissal (`"close"`), closing the inspector it
 * showed in (`"hide"`), or another inspector tab that replaced it (`{ tab }`).
 */
type WidgetDetailEnd = "close" | "hide" | { readonly tab: InspectorTab };

/**
 * A request for the keyboard focus on an inspector tab: the tab that replaced the detail panel while the focus was
 * inside it. The tab claims it once it mounts (`claimInspectorTabFocus`); a new request is a new object.
 */
const inspectorTabFocusSignal = signal<{ readonly tab: InspectorTab } | null>(null);
let inspectorTabFocusClaimed: { readonly tab: InspectorTab } | null = null;

/**
 * True once per focus request for `tab`: the inspector tab that sees it (tracked, so a tab mounted after the request
 * sees it too) takes the focus.
 */
export function claimInspectorTabFocus(tab: InspectorTab): boolean {
  const request = inspectorTabFocusSignal();
  if (request === null || request === inspectorTabFocusClaimed || request.tab !== tab) return false;
  inspectorTabFocusClaimed = request;
  return true;
}

/**
 * The one way the detail panel closes (DESIGN.md §12, §22, #2702 D11). Its own Close gives the focus back to its
 * card's opener (Expand, Open report: `RestoreFocus`, if that is still mounted). A close the user started elsewhere
 * moves the focus only when it was inside the panel, whose focused control unmounts with it: closing the inspector
 * gives it back to the opener, and another inspector tab takes it itself, as a tab list does (ARIA tabs pattern).
 * Otherwise the focus stays where it is.
 */
function endWidgetDetail(end: WidgetDetailEnd): void {
  const current = untracked(() => widgetDetailSignal());
  if (current === null || !current.open) return;
  const focused = widgetDetailFocused;
  widgetDetailFocused = false;
  widgetDetailSignal.set({ ...current, open: false });
  if (end === "close" || (focused && end === "hide")) current.restoreFocus();
  else if (focused && typeof end === "object") inspectorTabFocusSignal.set({ tab: end.tab });
}

/** The panel's Close button and the `Sheet`'s dismissal: closes the shown document (`closeDocTab`). */
export function closeWidgetDetail(): void {
  const current = untracked(widgetDetailSignal);
  if (current !== null) closeDocTab(current.botId, current.itemKey);
}

/** Forgets every document (a fixture's fresh start). */
export function dropWidgetDetail(): void {
  batch(() => {
    widgetDetailSignal.set(null);
    docTabsSignal.set([]);
  });
}

/** Where an artifact tile shows (#2733, DESIGN.md §29): the Threads tab's carousel or Profile's Library. */
export type ArtifactPlace = "carousel" | "library";

/** An artifact to open: its Bot, its thread, its transcript key and the detail panel's tab. */
export interface ArtifactTarget {
  readonly botId: string;
  readonly threadId: string;
  readonly key: string;
  readonly tab: PanelTab;
}

/**
 * A request for the keyboard focus on an artifact tile: the panel it opened closed, and the tab that holds the tile
 * mounts it again. The tile claims it once it mounts (`claimArtifactFocus`); a new request is a new object.
 */
const artifactFocusSignal = signal<{ readonly place: ArtifactPlace; readonly key: string } | null>(null);
let artifactFocusClaimed: { readonly place: ArtifactPlace; readonly key: string } | null = null;

/** True once per focus request for the tile `key` at `place`: the tile that sees it (tracked) takes the focus. */
export function claimArtifactFocus(place: ArtifactPlace, key: string): boolean {
  const request = artifactFocusSignal();
  if (request === null || request === artifactFocusClaimed || request.place !== place || request.key !== key) return false;
  artifactFocusClaimed = request;
  return true;
}

/** A Library tile of another thread: it opens once that thread's `board.view` read lands (`settlePendingArtifact`). */
const pendingArtifactSignal = signal<(ArtifactTarget & { readonly place: ArtifactPlace }) | null>(null);

/**
 * Opens an artifact's detail panel (DESIGN.md §12, §22, §29). An artifact of a thread whose view is at hand (the
 * centre's `main`, the right panel's thread) opens at once; one of another thread becomes the panel thread first. A folded
 * artifact unfolds the history, so the transcript keeps it.
 */
export function openArtifact(target: ArtifactTarget, place: ArtifactPlace): void {
  const known = untracked(selectedBotId) === target.botId ? untracked(() => conversationOf(target.threadId)) : undefined;
  if (known !== undefined && holdsArtifact(known, target.key)) {
    showArtifact(known, target, place);
    return;
  }
  // Its thread becomes the panel thread underneath and is read again (a kept view can predate the artifact); the tab
  // the tile is on stays under the document.
  batch(() => {
    pendingArtifactSignal.set({ ...target, place });
    const main = untracked(() => boardView()?.bots.find((bot) => bot.id === target.botId)?.mainThreadId);
    // Over the overview, an artifact of a thread opens with that thread in the right panel; one of `main` opens its Bot.
    if (target.threadId !== main && overviewShown()) setOverviewPanelBot(target.botId);
    else openThread(target.botId, null);
    if (target.threadId !== main) setPanelThread(target.threadId);
    reloadBoardView();
  });
}

/** Whether a thread's view holds the widget or report `key`. */
const holdsArtifact = (view: ThreadView, key: string) =>
  view.items.some((item) => (item.kind === "widget" || item.kind === "report") && item.key === key);

/**
 * Opens the pending artifact once its thread's view lands, and forgets it when another Bot or thread shows instead or
 * the thread is gone. The inspector, which holds the Library, runs it in an effect.
 */
export function settlePendingArtifact(): void {
  const pending = pendingArtifactSignal();
  if (pending === null) return;
  const isMain = pending.threadId === selectedBot()?.mainThreadId;
  if (selectedBotId() !== pending.botId || (!isMain && (panelThreadId() !== pending.threadId || panelThreadView() === null))) {
    pendingArtifactSignal.set(null);
    return;
  }
  // A kept view from before the artifact waits for the read that holds it.
  const shown = conversationOf(pending.threadId);
  if (shown === undefined || !holdsArtifact(shown, pending.key)) return;
  untracked(() => {
    pendingArtifactSignal.set(null);
    showArtifact(shown, pending, pending.place);
  });
}

function showArtifact(view: ThreadView, target: ArtifactTarget, place: ArtifactPlace): void {
  const item = view.items.find((candidate): candidate is DetailItem => (candidate.kind === "widget" || candidate.kind === "report") && candidate.key === target.key);
  if (item === undefined) return;
  batch(() => {
    if (item.folded) setHistoryUnfolded(view.botId, true);
    openWidgetDetail(view.botId, view.threadId, target.key, target.tab, () => artifactFocusSignal.set({ place, key: target.key }));
  });
}

const botLibraryReloadSignal = signal(0);

/**
 * The selected Bot's one `bot.library` read (#2733). It runs only while the right panel shows that Bot's Library tab, and
 * again on each Host state hint and on `reloadBotLibrary`. The value names its Bot: the resource keeps the last value
 * while the next Bot's read runs.
 */
export const botLibrary = resource(
  () => {
    const botId = selectedBotId();
    return hostReady() && routeSignal().mode === "bots" && botId !== null && inspector() === "library"
      ? { botId, tick: stateHintCount() + botLibraryReloadSignal() }
      : false;
  },
  async (source) => ({ botId: source.botId, library: await bridge.call("bot.library", { botId: source.botId }) }),
);

/** Reads `bot.library` again (the Retry of a failed read). */
export function reloadBotLibrary(): void {
  botLibraryReloadSignal.update((n) => n + 1);
}

/**
 * Another inspector tab (`mod+alt+1..3`, the inspector's tabs), or closing the inspector (`mod+alt+i`, Hide
 * Inspector), replaces a detail panel that shows there; with the focus inside it, the focus goes to that tab, or back
 * to Expand as from its Close button when the inspector closes.
 */
function leaveWidgetDetailInInspector(end: Exclude<WidgetDetailEnd, "close">): void {
  if (!untracked(widgetDetailInInspector)) return;
  endWidgetDetail(end);
}

/** Keeps first run mounted across a multi-Bot save batch (and any retry or account step) even after the first Bot saves. */
export function setOnboardingHeld(held: boolean): void {
  onboardingHeldSignal.set(held);
}

/** Dismisses the first-run agent picker for the rest of the current session. */
export function dismissOnboarding(): void {
  batch(() => {
    onboardingHeldSignal.set(false);
    onboardingDismissedSignal.set(true);
  });
}

/** True while the first `board.view` is in flight so first launch does not flash Keys or read `keys.list` prematurely. */
export const onboardingPending = () =>
  hostReady() && !onboardingDismissedSignal() && boardView() === undefined && boardView.error() === undefined;

/** True on a first launch (no Bots ever created and no Pi key profile configured) until dismissed or settled. */
export const showOnboarding = () => {
  if (!hostReady() || onboardingDismissedSignal()) {
    return false;
  }
  if (onboardingHeldSignal()) {
    return true;
  }
  if (boardView.error() !== undefined) {
    return false;
  }
  const view = boardView();
  return view !== undefined && view.bots.length === 0 && !view.models.some((model) => model.keyProfile);
};

/** Allows Gallery / showcase previews to inspect every Host-state badge token without touching live `hostReady()`. */
export function setPreviewHostState(next: SupervisedHostState | null): void {
  previewHostStateSignal.set(next);
}

/**
 * The one route change. Leaving Bots mode closes the Bot sheet, as leaving the conversation always did: a Save that
 * lands later then changes nothing (`closeBotSheet`).
 */
const isAccountsPage = (route: Route) => route.mode === "settings" && route.page === "agents";

function navigate(next: Route): void {
  batch(() => {
    onboardingHeldSignal.set(false);
    onboardingDismissedSignal.set(true);
    if (next.mode !== "bots") {
      botSheetSignal.set(null);
      archiveConfirmSignal.set(null);
    }
    // Entering AI accounts (each AI's quota) reads the quotas again; moving between other pages does not.
    if (isAccountsPage(next) && !isAccountsPage(untracked(routeSignal))) usageReloadSignal.update((n) => n + 1);
    routeSignal.set(next);
  });
  armBusyReread(untracked(() => boardView()?.busy === true));
}

/** Shows Bots mode (Back to Bots). */
export function openBots(): void {
  navigate({ mode: "bots" });
}

/** Shows Settings in the same window, on `page`. */
export function openSettings(page: SettingsPage = "general"): void {
  navigate({ mode: "settings", page });
}

/** The toolset Settings › MCP shows in its detail pane, or null for the first one listed. */
export const settingsToolset = () => settingsToolsetSignal();

/** Shows toolset `id` in Settings › MCP's detail pane. */
export function selectSettingsToolset(id: string | null): void {
  settingsToolsetSignal.set(id);
}

/** Whether the Technical details disclosure `key` of a settings page is open; it stays open across page switches. */
export const settingsDetailsOpen = (key: string) => settingsDetailsSignal().has(key);

/** Opens or closes the Technical details disclosure `key`. */
export function setSettingsDetailsOpen(key: string, open: boolean): void {
  settingsDetailsSignal.update((current) => {
    const next = new Set(current);
    if (open) next.add(key);
    else next.delete(key);
    return next;
  });
}

/** Settings › MCP, as the Bot sheet's Manage MCP link opens it. */
export function openMcpSettings(): void {
  openSettings("mcp");
}

/** The development-only Foundations Gallery (Debug menu). */
export function openGallery(): void {
  if (process.env.NODE_ENV !== "production") navigate({ mode: "gallery" });
}

/** Opens or closes the right panel (Show inspector, `mod+alt+i`); it opens on its Threads tab. */
export function toggleInspector(): void {
  batch(() => {
    if (routeSignal().mode !== "bots") {
      navigate({ mode: "bots" });
      inspectorSignal.set("threads");
      return;
    }
    const open = untracked(inspector) !== null;
    leaveWidgetDetailInInspector("hide");
    inspectorSignal.set(open ? null : "threads");
  });
}

/**
 * A settled card's Show in Preview: the thread's external operations (DESIGN.md §26) in the Preview tab. A shown
 * document steps back to its tab (the focus goes to Preview as from another inspector tab).
 */
export function showEffectsPreview(): void {
  showInspectorTab("preview");
}

/** Opens the right panel on `tab` (`mod+alt+1..3`, and its tabs); Preview joins the strip. A shown document or thread steps back. */
export function showInspectorTab(tab: InspectorTab): void {
  batch(() => {
    if (routeSignal().mode !== "bots") navigate({ mode: "bots" });
    leaveWidgetDetailInInspector({ tab });
    if (tab === "preview") previewTabOpenSignal.set(true);
    if (tab === "settings") botSettingsTabOpenSignal.set(true);
    inspectorSignal.set(tab);
  });
}

/** The settings tab's ✕ (and Archive): takes the tab away; while it showed, Threads shows. */
export function closeBotSettings(): void {
  batch(() => {
    botSettingsTabOpenSignal.set(false);
    if (untracked(inspectorSignal) === "settings") inspectorSignal.set("threads");
  });
}

/** Shows the web page `tabId` in the right panel (ADR-0073 D5): a page tab pressed, opened by `+`, or by a chat link. */
export function showPagePane(tabId: string): void {
  batch(() => {
    if (routeSignal().mode !== "bots") navigate({ mode: "bots" });
    leaveWidgetDetailInInspector("hide");
    pageIdSignal.set(tabId);
    inspectorSignal.set("page");
  });
}

/** The web page the right panel shows, or null while it shows something else. */
export const shownPageId = (): string | null => (inspector() === "page" ? pageIdSignal() : null);

/** A page tab closed or gone: while it showed, Threads shows. */
export function leavePagePane(tabId: string): void {
  batch(() => {
    if (untracked(inspectorSignal) === "page" && untracked(pageIdSignal) === tabId) inspectorSignal.set("threads");
  });
}

/** Preview's ✕: takes the tab away; while it showed, Threads shows. */
export function closePreviewTab(): void {
  batch(() => {
    previewTabOpenSignal.set(false);
    if (untracked(inspectorSignal) === "preview") inspectorSignal.set("threads");
  });
}

/**
 * Follows the window width: the inspector closes once the window becomes narrower than
 * {@link INSPECTOR_MIN_WINDOW_WIDTH}, and a widget's detail panel moves between the inspector and a `Sheet` (#2702 D11).
 */
export function noteWindowWidth(width: number): void {
  batch(() => {
    windowWidthSignal.set(width);
    if (width < INSPECTOR_MIN_WINDOW_WIDTH) inspectorSignal.set(null);
  });
}

/** The window's width in points, as last noted (0 before the first layout). */
export const windowWidth = () => windowWidthSignal();

/** The Bot list's search text. */
export const botQuery = () => botQuerySignal();

export function setBotQuery(query: string): void {
  botQuerySignal.set(query);
}

/**
 * A Bot row's second line (#2698 D1): the latest visible row the Host previews, or the Bot's role while it has none.
 * Which AI runs the Bot is a setting, shown only in its settings (owner 2026-12-11).
 */
export function botPreviewText(bot: BotView): string {
  const last = bot.last;
  if (last === undefined) return bot.role;
  if (last.kind === "clear") return t("shell.preview.clear");
  if (last.kind === "ended") return turnConclusionText(last.conclusion);
  return last.kind === "input" ? t("shell.preview.input", { text: last.text }) : last.text;
}

/** When the Bot's previewed row happened, as the list writes it; `null` while there is none. */
export function botPreviewTime(bot: BotView): string | null {
  return bot.last === undefined ? null : formatListTime(bot.last.at);
}

/**
 * The pending approvals of every listed Bot (#2698 D2): the sum of `BotView.pendingApprovals`, the one number each Bot
 * row's badge shows its share of. The tray reads it.
 */
export function totalPendingApprovals(): number {
  return (boardView()?.bots ?? []).reduce((sum, bot) => sum + bot.pendingApprovals, 0);
}

/** The tray's approvals line: shows the window and selects the first Bot, in `board.view` order, with a pending approval. */
export function showPendingApprovals(): void {
  showMainWindow();
  const bot = untracked(() => boardView()?.bots.find((candidate) => candidate.pendingApprovals > 0));
  if (bot !== undefined) chooseBot(bot.id);
}

/** The selected Bot's `main` (the centre), when `boardView` loaded it for that Bot. */
export function mainThread(): ThreadView | undefined {
  const thread = boardView()?.thread;
  return thread !== undefined && thread.botId === selectedBotId() && thread.thread.origin === "main" ? thread : undefined;
}

/** The conversation of `threadId` that is at hand: the centre's `main`, or the right panel's thread as last read. */
export function conversationOf(threadId: string): ThreadView | undefined {
  const main = mainThread();
  if (main !== undefined && main.threadId === threadId) return main;
  return panelThreadId() === threadId ? panelThreadView() ?? undefined : undefined;
}

/**
 * The thread Preview and the Threads tab's carousel follow: the right panel's thread while one is open, else the
 * centre's `main`.
 */
export function focusThread(): ThreadView | undefined {
  return panelThreadId() === null ? mainThread() : panelThreadView() ?? undefined;
}

/** The selected Bot's thread groups (the Threads tab), when `boardView` loaded them for that Bot. */
export function selectedBotThreads(): BoardThreads | undefined {
  const groups = boardView()?.bot;
  return groups !== undefined && groups.botId === selectedBotId() ? groups : undefined;
}

type BoardThreads = NonNullable<BridgeMethods["board.view"]["result"]["bot"]>;

/** The Bots the sidebar lists, in its order: `board.view`'s, filtered by the search text (name or role). */
export function filteredBots(): readonly BotView[] {
  const bots = boardView()?.bots ?? [];
  const query = botQuerySignal().trim().toLocaleLowerCase();
  if (query === "") return bots;
  return bots.filter((bot) =>
    [bot.name, bot.role].some((text) => text.toLocaleLowerCase().includes(query)),
  );
}

/**
 * Find Bot (`mod+f`): shows Bots mode and asks the sidebar to focus its search field. Like New Bot…, it also leaves
 * first-run onboarding, whose full-window page has no sidebar.
 */
export function requestBotSearch(): void {
  batch(() => {
    if (routeSignal().mode !== "bots" || showOnboarding()) navigate({ mode: "bots" });
    // The search field is the sidebar's: a folded sidebar comes back to take it.
    sidebarFoldedSignal.set(false);
    botSearchRequestsSignal.update((n) => n + 1);
  });
}

let botSearchRequestsHandled = 0;

/** The number of Find Bot requests so far. */
export const botSearchRequests = () => botSearchRequestsSignal();

/** True once per Find Bot request: the sidebar that sees it first focuses its field, also one mounted after it. */
export function consumeBotSearchRequest(request: number): boolean {
  if (request <= botSearchRequestsHandled) return false;
  botSearchRequestsHandled = request;
  return true;
}

/** A Bot's row, from the current snapshot's rail; undefined for a Bot it does not list. */
export function botById(id: string): BotView | undefined {
  return boardView()?.bots.find((bot) => bot.id === id);
}

/** A Bot's name, from the current snapshot's rail; undefined for a Bot it does not list. */
export function botName(id: string): string | undefined {
  return botById(id)?.name;
}

/** The selected Bot's row, when the current snapshot lists it. */
export const selectedBot = (): BotView | undefined => {
  const botId = selectedBotId();
  return botId === null ? undefined : boardView()?.bots.find((bot) => bot.id === botId);
};

/** The open Bot sheet, or null. Bots mode shows it over the conversation. */
export const botSheet = () => botSheetSignal();

/** What a New Bot entry asks the Bot sheet for: an existing Bot's settings are a right-panel tab (`openBotSettings`). */
export type BotSheetRequest = { readonly mode: "new" };

/**
 * The one entry point of New Bot (the sidebar's `+`, the menu bar, `mod+n`). It shows Bots mode, leaving first-run
 * onboarding, whose full-window page has no sidebar. While a sheet is open, another request changes nothing, so its
 * edits are never dropped.
 */
export function openBotSheet(_request: BotSheetRequest): void {
  if (untracked(botSheetSignal) !== null) return;
  const profile: BotProfile = { id: crypto.randomUUID(), name: "", role: "", persona: "", model: "" };
  batch(() => {
    if (routeSignal().mode !== "bots" || showOnboarding()) navigate({ mode: "bots" });
    // The overview's panel thread belongs to no selected Bot, so it leaves with the overview.
    if (untracked(boardShownSignal)) leavePanelThread();
    selectedGroupIdSignal.set(null);
    boardShownSignal.set(false);
    botSheetSignal.set({ profile });
  });
}

/**
 * Edit Bot… (`mod+e`, the More menu, the Library tab): the Bot's settings tab in the right panel (owner 2026-12-07),
 * on `botId` (the selected Bot by default), which it selects. An archived or unlisted Bot opens nothing.
 */
export function openBotSettings(botId: string | null = untracked(selectedBotId), section?: BotSettingsSection): void {
  if (botId === null) return;
  const bot = untracked(() => boardView()?.bots.find((candidate) => candidate.id === botId));
  if (bot === undefined || bot.archived) return;
  batch(() => {
    if (routeSignal().mode !== "bots" || showOnboarding()) navigate({ mode: "bots" });
    setSelectedBot(botId);
    selectedGroupIdSignal.set(null);
    boardShownSignal.set(false);
    if (section !== undefined) botSettingsSectionSignal.set(section);
    showInspectorTab("settings");
  });
}

/** Edit Bot… on the selected Bot. */
export function editSelectedBot(): void {
  openBotSettings();
}

/** Closes the Bot sheet `entry`; a saved or archived Bot becomes the selected one. A replaced entry changes nothing. */
export function closeBotSheet(entry: BotSheet, saved: string | undefined): void {
  if (untracked(botSheetSignal) !== entry) return;
  batch(() => {
    botSheetSignal.set(null);
    if (saved !== undefined && saved !== untracked(selectedBotId)) {
      setSelectedBot(saved);
      selectedGroupIdSignal.set(null);
      boardShownSignal.set(false);
    }
  });
}

/** Selects a Bot from the list or `mod+1..9`, on its `main`: any open Bot sheet closes. */
export function chooseBot(id: string): void {
  openThread(id, null);
}

/** The selected Bot can take commands (Clear context, Archive): listed, not archived, and the Host runs. */
export const selectedBotActionable = () => hostReady() && selectedBotEditable();

/** New Thread… (`mod+t`, the conversation header's New thread, DESIGN.md §25): opens the New thread dialog for the selected Bot. */
export function requestNewThread(): void {
  if (!untracked(selectedBotActionable)) return;
  newThreadOpenSignal.set(true);
}

/** Whether the New thread dialog shows. */
export const newThreadOpen = () => newThreadOpenSignal();

export function closeNewThread(): void {
  newThreadOpenSignal.set(false);
}

/**
 * The thread `step` rows away from the right panel's thread, in the order the right panel's Threads tab lists them
 * (the Host's groups, only those open, without `main`: the centre's), or null at either end (DESIGN.md §25). With no
 * thread open, or one the list does not hold, it steps to the list's first row, or back to its last.
 */
export function threadStep(step: 1 | -1): string | null {
  const groups = selectedBotThreads();
  if (groups === undefined) return null;
  const ids = groups.groups
    .filter((group) => groupOpen(groups.botId, group.status))
    .flatMap((group) => group.threads.filter((thread) => thread.origin !== "main").map((thread) => thread.id));
  const current = panelThreadId();
  const at = current === null ? -1 : ids.indexOf(current);
  const next = at === -1 ? (step === 1 ? 0 : ids.length - 1) : at + step;
  return ids[next] ?? null;
}

/**
 * Previous Thread / Next Thread (`mod+shift+[` / `mod+shift+]`): opens the thread `step` rows away, if any, in the
 * right panel; `main` is the centre's.
 */
export function stepThread(step: 1 | -1): void {
  const botId = untracked(selectedBotId);
  const id = untracked(() => threadStep(step));
  if (botId !== null && id !== null) openThread(botId, id);
}

/** The selected Bot's profile can be edited: listed and not archived. */
export const selectedBotEditable = () => {
  const bot = selectedBot();
  return bot !== undefined && !bot.archived;
};

/** The Bot the Archive confirmation asks about, or null while it is closed. */
export const archiveConfirm = () => archiveConfirmSignal();

/** Archive Bot…: always asks once more (no shortcut, Shortcuts board). */
export function requestArchiveSelectedBot(): void {
  const bot = untracked(selectedBot);
  if (bot === undefined || bot.archived) return;
  batch(() => {
    if (routeSignal().mode !== "bots") navigate({ mode: "bots" });
    archiveConfirmSignal.set(bot.id);
  });
}

export function closeArchiveConfirm(): void {
  archiveConfirmSignal.set(null);
}

/** The header's commands (Clear context and Stop turn, from a button, a menu or a shortcut): running, or the last failure code. */
export const headerCommand = () => headerCommandSignal();

async function runHeaderCommand(kind: "clear" | "stop", command: () => Promise<unknown>): Promise<void> {
  if (untracked(headerCommandSignal).running !== null) return;
  headerCommandSignal.set({ running: kind, error: null });
  try {
    await command();
    headerCommandSignal.set({ running: null, error: null });
  } catch (cause) {
    headerCommandSignal.set({ running: null, error: toBridgeCallError(cause).code });
  }
}

/** Clears the context of the Bot's `main`, the centre's conversation, through the store's one `clearContext`. */
export async function clearSelectedContext(): Promise<void> {
  const bot = untracked(selectedBot);
  if (bot === undefined || bot.archived || !untracked(hostReady)) return;
  await runHeaderCommand("clear", () => clearContext(bot.id, bot.mainThreadId));
}

/**
 * The open Turns, oldest first, of the thread whose message field last had the focus: a right-panel thread's, else the
 * centre's `main`.
 */
export const selectedCancellable = (): readonly string[] => {
  const id = composerThreadSignal();
  return (id === null ? mainThread() : conversationOf(id))?.cancellable ?? [];
};

/**
 * Stop turn: cancels the oldest open Turn of `threadId` (a composer's own Stop button), else of the thread whose message
 * field last had the focus (Escape, the menu).
 */
export async function stopSelectedTurn(threadId?: string): Promise<void> {
  const turnId = untracked(() => (threadId === undefined ? selectedCancellable() : conversationOf(threadId)?.cancellable ?? []))[0];
  if (turnId === undefined || !untracked(hostReady)) return;
  await runHeaderCommand("stop", () => cancelTurn(turnId));
}

// Scheduled routines, autonomy and groups (ADR-0077).

/** The group dialog's draft: `creating` is a new group whose id the renderer made (reused on a retried save). */
export interface GroupSheet {
  readonly creating: boolean;
  readonly group: { readonly id: string; readonly name: string; readonly announcement: string };
}

/**
 * The selected Bot's open routines (the Threads tab's Routines, DESIGN.md §23): read while the Threads tab shows a Bot,
 * and again on each Host state hint and after an owner change. The value names its Bot.
 */
export const botRoutines = resource(
  () => {
    const botId = selectedBotId();
    return hostReady() && routeSignal().mode === "bots" && inspector() === "threads" && botId !== null
      ? { botId, tick: stateHintCount() + routinesReloadSignal() }
      : false;
  },
  async (source) => ({ botId: source.botId, routines: await bridge.call("routine.list", { botId: source.botId }) }),
);

/** The selected Bot's routines when the last read is its own. */
export function selectedBotRoutines(): readonly RoutineView[] | undefined {
  const read = botRoutines();
  return read !== undefined && read.botId === selectedBotId() ? read.routines : undefined;
}

/** The Bots the overview lists, in the rail's order: the listed ones, archived ones left out. */
export const overviewBots = (): readonly BotView[] => (boardView()?.bots ?? []).filter((bot) => !bot.archived);

/**
 * What the overview's reads depend on, as one string: the listed Bots and the reload count. A resource loads again only
 * when its source changes (`Object.is`), so a `board.view` read that lists the same Bots reads nothing again.
 */
function overviewSource(reload: number): string | false {
  if (!hostReady() || routeSignal().mode !== "bots" || !allBotsPanel()) return false;
  return JSON.stringify({ bots: overviewBots().map((bot) => bot.id), tick: stateHintCount() + overviewReloadSignal() + reload });
}

const overviewSourceBots = (source: string): string[] => (JSON.parse(source) as { bots: string[] }).bots;

/**
 * Every listed Bot's open routines, for the overview's "Coming up today" and each Bot's next run (DESIGN.md §23): read
 * while the overview shows, and again on each Host state hint and after an owner change.
 */
export const overviewRoutines = resource(
  () => overviewSource(routinesReloadSignal()),
  async (source): Promise<readonly RoutineView[]> =>
    (await Promise.all(overviewSourceBots(source).map((botId) => bridge.call("routine.list", { botId })))).flat(),
);

/**
 * Every listed Bot's Library, for the overview's recent results and its right panel's Library tab (DESIGN.md §23, §29):
 * read while the overview shows, and again on each Host state hint and on `reloadOverview`.
 */
export const overviewLibraries = resource(
  () => overviewSource(botLibraryReloadSignal()),
  async (source) => Promise.all(overviewSourceBots(source).map((botId) => bridge.call("bot.library", { botId }))),
);

/** Reads the overview's routines and Libraries again (Retry). */
export function reloadOverview(): void {
  overviewReloadSignal.update((n) => n + 1);
}

/** The Bot whose threads and artifacts the overview's right panel shows; null shows every Bot's. */
export const overviewBotFilter = () => overviewBotFilterSignal();

export function setOverviewBotFilter(botId: string | null): void {
  overviewBotFilterSignal.set(botId);
}

/** Reads `routine.list` again (Retry). */
export function reloadBotRoutines(): void {
  routinesReloadSignal.update((n) => n + 1);
}

/** Pauses, resumes or ends one routine of a Bot, then reads the list again. */
export async function setRoutineLifecycle(botId: string, routineId: string, lifecycle: "active" | "paused" | "completed"): Promise<void> {
  try {
    await bridge.call("routine.setLifecycle", { botId, routineId, lifecycle });
  } finally {
    reloadBotRoutines();
  }
}

/**
 * The selected Bot's autonomy and its suggested actions (Threads › Suggested), read while the Threads tab shows a Bot,
 * and again on each Host state hint and after the switch changes. The value names its Bot. The Bot sheet reads the
 * switch itself (`readBotAutonomy`).
 */
export const botAutonomy = resource(
  () => {
    const botId = selectedBotId();
    return hostReady() && routeSignal().mode === "bots" && inspector() === "threads" && botId !== null
      ? { botId, tick: stateHintCount() + autonomyReloadSignal() }
      : false;
  },
  async (source) => ({ botId: source.botId, view: await bridge.call("bot.autonomy", { botId: source.botId }) }),
);

/** The selected Bot's autonomy view when the last read is its own. */
export function selectedBotAutonomy(): BotAutonomyView | undefined {
  const read = botAutonomy();
  return read !== undefined && read.botId === selectedBotId() ? read.view : undefined;
}

/** Reads `bot.autonomy` again (Retry). */
export function reloadBotAutonomy(): void {
  autonomyReloadSignal.update((n) => n + 1);
}

/** One Bot's autonomy and suggestions, read once (the Bot sheet's switch). */
export function readBotAutonomy(botId: string): Promise<BotAutonomyView> {
  return bridge.call("bot.autonomy", { botId });
}

/** The owner's autonomy switch for one Bot (#1229); the view and the routines are read again. */
export async function setBotAutonomy(botId: string, autonomy: "observe" | "auto"): Promise<void> {
  try {
    await bridge.call("bot.setAutonomy", { botId, autonomy });
  } finally {
    batch(() => {
      reloadBotAutonomy();
      reloadBotRoutines();
    });
  }
}

/**
 * #2713: the linked folders and uploaded files of the selected Bot, read while its settings tab is open, and again on each Host state hint and after each change. A new Bot has none until it exists.
 */
export const botResources = resource(
  () => {
    const botId = botSettingsTabOpenSignal() ? selectedBotId() : null;
    return hostReady() && botId !== null ? { botId, tick: stateHintCount() + resourcesReloadSignal() } : false;
  },
  async (source) => ({ botId: source.botId, view: await bridge.call("bot.resources", { botId: source.botId }) }),
);

/** `botId`'s resources when the last read is its own. */
export function botResourcesOf(botId: string): BotResourcesView | undefined {
  const read = botResources();
  return read !== undefined && read.botId === botId ? read.view : undefined;
}

/** Reads `bot.resources` again (Retry, and after each change). */
export function reloadBotResources(): void {
  resourcesReloadSignal.update((n) => n + 1);
}

/** The Bot's switch for each device-wide connector (`bot.connectors`, ADR-059 D14); a Bot not created yet has all off. */
export function readBotConnectors(botId: string): Promise<BotConnectorsView> {
  return bridge.call("bot.connectors", { botId });
}

/** Turns one connector on or off for a saved Bot (`bot.setConnector`). */
export function setBotConnector(botId: string, connector: BotConnectorView["id"], enabled: boolean): Promise<BotConnectorsView> {
  return bridge.call("bot.setConnector", { botId, connector, enabled });
}

/** A refused resource change: its code selects the copy. */
async function resourceChange(change: () => Promise<{ ok: false; code: string; message: string } | null>): Promise<void> {
  try {
    const refusal = await change();
    if (refusal !== null) throw new BridgeCallError(refusal.code, refusal.message);
  } finally {
    reloadBotResources();
  }
}

/** Picks a folder and links it to the Bot read-only; false when the picker was cancelled. */
export async function linkBotFolder(botId: string): Promise<boolean> {
  const picked = await pickFolder();
  if (picked === null) return false;
  const resourceId = crypto.randomUUID();
  await resourceChange(() => bridge.call("bot.linkFolder", { botId, resourceId, path: picked.path, access: "read" }));
  return true;
}

/** Picks a file and adds the Host's copy of it to the Bot; false when the picker was cancelled. */
export async function addBotFile(botId: string): Promise<boolean> {
  const picked = await pickFile();
  if (picked === null) return false;
  const resourceId = crypto.randomUUID();
  await resourceChange(() => bridge.call("bot.addFile", { botId, resourceId, path: picked.path }));
  return true;
}

export async function removeBotResource(botId: string, resourceId: string): Promise<void> {
  await resourceChange(() => bridge.call("bot.removeResource", { botId, resourceId }));
}

export async function setBotFolderAccess(botId: string, resourceId: string, access: "read" | "write"): Promise<void> {
  await resourceChange(() => bridge.call("bot.setFolderAccess", { botId, resourceId, access }));
}

/** The groups of the sidebar, read while Bots mode shows, and again on each Host state hint and after a group change. */
export const groupList = resource(
  () => (hostReady() && routeSignal().mode === "bots" ? { tick: stateHintCount() + groupsReloadSignal() } : false),
  async (): Promise<GroupSummary[]> => await bridge.call("group.list", undefined),
);

/** The group the centre shows, or null. */
export const selectedGroupId = () => selectedGroupIdSignal();

/** The topic the centre shows, or null while the group's topic list shows. */
export const selectedTopicId = () => selectedTopicIdSignal();

/** Reads again after {@link BUSY_REREAD_MS} while a Bot works, so its reply shows without a state hint. */
function rereadWhile(busy: boolean, aborted: boolean): void {
  if (!aborted && busy) groupRereadTimer = setTimeout(() => groupRereadSignal.update((n) => n + 1), BUSY_REREAD_MS);
}

/** The selected group's `group.view` while its topic list shows. The value names its group. */
export const groupRead = resource(
  () => {
    const groupId = selectedGroupIdSignal();
    return hostReady() && routeSignal().mode === "bots" && groupId !== null && selectedTopicIdSignal() === null
      ? { groupId, tick: stateHintCount() + groupsReloadSignal() + groupRereadSignal() }
      : false;
  },
  async (source, info) => {
    clearTimeout(groupRereadTimer);
    const view = await bridge.call("group.view", { groupId: source.groupId });
    rereadWhile(view.topics.some((topic) => topic.status === "working"), info.signal.aborted);
    return { groupId: source.groupId, view };
  },
);

/** The selected group's view when the last read is its own. */
export function selectedGroupView(): GroupView | undefined {
  const read = groupRead();
  return read !== undefined && read.groupId === selectedGroupIdSignal() ? read.view : undefined;
}

/** The selected topic's `group.topic` (reading it marks its replies seen). The value names its topic. */
export const topicRead = resource(
  () => {
    const topicId = selectedTopicIdSignal();
    return hostReady() && routeSignal().mode === "bots" && selectedGroupIdSignal() !== null && topicId !== null
      ? { topicId, tick: stateHintCount() + groupsReloadSignal() + groupRereadSignal() }
      : false;
  },
  async (source, info) => {
    clearTimeout(groupRereadTimer);
    const view = await bridge.call("group.topic", { topicId: source.topicId });
    rereadWhile(view.workers.some((worker) => worker.status === "working"), info.signal.aborted);
    return { topicId: source.topicId, view };
  },
);

/** The selected topic's view when the last read is its own. */
export function selectedTopicView(): TopicView | undefined {
  const read = topicRead();
  return read !== undefined && read.topicId === selectedTopicIdSignal() ? read.view : undefined;
}

/** Reads the groups and the open group or topic again (Retry, and after a change). */
export function reloadGroups(): void {
  groupsReloadSignal.update((n) => n + 1);
}

/** Shows one group's topics in the centre: All or the Bot's page leaves, and any Bot sheet closes. */
export function openGroup(groupId: string): void {
  batch(() => {
    // From a Bot's page the panel's thread was that Bot's, so it leaves; over the overview or a group it stays.
    if (!untracked(allBotsPanel)) {
      leavePanelThread();
      overviewPanelBotSignal.set(null);
    }
    if (routeSignal().mode !== "bots") navigate({ mode: "bots" });
    botSheetSignal.set(null);
    boardShownSignal.set(false);
    selectedGroupIdSignal.set(groupId);
    selectedTopicIdSignal.set(null);
  });
}

/** Shows one topic of the selected group in the centre. */
export function openTopic(topicId: string): void {
  selectedTopicIdSignal.set(topicId);
}

/** Goes back from a topic to its group's topic list. */
export function closeTopic(): void {
  batch(() => {
    selectedTopicIdSignal.set(null);
    reloadGroups();
  });
}

/**
 * Posts the owner's message: a new topic in a group, or a follow-up in a topic. `mentions` are the Bots it calls. Returns
 * the topic; a new topic opens.
 */
export async function postToGroup(target: { readonly groupId: string } | { readonly topicId: string }, text: string, mentions: readonly string[]): Promise<string> {
  const key = "groupId" in target ? `group:${target.groupId}` : `topic:${target.topicId}`;
  const pending = pendingGroupPosts.get(key);
  const post = pending !== undefined && pending.text === text ? pending : { actionId: crypto.randomUUID(), text };
  pendingGroupPosts.set(key, post);
  const { topicId } = await bridge.call("group.post", { actionId: post.actionId, text, mentions: [...mentions], ...target });
  if (pendingGroupPosts.get(key) === post) pendingGroupPosts.delete(key);
  batch(() => {
    if ("groupId" in target && untracked(selectedGroupIdSignal) === target.groupId) selectedTopicIdSignal.set(topicId);
    reloadGroups();
  });
  return topicId;
}

/** Pins or unpins a topic. */
export async function pinTopic(topicId: string, pinned: boolean): Promise<void> {
  await bridge.call("group.pinTopic", { topicId, pinned });
  reloadGroups();
}

/** Archives a topic for good: the threads working it close, and the group's topic list shows. */
export async function archiveTopic(topicId: string): Promise<void> {
  await bridge.call("group.archiveTopic", { topicId });
  batch(() => {
    if (untracked(selectedTopicIdSignal) === topicId) selectedTopicIdSignal.set(null);
    reloadGroups();
  });
}

/** The open group dialog, or null. */
export const groupSheet = () => groupSheetSignal();

/** Opens the group dialog on a new group, or on the edit of a listed one. */
export function openGroupSheet(request: { readonly mode: "new" } | { readonly mode: "edit"; readonly groupId: string }): void {
  if (untracked(groupSheetSignal) !== null) return;
  if (request.mode === "new") {
    groupSheetSignal.set({ creating: true, group: { id: crypto.randomUUID(), name: "", announcement: "" } });
    return;
  }
  const group = untracked(() => groupList()?.find((candidate) => candidate.id === request.groupId));
  if (group === undefined) return;
  groupSheetSignal.set({ creating: false, group: { id: group.id, name: group.name, announcement: group.announcement } });
}

/** Closes the group dialog `entry`; a saved new group shows in the centre. A replaced entry changes nothing. */
export function closeGroupSheet(entry: GroupSheet, saved: boolean): void {
  if (untracked(groupSheetSignal) !== entry) return;
  batch(() => {
    groupSheetSignal.set(null);
    if (saved) {
      reloadGroups();
      if (entry.creating) openGroup(entry.group.id);
    }
  });
}

/** Saves the group dialog's group (`group.save`). */
export async function saveGroup(group: BridgeMethods["group.save"]["params"]): Promise<null> {
  return await bridge.call("group.save", group);
}

/** Archives a group for good with its topics; All shows instead. */
export async function archiveGroup(groupId: string): Promise<void> {
  await bridge.call("group.archive", { id: groupId });
  batch(() => {
    if (untracked(selectedGroupIdSignal) === groupId) {
      selectedGroupIdSignal.set(null);
      selectedTopicIdSignal.set(null);
      boardShownSignal.set(true);
    }
    reloadGroups();
  });
}

/** Registers the active desktop main window ref so Show/Hide commands share one target. */
export function bindMainWindow(win: WindowRef | null): () => void {
  mainWindowRef = win;
  return () => {
    if (mainWindowRef === win) {
      mainWindowRef = null;
    }
  };
}

/** Shows, restores (if minimized), and focuses the desktop main window. */
export function showMainWindow(): void {
  const win = mainWindowRef;
  if (!win) {
    return;
  }
  if (win.state()?.minimized) {
    win.restore();
  }
  win.show();
  win.focus();
}

/** Asks for the owner's attention until they bring the app forward: the Dock icon bounces, the taskbar button flashes. */
export function requestMainWindowAttention(): void {
  mainWindowRef?.requestAttention({ critical: true });
}

/** Hides the desktop main window to keep reactive UI state and active locks alive in tray. */
export function hideMainWindow(): void {
  mainWindowRef?.hide();
}

/** A start refusal has no supervisor state, so the sidebar and tray report its coded error. */
function hostlessStatus(start: ShellStart): string {
  return start.status === "failed"
    ? t("host.stoppedWithError", { product: brand.productName, error: errorText(start.error.code) })
    : t("host.startingDetail", { product: brand.productName });
}

export function describeHostState(host: SupervisedHostState | null, start: ShellStart): string {
  if (host === null) return hostlessStatus(start);
  if (host.state === "restarting") {
    return t("host.restartingDetail", { product: brand.productName, seconds: restartSeconds(host) });
  }
  return t("host." + host.state + "Detail", { product: brand.productName });
}

export function trayStatusLabel(state: SupervisedHostState | null, start: ShellStart): string {
  return state?.state === "running"
    ? t("host.activeTasks", { count: formatNumber(state.activeWork) })
    : describeHostState(state, start);
}

function readPowerMessage(raw: unknown): string | null {
  if (typeof raw === "object" && raw !== null && "message" in raw) {
    const msg = (raw as { readonly message?: unknown }).message;
    return typeof msg === "string" ? msg : null;
  }
  return null;
}

/**
 * Every write of the mirrored Host state and the start's outcome goes through here. Once the app runs again
 * (`hostReady`), an update failure whose recovery left it stopped is over: it clears with its recovery code, so Settings ›
 * Updates and the Host state screen agree (#2704). A start that fails again leaves it; a corrupted install keeps its
 * repair, which a running Host does not undo.
 */
function mirrorHost(write: () => void): void {
  batch(() => {
    write();
    if (!untracked(hostReady)) return;
    const view = untracked(updateViewSignal);
    if (view.failure === null || view.failure.recoveryCode === null || isCorruptedInstall(view.failure)) return;
    updateViewSignal.set({ ...view, failure: null });
  });
}

/**
 * Subscribes the store's mirror signals to the Rust singleton supervisor and registers
 * native desktop quit hooks. Returns one idempotent cleanup callback.
 */
export function connectShell(): () => void {
  const initialState = ByokShell.state() as SupervisedHostState | null;
  if (initialState !== null) {
    mirrorHost(() => liveHostStateSignal.set(initialState));
  }
  powerErrorSignal.set(readPowerMessage(ByokShell.powerError()));

  const stopHooks = ByokShell.installQuitHooks();
  const stopState = ByokShell.onState((next) => {
    mirrorHost(() => liveHostStateSignal.set((next as SupervisedHostState | null) ?? null));
  });
  const stopHint = ByokShell.onStateHint(() => {
    stateHintCountSignal.update((count) => count + 1);
  });
  const stopPower = ByokShell.onPowerError((err) => {
    powerErrorSignal.set(readPowerMessage(err));
  });
  const stopQuit = ByokShell.onQuitting(() => {
    quittingSignal.set(true);
  });
  const stopHostEvent = ByokShell.onHostEvent((event) => {
    const push = event as { readonly event?: unknown; readonly auth?: unknown } | null;
    if (push?.auth === undefined) return;
    if (push.event === "watch.auth") {
      batch(() => {
        watchAuthSignal.set(push.auth as CloudflareLoginEvent);
        watchReloadSignal.update((n) => n + 1);
      });
    } else if (push.event === "google.auth") {
      batch(() => {
        googleAuthSignal.set(push.auth as GoogleLoginEvent);
        googleReloadSignal.update((n) => n + 1);
      });
    }
  });


  return () => {
    stopHostEvent();
    stopQuit();
    stopPower();
    stopHint();
    stopState();
    stopHooks();
  };
}

/**
 * Starts (or confirms) the process-wide Host supervisor and records the outcome in `shellStart`.
 * Runs once from app startup after `connectShell` subscribed to state, and again only on an
 * explicit user retry. The returned state seeds `hostState`; later transitions arrive via `onState`.
 */
export async function startShell(): Promise<void> {
  shellStartSignal.set({ status: "pending" });
  try {
    const result = (await ByokShell.start(appInfo().version)) as { readonly state: SupervisedHostState | null };
    mirrorHost(() => {
      if (result.state !== null) {
        liveHostStateSignal.set(result.state);
      }
      shellStartSignal.set({ status: "started" });
    });
  } catch (error) {
    shellStartSignal.set({ status: "failed", error: toBridgeCallError(error) });
  }
}

/** Single app-wide command for setting color appearance. */
export function setAppearance(mode: AppearanceMode): void {
  appearanceSignal.set(mode);
  setColorScheme(mode);
}

/** Single app-wide command for triggering unified graceful shutdown. */
export function requestQuit(): void {
  ByokShell.requestQuit();
}

/** Single app-wide command for restarting the supervised Host process off the engine thread. */
export async function restartHost(): Promise<void> {
  if (quittingSignal() || recoveryBusySignal()) {
    return;
  }
  await ByokShell.restart();
}

async function withRecoveryLock<T>(operation: () => Promise<T>): Promise<T> {
  if (recoveryBusySignal() || quittingSignal()) {
    throw new BridgeCallError(
      "RECOVERY_IN_PROGRESS",
      "Another recovery or shutdown operation is already in progress.",
    );
  }
  recoveryBusySignal.set(true);
  try {
    return await operation();
  } catch (error) {
    recoveryBusySignal.set(false);
    throw error;
  }
}

/** Reads recovery snapshot state (`shell.state`) from the Rust shell. */
export async function readShellView(): Promise<ShellView> {
  return await bridge.call("shell.state", undefined);
}

/** Triggers S1 store restore and app restart (`shell.restore`). */
export async function runShellRestore(): Promise<{ asidePath: string }> {
  return await withRecoveryLock(() => bridge.call("shell.restore", undefined));
}

/** Triggers S1 start-fresh move-aside and app restart (`shell.startFresh`). */
export async function runShellStartFresh(): Promise<{ moved: readonly unknown[] }> {
  return await withRecoveryLock(() => bridge.call("shell.startFresh", undefined));
}

/** Export problem report (`settings.exportDiagnostics`): to the user's Downloads when it exists, else the Host's folder. */
export async function exportDiagnostics(): Promise<{ path: string; inReports: boolean }> {
  return await bridge.call("settings.exportDiagnostics", undefined);
}

export function readToolsets(): Promise<ToolsetRegistryView> {
  return bridge.call("settings.toolsets", undefined);
}

export function reloadToolsets(): Promise<ToolsetRegistryView> {
  return bridge.call("settings.reloadToolsets", undefined);
}

export function saveToolset(params: SaveToolsetParams): Promise<ToolsetMutationResult> {
  return bridge.call("settings.saveToolset", params);
}

export function removeToolset(params: RemoveToolsetParams): Promise<ToolsetMutationResult> {
  return bridge.call("settings.removeToolset", params);
}

export function pickFile(): Promise<{ path: string } | null> {
  return bridge.call("shell.pickFile", undefined);
}

export function readSkills(): Promise<SkillsLibraryView> {
  return bridge.call("settings.skills", undefined);
}

/** #2896: the skills and tools the person's own Claude and Codex already have. */
export function scanAgentTools(): Promise<ToolsScanView | null> {
  return bridge.call("tools.scan", undefined);
}

export function importAgentTools(keys: readonly string[]): Promise<ToolsImportResult> {
  return bridge.call("tools.import", { keys });
}

/** #2896: the Tools catalog this repository maintains, with what this app already has. Null from an older Host. */
export function readToolsCatalog(): Promise<ToolsCatalogView | null> {
  return bridge.call("tools.catalog", undefined);
}

/** Downloads (checked against the catalog) and adds one catalog entry's skill. */
export function addCatalogTool(id: string): Promise<ToolsAddResult> {
  return bridge.call("tools.add", { id });
}

/** #2903: installs what a catalog entry needs into the app's own folder, then adds it. Returns once queued. */
export function installCatalogTool(id: string): Promise<{ queued: true }> {
  return bridge.call("tools.install", { id });
}

/** Stops a queued or running install for one catalog entry. */
export function cancelCatalogInstall(id: string): Promise<{ cancelled: boolean }> {
  return bridge.call("tools.installCancel", { id });
}

/** What the Tools catalog installed for Bots, with the space each takes on disk. */
export function readCatalogInstalls(): Promise<{ items: readonly CatalogInstallItem[] }> {
  return bridge.call("tools.installed", undefined);
}

/** Removes one thing the Tools catalog installed; refused while an install or any Bot task runs. */
export function removeCatalogInstall(kind: CatalogInstallKind): Promise<{ ok: true } | { ok: false; code: "busy" | "in_use" | "uninstall_failed" }> {
  return bridge.call("tools.uninstall", { kind });
}

/** Reads the saved library from disk and checks every entry again. */
export function reloadSkills(): Promise<SkillsMutationResult> {
  return bridge.call("settings.reloadSkills", undefined);
}

export function addSkillFolder(params: SkillFolderParams): Promise<SkillsMutationResult> {
  return bridge.call("settings.addSkillFolder", params);
}

/** #2704: points a saved skill whose folder moved at the folder the owner picked; the Bots that use it keep it. */
export function locateSkill(params: SkillFolderParams): Promise<SkillsMutationResult> {
  return bridge.call("settings.locateSkill", params);
}

export function removeSkill(params: RemoveSkillParams): Promise<SkillsMutationResult> {
  return bridge.call("settings.removeSkill", params);
}

/** Asks where to save a text file and writes it there (a report's CSV, ADR-056 D17). Null when the reader cancels. */
export function saveFile(name: string, text: string): Promise<{ path: string } | null> {
  return bridge.call("shell.saveFile", { name, text });
}

/**
 * Writes a report's print document in the app's print folder and opens it in the default browser, which shows the
 * print dialog (ADR-056 D18): where it was written.
 */
export function printReport(name: string, html: string): Promise<{ path: string }> {
  return bridge.call("shell.print", { name, html });
}

/**
 * A web page artifact's notice, by its item key (ADR-0070 D5): why the last open or save failed, shown on its card and
 * its Library row until the next try.
 */
const pageNoticeSignal = signal<ReadonlyMap<string, string>>(new Map());
export const pageNotice = (key: string): string | undefined => pageNoticeSignal().get(key);

const setPageNotice = (key: string, message: string | undefined) => {
  const next = new Map(untracked(pageNoticeSignal));
  if (message === undefined) next.delete(key);
  else next.set(key, message);
  pageNoticeSignal.set(next);
};

/** Opens one version of a web page artifact in the default browser (ADR-0070 D5); a failure becomes its notice. */
export function openPage(key: string, ref: PageRef): void {
  setPageNotice(key, undefined);
  bridge.call("shell.openPage", ref).catch((error: unknown) => setPageNotice(key, t("page.openFailed", { reason: bridgeErrorText(error) })));
}

/** Saves one version of a web page artifact as a single `.html` file where the reader picks (ADR-0070 D7). */
export function savePage(key: string, ref: PageRef): void {
  setPageNotice(key, undefined);
  bridge.call("shell.savePage", ref).catch((error: unknown) => setPageNotice(key, t("page.saveFailed", { reason: bridgeErrorText(error) })));
}

export function pickFolder(): Promise<{ path: string } | null> {
  return bridge.call("shell.pickFolder", undefined);
}

/** Reads the OS login-item setting (`settings.loginItem`). */
export async function readLoginItem(): Promise<LoginItemView> {
  return await bridge.call("settings.loginItem", undefined);
}

/** Updates the OS login-item setting and returns the OS-reported state (`settings.setLoginItem`). */
export async function updateLoginItem(enabled: boolean): Promise<LoginItemView> {
  return await bridge.call("settings.setLoginItem", { enabled });
}

/** What `ByokShell.checkUpdate` resolves with. Rust sends no release page: the UI uses `brand.releasePageUrl` only. */
export interface AvailableUpdate {
  readonly canInstall: boolean;
  readonly version: string;
  readonly notes: string | null;
  readonly releasePageUrl: null;
}

/** A refused update step (ADR-052 D5). `recoveryCode` is set when the Host of the current version did not start again. */
export interface UpdateFailure {
  readonly code: string;
  readonly hostRecovered: boolean;
  readonly recoveryCode: string | null;
}

/** A corrupted install can come with recovery fields too. It must never offer a restart. */
export const isCorruptedInstall = (failure: UpdateFailure) => failure.code === "update_install_corrupted";

export type UpdateStep = "check" | "stage" | "discard" | "install" | "restart";

export interface UpdateView {
  readonly running: UpdateStep | null;
  /** `null`: the last check found none. `undefined`: no check result holds. */
  readonly update: AvailableUpdate | null | undefined;
  readonly staged: boolean;
  readonly failure: UpdateFailure | null;
}

const NO_UPDATE: UpdateView = { running: null, update: undefined, staged: false, failure: null };

/** Rust keeps a staged update for the whole process, so its view outlives the Settings section. */
const updateViewSignal = signal<UpdateView>(NO_UPDATE);

export const updateView = () => updateViewSignal();

/** Replaceable, as `bridge` is: a module stand-in of `nsh/test` loses the code and fields of a rejection. */
export const updater = {
  check: async (): Promise<AvailableUpdate | null> => (await ByokShell.checkUpdate()) as AvailableUpdate | null,
  stage: async (): Promise<void> => {
    await ByokShell.stageUpdate();
  },
  discard: async (): Promise<void> => {
    await ByokShell.discardUpdate();
  },
  install: async (): Promise<void> => {
    await ByokShell.installUpdate();
  },
  restart: async (): Promise<void> => {
    await restartHost();
  },
  /** Rust keeps the choice in the app data folder: on unless the user turned it off (#2929). */
  automatic: async (): Promise<boolean> => await ByokShell.autoUpdate(),
  setAutomatic: async (enabled: boolean): Promise<boolean> => await ByokShell.setAutoUpdate(enabled),
};

function toUpdateFailure(error: unknown): UpdateFailure {
  const { hostRecovered, recoveryCode } = error as { readonly hostRecovered?: boolean; readonly recoveryCode?: string };
  return {
    code: toBridgeCallError(error).code,
    hostRecovered: hostRecovered === true,
    recoveryCode: recoveryCode ?? null,
  };
}

/** A failure drops the update: the code does not tell whether Rust still holds it, so the user checks again. */
async function runUpdateStep(
  step: UpdateStep,
  operation: (before: UpdateView) => Promise<Partial<UpdateView>>,
): Promise<void> {
  const before = untracked(() => updateViewSignal());
  if (before.running !== null) {
    return;
  }
  updateViewSignal.set({ ...before, running: step });
  try {
    const next = await operation(before);
    updateViewSignal.set({ ...NO_UPDATE, ...next });
  } catch (error) {
    const failure = toUpdateFailure(error);
    updateViewSignal.set({
      ...NO_UPDATE,
      // A refused restart leaves the Host stopped, so the failed recovery still holds.
      failure: step === "restart" ? { ...failure, recoveryCode: before.failure?.recoveryCode ?? null } : failure,
    });
  }
}

export async function checkForUpdate(): Promise<void> {
  await runUpdateStep("check", async () => {
    // A refused install can leave the update staged, and Rust refuses a check while one is staged.
    await updater.discard();
    return { update: await updater.check() };
  });
}

export async function stageUpdate(): Promise<void> {
  await runUpdateStep("stage", async (before) => {
    await updater.stage();
    return { update: before.update, staged: true };
  });
}

export async function discardUpdate(): Promise<void> {
  await runUpdateStep("discard", async () => {
    await updater.discard();
    return {};
  });
}

/**
 * Installs the staged update: on the user's press, or from {@link idleInstall} while nobody is using the app and no task
 * runs (ADR-0072, revising ADR-052 D5). Never on quit.
 */
export async function installUpdate(): Promise<void> {
  await runUpdateStep("install", async (before) => {
    await updater.install();
    // The process now restarts or quits, so no further step may start.
    return { update: before.update, staged: true, running: "install" };
  });
}

/** Automatic updates (#2929): the first round this long after start (at once when the switch turns on), then one every 4 hours. */
export const AUTO_UPDATE_FIRST_MS = 30_000;
export const AUTO_UPDATE_EVERY_MS = 4 * 60 * 60 * 1000;
/** How long the app stays idle (in the background, no task running) before a staged update installs by itself (ADR-0072). */
export const IDLE_INSTALL_MS = 10 * 60 * 1000;

const autoUpdateSignal = signal<{ readonly on: boolean; readonly saveFailed: boolean }>({ on: false, saveFailed: false });

/** Whether the app checks for and downloads updates by itself, and whether the last change of the switch failed to save. */
export const autoUpdate = () => autoUpdateSignal();

let autoUpdateTimer: ReturnType<typeof setTimeout> | undefined;

function scheduleAutoUpdate(inMs: number): void {
  if (autoUpdateTimer !== undefined) clearTimeout(autoUpdateTimer);
  autoUpdateTimer = undefined;
  if (!untracked(autoUpdateSignal).on) return;
  autoUpdateTimer = setTimeout(() => {
    autoUpdateTimer = undefined;
    void runAutoUpdate().finally(() => scheduleAutoUpdate(AUTO_UPDATE_EVERY_MS));
  }, inMs);
}

/**
 * One automatic round: check the feed, then download and stage an update this app can install, while the Host keeps
 * running. It never installs: a press in the sidebar's ready notice or Settings › Updates does, or the idle install
 * (ADR-0072). A round skips while a step runs, an update is staged, the app quits or recovers, or an update failure
 * stopped the app, so it never clears what the Host state screen explains.
 */
export async function runAutoUpdate(): Promise<void> {
  const ready = () => {
    const view = untracked(updateViewSignal);
    const failure = view.failure;
    return (
      untracked(autoUpdateSignal).on &&
      view.running === null &&
      !view.staged &&
      !quittingSignal() &&
      !recoveryBusySignal() &&
      (failure === null || (failure.recoveryCode === null && !isCorruptedInstall(failure)))
    );
  };
  if (!ready()) return;
  await checkForUpdate();
  if (untracked(updateViewSignal).update?.canInstall === true && ready()) await stageUpdate();
}

/**
 * Whether a staged update may install by itself now (ADR-0072): the switch is on, nobody is using the app (it is not the
 * front app) and the Host runs with no task, so the restart interrupts nothing. Resumable state (threads waiting on the
 * user, routines) lives through the restart.
 */
export function idleForInstall(): boolean {
  const view = updateViewSignal();
  const host = liveHostStateSignal();
  return (
    autoUpdateSignal().on &&
    view.staged &&
    view.running === null &&
    view.update?.canInstall === true &&
    lifecycle() !== "active" &&
    host?.state === "running" &&
    host.activeWork === 0 &&
    !quittingSignal() &&
    !recoveryBusySignal()
  );
}

/** Reads the stored choice and starts the rounds when it is on. Returns the cleanup that stops them. */
export function startAutoUpdates(): () => void {
  let stopped = false;
  void updater.automatic().then((on) => {
    if (stopped) return;
    autoUpdateSignal.set({ on, saveFailed: false });
    scheduleAutoUpdate(AUTO_UPDATE_FIRST_MS);
  });
  // Install once the app stayed idle for IDLE_INSTALL_MS without a break: any use or task restarts the wait.
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const idle = computed(idleForInstall);
  effect(() => {
    if (!idle()) return;
    idleTimer = setTimeout(() => {
      idleTimer = undefined;
      if (!stopped && untracked(idleForInstall)) void installUpdate();
    }, IDLE_INSTALL_MS);
    return () => {
      if (idleTimer !== undefined) clearTimeout(idleTimer);
      idleTimer = undefined;
    };
  });
  return () => {
    stopped = true;
    if (autoUpdateTimer !== undefined) clearTimeout(autoUpdateTimer);
    autoUpdateTimer = undefined;
    if (idleTimer !== undefined) clearTimeout(idleTimer);
    idleTimer = undefined;
  };
}

/** The Settings switch: stores the choice, then runs a round at once and keeps the rounds going, or stops them. A staged update stays. */
export async function setAutoUpdate(enabled: boolean): Promise<void> {
  try {
    const on = await updater.setAutomatic(enabled);
    autoUpdateSignal.set({ on, saveFailed: false });
  } catch {
    autoUpdateSignal.set({ ...untracked(autoUpdateSignal), saveFailed: true });
    return;
  }
  scheduleAutoUpdate(0);
}

/** Starts the Host again after its recovery failed. */
export async function restartHostAfterUpdate(): Promise<void> {
  await runUpdateStep("restart", async () => {
    await updater.restart();
    return {};
  });
}
