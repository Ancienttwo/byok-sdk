import { t } from "../../i18n.ts";
import { signal, Text, View, type JSX } from "nsh";
import { ContextMenu as BaseContextMenu } from "nsh/base";
import {
  closeReactionPopover, hostReady, reactionPopover, reactItem, setReactionPopover,
} from "../../store.ts";
import { cx, focusRingClass, IconButton, MenuItem, MOTION_CLASSES, Popover } from "../../ui/index.ts";
import { trackOverlay } from "../../ui/overlays.ts";
import { popoverSurfaceClass, radiusClass } from "../../ui/tokens.ts";
import type { Command } from "./command.ts";

/**
 * The reactions offered (#2751). NSH's `EmojiPicker` is left out until `nsh test`'s runner links it (DESIGN.md §28).
 */
export const QUICK_REACTIONS = [
  { emoji: "👍", name: "like" },
  { emoji: "❤️", name: "love" },
  { emoji: "⚠️", name: "warning" },
  { emoji: "🎉", name: "celebrate" },
  { emoji: "👀", name: "looking" },
] as const;

/** Where a reaction of this thread goes (`thread.react`) and the command that sends it; one command for the transcript. */
export interface Reacting {
  readonly botId: string;
  readonly threadId: string;
  readonly command: Command;
}

/** A row's message as the reaction controls need it: its key, the owner's reactions, and whether K8 still holds it. */
export interface Reactable {
  readonly key: string;
  readonly reactions: readonly string[];
  readonly reactable: boolean;
}

/** An emoji's words for a screen reader: the quick ones by name, any other as itself. */
function reactionName(emoji: string): string {
  const quick = QUICK_REACTIONS.find((entry) => entry.emoji === emoji);
  return quick === undefined ? emoji : t(`conversation.reaction.name.${quick.name}`);
}

/** Adds the reaction, or takes it away when the owner already has it (K8's `set_reaction` is an idempotent toggle). */
function toggle(reacting: Reacting, item: Reactable, emoji: string): void {
  const on = !item.reactions.includes(emoji);
  closeReactionPopover();
  void reacting.command.run(() =>
    reactItem({ botId: reacting.botId, threadId: reacting.threadId, itemKey: item.key, emoji, on }),
  );
}

/**
 * A message row that opens the reaction menu on a secondary click, a held finger or Shift+F10 (DESIGN.md §28). The menu
 * lists the reactions, checked when the owner has one; choosing it again takes it away. A message K8 no longer holds has
 * no menu.
 */
export function ReactionContextMenu(props: { item: () => Reactable; reacting: Reacting; children: JSX.Element }) {
  const shown = signal(false);
  trackOverlay(() => shown());
  return (
    <BaseContextMenu
      testID={`conv-react-menu-${props.item().key}`}
      onOpenChange={(event) => shown.set(event.open)}
      disabled={!props.item().reactable || !hostReady()}
      offset={6}
      popupClass={cx(popoverSurfaceClass(), "min-w-44 p-1 gap-0.5", MOTION_CLASSES.popupTransition)}
      popupStartingClass={MOTION_CLASSES.popupStarting}
      popupEndingClass={MOTION_CLASSES.popupEnding}
      trigger={props.children}
    >
      <Each of={[...QUICK_REACTIONS]} key={(entry) => entry.name}>
        {(entry) => (
          <MenuItem
            testID={`conv-react-menu-${props.item().key}-${entry().name}`}
            label={`${entry().emoji}  ${reactionName(entry().emoji)}`}
            checked={props.item().reactions.includes(entry().emoji)}
            onSelect={() => toggle(props.reacting, props.item(), entry().emoji)}
          />
        )}
      </Each>
    </BaseContextMenu>
  );
}

/** The React button beside Forward: a popover with the reactions in a row. */
export function ReactionButton(props: { item: () => Reactable; reacting: Reacting }) {
  const key = () => props.item().key;
  return (
    <Popover
      testID={`conv-react-${key()}`}
      open={reactionPopover() === key()}
      placement="top"
      align="start"
      onOpenChange={(next) => (next ? setReactionPopover(key()) : closeReactionPopover())}
      trigger={
        <IconButton
          testID={`conv-react-${key()}-open`}
          icon="reaction"
          size="sm"
          accessibilityLabel={t("conversation.reaction.add")}
          disabled={props.reacting.command.busy() || !hostReady()}
        />
      }
    >
      <View role="toolbar" accessibilityLabel={t("conversation.reaction.add")} class="flex-row items-center gap-1">
        <Each of={[...QUICK_REACTIONS]} key={(entry) => entry.name}>
          {(entry) => {
            const chosen = () => props.item().reactions.includes(entry().emoji);
            return (
              <View
                testID={`conv-react-${key()}-${entry().name}`}
                accessible
                role="button"
                focusable
                accessibilityLabel={reactionName(entry().emoji)}
                accessibilityState={{ selected: chosen() }}
                onPress={() => toggle(props.reacting, props.item(), entry().emoji)}
                class={cx(
                  "size-9 items-center justify-center hover:bg-accent active:scale-[0.95] motion-reduce:active:scale-100",
                  radiusClass("inner"),
                  chosen() ? "bg-badge-primary" : "",
                  MOTION_CLASSES.interactiveColor,
                  focusRingClass(),
                )}
              >
                <Text class="text-xl leading-none">{entry().emoji}</Text>
              </View>
            );
          }}
        </Each>
      </View>
    </Popover>
  );
}

/**
 * The owner's reactions under a message: one pill each, in K8's order. Pressing a pill takes the reaction away. K8
 * drops a message's reactions with its Turn, so a message it no longer holds has none.
 */
export function ReactionPills(props: { item: () => Reactable; reacting: Reacting; align: "start" | "end" }) {
  const pressable = () => props.item().reactable && !props.reacting.command.busy() && hostReady();
  return (
    <If when={props.item().reactions.length > 0}>
      <View
        testID={`conv-reactions-${props.item().key}`}
        role="list"
        accessibilityLabel={t("conversation.reaction.yours")}
        class={cx("flex-row flex-wrap gap-1", props.align === "end" ? "justify-end" : "justify-start")}
      >
        <Each of={[...props.item().reactions]} key={(emoji) => emoji}>
          {(emoji) => (
            <View
              testID={`conv-reactions-${props.item().key}-${emoji()}`}
              accessible
              role="button"
              focusable={props.item().reactable}
              accessibilityState={{ disabled: !pressable() }}
              accessibilityLabel={t("conversation.reaction.remove", { reaction: reactionName(emoji()) })}
              onPress={() => { if (pressable()) toggle(props.reacting, props.item(), emoji()); }}
              class={cx(
                "h-6 px-2 flex-row items-center rounded-full bg-badge-primary hover:opacity-80 active:opacity-60",
                MOTION_CLASSES.interactiveColor,
                focusRingClass(),
              )}
            >
              <Text class="text-sm leading-none">{emoji()}</Text>
            </View>
          )}
        </Each>
      </View>
    </If>
  );
}
