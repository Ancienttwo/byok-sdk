import { formatListTime, t } from "../../i18n.ts";
import { Text, View } from "nsh";
import { bridgeErrorText } from "../../statusCopy.ts";
import { botAutonomy, botName, reloadBotAutonomy, selectedBotAutonomy } from "../../store.ts";
import type { SuggestionView } from "../../../../src/host/autonomy/view.ts";
import { scheduleText } from "../threads/schedule.ts";
import { Button, Card } from "../../ui/index.ts";

/**
 * Library › Activity › Suggested: what the Bot would have done while it observed (Act on its own off, in Edit Bot),
 * newest first.
 */
export function SuggestedGroup() {
  const failure = () => {
    const error = botAutonomy.error();
    return error === undefined ? null : bridgeErrorText(error);
  };
  return (
    <View testID="activity-suggested" class="gap-1.5">
      <Text role="header" accessibilityLevel={3} class="text-xs font-semibold text-muted-foreground">
        {t("autonomy.suggested")}
      </Text>
      <If
        when={failure()}
        else={
          <If when={selectedBotAutonomy()}>
            {(view) => (
              <If when={view().suggested.length > 0} else={<Text testID="activity-suggested-empty" class="text-xs text-muted-foreground">{t("autonomy.empty")}</Text>}>
                <View role="list" accessibilityLabel={t("autonomy.suggested")} class="gap-2">
                  <Each of={view().suggested} key={(row) => row.id}>
                    {(row) => (
                      <Card size="xs" testID={`activity-suggested-${row().id}`} class="gap-0.5">
                        <Text class="text-sm text-foreground">{suggestionText(row())}</Text>
                        <Text class="text-xs text-muted-foreground">{formatListTime(row().at)}</Text>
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
