import { t } from "../../i18n.ts";
import { List, Text, View } from "nsh";
import { bridgeErrorText } from "../../statusCopy.ts";
import {
  activityCards,
  hostReady,
  reloadActivityCards,
  selectedBot,
  selectedBotActivity,
  selectedThread,
} from "../../store.ts";
import { NeedsYouCard, TaskCard } from "./ActivityCardView.tsx";
import { botTasks, type BotTask } from "./tasks.ts";
import { SuggestedGroup } from "./SuggestedGroup.tsx";
import { MemoryOverLimitAlert } from "../conversation/BotMemoryPanel.tsx";
import { Button, Spinner } from "../../ui/index.ts";

/**
 * The right panel's Library › Activity (DESIGN.md §17, §23): the selected Bot's tasks from the store's one `activity.cards`
 * load — Needs you (its pending approvals) over Tasks, under a memory alert while MEMORY.md is over its limit — then
 * its Suggested actions (#2713); its routines head the Threads tab. An empty group says so in one muted line. Nothing here configures anything: the Bot's settings are Edit Bot's,
 * the Cloudflare connection is Settings › Connectors' (ADR-059 D14), the computer Settings › Device's. A refused load
 * shows its error instead of the last cards.
 */
export function ActivityScreen() {
  return (
    <View testID="activity-section" class="gap-4">
      <If when={selectedBot()} else={<Text class="text-xs text-muted-foreground">{t("shell.noBot")}</Text>}>
        {(bot) => (
          <View class="gap-4">
            <MemoryOverLimitAlert botId={bot().id} />
            <SelectedBotActivity />
            <SuggestedGroup />
          </View>
        )}
      </If>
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

/** A small section heading over a group (Main board): Needs you, Tasks. */
function GroupHeading(props: { children: string }) {
  return (
    <Text role="header" accessibilityLevel={3} class="text-xs font-semibold text-muted-foreground">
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
          empty={<Text testID="activity-empty" class="text-xs text-muted-foreground">{t("activity.empty")}</Text>}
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
