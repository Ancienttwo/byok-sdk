import { t } from "../../i18n.ts";
import { cleanup, effect, keymap, signal, Text, untracked, View, type InputRef } from "nsh";
import { shortcutLabel } from "../../desktop.ts";
import { headerCommand, openThread, sendMessage, setComposerFocused, stopSelectedTurn } from "../../store.ts";
import { threadErrorText } from "../threads/copy.ts";
import { matchThreads, threadQuery, type MentionTarget } from "../threads/mention.ts";
import { createCommand } from "./command.ts";
import { Badge, Button, Icon, InputGroup, InputGroupAddon, InputGroupTextarea, Item, ItemContent, ItemTitle, cn, trackOverlay } from "../../ui/index.ts";

export interface ComposerProps {
  botId: string;
  /** The open thread shown: the message goes here unless the owner `@`s another one. */
  threadId: string;
  /** The Bot's other open threads, most recent first: what `@` completes (DESIGN.md §25). */
  mentionTargets: readonly MentionTarget[];
  /** Open Turns, oldest first: the oldest is the one running, later ones wait behind it. */
  cancellable: readonly string[];
  /** The Bot is archived. */
  archived: boolean;
  /** The Host runs: commands can reach it. */
  hostRunning: boolean;
}

/** The keys the completion list takes from the field while it shows (DESIGN.md §25). */
const COMPLETION_KEYS = ["up", "down", "enter", "tab", "escape"] as const;

/**
 * The message field and its one round button (DESIGN.md §17): Send while no Turn runs, Stop while one does. Return sends
 * (also while a Turn runs: the message waits behind it), Shift-Return adds a line; Stop, like Escape, cancels the oldest
 * open Turn through the store's `stopSelectedTurn`. A send keeps its action id until it succeeds, so a retry of the same
 * text to the same thread is the same command to the Host; editing the text or the target starts a new one.
 *
 * `@` completes the Bot's other open threads (DESIGN.md §25): choosing one makes it the message's target, shown above the
 * field, and the message goes straight to that thread while the centre stays where it is.
 */
