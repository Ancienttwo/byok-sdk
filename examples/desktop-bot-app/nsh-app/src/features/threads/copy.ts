import { t, tCount } from "../../i18n.ts";
import type { ThreadReason, ThreadStatus, ThreadSummary } from "../../../../src/host/threads/project.ts";
import { failureText } from "../../statusCopy.ts";
import { botName } from "../../store.ts";

/**
 * Each thread status's glyph (StatusGlyphs board, DESIGN.md §23). Only Needs you is coloured; the glyph is never read
 * alone, every row's accessible label says the status in words.
 */
export const STATUS_GLYPHS: Readonly<Record<ThreadStatus, { readonly symbol: string; readonly tone: string }>> = {
  needs_you: { symbol: "!", tone: "text-warning" },
  working: { symbol: "◐", tone: "text-muted-foreground" },
  ready_for_review: { symbol: "✓", tone: "text-success" },
  waiting: { symbol: "○", tone: "text-muted-foreground" },
  idle: { symbol: "○", tone: "text-muted-foreground" },
  resolved: { symbol: "✓", tone: "text-muted-foreground" },
};

export const statusText = (status: ThreadStatus): string => t(`threads.status.${status}`);

/** A thread's name: its title, or "Main" for the Bot's `main`. */
export const threadName = (thread: Pick<ThreadSummary, "title">): string => thread.title ?? t("threads.main");

/** A Bot's name for a reason or a card; a Bot the rail no longer lists reads as its id. */
const nameOf = (botId: string): string => botName(botId) ?? botId;

const VERDICTS = new Set(["answered", "refused", "failed", "cancelled", "expired", "abandoned"]);

/** The words of a status reason (the Host's structured reason; the UI never derives one). */
export function reasonText(reason: ThreadReason): string {
  switch (reason.kind) {
    case "question":
      return t("threads.reason.question", { question: reason.question });
    case "approval":
      return tCount("threads.reason.approval", reason.count);
    case "blocked":
      return t("threads.reason.blocked", { code: failureText(reason.code) ?? reason.code });
    case "queued":
      return t("threads.reason.queued", { title: threadName(reason.after), count: String(reason.ahead) });
    case "delegation":
      return t("threads.reason.delegation", { bot: nameOf(reason.botId) });
    case "verdict":
      return VERDICTS.has(reason.verdict) ? t(`threads.verdict.${reason.verdict}`) : reason.verdict;
  }
}

/** The status and its reason in words, such as "Needs you · Asks: Which account?". */
export function statusLine(thread: Pick<ThreadSummary, "status" | "reason">): string {
  const status = statusText(thread.status);
  return thread.reason === undefined ? status : `${status} · ${reasonText(thread.reason)}`;
}

/** A thread row's or card's accessible label: its name, its Bot when asked for, then the status and reason. */
export function threadLabel(thread: ThreadSummary, withBot: boolean): string {
  const name = threadName(thread);
  return [withBot ? `${nameOf(thread.botId)}: ${name}` : name, statusLine(thread)].join(", ");
}

export { nameOf as threadBotName };
