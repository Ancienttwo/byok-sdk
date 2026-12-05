import { t, tCount } from "../../i18n.ts";
import { Scroll, Text, View } from "nsh";
import { shortcutLabel } from "../../desktop.ts";
import { bridgeErrorText } from "../../statusCopy.ts";
import { boardView, hostReady, inspector, reloadBoardView, toggleInspector } from "../../store.ts";
import { Badge, Button, IconButton, Spinner } from "../../ui/index.ts";
import { ThreadList } from "./ThreadList.tsx";
import { ColumnHeader } from "../shell/ColumnHeader.tsx";

/**
 * All (DESIGN.md §23): every listed Bot's threads that are not idle, in the Host's status groups. A row opens its
 * thread under its Bot. The Host leaves out idle threads and archived Bots, so an empty board means nothing waits.
 */
export function BoardScreen() {
  const failure = () => {
    const error = boardView.error();
    return error === undefined ? null : bridgeErrorText(error);
  };
  const needsYou = () => boardView()?.needsYou ?? 0;
  return (
    <View testID="board-section" class="flex-1">
      <ColumnHeader testID="board-header" class="h-13 flex-row items-center justify-between gap-3 pl-5 pr-2.5" frameClass="border-b border-border">
        <View class="flex-1 min-w-0 flex-row items-center gap-2">
          <Text role="header" accessibilityLevel={1} class="text-sm font-semibold text-foreground">
            {t("shell.all")}
          </Text>
          <If when={needsYou() > 0}>
            <Badge testID="board-need-you" variant="warning" symbol="!" label={tCount("shell.needYou", needsYou())} />
          </If>
        </View>
        <IconButton
          testID="inspector-toggle"
          icon="inspector"
          size="sm"
          selected={inspector() !== null}
          accessibilityLabel={t(inspector() === null ? "shell.showInspector" : "shell.hideInspector")}
          accessibilityHint={shortcutLabel("mod+alt+i")}
          onPress={toggleInspector}
        />
      </ColumnHeader>
      <Scroll testID="board-scroll" class="flex-1" contentClass="p-6 gap-4 max-w-3xl w-full self-center">
        <If when={failure()}>
          <View role="alert" testID="board-view-error" class="flex-row items-center gap-3">
            <Text class="text-sm text-destructive flex-1">{t("conversation.unavailable", { error: failure() ?? "" })}</Text>
            <Button testID="board-view-retry" variant="outline" size="sm" onPress={reloadBoardView}>
              {t("common.retry")}
            </Button>
          </View>
        </If>
        <If
          when={boardView()}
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
            <If
              when={loaded().groups.length > 0}
              else={
                <Text testID="board-empty" class="text-sm text-muted-foreground">
                  {loaded().bots.length === 0 ? t("conversation.empty") : t("threads.empty")}
                </Text>
              }
            >
              <ThreadList testID="board-threads" groups={loaded().groups} listKey="board" withBot />
            </If>
          )}
        </If>
      </Scroll>
    </View>
  );
}
