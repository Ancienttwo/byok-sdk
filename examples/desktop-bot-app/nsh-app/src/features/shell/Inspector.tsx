import { formatNumber, t, tCount } from "../../i18n.ts";
import { cleanup, effect, Scroll, signal, Text, untracked, View, type ViewRef } from "nsh";
import { shortcutLabel } from "../../desktop.ts";
import {
  botModelLabel,
  claimInspectorTabFocus,
  closeDocTab,
  closePreviewTab,
  docItem,
  docTabs,
  editSelectedBot,
  inspector,
  previewTabOpen,
  selectedBot,
  selectedBotThreads,
  selectedThread,
  settlePendingArtifact,
  showDocTab,
  type DocTab,
  type InspectorTab,
  showInspectorTab,
  widgetDetail,
  widgetDetailItem,
} from "../../store.ts";
import type { BotView } from "../../../../src/host/conversation/view.ts";
import { ActivityScreen } from "../activity/ActivityScreen.tsx";
import { AutonomySwitch } from "../activity/AutonomySection.tsx";
import { BotMemorySummary } from "../conversation/BotMemoryPanel.tsx";
import { BotResourcesSection } from "./BotResources.tsx";
import { WidgetDetailPane } from "../conversation/widgets/WidgetCard.tsx";
import { EffectPreview } from "../effects/EffectPreview.tsx";
import { ArtifactCarousel, artifactTitle, LibrarySection } from "../threads/Artifacts.tsx";
import { ThreadList } from "../threads/ThreadList.tsx";
import { ColumnHeader } from "./ColumnHeader.tsx";
import { InspectorHideButton } from "./InspectorToggle.tsx";
import { inspectorWide, toggleInspectorWide } from "./paneWidths.ts";
import { fitClosables } from "./stripFit.ts";
import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  Icon,
  type IconName,
  Separator,
  Tabs,
  TabsList,
  TabsTrigger,
  Tooltip,
} from "../../ui/index.ts";

/**
 * The right panel (DESIGN.md §16, §23), a browser-like tab strip (owner 2026-12-05): Threads and Profile of the selected
 * Bot always, then closable tabs: each document opened (a widget's or a report's detail panel, DESIGN.md §12, §22,
 * #2702 D11) and Preview (external operations, §26) once opened. Closed by default; the store closes it below 1100 pt
 * of window width. Threads lists the Bot's thread groups; Profile holds its profile, its Activity (DESIGN.md §17), its
 * Library (§29) and its Workspace.
 */
export function Inspector() {
  // A Library artifact of another thread opens once that thread shows (DESIGN.md §29).
  effect(settlePendingArtifact);
  return (
    <View
      testID="inspector"
      role="region"
      accessibilityLabel={t("shell.inspector")}
      class="flex-1 border-l border-border bg-background"
    >
      {/* A browser-like strip in the window's title bar row: the tabs, then Widen and Hide (DESIGN.md §23). */}
      <ColumnHeader testID="inspector-header" class="h-13 flex-row items-center gap-1 pl-2 pr-2" frameClass="border-b border-border">
        <View class="min-w-0 flex-1" onLayout={(event) => stripWidth.set(event.bounds.size.width)}>
          <Tabs value={stripValue()} onValueChange={chooseStripTab} class="flex-1">
            <TabsList variant="chips" testID="inspector-tabs" accessibilityLabel={t("shell.inspectorTabs")} class="flex-1 overflow-hidden">
              <InspectorTabButton tab="threads" index={0} />
              <InspectorTabButton tab="profile" index={1} />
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
      <If when={inspector() === "preview"}>
        <EffectPreview emptyText={t("preview.empty")} />
      </If>
      <If when={inspector() === "threads" || inspector() === "profile"}>
        <Scroll testID="inspector-scroll" class="flex-1" contentClass="p-4 gap-4">
          <If when={selectedBot()} else={<Text class="text-xs text-muted-foreground">{t("shell.noBot")}</Text>}>
            {(bot) => (
              <View class="gap-4">
                <If when={inspector() === "threads"}>
                  <ThreadsTab botId={bot().id} />
                </If>
                <If when={inspector() === "profile"}>
                  <ProfileTab bot={bot()} />
                </If>
              </View>
            )}
          </If>
        </Scroll>
      </If>
    </View>
  );
}

/** The strip's width, as laid out: how many closable tabs fit beside the pinned ones, and how. */
const stripWidth = signal(0);
/** A closable tab of the strip: an opened document, or Preview. */
interface ClosableTabEntry {
  readonly value: string;
  readonly testID: string;
  readonly doc: DocTab | null;
}

