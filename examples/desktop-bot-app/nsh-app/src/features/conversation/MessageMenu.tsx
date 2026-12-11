import { t } from "../../i18n.ts";
import type { JSX } from "nsh";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "../../ui/index.ts";
import { plainText, replyTo } from "./messageActions.ts";

/** What a bubble's menu acts on: its thread, and the transcript's copy and delete. */
export interface MessageMenuOwner {
  readonly botId: string;
  readonly threadId: string;
  /** Puts `text` on the clipboard and says how it went; resolves `true` once the system took it. */
  copy: (text: string) => Promise<boolean>;
  /** Asks once, then takes the message out of the conversation. */
  remove: (itemKey: string) => void;
}

/**
 * A chat bubble's menu (owner 2026-12-08): a right click (Ctrl-click, Shift+F10, the Menu key, a held finger) on a
 * message offers Reply, Copy message, Copy as Markdown for a Bot's reply (an owner's message is plain text, so it has the
 * one Copy), and Delete message in red under a line.
 */
export function MessageMenu(props: {
  itemKey: string;
  text: string;
  markdown: boolean;
  owner: MessageMenuOwner;
  disabled?: boolean;
  children: JSX.Element;
}) {
  const id = (part: string) => `conv-message-${props.itemKey}-${part}`;
  return (
    <ContextMenu testID={`conv-message-${props.itemKey}`} disabled={props.disabled} trigger={props.children}>
      <ContextMenuItem
        testID={id("reply")}
        icon="reply"
        onSelect={() => replyTo({ botId: props.owner.botId, threadId: props.owner.threadId, itemKey: props.itemKey, text: props.markdown ? plainText(props.text) : props.text })}
      >
        {t("message.reply")}
      </ContextMenuItem>
      <ContextMenuItem testID={id("copy")} icon="copy" onSelect={() => void props.owner.copy(props.markdown ? plainText(props.text) : props.text)}>
        {t("message.copy")}
      </ContextMenuItem>
      <If when={props.markdown}>
        <ContextMenuItem testID={id("copy-markdown")} icon="file-text" onSelect={() => void props.owner.copy(props.text)}>
          {t("message.copyMarkdown")}
        </ContextMenuItem>
      </If>
      <ContextMenuSeparator />
      <ContextMenuItem testID={id("delete")} icon="trash-2" variant="destructive" onSelect={() => props.owner.remove(props.itemKey)}>
        {t("message.delete")}
      </ContextMenuItem>
    </ContextMenu>
  );
}
