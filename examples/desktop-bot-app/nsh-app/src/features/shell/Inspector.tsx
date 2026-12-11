import { formatNumber, t, tCount } from "../../i18n.ts";
import { QuietEmpty } from "./EmptyStates.tsx";
import { cleanup, effect, Scroll, signal, Text, untracked, View, type ViewRef } from "nsh";
import { shortcutLabel } from "../../desktop.ts";
import {
  allBotsPanel,
  boardView,
  botModelLabel,
  botSettingsTabOpen,
  claimInspectorTabFocus,
  closeBotSettings,
  closeDocTab,
  closeMemoryTab,
  closePreviewTab,
  docItem,
  docTabs,
  editSelectedBot,
  focusThread,
  inspector,
  memoryTab,
  overviewBotFilter,
  overviewBots,
  panelThreadId,
  previewTabOpen,
  reloadBotLibrary,
  reloadOverview,
  setOverviewBotFilter,
  selectedBot,
  selectedBotThreads,
  settlePendingArtifact,
  showDocTab,
  type DocTab,
  type InspectorTab,
  showInspectorTab,
  widgetDetail,
  widgetDetailItem,
} from "../../store.ts";
import type { BotView } from "../../../../src/host/conversation/view.ts";
import type { ThreadGroup } from "../../../../src/host/threads/project.ts";
import { BotMemoryTab, memoryTabTitle, MemoryOverLimitAlert } from "../conversation/BotMemoryPanel.tsx";
import { BotSettingsPane } from "../conversation/BotSettingsPane.tsx";
import { ThreadPane } from "../conversation/ThreadChat.tsx";
import { WidgetDetailPane } from "../conversation/widgets/WidgetCard.tsx";
import { EffectPreview } from "../effects/EffectPreview.tsx";
import { ArtifactCarousel, artifactTitle, botLibraryRead, LibrarySection, overviewLibraryRead } from "../threads/Artifacts.tsx";
import { RoutinesGroup } from "../threads/Routines.tsx";
import { SuggestedGroup } from "../threads/Suggested.tsx";
import { ThreadList } from "../threads/ThreadList.tsx";
import { ColumnHeader } from "./ColumnHeader.tsx";
import { InspectorHideButton } from "./InspectorToggle.tsx";
import { inspectorWide, toggleInspectorWide } from "./paneWidths.ts";
import { fitClosables } from "./stripFit.ts";
import { WorkspaceContract } from "./WorkspaceContract.tsx";
import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  Icon,
  type IconName,
  Tabs,
  TabsList,
  TabsTrigger,
  Tooltip,
  cn,
} from "../../ui/index.ts";
import { BotAvatar } from "../../components/index.ts";

/**
 * The right panel (DESIGN.md §16, §23), a browser-like tab strip (owner 2026-12-05): Threads and Library of the selected
 * Bot always, then closable tabs: each document opened (a widget's or a report's detail panel, DESIGN.md §12, §22,
 * #2702 D11) and Preview (external operations, §26) once opened. Closed by default; the store closes it below 1100 pt
 * of window width. Threads holds what the Bot does: its routines, suggestions and thread groups; Library (owner
 * 2026-12-06, as the Grok app's Bot page) what it made, under its name. Edit Bot… opens the Bot's settings as a closable
 * tab of their own (owner 2026-12-07), and each thread opened (a Threads row, a thread card, the activity pill) its own
 * conversation in a closable tab, where the owner talks to that thread directly (owner 2026-12-08).
 */
