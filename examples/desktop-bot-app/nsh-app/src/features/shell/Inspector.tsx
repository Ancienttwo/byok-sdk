import { t, tCount } from "../../i18n.ts";
import { cleanup, effect, Scroll, Text, untracked, View, type ViewRef } from "nsh";
import { shortcutLabel } from "../../desktop.ts";
import {
  botModelLabel,
  claimInspectorTabFocus,
  editSelectedBot,
  INSPECTOR_TABS,
  inspector,
  selectedBot,
  selectedBotThreads,
  selectedThread,
  settlePendingArtifact,
  type InspectorTab,
  showInspectorTab,
  widgetDetailItem,
} from "../../store.ts";
import type { BotView } from "../../../../src/host/conversation/view.ts";
import { ActivityScreen } from "../activity/ActivityScreen.tsx";
import { AutonomySwitch } from "../activity/AutonomySection.tsx";
import { BotMemorySummary } from "../conversation/BotMemoryPanel.tsx";
import { BotResourcesSection } from "./BotResources.tsx";
import { WidgetDetailPane } from "../conversation/widgets/WidgetCard.tsx";
import { EffectPreview } from "../effects/EffectPreview.tsx";
import { ArtifactCarousel, LibrarySection } from "../threads/Artifacts.tsx";
import { NewThread } from "../threads/NewThread.tsx";
import { ThreadList } from "../threads/ThreadList.tsx";
import { ColumnHeader } from "./ColumnHeader.tsx";
import { InspectorHideButton } from "./InspectorToggle.tsx";
import { inspectorWide, toggleInspectorWide } from "./paneWidths.ts";
import { Badge, Button, Icon, type IconName, Separator, Tabs, TabsList, TabsTrigger, cn } from "../../ui/index.ts";

/**
 * The right panel (DESIGN.md §16, §23): Threads, Profile and Preview of the selected Bot, its tab bar always shown.
 * Closed by default; the store closes it below 1100 pt of window width. Threads lists the Bot's thread groups; Profile
 * holds its profile, its Activity (DESIGN.md §17), its Library (§29) and its Workspace; Preview shows the detail panel of a widget or a
 * report while one is open (DESIGN.md §12, §22, #2702 D11).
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
        <Tabs value={inspector() ?? undefined} onValueChange={(tab) => showInspectorTab(tab as InspectorTab)} class="min-w-0 flex-1">
          <TabsList variant="chips" testID="inspector-tabs" accessibilityLabel={t("shell.inspectorTabs")}>
            <Each of={INSPECTOR_TABS} key={(tab) => tab}>
              {(tab, index) => <InspectorTabButton tab={tab()} index={index()} />}
            </Each>
          </TabsList>
        </Tabs>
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
      <If when={inspector() === "preview"}>
        <PreviewTab />
      </If>
      <If when={inspector() !== "preview"}>
        <Scroll testID="inspector-scroll" class="flex-1" contentClass="p-4 gap-4">
          <If when={selectedBot()} else={<Text class={cn("text-xs", "text-muted-foreground")}>{t("shell.noBot")}</Text>}>
            {(bot) => (
              <View class="gap-4">
                <If when={inspector() === "threads"}>
                  <ThreadsTab botId={bot().id} archived={bot().archived} />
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

/**
 * Preview: the open detail panel of a widget or a report; else the shown thread's external operations (DESIGN.md §26),
 * or one line on what shows here.
 */
function PreviewTab() {
  return (
    <If when={widgetDetailItem()} else={<EffectPreview emptyText={t("preview.empty")} />}>
      {(item) => <WidgetDetailPane item={item()} />}
    </If>
  );
}

/**
 * Threads: the shown thread's artifacts (DESIGN.md §29), New thread, then the Bot's groups as on All, without the Bot's
 * name; the thread shown in the centre is selected.
 */
