import { formatDate, formatNumber, t, tCount } from "../../i18n.ts";
import type { ThreadRefusalCode } from "../../../../src/bridge/domains/thread.ts";
import type { ThreadReason, ThreadStatus, ThreadSummary } from "../../../../src/host/threads/project.ts";
import { errorText, failureText } from "../../statusCopy.ts";
import { botName } from "../../store.ts";
import { actionReasonText } from "../effects/copy.ts";
import type { IconName } from "../../ui/index.ts";

/**
 * Each thread status's icon and its status token (DESIGN.md §23, `src/ui/README.md` § Thread status): done is green,
 * needs you amber, working a turning spinner, waiting and idle muted. The icon is never read alone: every row's
 * accessible label says the status in words.
 */
export const STATUS_ICONS: Readonly<Record<ThreadStatus, { readonly icon: IconName; readonly tone: string }>> = {
  needs_you: { icon: "circle-alert", tone: "text-status-attention" },
  working: { icon: "loader-circle", tone: "text-status-working" },
  ready_for_review: { icon: "circle-dot", tone: "text-status-review" },
  waiting: { icon: "circle-pause", tone: "text-status-idle" },
  idle: { icon: "circle-dashed", tone: "text-status-idle" },
  resolved: { icon: "circle-check", tone: "text-status-review" },
};

export const statusText = (status: ThreadStatus): string => t(`threads.status.${status}`);

/** A thread's name: its title, or "Main" for the Bot's `main`. */
export const threadName = (thread: Pick<ThreadSummary, "title">): string => thread.title ?? t("threads.main");

/** A Bot's name for a reason or a card; a Bot the rail no longer lists reads as its id. */
const nameOf = (botId: string): string => botName(botId) ?? botId;

/** What a queued thread waits behind: another thread of the Bot, the Bot's dream, or nothing K8 names. */
function queueText(reason: Extract<ThreadReason, { kind: "queued" }>): string {
  const ahead = formatNumber(reason.ahead);
  if (reason.after === null) return t("threads.reason.queued", { ahead });
  if (reason.after.kind === "dream") return t("threads.reason.queuedDream", { ahead });
  return t("threads.reason.queuedAfter", { title: threadName(reason.after), ahead });
}

/** The words of a status reason (the Host's structured reason, from K8; the UI never derives one). */
export function reasonText(reason: ThreadReason): string {
  switch (reason.kind) {
    case "question":
      return t("threads.reason.question", { question: reason.question });
    case "card":
      return t("threads.reason.card");
    case "action":
      return actionReasonText(reason);
    case "blocked":
      return t("threads.reason.blocked", { code: failureText(reason.code) ?? reason.code });
    case "queued":
      return queueText(reason);
    case "batch":
      return t("threads.reason.batch");
    case "delegation":
      return reason.count > 1
        ? t("threads.reason.delegations", { bot: nameOf(reason.botId), count: formatNumber(reason.count - 1) })
        : t("threads.reason.delegation", { bot: nameOf(reason.botId) });
    case "scheduled":
      return t("threads.reason.scheduled", { at: formatDate(reason.nextRunAt) });
    case "watch":
      if (reason.state === "paused") return t("threads.reason.watchPaused");
      if (reason.health !== undefined && reason.health !== "ok") return t(`watch.health.${reason.health}`);
      if (reason.nextCheckAt !== undefined) return t("threads.reason.nextCheck", { at: formatDate(reason.nextCheckAt) });
      return reason.lastCheckedAt === undefined
        ? t("threads.reason.watching")
        : t("threads.reason.checked", { at: formatDate(reason.lastCheckedAt) });
  }
}

/** The reason's words, else the model's status note: K8 gives a note only when no structural reason applies. */
export function detailText(thread: Pick<ThreadSummary, "reason" | "note">): string | undefined {
  return thread.reason === undefined ? thread.note : reasonText(thread.reason);
}

/**
 * The status, its reason or note, and pending tool approvals, such as "Working · 2 approvals pending". Approvals are a
 * fact of the thread's running work beside its status, never a status of their own.
 */
export function statusLine(thread: Pick<ThreadSummary, "status" | "reason" | "note" | "approvals">): string {
  const parts = [statusText(thread.status)];
  const detail = detailText(thread);
  if (detail !== undefined) parts.push(detail);
  if (thread.approvals > 0) parts.push(tCount("threads.approvals", thread.approvals));
  return parts.join(" · ");
}

/** The leading code of K8's thread refusal (`thread_closed: ...`), which the Host answers as `invalid_params`. */
const REFUSAL_KEYS: Readonly<Record<ThreadRefusalCode, string>> = {
  thread_not_found: "threads.refusal.thread_not_found",
  thread_closed: "threads.refusal.thread_closed",
  thread_open: "threads.refusal.thread_open",
  main_thread: "threads.refusal.main_thread",
  routine_open: "threads.refusal.routine_open",
  invalid_title: "threads.refusal.invalid_title",
  thread_bot_mismatch: "threads.refusal.thread_not_found",
  message_not_found: "threads.refusal.message_not_found",
  content_mismatch: "threads.refusal.message_not_found",
  not_forwardable: "threads.refusal.not_forwardable",
  invalid_emoji: "threads.refusal.invalid_emoji",
  reaction_limit: "threads.refusal.reaction_limit",
  thread_budget_exhausted: "threads.refusal.thread_budget_exhausted",
  bot_thread_limit: "threads.refusal.bot_thread_limit",
  watch_open: "threads.refusal.watch_open",
};

/** K8's refusal of a thread command or input in words; a code this renderer does not know reads as a failed command. */
export function refusalText(code: string): string {
  return Object.hasOwn(REFUSAL_KEYS, code) ? t(REFUSAL_KEYS[code as ThreadRefusalCode]) : errorText("method_failed");
}

/** A thread command's failure in words: K8's refusal when the Host answered one, else the bridge error's text. */
export function threadErrorText(error: { readonly code: string; readonly message: string }): string {
  const code = error.code === "invalid_params" ? /^([a-z_]+): /.exec(error.message)?.[1] : undefined;
  return code !== undefined && Object.hasOwn(REFUSAL_KEYS, code) ? refusalText(code) : errorText(error.code);
}

type Progress = NonNullable<ThreadSummary["progress"]>;

/** The Bot's todo progress as drawn: "done/total" (#2751). */
export const progressText = (progress: Progress): string => `${formatNumber(progress.done)}/${formatNumber(progress.total)}`;

/** The Bot's todo progress in words, for a screen reader: "3 of 6 steps done". */
export const progressLabel = (progress: Progress): string =>
  t("threads.progress", { done: formatNumber(progress.done), total: formatNumber(progress.total) });

/** A thread row's or card's accessible label: its name, its Bot when asked for, the status and reason, then its progress. */
export function threadLabel(thread: ThreadSummary, withBot: boolean): string {
  const name = threadName(thread);
  return [withBot ? `${nameOf(thread.botId)}: ${name}` : name, statusLine(thread),
    ...(thread.progress === undefined ? [] : [progressLabel(thread.progress)])].join(", ");
}

export { nameOf as threadBotName };