export function Inspector() {
  // A Library artifact of another thread opens once that thread shows (DESIGN.md §29).
  effect(settlePendingArtifact);
  return (
    <View
      testID="inspector"
      role="region"
      accessibilityLabel={t("shell.inspector")}
      class="flex-1 border-l border-border"
    >
      {/* A browser-like strip in the window's title bar row: the tabs, then Widen and Hide (DESIGN.md §23). */}
      <ColumnHeader testID="inspector-header" column="inspector" class="h-13 flex-row items-center gap-1 pl-2 pr-2" frameClass="border-b border-border">
        <View class="min-w-0 flex-1" onLayout={(event) => stripWidth.set(event.bounds.size.width)}>
          <Tabs value={stripValue()} onValueChange={chooseStripTab} class="flex-1">
            <TabsList variant="chips" testID="inspector-tabs" accessibilityLabel={t("shell.inspectorTabs")} class="flex-1 overflow-hidden">
              <InspectorTabButton tab="threads" index={0} />
              <InspectorTabButton tab="library" index={1} />
              <Each of={shownClosables()} key={(tab) => tab.value}>
                {(tab) => <ClosableStripTab tab={tab()} compact={stripFit().compact} />}
              </Each>
            </TabsList>
          </Tabs>
        </View>
        <If when={hiddenClosables().length > 0}>
          <DropdownMenu
            testID="inspector-tabs-more-menu"
            align="end"
            trigger={
              <Button
                variant="ghost"
                size="sm"
                testID="inspector-tabs-more"
                accessibilityLabel={tCount("shell.moreTabs", hiddenClosables().length)}
                class="shrink-0 gap-0.5 px-1.5"
              >
                <Icon name="chevron-down" class="size-3.5" />
                {formatNumber(hiddenClosables().length)}
              </Button>
            }
          >
            <Each of={closables()} key={(tab) => tab.value}>
              {(tab) => (
                <DropdownMenuCheckboxItem
                  testID={`${tab().testID}-menu`}
                  checked={stripValue() === tab().value}
                  onSelect={() => chooseStripTab(tab().value)}
                >
                  {closableTitle(tab())}
                </DropdownMenuCheckboxItem>
              )}
            </Each>
          </DropdownMenu>
        </If>
        <Button
          variant="ghost"
          testID="inspector-widen"
          size="icon-sm"
          accessibilityLabel={t(inspectorWide() ? "shell.narrowInspector" : "shell.widenInspector")}
          onPress={toggleInspectorWide}
        >
          <Icon name={inspectorWide() ? "minimize-2" : "maximize-2"} />
        </Button>
        <InspectorHideButton />
      </ColumnHeader>
      <If when={inspector() === "document"}>
        <If when={widgetDetailItem()}>{(item) => <WidgetDetailPane item={item()} />}</If>
      </If>
      <If when={inspector() === "threads" ? panelThreadId() : null}>
        {(id) => (
          // One pane per thread: each gets its own transcript and a fresh composer, so a draft never carries over.
          <Each of={[id()]} key={(each) => each}>
            {() => <ThreadPane />}
          </Each>
        )}
      </If>
      <If when={inspector() === "preview"}>
        <EffectPreview emptyText={t("preview.empty")} />
      </If>
      <If when={inspector() === "settings"}>
        <If when={settingsBot()} else={<QuietEmpty icon="panel-right" title={t("shell.noBot")} />}>
          {(bot) => (
            // One pane per Bot: switching Bots saves the last one's typing and reads the next one's settings.
            <Each of={[bot().id]} key={(id) => id}>
              {() => <BotSettingsPane bot={bot()} models={boardView()?.models ?? []} />}
            </Each>
          )}
        </If>
      </If>
      <If when={inspector() === "memory"}>
        <If when={settingsBot()} else={<QuietEmpty icon="panel-right" title={t("shell.noBot")} />}>
          {(bot) => (
            <If when={memoryTab()}>{(view) => <BotMemoryTab bot={bot()} view={view()} />}</If>
          )}
        </If>
      </If>
      <If when={(inspector() === "threads" && panelThreadId() === null) || inspector() === "library"}>
        <Scroll testID="inspector-scroll" class="flex-1" contentClass="p-4 gap-4">
          <If when={!allBotsPanel()} else={<OverviewPanel />}>
            <If when={selectedBot()} else={<QuietEmpty icon="panel-right" title={t("shell.noBot")} />}>
              {(bot) => (
                <View class="gap-4">
                  <If when={inspector() === "threads"}>
                    <ThreadsTab botId={bot().id} />
                  </If>
                  <If when={inspector() === "library"}>
                    <LibraryTab bot={bot()} />
                  </If>
                </View>
              )}
            </If>
          </If>
        </Scroll>
      </If>
    </View>
  );
}

/** The strip's width, as laid out: how many closable tabs fit beside the pinned ones, and how. */
const stripWidth = signal(0);
/** A closable tab of the strip: the Bot's settings or memory, an opened document, or Preview. */
interface ClosableTabEntry {
  readonly value: string;
  readonly testID: string;
  readonly doc: DocTab | null;
}

