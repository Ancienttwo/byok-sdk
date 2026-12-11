import { t } from "../../i18n.ts";
import { cleanup, effect, keymap, resource, signal, Text, untracked, View, type InputRef } from "nsh";
import { shortcutLabel } from "../../desktop.ts";
import { headerCommand, openSettings, openThread, readSkills, sendMessage, setComposerFocused, stopSelectedTurn } from "../../store.ts";
import { threadErrorText } from "../threads/copy.ts";
import { clearComposerFill, clearReply, composerFill, quoteSnippet, replyDraft, replyRequests, withQuote } from "./messageActions.ts";
import { matchSkills, matchThreads, slashQuery, threadQuery, type MentionTarget } from "../threads/mention.ts";
import { createCommand } from "./command.ts";
import { ComposerModelPicker, ComposerPlusMenu, type SkillOption } from "./ComposerTools.tsx";
import { Button, Icon, InputGroupTextarea, Kbd, trackOverlay, type IconName } from "../../ui/index.ts";
import { cn } from "../../ui/utils.tsx";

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
  /** The Bot's name (the placeholder "回复 Captain…"), its own model (what its main runs on without an override) and its skills. */
  bot: { readonly name: string; readonly model: string; readonly skills?: readonly string[] };
}

/** One row of the list over the field: a thread `@` sends to, or a skill `/` starts the message with. */
type Completion =
  | { readonly kind: "thread"; readonly start: number; readonly items: readonly MentionTarget[] }
  | { readonly kind: "skill"; readonly start: number; readonly items: readonly SkillOption[] };

/** The keys the completion list takes from the field while it shows (DESIGN.md §25). */
const COMPLETION_KEYS = ["up", "down", "enter", "tab", "escape"] as const;

/**
 * The message box (owner 2026-12-07, boards P-Chat / P-ComposerPlus / P-ComposerSlash / P-ComposerAt): a wide rounded
 * surface with the field on top and one row under it, + at the left (a file, a folder, the Bot's tools and skills), the
 * model and 思考深度 at the right, then the one square button: Send while no Turn runs, Stop while one does. Return sends
 * (also while a Turn runs: the message waits behind it), Shift-Return adds a line; Stop, like Escape, cancels the oldest
 * open Turn through the store's `stopSelectedTurn`. A send keeps its action id until it succeeds, so a retry of the same
 * text to the same thread is the same command to the Host; editing the text or the target starts a new one.
 *
 * `@` completes the Bot's other open threads (DESIGN.md §25): choosing one makes it the message's target, shown above the
 * field as a pill, and the message goes straight to that thread while the centre stays where it is. `/` (or the + menu)
 * picks one of the Bot's skills: it shows as a pill too, and the message is sent starting with `/<skill name>`, which the AI
 * reads as "use this skill".
 */
