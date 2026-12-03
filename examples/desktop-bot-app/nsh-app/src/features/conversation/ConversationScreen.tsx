import { t } from "../../i18n.ts";
import { cleanup, Scroll, Text, View, type ViewRef } from "nsh";
import { shortcutLabel } from "../../desktop.ts";
import { bridgeErrorText, errorText } from "../../statusCopy.ts";
import {
  archiveBot,
  archiveConfirm,
  botSheet,
  botModelLabel,
  clearSelectedContext,
  closeArchiveConfirm,
  closeBotSheet,
  editSelectedBot,
  headerCommand,
  hostReady,
  inspector,
  k8View,
  reloadK8View,
  requestArchiveSelectedBot,
  selectedBot,
  selectedBotActionable,
  selectedBotEditable,
  selectedBotId,
  toggleInspector,
} from "../../store.ts";
import { Badge, Button, Dialog, IconButton, Menu, MenuItem, MenuSeparator, Spinner } from "../../ui/index.ts";
import { createCommand } from "./command.ts";
import { Composer } from "./Composer.tsx";
import { ProfileEditor } from "./ProfileEditor.tsx";
import { Transcript } from "./Transcript.tsx";

/**
 * The centre pane (DESIGN.md §16): the selected Bot's header (name, agent, Clear context, More, inspector toggle), then
 * its conversation and composer, with the Bot sheet (DESIGN.md §14) over them. The Bot list is the window's sidebar.
 */
export function ConversationScreen() {
  const snapshot = () => k8View();
  const failure = () => {
    const error = k8View.error();
    return error === undefined ? null : bridgeErrorText(error);
  };
  // Keyed by the sheet's Bot id, fresh for each New Bot: each sheet starts from fresh drafts.
  const sheetEntries = () => {
    const entry = botSheet();
    return entry === null ? [] : [entry];
  };
  // The shared resource keeps the last snapshot while the next Bot's read runs: show a conversation only under its Bot.
  const conversation = () => {
    const current = snapshot()?.conversation;
    return current !== undefined && current.botId === selectedBotId() ? current : undefined;
  };
  return (
    <View testID="conversation-section" class="flex-1">
      <If when={selectedBot()}>
        <ConversationHeader />
      </If>
      <Scroll testID="conversation-scroll" class="flex-1" contentClass="p-6 gap-4 max-w-3xl w-full self-center">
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
            <View class="gap-4">
              <Each of={sheetEntries()} key={(entry) => entry.profile.id}>
                {(entry) => (
                  <ProfileEditor
                    initial={entry().profile}
                    creating={entry().creating}
                    roles={loaded().roles}
                    models={loaded().models}
                    onDone={(saved) => closeBotSheet(entry(), saved)}
                  />
                )}
              </Each>
              <If
                when={selectedBot()}
                else={
                  <Text class="text-sm text-muted-foreground">
                    {loaded().bots.length === 0 ? t("conversation.empty") : t("conversation.select")}
                  </Text>
                }
              >
                {(selected) => (
                  <View class="gap-3">
                    <If when={selected().archived}>
                      <Text class="text-xs text-muted-foreground">{t("conversation.archivedHint")}</Text>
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
          )}
        </If>
      </Scroll>
    </View>
  );
}