/** The Bot whose settings the settings tab shows: the selected one, unless it is archived or the overview shows. */
const settingsBot = (): BotView | undefined => {
  if (allBotsPanel()) return undefined;
  const bot = selectedBot();
  return bot === undefined || bot.archived ? undefined : bot;
};

/**
 * Every closable tab in the strip's order: the Bot's settings and memory once opened, the documents as opened, then
 * Preview.
 */
function closables(): ClosableTabEntry[] {
  const docs = docTabs().map((doc) => ({ value: docValue(doc), testID: `inspector-doc-${doc.itemKey}`, doc }));
  const settings = botSettingsTabOpen() && settingsBot() !== undefined
    ? [{ value: "settings", testID: "inspector-tab-settings", doc: null }] : [];
  const memory = memoryTab() !== null && settingsBot() !== undefined
    ? [{ value: "memory", testID: "inspector-tab-memory", doc: null }] : [];
  const preview = previewTabOpen() ? [{ value: "preview", testID: "inspector-tab-preview", doc: null }] : [];
  return [...settings, ...memory, ...docs, ...preview];
}

/** The closable tabs as the strip's width lets them show (DESIGN.md §23). */
function stripFit(): { shown: ClosableTabEntry[]; compact: boolean } {
  const all = closables();
  const fit = fitClosables({
    width: stripWidth(),
    count: all.length,
    selected: all.findIndex((tab) => tab.value === stripValue()),
    pinnedCount: threadsWaiting() > 0,
  });
  return { shown: all.slice(fit.from, fit.to), compact: fit.compact };
}

const shownClosables = () => stripFit().shown;

function hiddenClosables(): ClosableTabEntry[] {
  const shown = new Set(shownClosables().map((tab) => tab.value));
  return closables().filter((tab) => !shown.has(tab.value));
}

/** A closable tab's name: the Bot's settings, the document's title (as its tile says it), or Preview. */
function closableTitle(tab: ClosableTabEntry): string {
  if (tab.value === "settings") return t("botSettings.tab", { name: settingsBot()?.name ?? "" });
  if (tab.value === "memory") return memoryTabTitle(memoryTab());
  if (tab.doc === null) return t("shell.tab.preview");
  const item = docItem(tab.doc);
  return item === null ? "" : artifactTitle(item);
}

function ClosableStripTab(props: { tab: ClosableTabEntry; compact: boolean }) {
  const doc = () => props.tab.doc;
  const icon = (): IconName => {
    if (props.tab.value === "settings" || props.tab.value === "memory") return PINNED_ICONS[props.tab.value];
    if (doc() === null) return PINNED_ICONS.preview;
    return docItem(doc()!)?.kind === "report" ? "file-text" : "layout-dashboard";
  };
  return (
    <ClosableTab
      value={props.tab.value}
      testID={props.tab.testID}
      icon={icon()}
      title={closableTitle(props.tab)}
      compact={props.compact}
      accessibilityLabel={props.tab.value === "preview" ? `${t("shell.tab.preview")} (${shortcutLabel("mod+alt+3")})` : closableTitle(props.tab)}
      onClose={() => {
        const current = doc();
        if (props.tab.value === "settings") closeBotSettings();
        else if (props.tab.value === "memory") closeMemoryTab();
        else if (current === null) closePreviewTab();
        else closeDocTab(current.botId, current.itemKey);
      }}
    />
  );
}

/** A document tab's value in the strip. */
const docValue = (doc: Pick<DocTab, "itemKey">) => `doc:${doc.itemKey}`;

/** The strip's selected tab: the shown document's, else the tab under it. */
function stripValue(): string | undefined {
  const pane = inspector();
  if (pane !== "document") return pane ?? undefined;
  const detail = widgetDetail();
  return detail === null ? undefined : docValue(detail);
}

function chooseStripTab(value: string): void {
  const doc = docTabs().find((each) => docValue(each) === value);
  if (doc !== undefined) showDocTab(doc.botId, doc.itemKey);
  else showInspectorTab(value as InspectorTab);
}

/**
 * A closable tab, as a browser's: the tab, then its ✕ over its trailing end (a button of its own, so a press on it never
 * selects the tab). Screen readers hear the tab and "Close …" as two elements.
 */