export function Composer(props: ComposerProps) {
  let field: InputRef | undefined;
  const text = signal("");
  const focused = signal(false);
  const target = signal<MentionTarget | null>(null);
  const skill = signal<SkillOption | null>(null);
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
  const setDraftSkill = (next: SkillOption | null) => {
    draftRevision += 1;
    skill.set(next);
  };
  const command = createCommand(threadErrorText);
  cleanup(() => {
    setComposerFocused(false);
    field = undefined;
  });
  const disabled = () => props.archived || !props.hostRunning;
  const running = () => props.cancellable.length > 0 && !props.archived;
  // A bubble's Reply quotes its message above this thread's field and puts the caret here.
  const reply = () => replyDraft(props.botId, props.threadId);
  effect(() => {
    if (replyRequests() > 0 && reply() !== null) untracked(() => field?.focus());
  });
  // A starter task (DESIGN.md §31) replaces the draft and puts the caret here; the owner still sends it.
  effect(() => {
    const fill = composerFill(props.botId, props.threadId);
    if (fill === null) return;
    untracked(() => {
      draftRevision += 1;
      text.set(fill.text);
      clearComposerFill(fill);
      field?.focus();
    });
  });
  const stopping = () => headerCommand().running === "stop";

  // The Bot's skills, read the first time `/` or the + menu asks for them, and again when the library changes.
  const skillsWanted = signal(false);
  const library = resource(() => (skillsWanted() && props.hostRunning ? props.botId : false), async () => await readSkills());
  const skills = (): readonly SkillOption[] | undefined => {
    const view = library();
    if (view === undefined) return library.error() === undefined ? undefined : [];
    const own = new Set(props.bot.skills ?? []);
    return view.skills.flatMap((entry) => (entry.status === "verified" && own.has(entry.id)
      ? [{ id: entry.id, name: entry.name, description: entry.description }] : []));
  };
  const completion = (): Completion | null => {
    if (disabled() || dismissedAt() === text()) return null;
    const slash = slashQuery(text());
    if (slash !== null) {
      untracked(() => {
        if (!skillsWanted()) skillsWanted.set(true);
      });
      return { kind: "skill", start: slash.start, items: matchSkills(skills() ?? [], slash.query) };
    }
    const at = threadQuery(text());
    return at === null ? null : { kind: "thread", start: at.start, items: matchThreads(props.mentionTargets, at.query) };
  };
  const matches = () => completion()?.items ?? [];
  const slashing = () => focused() && completion()?.kind === "skill";
  // `@` always answers, even with nothing to pick, so the user sees what `@` is for (owner 2026-12-08). With no thread
  // to offer, only a bare `@` does: typing on means the `@` was just text.
  const mentioning = () => focused() && completion()?.kind === "thread"
    && (props.mentionTargets.length > 0 || threadQuery(text())?.query === "");
  const completing = () => focused() && matches().length > 0;
  const notice = signal<{ text: string; error: boolean } | null>(null);
  trackOverlay(completing);
  effect(() => {
    // A new list starts at its first row.
    matches();
    untracked(() => highlight.set(0));
  });

  const choose = (index: number) => {
    const current = completion();
    if (current === null) return;
    if (current.kind === "thread") {
      setDraftTarget(current.items[index]!);
      sentTo.set(null);
      text.set(text().slice(0, current.start));
    } else {
      // The `/query` becomes the pill; the rest of the text stays.
      setDraftSkill(current.items[index]!);
      text.set(text().slice(0, current.start).trimEnd());
    }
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
      enter: () => choose(highlight()),
      tab: () => choose(highlight()),
      escape: () => dismissedAt.set(text()),
    };
    const unbind = keymap.bind(handlers, { when: "always", overFocused: true });
    cleanup(unbind);
  });
  // A list with nothing to pick still closes with Escape; Return sends as usual.
  effect(() => {
    if (completing() || !(slashing() || mentioning())) return;
    const unbind = keymap.bind({ escape: () => dismissedAt.set(text()) }, { when: "always", overFocused: true });
    cleanup(unbind);
  });

  /** The message as sent: a chosen skill leads it as `/<name>`. */
  const message = () => {
    const picked = skill();
    if (picked === null) return text();
    return text() === "" ? `/${picked.name}` : `/${picked.name} ${text()}`;
  };
  const send = async () => {
    const to = target();
    const quoted = reply();
    const revision = draftRevision;
    const threadId = to?.threadId ?? props.threadId;
    const typed = text();
    const outgoing = quoted === null ? message() : withQuote(quoted, message());
    const current = pending();
    const action =
      current !== null && current.text === outgoing && current.threadId === threadId
        ? current
        : { actionId: crypto.randomUUID(), text: outgoing, threadId };
    pending.set(action);
    const sent = await command.run(() =>
      sendMessage({ actionId: action.actionId, botId: props.botId, threadId: action.threadId, text: action.text }),
    );
    if (sent) {
      pending.set(null);
      // The field stays editable during a slow send: text typed since then is a new message, not the one sent.
      if (text() === typed) {
        text.set("");
      }
      if (quoted !== null) clearReply(quoted);
      // Only the draft that was sent loses its pills: ones chosen since then stay.
      if (draftRevision === revision) {
        target.set(null);
        skill.set(null);
      }
      if (to !== null) sentTo.set(to);
    }
  };
  const trySend = () => {
    if (completing()) return;
    if (sendable() && !command.busy() && !disabled()) {
      void send();
    }
  };
  const placeholder = () => {
    if (props.archived) return t("conversation.archivedPlaceholder");
    if (!props.hostRunning) return t("conversation.hostOffline");
    const to = target();
    if (to !== null) return t("conversation.messageThread", { thread: to.name });
    return t("composer.placeholder", { bot: props.bot.name });
  };
  const keys = () => ({ send: shortcutLabel("enter"), newline: shortcutLabel("shift+enter"), stop: shortcutLabel("escape") });
  const fieldHint = () => {
    if (completing()) {
      return completion()?.kind === "skill"
        ? t("composer.skills.hint", { up: shortcutLabel("up"), down: shortcutLabel("down"), choose: shortcutLabel("enter") })
        : t("conversation.mention.hint", { up: shortcutLabel("up"), down: shortcutLabel("down"), choose: shortcutLabel("enter") });
    }
    return running() ? t("conversation.composerHintRunning", keys()) : t("conversation.composerHint", keys());
  };
  const sendable = () => text() !== "" || skill() !== null;
  return (
    <View class="gap-1.5">
      <If when={focused() && (completing() || slashing() || mentioning())}>
        <View
          testID={completion()?.kind === "skill" ? "conv-skill-list" : "conv-mention-list"}
          role="list"
          accessibilityLabel={completion()?.kind === "skill" ? t("composer.skills.list") : t("conversation.mention.list")}
          accessibilityLiveRegion="polite"
          class="gap-0.5 self-start w-full max-w-md rounded-2xl border border-border bg-popover p-1.5 shadow-md"
        >
          <Text class="px-2.5 pt-1 pb-1 text-xs text-muted-foreground">
            {completion()?.kind === "skill" ? t("composer.skills.title") : t("composer.threads.title")}
          </Text>
          <Each of={matches() as readonly (MentionTarget | SkillOption)[]} key={(row) => ("threadId" in row ? row.threadId : row.id)}>
            {(row, index) => {
              const thread = () => ("threadId" in row() ? (row() as MentionTarget) : null);
              const skill = () => ("threadId" in row() ? null : (row() as SkillOption));
              return (
                <View
                  testID={thread() !== null ? `conv-mention-${thread()!.threadId}` : `conv-skill-${skill()!.id}`}
                  role="button"
                  accessible
                  focusable
                  accessibilityLabel={thread() !== null
                    ? t("conversation.mention.option", { thread: thread()!.name })
                    : t("composer.skills.option", { skill: skill()!.name })}
                  accessibilityState={{ selected: index() === highlight() }}
                  onPress={() => choose(index())}
                  class={cn("min-h-9 flex-row items-center gap-2.5 rounded-lg px-2.5 py-1.5 hover:bg-accent", index() === highlight() && "bg-accent")}
                >
                  <Icon name={thread() !== null ? "message-square" : "sparkles"} class="text-muted-foreground" />
                  <Text class="text-sm text-popover-foreground">{thread()?.name ?? skill()!.name}</Text>
                  <Text class="min-w-0 flex-1 text-sm text-muted-foreground line-clamp-1">
                    {thread() !== null ? t("composer.threads.hint") : skill()!.description}
                  </Text>
                </View>
              );
            }}
          </Each>
          <If when={completion()?.kind === "thread" && matches().length === 0}>
            <Text testID="conv-mention-empty" class="px-2.5 py-1.5 text-sm text-muted-foreground">
              {props.mentionTargets.length === 0 ? t("composer.threads.none") : t("composer.threads.noMatch")}
            </Text>
          </If>
          <If when={completion()?.kind === "skill" && matches().length === 0}>
            <Text testID="conv-skill-empty" class="px-2.5 py-1.5 text-sm text-muted-foreground">
              {skills() === undefined ? t("composer.skills.loading") : t("composer.skills.none")}
            </Text>
          </If>
          <View class="flex-row items-center gap-1.5 border-t border-border mt-1 px-2.5 pt-2 pb-1">
            <If when={matches().length > 0}>
              <Kbd>{shortcutLabel("up")}</Kbd>
              <Kbd>{shortcutLabel("down")}</Kbd>
              <Text class="text-xs text-muted-foreground">{t("composer.list.move")}</Text>
              <Kbd>{shortcutLabel("enter")}</Kbd>
              <Text class="text-xs text-muted-foreground">{t("composer.list.choose")}</Text>
            </If>
            <If when={matches().length === 0}>
              <Kbd>{shortcutLabel("escape")}</Kbd>
              <Text class="text-xs text-muted-foreground">{t("composer.list.close")}</Text>
            </If>
            <If when={completion()?.kind === "skill"}>
              <Button testID="conv-skill-library" variant="link" size="xs" onPress={() => openSettings("skills")}>
                {t("composer.skills.more")}
              </Button>
            </If>
          </View>
        </View>
      </If>
      <If when={reply()}>
        {(quoted) => (
          <View testID="conv-composer-reply" class="mx-2 flex-row items-center gap-2 rounded-lg border-l-2 border-primary bg-muted px-3 py-1.5">
            <Icon name="reply" class="text-muted-foreground" />
            <View class="min-w-0 flex-1">
              <Text class="text-xs font-medium text-foreground">{t("message.replyingTo")}</Text>
              <Text class="text-xs text-muted-foreground line-clamp-1">{quoteSnippet(quoted().text)}</Text>
            </View>
            <Button
              variant="ghost"
              testID="conv-composer-reply-clear"
              size="icon-sm"
              accessibilityLabel={t("message.replyClear")}
              onPress={() => {
                clearReply(quoted());
                field?.focus();
              }}
            >
              <Icon name="x" />
            </Button>
          </View>
        )}
      </If>
      <View
        testID="conv-composer"
        class={cn("min-w-0 rounded-3xl border border-border bg-card pb-2 shadow-sm", disabled() && "opacity-60")}
      >
        {/* What @ and / chose are pills inside the field (owner 2026-12-08: a pill is a chosen option). */}
        <If when={target() !== null || skill() !== null}>
          <View class="flex-row flex-wrap gap-1.5 px-3 pt-3">
            <If when={target()}>
              {(to) => (
                <ComposerPill
                  testID="conv-composer-target"
                  icon="message-square"
                  label={to().name}
                  clearLabel={t("conversation.mention.clear", { thread: to().name })}
                  onClear={() => {
                    setDraftTarget(null);
                    field?.focus();
                  }}
                />
              )}
            </If>
            <If when={skill()}>
              {(picked) => (
                <ComposerPill
                  testID="conv-composer-skill"
                  icon="sparkles"
                  label={picked().name}
                  clearLabel={t("composer.skills.clear", { skill: picked().name })}
                  onClear={() => {
                    setDraftSkill(null);
                    field?.focus();
                  }}
                />
              )}
            </If>
          </View>
        </If>
        <InputGroupTextarea
          testID="conv-composer-input"
          ref={(node) => {
            field = node;
          }}
          class="px-4 pt-3.5 text-base"
          accessibilityLabel={target() === null ? t("conversation.message") : t("conversation.messageThread", { thread: target()!.name })}
          accessibilityHint={fieldHint()}
          placeholder={placeholder()}
          value={text()}
          disabled={disabled()}
          submitBehavior="submit"
          onChange={(e) => {
            draftRevision += 1;
            text.set(e.value);
            if (e.value !== "") {
              sentTo.set(null);
              notice.set(null);
            }
          }}
          onSubmit={trySend}
          onKeyPress={(e) => {
            // Backspace in an empty field takes the last pill away, as it would a character before the caret.
            if (e.key !== "Backspace" || text() !== "") return;
            if (skill() !== null) setDraftSkill(null);
            else if (target() !== null) setDraftTarget(null);
          }}
          onFocus={() => {
            focused.set(true);
            setComposerFocused(true, props.threadId);
          }}
          onBlur={() => {
            focused.set(false);
            setComposerFocused(false);
          }}
        />
        <View class="flex-row items-center gap-1 px-2.5">
          <ComposerPlusMenu
            botId={props.botId}
            disabled={disabled()}
            skills={skills()}
            onOpen={() => skillsWanted.set(true)}
            onSkill={(picked) => {
              setDraftSkill(picked);
              field?.focus();
            }}
            onAdded={(kind) => notice.set({ text: t(kind === "file" ? "composer.plus.fileAdded" : "composer.plus.folderAdded"), error: false })}
            onError={(message) => notice.set({ text: message, error: true })}
          />
          <View class="flex-1" />
          <ComposerModelPicker botId={props.botId} botName={props.bot.name} botModel={props.bot.model} disabled={disabled()} />
          {/* One button whose role follows the Turn, so a keyboard focus on it stays across the swap. */}
          <Button
            testID="conv-send-stop"
            variant={running() || sendable() ? "default" : "secondary"}
            size="icon-sm"
            accessibilityLabel={running() ? t("conversation.stop") : t("conversation.send")}
            accessibilityHint={running() ? keys().stop : keys().send}
            loading={running() ? stopping() : command.busy()}
            disabled={running() ? !props.hostRunning || headerCommand().running !== null : disabled() || !sendable()}
            onPress={() => (running() ? void stopSelectedTurn(props.threadId) : trySend())}
            class="rounded-xl ml-1"
          >
            <Icon name={running() ? "square" : "arrow-up"} />
          </Button>
        </View>
      </View>
      <If when={command.error()}>
        <View role="alert" testID="conv-composer-error" class="px-4">
          <Text class="text-xs text-destructive">{command.error()}</Text>
        </View>
      </If>
      <If when={notice()}>
        {(current) => (
          <View testID="conv-composer-notice" role={current().error ? "alert" : undefined} accessibilityLiveRegion="polite" class="px-4">
            <Text class={current().error ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>{current().text}</Text>
          </View>
        )}
      </If>
      <View accessibilityLiveRegion="polite">
        <If when={sentTo()}>
          {(to) => (
            <View testID="conv-composer-sent" class="flex-row items-center gap-1 px-4">
              <Text class="text-xs text-muted-foreground">{t("conversation.mention.sent", { thread: to().name })}</Text>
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

/** A chosen option inside the field: its icon, its name and ✕ to drop it. */
function ComposerPill(props: { testID: string; icon: IconName; label: string; clearLabel: string; onClear: () => void }) {
  return (
    <View testID={props.testID} class="flex-row items-center gap-1.5 rounded-full border border-border bg-background py-1 pl-3 pr-1">
      <Icon name={props.icon} class="text-muted-foreground" />
      <Text class="text-sm text-foreground line-clamp-1">{props.label}</Text>
      <Button variant="ghost" testID={`${props.testID}-clear`} size="icon-xs" class="rounded-full" accessibilityLabel={props.clearLabel} onPress={props.onClear}>
        <Icon name="x" />
      </Button>
    </View>
  );
}