export function Composer(props: ComposerProps) {
  let field: InputRef | undefined;
  const text = signal("");
  const focused = signal(false);
  const target = signal<MentionTarget | null>(null);
  const sentTo = signal<MentionTarget | null>(null);
  const highlight = signal(0);
  /** The text an Escape closed the list at: it stays closed until the text changes. */
  const dismissedAt = signal<string | null>(null);
  const pending = signal<{ actionId: string; text: string; threadId: string } | null>(null);
  /** Counts each change of the draft (its text or target), so a send that ends late leaves a newer draft alone. */
  let draftRevision = 0;
  const setDraftTarget = (next: MentionTarget | null) => {
    draftRevision += 1;
    target.set(next);
  };
  const command = createCommand(threadErrorText);
  cleanup(() => {
    setComposerFocused(false);
    field = undefined;
  });
  const disabled = () => props.archived || !props.hostRunning;
  const running = () => props.cancellable.length > 0 && !props.archived;
  const stopping = () => headerCommand().running === "stop";

  const query = () => (disabled() || dismissedAt() === text() ? null : threadQuery(text()));
  const matches = () => {
    const current = query();
    return current === null ? [] : matchThreads(props.mentionTargets, current.query);
  };
  const completing = () => focused() && matches().length > 0;
  trackOverlay(completing);
  effect(() => {
    // A new list starts at its first row.
    matches();
    untracked(() => highlight.set(0));
  });

  const choose = (chosen: MentionTarget) => {
    const current = query();
    if (current === null) return;
    setDraftTarget(chosen);
    sentTo.set(null);
    text.set(text().slice(0, current.start));
    field?.focus();
  };
  const move = (step: number) => {
    const count = matches().length;
    highlight.set((highlight() + step + count) % count);
  };
  // While the list shows, its keys come before the field's own (Return chooses instead of sending).
  effect(() => {
    if (!completing()) return;
    const handlers: Record<(typeof COMPLETION_KEYS)[number], () => void> = {
      up: () => move(-1),
      down: () => move(1),
      enter: () => choose(matches()[highlight()]!),
      tab: () => choose(matches()[highlight()]!),
      escape: () => dismissedAt.set(text()),
    };
    const unbind = keymap.bind(handlers, { when: "always", overFocused: true });
    cleanup(unbind);
  });

  const send = async () => {
    const to = target();
    const revision = draftRevision;
    const threadId = to?.threadId ?? props.threadId;
    const current = pending();
    const action =
      current !== null && current.text === text() && current.threadId === threadId
        ? current
        : { actionId: crypto.randomUUID(), text: text(), threadId };
    pending.set(action);
    const sent = await command.run(() =>
      sendMessage({ actionId: action.actionId, botId: props.botId, threadId: action.threadId, text: action.text }),
    );
    if (sent) {
      pending.set(null);
      // The field stays editable during a slow send: text typed since then is a new message, not the one sent.
      if (text() === action.text) {
        text.set("");
      }
      // Only the draft that was sent loses its target: one chosen since then keeps it.
      if (to !== null && draftRevision === revision) {
        target.set(null);
      }
      if (to !== null) sentTo.set(to);
    }
  };
  const trySend = () => {
    if (completing()) return;
    if (text() !== "" && !command.busy() && !disabled()) {
      void send();
    }
  };
  const placeholder = () => {
    if (props.archived) return t("conversation.archivedPlaceholder");
    if (!props.hostRunning) return t("conversation.hostOffline");
    const to = target();
    if (to !== null) return t("conversation.messageThread", { thread: to.name });
    return props.mentionTargets.length > 0 ? t("conversation.messageOrMention") : t("conversation.message");
  };
  const keys = () => ({ send: shortcutLabel("enter"), newline: shortcutLabel("shift+enter"), stop: shortcutLabel("escape") });
  const completionHint = () =>
    completing() ? t("conversation.mention.hint", { up: shortcutLabel("up"), down: shortcutLabel("down"), choose: shortcutLabel("enter") }) : undefined;
  return (
    <View class="gap-1.5">
      <If when={completing()}>
        <View
          testID="conv-mention-list"
          role="list"
          accessibilityLabel={t("conversation.mention.list")}
          accessibilityLiveRegion="polite"
          class="gap-0.5 px-1"
        >
          <Each of={matches()} key={(candidate) => candidate.threadId}>
            {(candidate, index) => (
              <Item
                size="sm"
                testID={`conv-mention-${candidate().threadId}`}
                selected={index() === highlight()}
                accessibilityLabel={t("conversation.mention.option", { thread: candidate().name })}
                onPress={() => choose(candidate())}
                class="px-3 py-2"
              >
                <ItemContent class="gap-0.5">
                  <ItemTitle>{candidate().name}</ItemTitle>
                </ItemContent>
              </Item>
            )}
          </Each>
        </View>
      </If>
      <If when={target()}>
        {(to) => (
          <View testID="conv-composer-target" class="flex-row items-center gap-1 px-2">
            <Badge variant="default">{t("conversation.mention.to", { thread: to().name })}</Badge>
            <Button
              variant="ghost"
              testID="conv-composer-target-clear"
              size="icon-sm"
              accessibilityLabel={t("conversation.mention.clear", { thread: to().name })}
              onPress={() => {
                setDraftTarget(null);
                field?.focus();
              }}
            >
              <Icon name="x" />
            </Button>
          </View>
        )}
      </If>
      <InputGroup class="rounded-2xl" disabled={disabled()}>
        <InputGroupTextarea
          testID="conv-composer-input"
          ref={(node) => {
            field = node;
          }}
          accessibilityLabel={target() === null ? t("conversation.message") : t("conversation.messageThread", { thread: target()!.name })}
          accessibilityHint={completionHint()}
          placeholder={placeholder()}
          value={text()}
          disabled={disabled()}
          submitBehavior="submit"
          onChange={(e) => {
            draftRevision += 1;
            text.set(e.value);
            if (e.value !== "") sentTo.set(null);
          }}
          onSubmit={trySend}
          onKeyPress={(e) => {
            // Backspace in an empty field takes the target away, as it would a character before the caret.
            if (e.key === "Backspace" && text() === "" && target() !== null) setDraftTarget(null);
          }}
          onFocus={() => {
            focused.set(true);
            setComposerFocused(true);
          }}
          onBlur={() => {
            focused.set(false);
            setComposerFocused(false);
          }}
        />
        <InputGroupAddon>
          <Text testID="conv-composer-hint" class="min-w-0 flex-1 text-xs text-muted-foreground line-clamp-1">
            {running() ? t("conversation.composerHintRunning", keys()) : t("conversation.composerHint", keys())}
          </Text>
          {/* One button whose role follows the Turn, so a keyboard focus on it stays across the swap. */}
          <Button
            testID="conv-send-stop"
            variant={running() ? "secondary" : "default"}
            size="icon-sm"
            accessibilityLabel={running() ? t("conversation.stop") : t("conversation.send")}
            accessibilityHint={running() ? keys().stop : keys().send}
            loading={running() ? stopping() : command.busy()}
            disabled={running() ? !props.hostRunning || headerCommand().running !== null : disabled() || text() === ""}
            onPress={() => (running() ? void stopSelectedTurn() : trySend())}
            class="rounded-full"
          >
            <Icon name={running() ? "square" : "arrow-up"} />
          </Button>
        </InputGroupAddon>
      </InputGroup>
      <If when={command.error()}>
        <View role="alert" testID="conv-composer-error" class="px-4">
          <Text class={cn("text-xs", "text-destructive")}>{command.error()}</Text>
        </View>
      </If>
      <View accessibilityLiveRegion="polite">
        <If when={sentTo()}>
          {(to) => (
            <View testID="conv-composer-sent" class="flex-row items-center gap-1 px-4">
              <Text class={cn("text-xs", "text-muted-foreground")}>{t("conversation.mention.sent", { thread: to().name })}</Text>
              <Button
                testID="conv-composer-sent-open"
                variant="link"
                size="sm"
                onPress={() => openThread(props.botId, to().threadId)}
              >
                {t("threads.open")}
              </Button>
            </View>
          )}
        </If>
      </View>
    </View>
  );
}
