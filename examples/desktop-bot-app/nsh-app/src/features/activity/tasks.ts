import { formatNumber, t, tCount } from "../../i18n.ts";
import type { ActivityCard } from "../../../../src/host/activity/cards.ts";
import type { ConversationItem } from "../../../../src/host/conversation/view.ts";

/** A task's status in the inspector's Tasks list (DESIGN.md §17). Only `failures` and `failed` need the reader. */
export type TaskStatus = "working" | "failures" | "failed" | "stopped" | "ended" | "done";

const STATUS_GLYPHS: Readonly<Record<TaskStatus, { symbol: string; tone: string }>> = {
  working: { symbol: "◐", tone: "text-muted-foreground" },
  failures: { symbol: "▲", tone: "text-destructive" },
  failed: { symbol: "▲", tone: "text-destructive" },
  stopped: { symbol: "■", tone: "text-muted-foreground" },
  ended: { symbol: "■", tone: "text-muted-foreground" },
  done: { symbol: "✓", tone: "text-muted-foreground" },
};

/** One card of the selected Bot as the Tasks list shows it. */
export interface BotTask {
  readonly card: ActivityCard;
  /** The Turn's number among the Turns the list shows, oldest first; null for a task that runs no Turn. */
  readonly turn: number | null;
  readonly status: TaskStatus;
  /** When the task's open Turn started, epoch ms: its `working` item says so. */
  readonly startedAt?: number;
}

/** How an ended Turn's conclusion reads in the Tasks list. */
function endedStatus(conclusion: string): TaskStatus {
  if (conclusion === "no_reply") return "done";
  if (conclusion === "failed") return "failed";
  if (conclusion === "cancelled" || conclusion === "superseded") return "stopped";
  return "ended";
}

/**
 * The Tasks list of one Bot: its cards (newest first, as `activity.cards` lists them), each with its Turn's number and
 * status. `items` is that Bot's conversation: a `working` item names the task its open Turn runs now, an `ended` item
 * how a Turn ended. A Turn run again keeps its number; its earlier generations are no longer the working one.
 */
export function botTasks(cards: readonly ActivityCard[], items: readonly ConversationItem[]): BotTask[] {
  const turns = new Map<string, number>();
  for (const card of [...cards].reverse()) {
    if (card.turnId !== undefined && !turns.has(card.turnId)) turns.set(card.turnId, turns.size + 1);
  }
  const working = new Map<string, number | undefined>();
  const ended = new Map<string, string>();
  for (const item of items) {
    if (item.kind === "working" && item.taskId !== undefined) working.set(item.taskId, item.startedAt);
    if (item.kind === "ended") ended.set(item.end.turnId, item.end.conclusion);
  }
  return cards.map((card) => {
    const turn = card.turnId === undefined ? null : (turns.get(card.turnId) ?? null);
    const conclusion = card.turnId === undefined ? undefined : ended.get(card.turnId);
    const startedAt = working.get(card.taskId);
    const status: TaskStatus =
      working.has(card.taskId) || card.summary.activeTool !== undefined
        ? "working"
        : card.summary.failures > 0
          ? "failures"
          : conclusion === undefined
            ? "done"
            : endedStatus(conclusion);
    return { card, turn, status, ...(startedAt === undefined ? {} : { startedAt }) };
  });
}

/** The task's title: `Turn n`, or `Task` for one that runs no Turn. */
export function taskTitle(task: BotTask): string {
  return task.turn === null ? t("activity.task.untitled") : t("activity.task.turn", { n: formatNumber(task.turn) });
}

/** How long ago `startedAt` was, in whole seconds, minutes or hours. */
export function elapsedText(startedAt: number, now: number = Date.now()): string {
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  if (seconds < 60) return t("activity.task.seconds", { count: formatNumber(seconds) });
  if (seconds < 3600) return t("activity.task.minutes", { count: formatNumber(Math.floor(seconds / 60)) });
  return t("activity.task.hours", { count: formatNumber(Math.floor(seconds / 3600)) });
}

/** The line under the title: the tool count, the tool running now, and how long the open Turn has run. */
export function taskMeta(task: BotTask, now: number = Date.now()): string {
  const parts = [tCount("activity.task.tools", task.card.summary.tools)];
  if (task.card.summary.activeTool !== undefined) parts.push(t("activity.running", { tool: task.card.summary.activeTool }));
  if (task.status === "working" && task.startedAt !== undefined) parts.push(elapsedText(task.startedAt, now));
  return parts.join(" · ");
}

/** The status glyph, its tone and its label; the label is always read out, so the status never relies on color. */
export function taskStatus(task: BotTask): { symbol: string; tone: string; label: string } {
  const label =
    task.status === "failures"
      ? t("activity.failures", { count: formatNumber(task.card.summary.failures) })
      : t(`activity.task.status.${task.status}`);
  return { ...STATUS_GLYPHS[task.status], label };
}
