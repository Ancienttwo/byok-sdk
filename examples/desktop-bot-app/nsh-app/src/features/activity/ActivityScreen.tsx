import { t, tCount } from "../../i18n.ts";
import { List, Text, View } from "nsh";
import { bridgeErrorText } from "../../statusCopy.ts";
import {
  activityCards,
  boardView,
  hostReady,
  hostState,
  openSettings,
  reloadActivityCards,
  selectedBot,
  selectedBotActivity,
  selectedThread,
} from "../../store.ts";
import { NeedsYouCard, TaskCard } from "./ActivityCardView.tsx";
import { botTasks, type BotTask } from "./tasks.ts";
import { SuggestedGroup } from "./AutonomySection.tsx";
import { ScheduledGroup } from "./ScheduledGroup.tsx";
import { WatchesSection } from "./WatchesSection.tsx";
import { Button, Card, Empty, EmptyHeader, EmptyTitle, Spinner, cn } from "../../ui/index.ts";

/**
 * The Activity section of the right panel's Profile tab (DESIGN.md §17, §23): the selected Bot's tasks from the store's one `activity.cards` load —
 * Needs you (its pending approvals) over Tasks — then its Scheduled routines and Suggested actions (#2713), Events and
 * watches (ADR-059 D9), and the device card. A refused load shows its error instead of the
 * last cards.
 */
export function ActivityScreen() {
  return (
    <View testID="activity-section" class="gap-4">
      <If when={selectedBot()} else={<Text class={cn("text-xs", "text-muted-foreground")}>{t("shell.noBot")}</Text>}>
        <View class="gap-4">
          <SelectedBotActivity />
          <ScheduledGroup />
          <SuggestedGroup />
        </View>
      </If>
      <WatchesSection />
      <DeviceSummary />
    </View>
  );
}

function SelectedBotActivity() {
  const failure = () => {
    const error = activityCards.error();
    return error === undefined ? null : bridgeErrorText(error);
  };
  const tasks = () => {
    const cards = selectedBotActivity();
    return cards === undefined ? undefined : botTasks(cards, selectedThread()?.items ?? []);
  };
  return (
    <If
      when={failure()}
      else={
        <If
          when={tasks()}
          else={
            <View class="flex-row items-center gap-2" accessibilityState={{ busy: true }}>
              <Spinner />
              <Text class="text-sm text-muted-foreground">
                {hostReady() ? t("activity.loading") : t("activity.offline")}
              </Text>
            </View>
          }
        >
          {(all) => <BotActivity tasks={all()} />}
        </If>
      }
    >
      {(message) => (
        <View role="alert" testID="activity-error" class="flex-row items-center gap-3">
          <Text class="text-sm text-destructive flex-1">{t("activity.unavailable", { error: message() })}</Text>
          <Button
            testID="activity-retry"
            variant="outline"
            size="sm"
            loading={activityCards.loading()}
            onPress={reloadActivityCards}
          >
            {t("common.retry")}
          </Button>
        </View>
      )}
    </If>
  );
}

/** A small section heading over a group (Main board): Needs you, Tasks, Device. */
function GroupHeading(props: { children: string }) {
  return (
    <Text role="header" accessibilityLevel={3} class={cn("text-xs", "px-1 font-semibold text-muted-foreground")}>
      {props.children}
    </Text>
  );
}

function BotActivity(props: { tasks: readonly BotTask[] }) {
  const needsYou = () => props.tasks.filter((task) => task.card.summary.pendingApprovals > 0);
  return (
    <View class="gap-4">
      <If when={needsYou().length > 0}>
        <View testID="activity-needs-you" class="gap-1.5">
          <GroupHeading>{t("activity.needsYou")}</GroupHeading>
          <List
            testID="activity-needs-list"
            role="list"
            accessibilityLabel={t("activity.needsYou")}
            viewport="parent"
            contentClass="gap-2"
            each={needsYou()}
            keyExtractor={(task) => task.card.taskId}
            estimatedItemSize={120}
          >
            {(task) => (
              // A List cell outlives its card: reloads reuse it for another task. Mounting per taskId gives each card
              // its own renderer; what must survive a remount (decisions) is in the store.
              <Each of={[task()]} key={(current) => current.card.taskId}>
                {(current) => <NeedsYouCard task={current} />}
              </Each>
            )}
          </List>
        </View>
      </If>
      <View testID="activity-tasks" class="gap-1.5">
        <GroupHeading>{t("activity.tasks")}</GroupHeading>
        <List
          testID="activity-list"
          role="list"
          accessibilityLabel={t("activity.tasks")}
          viewport="parent"
          contentClass="gap-2"
          each={props.tasks}
          keyExtractor={(task) => task.card.taskId}
          estimatedItemSize={96}
          empty={<Empty>
            <EmptyHeader>
              <EmptyTitle>{t("activity.empty")}</EmptyTitle>
            </EmptyHeader>
          </Empty>}
        >
          {(task) => (
            <Each of={[task()]} key={(current) => current.card.taskId}>
              {(current) => <TaskCard task={current} />}
            </Each>
          )}
        </List>
      </View>
    </View>
  );
}

/**
 * The device card at the bottom of the tab: the computer's name from the board view (#2704), the app's status and
 * running task count from the supervisor's state (no read of its own), and Details, which opens Settings › Device.
 */
function DeviceSummary() {
  const status = () => {
    const state = hostState();
    if (state === null) return t("host.offline");
    if (state.state !== "running") return t(`host.${state.state}`);
    return state.activeWork > 0 ? tCount("shell.device.tasks", state.activeWork) : t("shell.device.ready");
  };
  return (
    <View class="gap-1.5">
      <GroupHeading>{t("settings.page.device")}</GroupHeading>
      <Card size="xs" testID="activity-device" class="flex-row items-center gap-2.5">
        <View class="gap-0.5 flex-1">
          <Text class="text-sm font-medium text-foreground">
            {boardView()?.deviceName ?? t("shell.device.title")}
          </Text>
          <Text testID="activity-device-status" class={cn("text-xs", "text-muted-foreground")}>
            {status()}
          </Text>
        </View>
        <Button
          testID="activity-device-details"
          variant="ghost"
          size="sm"
          accessibilityLabel={t("shell.device.detailsLabel")}
          onPress={() => openSettings("device")}
        >
          {t("shell.device.details")}
        </Button>
      </Card>
    </View>
  );
}
