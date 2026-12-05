import { formatDate, t } from "../../i18n.ts";
import { Text, View } from "nsh";
import { bridgeErrorText } from "../../statusCopy.ts";
import {
  botRoutines,
  hostReady,
  openThread,
  reloadBotRoutines,
  selectedBotRoutines,
  setRoutineLifecycle,
} from "../../store.ts";
import type { RoutineView } from "../../../../src/host/routines/view.ts";
import { createCommand } from "../conversation/command.ts";
import { scheduleText } from "./schedule.ts";
import { Button, Card, Empty, EmptyHeader, EmptyTitle, Item, ItemContent, ItemDescription, ItemTitle, cn, showAlertDialog } from "../../ui/index.ts";

/**
 * Profile › Activity › Scheduled (#2713, ADR-057 D8): the selected Bot's open routines, each with its schedule and next
 * run. A row opens the routine's thread; Pause and Resume hold and restart its runs, and End stops them for good after
 * the native alert confirms it. The Bot creates and edits its routines itself.
 */
export function ScheduledGroup() {
  const failure = () => {
    const error = botRoutines.error();
    return error === undefined ? null : bridgeErrorText(error);
  };
  return (
    <View testID="activity-scheduled" class="gap-1.5">
      <Text role="header" accessibilityLevel={3} class={cn("text-xs", "px-1 font-semibold text-muted-foreground")}>
        {t("routines.title")}
      </Text>
      <If
        when={failure()}
        else={
          <If when={selectedBotRoutines()} else={<Text class={cn("text-xs", "px-1 text-muted-foreground")}>{hostReady() ? t("activity.loading") : t("activity.offline")}</Text>}>
            {(routines) => (
              <If when={routines().length > 0} else={<Empty>
                <EmptyHeader>
                  <EmptyTitle>{t("routines.empty")}</EmptyTitle>
                </EmptyHeader>
              </Empty>}>
                <View role="list" accessibilityLabel={t("routines.title")} class="gap-2">
                  <Each of={routines()} key={(routine) => routine.id}>
                    {(routine) => <RoutineRow routine={routine()} />}
                  </Each>
                </View>
              </If>
            )}
          </If>
        }
      >
        {(message) => (
          <View role="alert" testID="activity-scheduled-error" class="flex-row items-center gap-3">
            <Text class="text-sm text-destructive flex-1">{t("routines.unavailable", { error: message() })}</Text>
            <Button testID="activity-scheduled-retry" variant="outline" size="sm" loading={botRoutines.loading()} onPress={reloadBotRoutines}>
              {t("common.retry")}
            </Button>
          </View>
        )}
      </If>
    </View>
  );
}

function RoutineRow(props: { routine: RoutineView }) {
  const command = createCommand();
  const id = () => `activity-routine-${props.routine.id}`;
  const paused = () => props.routine.lifecycle === "paused";
  const next = () =>
    paused()
      ? t("routines.paused")
      : props.routine.nextRunAt === null
        ? t("routines.waiting")
        : t("routines.next", { time: formatDate(props.routine.nextRunAt) });
  const end = async () => {
    const answer = await showAlertDialog({
      title: t("routines.confirmEnd"),
      description: t("routines.confirmEndDetail", { title: props.routine.title }),
      actions: [
        { label: t("common.cancel"), role: "cancel", id: "cancel" },
        { label: t("routines.end"), role: "destructive", id: "end" },
      ],
      closeOnEscape: true,
    });
    if (answer.action === "end") await command.run(() => setRoutineLifecycle(props.routine.botId, props.routine.id, "completed"));
  };
  return (
    <Card size="xs" testID={id()} class="gap-1">
      <Item
        size="sm"
        testID={`${id()}-open`}
        accessibilityLabel={t("routines.rowLabel", { title: props.routine.title, schedule: scheduleText(props.routine.schedule), next: next() })}
        onPress={() => openThread(props.routine.botId, props.routine.threadId)}
        class="px-3 py-2"
      >
        <ItemContent class="gap-0.5">
          <ItemTitle>{props.routine.title}</ItemTitle>
          <If when={scheduleText(props.routine.schedule)}>
            <ItemDescription>{scheduleText(props.routine.schedule)}</ItemDescription>
          </If>
        </ItemContent>
      </Item>
      <View class="px-2.5 pb-1.5 flex-row items-center gap-2">
        <Text testID={`${id()}-next`} class={cn("text-xs", "flex-1 min-w-0 text-muted-foreground")}>
          {next()}
        </Text>
        <Button
          testID={`${id()}-${paused() ? "resume" : "pause"}`}
          variant="ghost"
          size="sm"
          disabled={command.busy() || !hostReady()}
          onPress={() => void command.run(() => setRoutineLifecycle(props.routine.botId, props.routine.id, paused() ? "active" : "paused"))}
        >
          {paused() ? t("routines.resume") : t("routines.pause")}
        </Button>
        <Button testID={`${id()}-end`} variant="ghost" size="sm" disabled={command.busy() || !hostReady()} onPress={() => void end()}>
          {t("routines.end")}
        </Button>
      </View>
      <If when={props.routine.lastError}>
        {(error) => (
          <Text testID={`${id()}-last-error`} class={cn("text-xs", "px-2.5 pb-1.5 text-destructive")}>
            {t("routines.lastError", { error: error().message })}
          </Text>
        )}
      </If>
      <If when={command.error()}>
        <View role="alert" testID={`${id()}-error`} class="px-2.5 pb-1.5">
          <Text class={cn("text-xs", "text-destructive")}>{command.error()}</Text>
        </View>
      </If>
    </Card>
  );
}
