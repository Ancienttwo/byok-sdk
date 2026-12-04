import { t } from "../../i18n.ts";
import { cleanup, effect, Scroll, Text, untracked, View, type ViewRef } from "nsh";
import { shortcutLabel } from "../../desktop.ts";
import {
  botModelLabel,
  claimInspectorTabFocus,
  editSelectedBot,
  INSPECTOR_TABS,
  inspector,
  selectedBot,
  type InspectorTab,
  showInspectorTab,
  widgetDetailItem,
} from "../../store.ts";
import { Button, Tab, Tabs } from "../../ui/index.ts";
import { ActivityScreen } from "../activity/ActivityScreen.tsx";
import { BotMemorySummary } from "../conversation/BotMemoryPanel.tsx";
import { WidgetDetailPane } from "../conversation/widgets/WidgetCard.tsx";

/**
 * The right pane (DESIGN.md §16): the selected Bot's Activity, Profile and Memory. Closed by default; the store closes
 * it below 1100 pt of window width. Activity shows the selected Bot's tasks (DESIGN.md §17); Profile and Memory
 * host the existing pieces. The detail panel of a widget or a report takes its place while one is open (DESIGN.md
 * §12, §22).
 */
export function Inspector() {
  const detailItem = () => (inspector() === "widget" ? widgetDetailItem() : null);
  return (
    <View
      testID="inspector"
      role="region"
      accessibilityLabel={t("shell.inspector")}
      class="w-70 shrink-0 border-l border-border bg-background"
    >
      <If when={detailItem()} else={<InspectorTabs />}>
        {(item) => <WidgetDetailPane item={item()} />}
      </If>
    </View>
  );
}

function InspectorTabs() {
  return (
    <View class="flex-1">
      <View class="px-4 pt-3 pb-2 gap-2 border-b border-border">
        <If when={selectedBot()}>
          {(bot) => (
            <View class="gap-0.5">
              <Text role="header" accessibilityLevel={2} class="text-sm font-semibold text-foreground">
                {bot().name}
              </Text>
              <Text class="text-xs text-muted-foreground">{bot().role}</Text>
            </View>
          )}
        </If>
        <Tabs testID="inspector-tabs" accessibilityLabel={t("shell.inspectorTabs")}>
          <Each of={INSPECTOR_TABS} key={(tab) => tab}>
            {(tab, index) => <InspectorTabButton tab={tab()} index={index()} />}
          </Each>
        </Tabs>
      </View>
      <Scroll testID="inspector-scroll" class="flex-1" contentClass="p-4 gap-4">
        <If when={inspector() === "activity"}>
          <ActivityScreen />
        </If>
        <If when={inspector() === "profile"}>
          <ProfileSummary />
        </If>
        <If when={inspector() === "memory"}>
          <If when={selectedBot()} else={<Text class="text-xs text-muted-foreground">{t("shell.noBot")}</Text>}>
            {(bot) => (
              <Each of={[bot().id]} key={(id) => id}>
                {(id) => <BotMemorySummary botId={id()} />}
              </Each>
            )}
          </If>
        </If>
      </Scroll>
    </View>
  );
}

/**
 * One inspector tab. When it replaced a detail panel that had the focus (`mod+alt+1..3`, a press on it), it takes the
 * focus once it mounts, as the newly selected tab of a tab list does (DESIGN.md §12, §22).
 */
function InspectorTabButton(props: { tab: InspectorTab; index: number }) {
  let node: ViewRef | undefined;
  cleanup(() => {
    node = undefined;
  });
  const view = (
    <Tab
      testID={`inspector-tab-${props.tab}`}
      selected={inspector() === props.tab}
      accessibilityLabel={`${t(`shell.tab.${props.tab}`)} (${shortcutLabel(`mod+alt+${props.index + 1}`)})`}
      ref={(next) => {
        node = next;
      }}
      onPress={() => showInspectorTab(props.tab)}
    >
      {t(`shell.tab.${props.tab}`)}
    </Tab>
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

function ProfileSummary() {
  return (
    <If when={selectedBot()} else={<Text class="text-xs text-muted-foreground">{t("shell.noBot")}</Text>}>
      {(bot) => (
        <View testID="inspector-profile" class="gap-3">
          <Row testID="inspector-profile-role" label={t("shell.profile.role")} value={bot().role} />
          <Row testID="inspector-profile-agent" label={t("shell.profile.agent")} value={botModelLabel(bot())} />
          <Row testID="inspector-profile-persona" label={t("shell.profile.persona")} value={bot().persona} />
          <If when={!bot().archived}>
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
              <Text class="text-xs text-muted-foreground">{t("shell.profile.hint")}</Text>
            </View>
          </If>
        </View>
      )}
    </If>
  );
}
