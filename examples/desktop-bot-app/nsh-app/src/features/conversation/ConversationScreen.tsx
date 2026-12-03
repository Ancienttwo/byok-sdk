import { t } from "../../i18n.ts";
import { cleanup, Text, View } from "nsh";
import type { BotView } from "../../../../src/host/conversation/view.ts";
import type { BotProfile } from "../../../../src/host/store/types.ts";
import { bridgeErrorText } from "../../statusCopy.ts";
import {
  botSheet, closeBotSheet, hostReady, k8View, openBotSheet, reloadK8View, selectBot, selectedBotId, type BotSheetState,
} from "../../store.ts";
import { Button, Spinner } from "../../ui/index.ts";
import { BotMemorySummary } from "./BotMemoryPanel.tsx";
import { BotRail } from "./BotRail.tsx";
import { Composer } from "./Composer.tsx";
import { ProfileEditor } from "./ProfileEditor.tsx";
import { Transcript } from "./Transcript.tsx";

/** The profile a Bot sheet edits: the Bot's own fields, without its state. */
function profileOf(bot: BotView): BotProfile {
  const { id, name, role, persona, model, toolsets, skills, dreaming } = bot;
  return {
    id, name, role, persona, model, ...(toolsets ? { toolsets } : {}), ...(skills ? { skills } : {}),
    ...(dreaming === false ? { dreaming } : {}),
  };
}

/** The conversation section: the Bot rail, the selected Bot's conversation and composer, and the Bot sheet over them. */
export function ConversationScreen() {
  // The sheet belongs to this section: leaving it drops the sheet, and a Save or Archive reply that lands after it closed
  // changes nothing.
  cleanup(closeBotSheet);
  const snapshot = () => k8View();
  const failure = () => {
    const error = k8View.error();
    return error === undefined ? null : bridgeErrorText(error);
  };
  // The open sheet with the profile it starts from; an Edit sheet shows only while its Bot is in the snapshot. Keyed by
  // the sheet, so each New Bot and each Edit starts from fresh drafts.
  const sheets = (bots: readonly BotView[]) => {
    const sheet = botSheet();
    if (sheet === null) return [];
    if (sheet.mode === "new") {
      return [{ sheet, creating: true, profile: { id: sheet.id, name: "", role: "", persona: "", model: "" } }];
    }
    const bot = bots.find((row) => row.id === sheet.id);
    return bot === undefined || bot.archived ? [] : [{ sheet, creating: false, profile: profileOf(bot) }];
  };
  const sheetDone = (sheet: BotSheetState, saved: string | undefined) => {
    if (botSheet() !== sheet) {
      return;
    }
    closeBotSheet();
    if (saved !== undefined) {
      selectBot(saved);
    }
  };
  const bot = () => snapshot()?.bots.find((row) => row.id === selectedBotId());
  // The shared resource keeps the last snapshot while the next Bot's read runs: show a conversation only under its Bot.
  const conversation = () => {
    const current = snapshot()?.conversation;
    return current !== undefined && current.botId === selectedBotId() ? current : undefined;
  };
  return (
    <View testID="conversation-section" class="gap-4">
      <If when={failure()}>
        <View role="alert" testID="conv-view-error" class="flex-row items-center gap-3">
          <Text class="text-sm text-destructive flex-1">{t("conversation.unavailable", { error: failure() ?? "" })}</Text>
          <Button testID="conv-view-retry" variant="outline" size="sm" onPress={reloadK8View}>
            {t("common.retry")}
          </Button>
        </View>
      </If>
      <If
        when={snapshot()}
        else={
          <If when={failure() === null}>
            <View class="flex-row items-center gap-2" accessibilityState={{ busy: true }}>
              <Spinner />
              <Text class="text-sm text-muted-foreground">
                {hostReady() ? t("conversation.loading") : t("conversation.offline")}
              </Text>
            </View>
          </If>
        }
      >
        {(loaded) => (
          <View class="flex-row gap-6">
            <BotRail
              bots={loaded().bots}
              selected={selectedBotId()}
              onSelect={selectBot}
              onNew={() => openBotSheet({ mode: "new" })}
            />
            <View class="flex-1 gap-4">
              <Each of={sheets(loaded().bots)} key={(entry) => `${entry.sheet.mode}:${entry.sheet.id}`}>
                {(entry) => (
                  <ProfileEditor
                    initial={entry().profile}
                    creating={entry().creating}
                    roles={loaded().roles}
                    models={loaded().models}
                    onDone={(saved) => sheetDone(entry().sheet, saved)}
                  />
                )}
              </Each>
              <If
                when={bot()}
                else={
                  <Text class="text-sm text-muted-foreground">
                    {loaded().bots.length === 0 ? t("conversation.empty") : t("conversation.select")}
                  </Text>
                }
              >
                {(selected) => (
                  <View class="gap-3">
                    <View class="flex-row items-center gap-3">
                      <Text role="header" accessibilityLevel={2} class="text-base font-semibold text-foreground">
                        {selected().name}
                      </Text>
                      <Text class="text-xs text-muted-foreground flex-1">{selected().role}</Text>
                      <If when={!selected().archived}>
                        <Button
                          testID="conv-edit-profile"
                          variant="outline"
                          size="sm"
                          onPress={() => openBotSheet({ mode: "edit", botId: selected().id })}
                        >
                          {t("conversation.edit")}
                        </Button>
                      </If>
                    </View>
                    <BotMemorySummary botId={selected().id} />
                    <If when={selected().archived}>
                      <Text class="text-xs text-muted-foreground">
                        {t("conversation.archivedHint")}
                      </Text>
                    </If>
                    <If
                      when={conversation()}
                      else={
                        <View class="flex-row items-center gap-2" accessibilityState={{ busy: true }}>
                          <Spinner />
                          <Text class="text-sm text-muted-foreground">{t("conversation.loadingBot")}</Text>
                        </View>
                      }
                    >
                      {(current) => (
                        // Keyed by Bot: a new Bot gets a fresh composer, so a draft or pending send never carries over.
                        <Each of={[current().botId]} key={(id) => id}>
                          {() => (
                            <View class="gap-3">
                              <Transcript botId={current().botId} items={current().items} />
                              <Composer
                                botId={current().botId}
                                cancellable={current().cancellable}
                                archived={selected().archived}
                                hostRunning={hostReady()}
                              />
                            </View>
                          )}
                        </Each>
                      )}
                    </If>
                  </View>
                )}
              </If>
            </View>
          </View>
        )}
      </If>
    </View>
  );
}