/** Every closable tab in the strip's order: the documents as they were opened, then Preview once opened. */
function closables(): ClosableTabEntry[] {
  const docs = docTabs().map((doc) => ({ value: docValue(doc), testID: `inspector-doc-${doc.itemKey}`, doc }));
  return previewTabOpen() ? [...docs, { value: "preview", testID: "inspector-tab-preview", doc: null }] : docs;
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

/** A closable tab's name: the document's title (as its tile says it), or Preview. */
function closableTitle(tab: ClosableTabEntry): string {
  if (tab.doc === null) return t("shell.tab.preview");
  const item = docItem(tab.doc);
  return item === null ? "" : artifactTitle(item);
}

function ClosableStripTab(props: { tab: ClosableTabEntry; compact: boolean }) {
  const doc = () => props.tab.doc;
  return (
    <ClosableTab
      value={props.tab.value}
      testID={props.tab.testID}
      icon={doc() === null ? PINNED_ICONS.preview : docItem(doc()!)?.kind === "report" ? "file-text" : "layout-dashboard"}
      title={closableTitle(props.tab)}
      compact={props.compact}
      accessibilityLabel={doc() === null ? `${t("shell.tab.preview")} (${shortcutLabel("mod+alt+3")})` : closableTitle(props.tab)}
      onClose={() => {
        const current = doc();
        if (current === null) closePreviewTab();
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
 * Threads: task status only (DESIGN.md §23). The shown thread's artifacts (§29), then the Bot's groups as on All,
 * without the Bot's name; the thread shown in the centre is selected. New thread lives in the conversation header.
 */
function ThreadsTab(props: { botId: string }) {
  const groups = () => selectedBotThreads()?.groups ?? [];
  const current = () => selectedThread()?.threadId ?? null;
  return (
    <View class="gap-4">
      <If when={selectedThread()}>{(thread) => <ArtifactCarousel thread={thread()} />}</If>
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


/** The selected Bot's threads that wait on the owner: they need you, or are ready for review. */
function threadsWaiting(): number {
  return (selectedBotThreads()?.groups ?? [])
    .filter((group) => group.status === "needs_you" || group.status === "ready_for_review")
    .reduce((sum, group) => sum + group.total, 0);
}

/** The pinned tabs' icons: they show no words, as a browser's pinned tabs, so the documents get the strip's width. */
const PINNED_ICONS = { threads: "list-checks", profile: "user-round", preview: "eye" } as const satisfies Record<InspectorTab, IconName>;

/**
 * One pinned tab of the right panel (Threads, Profile): its icon, its name in a tooltip and its label. When it replaced a detail panel that had the focus (`mod+alt+1..2`, a press on it), it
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

function Row(props: { label: string; value: string; testID: string }) {
  return (
    <View class="gap-0.5">
      <Text class="text-xs text-muted-foreground">{props.label}</Text>
      <Text testID={props.testID} class="text-sm text-foreground">
        {props.value}
      </Text>
    </View>
  );
}

const names = (values: readonly string[] | undefined): string =>
  values === undefined || values.length === 0 ? t("shell.profile.none") : values.join(", ");

/** Profile: the profile summary and Edit Bot…, then Activity (DESIGN.md §17), Library (§29) and Workspace. */
function ProfileTab(props: { bot: BotView }) {
  return (
    <View testID="inspector-profile" class="gap-4">
      <View class="flex-row items-start gap-2">
        <View class="min-w-0 flex-1 gap-0.5">
          <Text role="header" accessibilityLevel={2} class="text-base font-semibold text-foreground">
            {props.bot.name}
          </Text>
          <Text testID="inspector-profile-agent" class="text-xs text-muted-foreground line-clamp-1">{botModelLabel(props.bot)}</Text>
        </View>
        <If when={!props.bot.archived}>
          <Button
            testID="inspector-edit-bot"
            variant="outline"
            size="sm"
            accessibilityHint={shortcutLabel("mod+e")}
            onPress={editSelectedBot}
          >
            {t("menu.editBot")}
          </Button>
        </If>
      </View>
      <View class="gap-3">
        <Row testID="inspector-profile-role" label={t("shell.profile.role")} value={props.bot.role} />
        <If when={props.bot.persona.trim() !== ""}>
          <Row testID="inspector-profile-persona" label={t("shell.profile.persona")} value={props.bot.persona} />
        </If>
        <AutonomySwitch botId={props.bot.id} archived={props.bot.archived} />
      </View>
      <Separator />
      <View class="gap-2">
        <Text role="header" accessibilityLevel={3} class="text-xs font-semibold text-muted-foreground">
          {t("shell.profile.activity")}
        </Text>
        <ActivityScreen />
      </View>
      <Separator />
      <Each of={[props.bot.id]} key={(id) => id}>
        {(id) => <LibrarySection botId={id()} />}
      </Each>
      <Separator />
      <View testID="inspector-workspace" class="gap-3">
        <Text role="header" accessibilityLevel={3} class="text-xs font-semibold text-muted-foreground">
          {t("shell.profile.workspace")}
        </Text>
        <Row testID="inspector-workspace-toolsets" label={t("shell.profile.toolsets")} value={names(props.bot.toolsets)} />
        <Row testID="inspector-workspace-skills" label={t("shell.profile.skills")} value={names(props.bot.skills)} />
        <Each of={[props.bot.id]} key={(id) => id}>
          {(id) => <BotResourcesSection botId={id()} archived={props.bot.archived} />}
        </Each>
        <View class="gap-1">
          <Text class="text-xs text-muted-foreground">{t("shell.profile.memory")}</Text>
          <Each of={[props.bot.id]} key={(id) => id}>
            {(id) => <BotMemorySummary botId={id()} />}
          </Each>
        </View>
      </View>
    </View>
  );
}
