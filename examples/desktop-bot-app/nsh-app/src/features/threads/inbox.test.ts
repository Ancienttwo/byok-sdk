import { expect, test } from "nsh/test";
import type { ThreadSummary } from "../../../../src/host/threads/project.ts";
import { inboxEntries, STALL_MS } from "./Inbox.tsx";
import { starterPage } from "../conversation/Starters.tsx";

const working = (id: string, at: number, extra: Partial<ThreadSummary> = {}): ThreadSummary => ({
  id, botId: "w", origin: "owner", title: id, state: "open", status: "working", approvals: [], at, ...extra,
});

test("a working thread quiet for 30 minutes may be stuck; one waiting on an approval is not, and a new row resets it (owner 2026-12-11)", () => {
  const now = 10 * STALL_MS;
  const entries = inboxEntries([
    working("quiet", now - STALL_MS),
    working("busy", now - STALL_MS + 1),
    working("approving", now - 2 * STALL_MS, { approvals: [{ taskId: "k", approvalId: "a", undoability: "unknown" }] }),
  ], now);
  expect(entries.map((entry) => [entry.kind, entry.key])).toEqual([["stalled", `squiet:${now - STALL_MS}`], ["approval", "ak:a"]]);
});

test("starter tasks show three at a time and wrap round", () => {
  const tasks = ["a", "b", "c", "d", "e", "f", "g"];
  expect(starterPage(tasks, 0)).toEqual(["a", "b", "c"]);
  expect(starterPage(tasks, 2)).toEqual(["g", "a", "b"]);
  expect(starterPage(["a", "b"], 5)).toEqual(["a", "b"]);
});
