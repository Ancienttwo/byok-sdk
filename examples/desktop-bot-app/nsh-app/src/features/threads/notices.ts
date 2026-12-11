import { t } from "../../i18n.ts";
import type { ThreadSummary } from "../../../../src/host/threads/project.ts";
import type { AskNotice } from "../../desktop.ts";
import { threadBotName, threadName } from "./copy.ts";
import { inboxEntries } from "./Inbox.tsx";
import { snoozedUntil } from "./snooze.ts";

/**
 * What the inbox asks of the owner, as system notifications may say it (ADR-0069 D2, DESIGN.md §32): the Bot and the
 * thread as the title, the kind of ask as the body; never the question, the card or the approval text. A snoozed ask
 * stays quiet.
 */
export function askNotices(threads: readonly ThreadSummary[], now: number = Date.now()): AskNotice[] {
  return inboxEntries(threads, now)
    .filter((entry) => snoozedUntil(entry.key) === undefined)
    .map((entry) => ({
      key: entry.key,
      botId: entry.thread.botId,
      threadId: entry.thread.id,
      title: `${threadBotName(entry.thread.botId)} · ${threadName(entry.thread)}`,
      body: t(`notify.body.${entry.kind}`),
    }));
}