function ClosableTab(props: {
  value: string;
  testID: string;
  icon: IconName;
  title: string;
  /** Only the icon (a crowded strip), and ✕ while selected; the title stays in the tooltip and the label. */
  compact: boolean;
  accessibilityLabel: string;
  onClose: () => void;
}) {
  const closable = () => !props.compact || stripValue() === props.value;
  const size = () => (!props.compact ? "relative min-w-16 max-w-44 flex-1" : closable() ? "relative w-14 shrink-0" : "relative w-9 shrink-0");
  return (
    <View class={size()}>
      <Tooltip content={props.title} placement="bottom">
        <TabsTrigger
          testID={props.testID}
          value={props.value}
          accessibilityLabel={props.accessibilityLabel}
          class={closable() ? "justify-start pr-7" : "justify-center px-0"}
        >
          <Icon name={props.icon} class="size-3.5 shrink-0" />
          {props.compact ? null : props.title}
        </TabsTrigger>
      </Tooltip>
      <If when={closable()}>
        <View class="absolute right-1 top-1">
          <Button
            variant="ghost"
            size="icon-xs"
            testID={`${props.testID}-close`}
            accessibilityLabel={t("shell.closeTab", { title: props.title })}
            onPress={props.onClose}
          >
            <Icon name="x" class="size-3.5" />
          </Button>
        </View>
      </If>
    </View>
  );
}

/**
 * Threads: task status only (DESIGN.md §23). A memory alert while MEMORY.md is over its limit, the Bot's routines (as
 * the Grok app lists them) and its suggestions while it observes, the artifacts of the centre's `main` (§29), then the
 * Bot's groups as on All, without the Bot's name, `main`'s row selected. A row opens its thread here in the list's place,
 * under ‹ Back (owner 2026-12-08). New thread lives in the conversation header.
 */
function ThreadsTab(props: { botId: string }) {
  const groups = () => selectedBotThreads()?.groups ?? [];
  const current = () => selectedBot()?.mainThreadId ?? null;
  return (
    <View class="gap-4">
      <MemoryOverLimitAlert botId={props.botId} />
      <RoutinesGroup />
      <SuggestedGroup />
      <If when={focusThread()}>{(thread) => <ArtifactCarousel thread={thread()} />}</If>
      <ThreadList
        testID="inspector-threads"
        groups={groups()}
        listKey={props.botId}
        withBot={false}
        selectedThreadId={current()}
      />
    </View>
  );
}


/**
 * The right panel over the overview (DESIGN.md §23, owner 2026-12-10): the Threads and Library tabs for every Bot, with
 * one chip per Bot to show only its threads and artifacts. A thread row opens that thread here under ‹ Back, and the
 * centre stays on the overview.
 */
function OverviewPanel() {
  const filter = () => {
    const chosen = overviewBotFilter();
    return chosen !== null && overviewBots().some((bot) => bot.id === chosen) ? chosen : null;
  };
  return (
    <View testID="inspector-overview" class="gap-4">
      <If when={overviewBots().length > 1}>
        <View testID="inspector-bot-filter" role="group" accessibilityLabel={t("overview.botFilter")} class="flex-row flex-wrap items-center gap-1.5">
          <BotChip value={null} label={t("overview.allBots")} selected={filter() === null} />
          <Each of={overviewBots()} key={(bot) => bot.id}>
            {(bot) => <BotChip value={bot().id} label={bot().name} selected={filter() === bot().id} />}
          </Each>
        </View>
      </If>
      <If when={inspector() === "threads"}>
        <If
          when={filteredGroups(filter()).length > 0}
          else={<QuietEmpty testID="inspector-overview-empty" icon="circle-check" title={t("overview.noThreads")} class="py-10" />}
        >
          <ThreadList testID="inspector-threads" groups={filteredGroups(filter())} listKey="board" withBot />
        </If>
      </If>
      <If when={inspector() === "library"}>
        <LibrarySection read={() => overviewLibraryRead(filter())} withBot onRetry={reloadOverview} />
      </If>
    </View>
  );
}

/** One Bot chip of the overview's right panel; null is every Bot. */
function BotChip(props: { value: string | null; label: string; selected: boolean }) {
  return (
    <Button
      testID={`inspector-bot-filter-${props.value ?? "all"}`}
      size="xs"
      variant={props.selected ? "default" : "secondary"}
      selected={props.selected}
      onPress={() => setOverviewBotFilter(props.value)}
      class={cn("rounded-full px-3", props.selected && "selected:bg-primary")}
    >
      {props.label}
    </Button>
  );
}