/** The selected Bot's header: name, agent pill, the More menu (Clear context lives there) and the inspector toggle. */
function ConversationHeader() {
  let moreButton: ViewRef | undefined;
  let keepButton: ViewRef | undefined;
  const archiving = createCommand();
  // An Archive reply can land after the header went away: it then changes nothing.
  let mounted = true;
  cleanup(() => {
    mounted = false;
    moreButton = undefined;
    keepButton = undefined;
  });
  const inspectorLabel = () => t(inspector() === null ? "shell.showInspector" : "shell.hideInspector");
  const commandError = () => {
    const code = headerCommand().error;
    return code === null ? null : errorText(code);
  };
  const archive = async () => {
    const id = archiveConfirm();
    if (id === null) return;
    if ((await archiving.run(() => archiveBot(id))) && mounted) {
      closeArchiveConfirm();
      reloadK8View();
    }
  };
  return (
    <View class="shrink-0 border-b border-border">
      <View class="h-13 flex-row items-center justify-between gap-3 pl-5 pr-2.5">
        <View class="flex-1 min-w-0 flex-row items-center gap-2">
          <Text role="header" accessibilityLevel={1} class="text-sm font-semibold text-foreground">
            {selectedBot()?.name ?? ""}
          </Text>
          <Badge testID="conv-header-agent" label={selectedBot() ? botModelLabel(selectedBot()!) : ""} />
        </View>
        <View class="flex-row items-center gap-1">
          <Menu
            testID="conv-more-menu"
            trigger={
              <IconButton
                testID="conv-more"
                icon="more"
                size="sm"
                accessibilityLabel={t("shell.moreActions")}
                ref={(node) => {
                  moreButton = node;
                }}
              />
            }
          >
            <MenuItem
              testID="conv-edit-profile"
              icon="edit"
              label={t("menu.editBot")}
              shortcut={shortcutLabel("mod+e")}
              disabled={!selectedBotEditable()}
              onSelect={editSelectedBot}
            />
            <MenuItem
              testID="conv-more-clear"
              icon="refresh"
              label={t("menu.clearContext")}
              shortcut={shortcutLabel("mod+shift+k")}
              disabled={!selectedBotActionable() || headerCommand().running !== null}
              onSelect={() => void clearSelectedContext()}
            />
            <MenuItem
              testID="conv-more-inspector"
              icon="inspector"
              label={t(inspector() === null ? "menu.showInspector" : "menu.hideInspector")}
              shortcut={shortcutLabel("mod+alt+i")}
              onSelect={toggleInspector}
            />
            <MenuSeparator />
            <MenuItem
              testID="conv-more-archive"
              icon="archive"
              label={t("menu.archiveBot")}
              destructive
              disabled={!selectedBotActionable()}
              onSelect={requestArchiveSelectedBot}
            />
          </Menu>
          <IconButton
            testID="inspector-toggle"
            icon="inspector"
            size="sm"
            selected={inspector() !== null}
            accessibilityLabel={inspectorLabel()}
            accessibilityHint={shortcutLabel("mod+alt+i")}
            onPress={toggleInspector}
          />
        </View>
      </View>
      <If when={commandError()}>
        {(message) => (
          <View testID="conv-header-error" role="alert" class="px-5 pb-2">
            <Text class="text-xs text-destructive">{message()}</Text>
          </View>
        )}
      </If>
      <Dialog
        testID="bot-archive-dialog"
        role="alertdialog"
        open={archiveConfirm() !== null}
        title={t("profile.archive")}
        description={t("profile.archiveDescription")}
        onOpenChange={(open) => {
          if (!open && !archiving.busy()) closeArchiveConfirm();
        }}
        initialFocusRef={() => keepButton}
        onReturnFocus={() => moreButton?.focus()}
        footer={
          <View class="flex-row flex-wrap items-center gap-2">
            <Button
              testID="bot-archive-keep"
              variant="outline"
              disabled={archiving.busy()}
              ref={(node) => {
                keepButton = node;
              }}
              onPress={closeArchiveConfirm}
            >
              {t("profile.keep")}
            </Button>
            <Button testID="bot-archive-confirm" variant="danger" loading={archiving.busy()} onPress={() => void archive()}>
              {t("profile.archivePermanently")}
            </Button>
          </View>
        }
      >
        <If when={archiving.error()}>
          <View role="alert" testID="bot-archive-error">
            <Text class="text-xs text-destructive">{archiving.error()}</Text>
          </View>
        </If>
      </Dialog>
    </View>
  );
}
