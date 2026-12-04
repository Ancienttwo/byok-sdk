/**
 * Test helpers for `board.view` answers (#2711): a Bot's `main` thread as the Host returns it. Only tests import this.
 */
import type { ConversationItem, ThreadView } from "../../../../src/host/conversation/view.ts";
import type { ThreadSummary } from "../../../../src/host/threads/project.ts";

export const mainId = (botId: string): string => `main:${botId}`;

export function mainSummary(botId: string, overrides: Partial<ThreadSummary> = {}): ThreadSummary {
  return { id: mainId(botId), botId, origin: "main", title: null, state: "open", status: "idle", approvals: 0, at: 0, ...overrides };
}

/** The `bot` and `thread` fields of a `board.view` answer for a Bot's `main`. */
export function mainThread(
  botId: string,
  items: readonly ConversationItem[] = [],
  cancellable: readonly string[] = [],
): { bot: { botId: string; groups: [] }; thread: ThreadView } {
  return {
    bot: { botId, groups: [] },
    thread: { botId, threadId: mainId(botId), thread: mainSummary(botId), items, cancellable, forwardTargets: [] },
  };
}