/** The overview's groups, only `botId`'s threads while a chip picks one Bot (a filtered group counts what it lists). */
function filteredGroups(botId: string | null): readonly ThreadGroup[] {
  const groups = boardView()?.groups ?? [];
  if (botId === null) return groups;
  return groups.flatMap((group) => {
    const threads = group.threads.filter((thread) => thread.botId === botId);
    return threads.length === 0 ? [] : [{ ...group, threads, total: threads.length }];
  });
}

/** The threads that wait on the owner (the selected Bot's, or every Bot's over the overview): they need you, or are ready for review. */
function threadsWaiting(): number {
  return ((allBotsPanel() ? boardView()?.groups : selectedBotThreads()?.groups) ?? [])
    .filter((group) => group.status === "needs_you" || group.status === "ready_for_review")
    .reduce((sum, group) => sum + group.total, 0);
}

/** The pinned tabs' icons: they show no words, as a browser's pinned tabs, so the documents get the strip's width. */
const PINNED_ICONS = { threads: "list-checks", library: "library-big", preview: "eye", settings: "settings", memory: "file-text" } as const satisfies Record<InspectorTab, IconName>;

/**
 * One pinned tab of the right panel (Threads, Library): its icon, its name in a tooltip and its label. When it replaced a detail panel that had the focus (`mod+alt+1..2`, a press on it), it
 * takes the focus once it mounts, as the newly selected tab of a tab list does (DESIGN.md §12, §22).
 */
function InspectorTabButton(props: { tab: InspectorTab; index: number }) {
  let node: ViewRef | undefined;
  const tabLabel = () => {
    const name = `${t(`shell.tab.${props.tab}`)} (${shortcutLabel(`mod+alt+${props.index + 1}`)})`;
    const waiting = props.tab === "threads" ? threadsWaiting() : 0;
    return waiting > 0 ? `${name}, ${tCount("shell.threadsWaiting", waiting)}` : name;
  };
  cleanup(() => {
    node = undefined;
  });
  const view = (
    <Tooltip content={t(`shell.tab.${props.tab}`)} placement="bottom">
      <TabsTrigger
        testID={`inspector-tab-${props.tab}`}
        value={props.tab}
        accessibilityLabel={tabLabel()}
        class="shrink-0"
        ref={(next) => {
          node = next;
        }}
      >
        <Icon name={PINNED_ICONS[props.tab]} />
        <If when={props.tab === "threads" && threadsWaiting() > 0}>
          <Badge variant="secondary" class="self-center">{String(threadsWaiting())}</Badge>
        </If>
      </TabsTrigger>
    </Tooltip>
  );
  effect(() => {
    if (claimInspectorTabFocus(props.tab)) untracked(() => node?.focus());
  });
  return view;
}

/**
 * Library (owner 2026-12-06, the Grok app's Bot page): the Bot's avatar, name and agent with Edit Bot… (the Bot's one
 * settings place), then its artifacts (§29). What the Bot does is the Threads tab's.
 */
function LibraryTab(props: { bot: BotView }) {
  return (
    <View testID="inspector-library-tab" class="gap-4">
      <View class="relative items-center gap-1 pt-1">
        <BotAvatar bot={props.bot} testID="inspector-library-avatar" class="size-12" />
        <Text role="header" accessibilityLevel={2} class="text-base font-semibold text-foreground text-center line-clamp-1">
          {props.bot.name}
        </Text>
        <Text testID="inspector-library-agent" class="text-xs text-muted-foreground text-center line-clamp-1">{botModelLabel(props.bot)}</Text>
        <If when={!props.bot.archived}>
          <View class="absolute right-0 top-0">
            <Tooltip content={t("menu.editBot")} placement="bottom">
              <Button
                testID="inspector-edit-bot"
                variant="ghost"
                size="icon-sm"
                accessibilityLabel={t("menu.editBot")}
                accessibilityHint={shortcutLabel("mod+e")}
                onPress={editSelectedBot}
              >
                <Icon name="settings" />
              </Button>
            </Tooltip>
          </View>
        </If>
      </View>
      <WorkspaceContract bot={props.bot}>
        <Each of={[props.bot.id]} key={(id) => id}>
          {(id) => <LibrarySection read={() => botLibraryRead(id())} withBot={false} onRetry={reloadBotLibrary} />}
        </Each>
      </WorkspaceContract>
    </View>
  );
}
