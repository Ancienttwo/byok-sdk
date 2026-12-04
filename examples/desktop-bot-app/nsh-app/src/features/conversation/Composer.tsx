import { t } from "../../i18n.ts";
import { cleanup, signal, Text, View } from "nsh";
import { shortcutLabel } from "../../desktop.ts";
import { headerCommand, sendMessage, setComposerFocused, stopSelectedTurn } from "../../store.ts";
import { captionTextClass, cx, IconButton, Textarea } from "../../ui/index.ts";
import { threadErrorText } from "../threads/copy.ts";
import { createCommand } from "./command.ts";

export interface ComposerProps {
  botId: string;
  /** The open thread the message goes to. */
  threadId: string;
  /** Open Turns, oldest first: the oldest is the one running, later ones wait behind it. */
  cancellable: readonly string[];
  /** The Bot is archived. */
  archived: boolean;
  /** The Host runs: commands can reach it. */
  hostRunning: boolean;
}

/**
 * The message field and its one round button (DESIGN.md §17): Send while no Turn runs, Stop while one does. Return sends
 * (also while a Turn runs: the message waits behind it), Shift-Return adds a line; Stop, like Escape, cancels the oldest
 * open Turn through the store's `stopSelectedTurn`. A send keeps its action id until it succeeds, so a retry of the same
 * text is the same command to the Host; editing the text starts a new one.
 */
export function Composer(props: ComposerProps) {
  const text = signal("");
  const pending = signal<{ actionId: string; text: string } | null>(null);
  const command = createCommand(threadErrorText);
  cleanup(() => setComposerFocused(false));
  const disabled = () => props.archived || !props.hostRunning;
  const running = () => props.cancellable.length > 0 && !props.archived;
  const stopping = () => headerCommand().running === "stop";
  const send = async () => {
    const current = pending();
    const action = current !== null && current.text === text() ? current : { actionId: crypto.randomUUID(), text: text() };
    pending.set(action);
    const sent = await command.run(() =>
      sendMessage({ actionId: action.actionId, botId: props.botId, threadId: props.threadId, text: action.text }),
    );
    if (sent) {
      pending.set(null);
      // The field stays editable during a slow send: text typed since then is a new message, not the one sent.
      if (text() === action.text) {
        text.set("");
      }
    }
  };
  const trySend = () => {
    if (text() !== "" && !command.busy() && !disabled()) {
      void send();
    }
  };
  const placeholder = () =>
    props.archived ? t("conversation.archivedPlaceholder") : props.hostRunning ? t("conversation.message") : t("conversation.hostOffline");
  const keys = () => ({ send: shortcutLabel("enter"), newline: shortcutLabel("shift+enter"), stop: shortcutLabel("escape") });
  return (
    <View class="gap-1.5">
      <View class="flex-row items-end gap-2">
        <View class="flex-1 min-w-0">
          <Textarea
            testID="conv-composer-input"
            variant="composer"
            accessibilityLabel={t("conversation.message")}
            placeholder={placeholder()}
            value={text()}
            disabled={disabled()}
            submitBehavior="submit"
            onChange={(e) => text.set(e.value)}
            onSubmit={trySend}
            onFocus={() => setComposerFocused(true)}
            onBlur={() => setComposerFocused(false)}
          />
        </View>
        <View class="pb-2.5">
          {/* One button whose role follows the Turn, so a keyboard focus on it stays across the swap. */}
          <IconButton
            testID="conv-send-stop"
            icon={running() ? "stop" : "send"}
            variant={running() ? "secondary" : "primary"}
            size="lg"
            round
            accessibilityLabel={running() ? t("conversation.stop") : t("conversation.send")}
            accessibilityHint={running() ? keys().stop : keys().send}
            loading={running() ? stopping() : command.busy()}
            disabled={running() ? !props.hostRunning || headerCommand().running !== null : disabled() || text() === ""}
            onPress={() => (running() ? void stopSelectedTurn() : trySend())}
          />
        </View>
      </View>
      <If when={command.error()}>
        <View role="alert" testID="conv-composer-error" class="px-4">
          <Text class={cx(captionTextClass(), "text-destructive")}>{command.error()}</Text>
        </View>
      </If>
      <Text testID="conv-composer-hint" class={cx(captionTextClass(), "px-4 text-muted-foreground")}>
        {running() ? t("conversation.composerHintRunning", keys()) : t("conversation.composerHint", keys())}
      </Text>
    </View>
  );
}
