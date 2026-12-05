import { cleanup, effect, signal, Text, untracked, View, type InputRef } from "nsh";
import { t } from "../../i18n.ts";
import { consumeNewThreadRequest, hostReady, newThreadRequests, openNewThread } from "../../store.ts";
import { Button, captionTextClass, cx, Input } from "../../ui/index.ts";
import { createCommand } from "../conversation/command.ts";
import { threadErrorText } from "./copy.ts";

/** K8's limit of a thread title, in code points (ADR-057, `THREAD_TITLE_MAX_LENGTH`). */
const TITLE_MAX = 80;

/**
 * New thread (DESIGN.md §23): the owner names a thread of the Bot, which K8 opens with no Turn (`thread.open`), and the
 * centre shows it, ready for the first message. A refusal (the Bot's open-thread limit, a title K8 refuses) shows here.
 * New Thread… (`mod+t`, DESIGN.md §25) opens the form and puts the focus in its title.
 */
export function NewThread(props: { botId: string; archived: boolean }) {
  let field: InputRef | undefined;
  cleanup(() => {
    field = undefined;
  });
  const editing = signal(false);
  const title = signal("");
  effect(() => {
    if (!consumeNewThreadRequest(newThreadRequests())) return;
    // An open form keeps its title and takes the focus; a closed one opens, and its field focuses itself.
    if (untracked(editing)) field?.focus();
    else editing.set(true);
  });
  const command = createCommand(threadErrorText);
  const trimmed = () => title().trim();
  const create = async () => {
    if (trimmed() === "" || command.busy()) return;
    if (await command.run(() => openNewThread(props.botId, trimmed()))) {
      title.set("");
      editing.set(false);
    }
  };
  return (
    <View testID="thread-new" class="gap-2 px-3">
      <If
        when={editing()}
        else={
          <View class="flex-row">
            <Button
              testID="thread-new-start"
              variant="outline"
              size="sm"
              disabled={props.archived || !hostReady()}
              onPress={() => editing.set(true)}
            >
              {t("threads.new")}
            </Button>
          </View>
        }
      >
        <View class="gap-2">
          <Input
            testID="thread-new-title"
            ref={(node) => {
              field = node;
            }}
            autoFocus
            maxLength={TITLE_MAX}
            placeholder={t("threads.newPlaceholder")}
            accessibilityLabel={t("threads.newTitle")}
            value={title()}
            disabled={command.busy()}
            onChange={(e) => title.set(e.value)}
            onSubmit={() => void create()}
          />
          <View class="flex-row gap-2">
            <Button
              testID="thread-new-create"
              size="sm"
              loading={command.busy()}
              disabled={trimmed() === "" || !hostReady()}
              onPress={() => void create()}
            >
              {t("threads.create")}
            </Button>
            <Button testID="thread-new-cancel" variant="ghost" size="sm" disabled={command.busy()} onPress={() => editing.set(false)}>
              {t("common.cancel")}
            </Button>
          </View>
        </View>
      </If>
      <If when={command.error()}>
        {(message) => (
          <View testID="thread-new-error" role="alert">
            <Text class={cx(captionTextClass(), "text-destructive")}>{message()}</Text>
          </View>
        )}
      </If>
    </View>
  );
}