function ThreadsTab(props: { botId: string; archived: boolean }) {
  const groups = () => selectedBotThreads()?.groups ?? [];
  const current = () => selectedThread()?.threadId ?? null;
  return (
    <View class="gap-3">
      <If when={selectedThread()}>{(thread) => <ArtifactCarousel thread={thread()} />}</If>
      <NewThread botId={props.botId} archived={props.archived} />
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

const TAB_ICONS: Readonly<Record<InspectorTab, IconName>> = { threads: "messages-square", profile: "circle-user-round", preview: "app-window" };

/** The selected Bot's threads that wait on the owner: they need you, or are ready for review. */
function threadsWaiting(): number {
  return (selectedBotThreads()?.groups ?? [])
    .filter((group) => group.status === "needs_you" || group.status === "ready_for_review")
    .reduce((sum, group) => sum + group.total, 0);
}

/**
 * One tab of the right panel. When it replaced a detail panel that had the focus (`mod+alt+1..2`, a press on it), it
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
    <TabsTrigger
      testID={`inspector-tab-${props.tab}`}
      value={props.tab}
      accessibilityLabel={tabLabel()}
      ref={(next) => {
        node = next;
      }}
    >
      <Icon name={TAB_ICONS[props.tab]} />
      {t(`shell.tab.${props.tab}`)}
      <If when={props.tab === "threads" && threadsWaiting() > 0}>
        <Badge>{String(threadsWaiting())}</Badge>
      </If>
    </TabsTrigger>
  );
  effect(() => {
    if (claimInspectorTabFocus(props.tab)) untracked(() => node?.focus());
  });
  return view;
}

function Row(props: { label: string; value: string; testID: string }) {
  return (
    <View class="gap-0.5">
      <Text class={cn("text-xs", "text-muted-foreground")}>{props.label}</Text>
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
      <Text role="header" accessibilityLevel={2} class="text-base font-semibold text-foreground">
        {props.bot.name}
      </Text>
      <View class="gap-3">
        <Row testID="inspector-profile-role" label={t("shell.profile.role")} value={props.bot.role} />
        <Row testID="inspector-profile-agent" label={t("shell.profile.agent")} value={botModelLabel(props.bot)} />
        <Row testID="inspector-profile-persona" label={t("shell.profile.persona")} value={props.bot.persona} />
        <If when={!props.bot.archived}>
          <View class="gap-1.5 items-start">
            <Button
              testID="inspector-edit-bot"
              variant="outline"
              size="sm"
              accessibilityHint={shortcutLabel("mod+e")}
              onPress={editSelectedBot}
            >
              {t("menu.editBot")}
            </Button>
            <Text class={cn("text-xs", "text-muted-foreground")}>{t("shell.profile.hint")}</Text>
          </View>
        </If>
        <AutonomySwitch botId={props.bot.id} archived={props.bot.archived} />
      </View>
      <Separator />
      <View class="gap-2">
        <Text role="header" accessibilityLevel={3} class={cn("text-xs", "font-semibold text-muted-foreground")}>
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
        <Text role="header" accessibilityLevel={3} class={cn("text-xs", "font-semibold text-muted-foreground")}>
          {t("shell.profile.workspace")}
        </Text>
        <Row testID="inspector-workspace-toolsets" label={t("shell.profile.toolsets")} value={names(props.bot.toolsets)} />
        <Row testID="inspector-workspace-skills" label={t("shell.profile.skills")} value={names(props.bot.skills)} />
        <Each of={[props.bot.id]} key={(id) => id}>
          {(id) => <BotResourcesSection botId={id()} archived={props.bot.archived} />}
        </Each>
        <View class="gap-1">
          <Text class={cn("text-xs", "text-muted-foreground")}>{t("shell.profile.memory")}</Text>
          <Each of={[props.bot.id]} key={(id) => id}>
            {(id) => <BotMemorySummary botId={id()} />}
          </Each>
        </View>
      </View>
    </View>
  );
}
