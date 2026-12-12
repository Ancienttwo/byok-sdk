import type { ConversationItem } from "../../../../src/host/conversation/view.ts";

/** A task (thread) a conversation knows by name: one it handed out, or one that reported to it. */
export interface TaskRef {
  readonly botId: string;
  readonly threadId: string;
  readonly title: string;
}

const SCHEME = "byok-task:";

/** The tasks a transcript's own rows name, longest title first so a longer title wins over one it contains. */
export function transcriptTasks(botId: string, items: readonly ConversationItem[]): TaskRef[] {
  const byId = new Map<string, TaskRef>();
  for (const item of items) {
    if (item.kind === "threads") {
      for (const thread of item.threads) {
        if (thread.title !== null) byId.set(thread.id, { botId: thread.botId, threadId: thread.id, title: thread.title });
      }
    } else if (item.kind === "prompt") {
      for (const report of item.reports ?? []) byId.set(report.threadId, { botId, threadId: report.threadId, title: report.title });
    }
  }
  return [...byId.values()].filter((task) => task.title.trim().length >= 2).sort((a, b) => b.title.length - a.title.length);
}

/** Code spans, fenced blocks, links and images: Markdown a task name inside must not be rewritten in. */
const PROTECTED = /```[\s\S]*?```|`[^`\n]*`|!?\[[^\]\n]*\]\([^)\n]*\)/g;

const escapeLabel = (title: string) => title.replace(/[\\[\]]/g, (mark) => `\\${mark}`);
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The reply with each named task as a link (owner 2026-12-12, Claude Projects style): a press opens that task. Text in
 * code and in links the Bot wrote stays as written.
 */
export function linkTasks(markdown: string, tasks: readonly TaskRef[]): string {
  if (tasks.length === 0) return markdown;
  const pattern = new RegExp(tasks.map((task) => escapeRegExp(task.title)).join("|"), "g");
  const byTitle = new Map(tasks.map((task) => [task.title, task]));
  const link = (plain: string) =>
    plain.replace(pattern, (title) => {
      const task = byTitle.get(title)!;
      return `[${escapeLabel(title)}](${SCHEME}${encodeURIComponent(task.botId)}/${encodeURIComponent(task.threadId)})`;
    });
  let out = "";
  let last = 0;
  for (const match of markdown.matchAll(PROTECTED)) {
    out += link(markdown.slice(last, match.index)) + match[0];
    last = match.index + match[0].length;
  }
  return out + link(markdown.slice(last));
}

/** The task a pressed link names, or null for any other link. */
export function taskOfLink(url: string): { botId: string; threadId: string } | null {
  if (!url.startsWith(SCHEME)) return null;
  const [botId, threadId, ...rest] = url.slice(SCHEME.length).split("/");
  if (botId === undefined || threadId === undefined || rest.length > 0) return null;
  return { botId: decodeURIComponent(botId), threadId: decodeURIComponent(threadId) };
}
