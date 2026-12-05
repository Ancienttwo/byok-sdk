import { formatListTime, t } from "../../i18n.ts";
import { Text, View } from "nsh";
import { bridgeErrorText } from "../../statusCopy.ts";
import { botAutonomy, botName, hostReady, reloadBotAutonomy, selectedBotAutonomy, setBotAutonomy } from "../../store.ts";
import type { SuggestionView } from "../../../../src/host/autonomy/view.ts";
import { createCommand } from "../conversation/command.ts";
import { scheduleText } from "./schedule.ts";
import { Button, Card, Empty, EmptyHeader, EmptyTitle, Switch, cn } from "../../ui/index.ts";

/**
 * The Profile tab's Act on its own switch (#1229, #2713): a Bot starts by observing, so the routines it schedules, the
 * Bots it delegates to, the room calls and the threads it opens are only suggested. Turning the switch on lets them
 * apply from the next Turn; the suggestions already listed stay suggestions.
 */
export function AutonomySwitch(props: { botId: string; archived: boolean }) {
  const command = createCommand();
  const view = () => selectedBotAutonomy();
  return (
    <View testID="inspector-autonomy" class="gap-1">
      <Switch
        testID="inspector-autonomy-switch"
        label={t("autonomy.label")}
        checked={view()?.autonomy === "auto"}
        disabled={view() === undefined || props.archived || !hostReady() || command.busy()}
        onChange={(checked) => void command.run(() => setBotAutonomy(props.botId, checked ? "auto" : "observe"))}
      />
      <Text class={cn("text-xs", "text-muted-foreground")}>{t(view()?.autonomy === "auto" ? "autonomy.autoHint" : "autonomy.observeHint")}</Text>
      <If when={command.error()}>
        <View role="alert" testID="inspector-autonomy-error">
          <Text class={cn("text-xs", "text-destructive")}>{command.error()}</Text>
        </View>
      </If>
    </View>
  );
}

/** Profile › Activity › Suggested: what the Bot would have done while it observed, newest first. */
export function SuggestedGroup() {
  const failure = () => {
    const error = botAutonomy.error();
    return error === undefined ? null : bridgeErrorText(error);
  };
  return (
    <View testID="activity-suggested" class="gap-1.5">
      <Text role="header" accessibilityLevel={3} class={cn("text-xs", "px-1 font-semibold text-muted-foreground")}>
        {t("autonomy.suggested")}
      </Text>
      <If
        when={failure()}
        else={
          <If when={selectedBotAutonomy()}>
            {(view) => (
              <If when={view().suggested.length > 0} else={<Empty>
                <EmptyHeader>
                  <EmptyTitle>{t("autonomy.empty")}</EmptyTitle>
                </EmptyHeader>
              </Empty>}>
                <View role="list" accessibilityLabel={t("autonomy.suggested")} class="gap-2">
                  <Each of={view().suggested} key={(row) => row.id}>
                    {(row) => (
                      <Card size="xs" testID={`activity-suggested-${row().id}`} class="gap-0.5">
                        <Text class="text-sm text-foreground">{suggestionText(row())}</Text>
                        <Text class={cn("text-xs", "text-muted-foreground")}>{formatListTime(row().at)}</Text>
                      </Card>
                    )}
                  </Each>
                </View>
              </If>
            )}
          </If>
        }
      >
        {(message) => (
          <View role="alert" testID="activity-suggested-error" class="flex-row items-center gap-3">
            <Text class="text-sm text-destructive flex-1">{t("autonomy.unavailable", { error: message() })}</Text>
            <Button testID="activity-suggested-retry" variant="outline" size="sm" loading={botAutonomy.loading()} onPress={reloadBotAutonomy}>
              {t("common.retry")}
            </Button>
          </View>
        )}
      </If>
    </View>
  );
}

const nameOf = (id: string) => botName(id) ?? id;

/** One suggestion in words, from the frozen action's fields. */
export function suggestionText(row: SuggestionView): string {
  switch (row.action) {
    case "create_routine":
      return t("autonomy.createRoutine", { prompt: row.prompt.split("\n")[0]!, schedule: scheduleText(row.schedule) });
    case "delegate":
      return t("autonomy.delegate", { bot: nameOf(row.to), title: row.title });
    case "room_call":
      return t("autonomy.roomCall", { bots: row.members.map(nameOf).join(", ") });
    case "open_thread":
      return t("autonomy.openThread", { title: row.title });
  }
}
