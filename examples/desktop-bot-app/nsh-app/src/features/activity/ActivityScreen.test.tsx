import { describe, expect, open, test } from "nsh/test";
import type { ActivityCard } from "../../../../src/host/activity/cards.ts";
import type { ConversationItem } from "../../../../src/host/conversation/view.ts";
import { approvalConfirmOptions } from "./ActivityCardView.tsx";
import { mainThread } from "../threads/testkit.ts";

type Call = { method: string; params: any };
type TimelineItem = NonNullable<ActivityCard["timeline"]>["items"][number];
type ApprovalItem = NonNullable<ActivityCard["approvals"]>["items"][number];

const order = (taskId: string, offset: number) => ({ eventKeys: [], orderKey: { taskId, revision: 1, offset } });
const RETURNING_BOT = {
  id: "bot-1",
  name: "Writer",
  role: "Writes",
  persona: "Short.",
  model: "claude",
  archived: false,
  state: "idle",
  pendingApprovals: 0,
  mainThreadId: "main:bot-1",
};

function approval(overrides: Partial<ApprovalItem> = {}): ApprovalItem {
  return {
    kind: "approval",
    approvalId: "ap-1",
    lifecycle: "approval-requested",
    status: "pending",
    correlation: "unpaired-request",
    firstRevision: 3,
    sourceRevisions: [3],
    sourceEnvelopeIds: ["env-3"],
    summary: "Run the build script",
    ...overrides,
  };
}

function card(
  taskId: string,
  options: {
    items?: TimelineItem[];
    approvals?: ApprovalItem[];
    timeline?: null;
    dropped?: number;
    missing?: number;
    botId?: string;
    turnId?: string;
    startedAt?: number;
    endedAt?: number;
    summary?: Partial<ActivityCard["summary"]>;
  } = {},
): ActivityCard {
  const items = options.items ?? [{ kind: "text-activity", ...order(taskId, 0), fragments: [{ eventKey: { sourceEnvelopeId: "e", eventIndex: 0 }, text: `Working on ${taskId}` }] }];
  const pending = (options.approvals ?? []).filter((item) => item.status === "pending").length;
  return {
    taskId,
    botId: options.botId ?? RETURNING_BOT.id,
    ...(options.turnId === undefined ? {} : { turnId: options.turnId }),
    ...(options.startedAt === undefined ? {} : { startedAt: options.startedAt }),
    ...(options.endedAt === undefined ? {} : { endedAt: options.endedAt }),
    timeline:
      options.timeline === null
        ? null
        : {
            taskId,
            items,
            gaps: options.missing === undefined ? [] : [{ kind: "event", after: order(taskId, 0).orderKey, before: order(taskId, 9).orderKey, missing: options.missing }],
            dropped: options.dropped ?? 0,
          },
    approvals: options.approvals === undefined ? null : { taskId, items: options.approvals, dropped: 0 },
    summary: { tools: 0, failures: 0, pendingApprovals: pending, ...options.summary },
  };
}

/**
 * A started shell whose Host runs; `cards` answers `activity.cards`, `decide` the approve and reject calls, `items` the
 * selected Bot's conversation.
 */
function activityShell(
  calls: Call[],
  cards: () => ActivityCard[],
  decide: (method: string, params: any) => unknown = () => null,
  items: readonly ConversationItem[] = [],
  bots: readonly unknown[] = [RETURNING_BOT],
) {
  return {
    "byok-nsh-adapter": {
      "ByokShell.start": { started: true, alreadyStarted: false, state: { state: "running", pid: 1, activeWork: 0 } },
      "ByokShell.call": (method: string, params: any) => {
        calls.push({ method, params });
        if (method === "keys.list") return [];
        if (method === "board.view") {
          return {
            bots,
            roles: [],
            models: [],
            groups: [], needsYou: 0, busy: false, deviceName: "Studio Mac",
            ...(params?.botId ? mainThread(params.botId, items) : {}),
          };
        }
        if (method === "activity.cards") return cards();
        if (method === "bot.library") return { botId: params?.botId, threads: [] };
        if (method === "bot.memory") return { resident: null, notes: null, lastDream: null, nextDream: null };
        // Selecting the Bot reads its other panes too; only the decisions reach `decide`.
        return method === "activity.approve" || method === "activity.reject" ? decide(method, params) : null;
      },
    },
  };
}

async function openActivity(modules: ReturnType<typeof activityShell>) {
  const app = await open("../../../App.tsx", { platform: "macos", width: 1280, height: 900, modules });
  // The right panel's Profile tab (View › Profile Tab, mod+alt+2) shows the selected Bot's tasks under Activity.
  await app.waitFor(`id:conv-bot-${RETURNING_BOT.id}`);
  await app.press(`id:conv-bot-${RETURNING_BOT.id}`);
  await app.keyboard.press("mod+alt+2");
  return app;
}

const cardReads = (calls: Call[]) => calls.filter((call) => call.method === "activity.cards").length;
const decisions = (calls: Call[]) => calls.filter((call) => call.method === "activity.approve" || call.method === "activity.reject");
const refusal = (message: string) => Object.assign(new Error(message), { code: "method_failed" });

describe("ActivityScreen (#2461 Slice 5)", () => {
  test("the tab shows the selected Bot's cards only: Needs you over Tasks, each Task as Turn, tools, time and status (#2698)", async () => {
    const calls: Call[] = [];
    const startedAt = Date.now() - 42_000;
    const tool = (taskId: string, offset: number, state: "output-available" | "output-error") =>
      ({ kind: "tool", ...order(taskId, offset), tool: "bash", state }) as TimelineItem;
    const cards = [
      card("task-run2", { turnId: "turn-2", startedAt, approvals: [approval()], summary: { tools: 2, activeTool: "gh" } }),
      card("task-other", { botId: "bot-2", turnId: "turn-x", approvals: [approval({ approvalId: "ap-x", summary: "Deploy" })] }),
      card("task-fail", { turnId: "turn-3", items: [tool("task-fail", 0, "output-error")], summary: { tools: 1, failures: 1 } }),
      card("task-run1", { turnId: "turn-1", startedAt: startedAt - 600_000, endedAt: startedAt - 450_000, summary: { tools: 4 } }),
      card("task-old", { turnId: "turn-2", summary: { tools: 1 } }),
      card("task-cancel", { turnId: "turn-0" }),
    ];
    const items: ConversationItem[] = [
      { kind: "ended", key: "tturn-0", folded: false, end: { turnId: "turn-0", conclusion: "cancelled" } },
      { kind: "working", key: "tturn-2", turnId: "turn-2", taskId: "task-run2", deviceId: "d1", startedAt, approvals: [] },
    ];
    const other = { ...RETURNING_BOT, id: "bot-2", name: "Reviewer", pendingApprovals: 1 };
    const app = await openActivity(
      activityShell(calls, () => cards, () => null, items, [{ ...RETURNING_BOT, pendingApprovals: 1 }, other]),
    );
    await app.waitFor("id:activity-needs-task-run2");
    expect(app.shows("id:activity-needs-task-other")).toBe(false);
    expect(app.shows("id:activity-card-task-other")).toBe(false);
    expect(app.shows("text:Deploy")).toBe(false);
    expect(app.shows("id:activity-needs-you >> text:Needs you")).toBe(true);
    expect(app.shows("id:activity-needs-task-run2 >> text:1 approval pending")).toBe(true);
    expect(app.shows("id:activity-approval-task-run2-3-approve")).toBe(true);
    // The badge's number and the Needs you card's agree.
    expect(app.accessibility(`id:conv-bot-${RETURNING_BOT.id}-approvals`)?.label).toBe("1 approval pending");

    // Turns are numbered oldest first among the listed ones; a re-run keeps its Turn's number.
    expect(app.shows("id:activity-card-task-cancel >> text:Turn 1")).toBe(true);
    expect(app.shows("id:activity-card-task-old >> text:Turn 2")).toBe(true);
    expect(app.shows("id:activity-card-task-run2 >> text:Turn 2")).toBe(true);
    expect(app.shows("id:activity-card-task-run1 >> text:Turn 3")).toBe(true);
    expect(app.shows("id:activity-card-task-fail >> text:Turn 4")).toBe(true);

    expect(app.accessibility("id:activity-card-task-run2-status")?.label).toBe("Working");
    expect(app.accessibility("id:activity-card-task-fail-status")?.label).toBe("1 failed");
    expect(app.accessibility("id:activity-card-task-cancel-status")?.label).toBe("Stopped");
    expect(app.accessibility("id:activity-card-task-run1-status")?.label).toBe("Done");
    expect(app.accessibility("id:activity-card-task-old-status")?.label).toBe("Done");
    // The open task's running time and a finished task's duration come from the card's server times (#2704).
    expect(app.shows("id:activity-card-task-run2 >> text:/^2 tools · running gh · 4\\d s$/")).toBe(true);
    expect(app.shows("id:activity-card-task-run1 >> text:4 tools · took 2 min")).toBe(true);
    expect(app.shows("id:activity-card-task-old >> text:1 tool")).toBe(true);

    // The device card names the computer (#2704) and opens Settings › Device.
    expect(app.shows("id:activity-device >> text:Studio Mac")).toBe(true);
    expect(app.shows("id:activity-device >> text:Ready")).toBe(true);
    await app.press("id:activity-device-details");
    await app.waitFor("id:settings-page-device");
    expect(app.accessibility("id:settings-nav-device")?.selected).toBe(true);
  });

  test("with no Bot selected (All) the Profile tab asks for one and reads no cards", async () => {
    const calls: Call[] = [];
    const app = await open("../../../App.tsx", {
      platform: "macos",
      width: 1280,
      height: 900,
      modules: activityShell(calls, () => [card("task-a", { approvals: [approval()] })]),
    });
    await app.waitFor(`id:conv-bot-${RETURNING_BOT.id}`);
    await app.keyboard.press("mod+alt+2");
    await app.waitFor("id:inspector >> text:Select a Bot to see its details.");
    expect(app.shows("id:activity-section")).toBe(false);
    expect(app.shows("id:activity-card-task-a")).toBe(false);
  });

  test("cards load only while Activity shows, and a folded card still shows its pending approval", async () => {
    const calls: Call[] = [];
    const app = await open("../../../App.tsx", {
      platform: "macos",
      width: 1280,
      height: 900,
      modules: activityShell(calls, () => [card("task-a", { approvals: [approval()] })]),
    });
    await app.waitUntil(() => calls.some((call) => call.method === "board.view"));
    expect(cardReads(calls)).toBe(0);

    await app.waitFor(`id:conv-bot-${RETURNING_BOT.id}`);
    await app.press(`id:conv-bot-${RETURNING_BOT.id}`);
    await app.keyboard.press("mod+alt+2");
    await app.waitFor("id:activity-card-task-a");
    expect(app.accessibility("id:activity-card-task-a-toggle")?.expanded).toBe(false);
    expect(app.shows("text:Working on task-a")).toBe(false);
    expect(app.shows("text:Run the build script")).toBe(true);
    expect(app.accessibility("id:activity-approval-task-a-3-status")?.label).toBe("Pending");
    expect(app.shows("id:activity-approval-task-a-3-approve")).toBe(true);
    expect(app.shows("id:activity-approval-task-a-3-reject")).toBe(true);

    await app.press("id:activity-card-task-a-toggle");
    await app.waitFor("text:Working on task-a");

    await app.keyboard.press("mod+alt+1");
    await app.waitFor("id:activity-section", { state: "gone" });
    await app.keyboard.press("mod+,");
    await app.wait(50);
    expect(cardReads(calls)).toBe(1);
  });

  test("Approve and Reject ask first: cancel and Escape send nothing, a confirmed decision goes out and reloads the cards", async () => {
    const calls: Call[] = [];
    const app = await openActivity(activityShell(calls, () => [card("task-a", { approvals: [approval()] })]));
    await app.waitFor("id:activity-approval-task-a-3-approve");

    app.onDialog(() => null);
    await app.press("id:activity-approval-task-a-3-approve");
    app.onDialog((dialog) => (dialog.buttons.includes("Cancel") ? "Cancel" : null));
    await app.press("id:activity-approval-task-a-3-reject");
    await app.wait(50);
    expect(app.dialogs().map((dialog) => dialog.title)).toEqual(["Approve this request?", "Reject this request?"]);
    expect(app.dialogs()[0].buttons).toEqual(["Cancel", "Approve"]);
    // No "default" action (an omitted role is one): Cancel, listed first, takes the alert's initial focus, so a held
    // Enter or Space cannot confirm. The headless dialog does not expose roles, so the options are checked directly.
    for (const kind of ["approve", "reject"] as const) {
      const actions = approvalConfirmOptions(kind, "Run the build script", "task-a").actions;
      expect(actions.map((action) => [action.id, action.role])).toEqual([
        ["cancel", "cancel"],
        [kind, "destructive"],
      ]);
    }
    expect(decisions(calls)).toEqual([]);
    expect(cardReads(calls)).toBe(1);

    app.onDialog(() => "Reject");
    await app.press("id:activity-approval-task-a-3-reject");
    await app.waitUntil(() => cardReads(calls) === 2);
    app.onDialog(() => "Approve");
    await app.press("id:activity-approval-task-a-3-approve");
    await app.waitUntil(() => cardReads(calls) === 3);
    expect(decisions(calls)).toEqual([
      { method: "activity.reject", params: { taskId: "task-a", approvalId: "ap-1" } },
      { method: "activity.approve", params: { taskId: "task-a", approvalId: "ap-1" } },
    ]);
    expect(app.shows("id:activity-approval-task-a-3-error")).toBe(false);
  });

  test("a stale approval decided by the other entry shows the refusal and the decided card", async () => {
    const calls: Call[] = [];
    let decided = false;
    const app = await openActivity(
      activityShell(
        calls,
        () => [card("task-a", { approvals: [decided ? approval({ status: "approved", decision: "approve", resolvedBy: "local" }) : approval()] })],
        () => {
          decided = true;
          throw Object.assign(new Error("The approval was already resolved"), { code: "StaleApprovalError" });
        },
      ),
    );
    app.onDialog(() => "Approve");
    await app.press("id:activity-approval-task-a-3-approve");
    await app.waitFor("id:activity-approval-task-a-3-error");
    expect(app.accessibility("id:activity-approval-task-a-3-error")?.role).toBe("alert");
    expect(app.shows("text:The operation failed.")).toBe(true);
    expect(app.shows("text:The approval was already resolved")).toBe(false);
    await app.waitUntil(() => app.accessibility("id:activity-approval-task-a-3-status")?.label === "Approved");
    expect(app.shows("text:(by local)")).toBe(true);
    expect(app.shows("id:activity-approval-task-a-3-approve")).toBe(false);
    expect(cardReads(calls)).toBe(2);
  });

  test("a recycled cell showing another task keeps no state of the previous card", async () => {
    const calls: Call[] = [];
    let shown = "a";
    const app = await openActivity(
      activityShell(
        calls,
        () =>
          shown === "a"
            ? [card("task-a", { approvals: [approval()] })]
            : [card("task-b", { approvals: [approval({ approvalId: "ap-b", summary: "Deploy" })] })],
        (method, params) => {
          shown = params.taskId === "task-a" ? "b" : "a";
          if (params.taskId === "task-a") throw refusal("Host busy");
          return null;
        },
      ),
    );
    app.onDialog(() => "Approve");
    await app.press("id:activity-card-task-a-toggle");
    await app.waitFor("text:Working on task-a");
    await app.press("id:activity-approval-task-a-3-approve");

    await app.waitFor("id:activity-card-task-b");
    expect(app.shows("id:activity-card-task-a")).toBe(false);
    expect(app.accessibility("id:activity-card-task-b-toggle")?.expanded).toBe(false);
    expect(app.shows("text:Working on task-b")).toBe(false);
    expect(app.shows("text:The operation failed.")).toBe(false);
    expect(app.shows("text:Deploy")).toBe(true);

    await app.press("id:activity-approval-task-b-3-approve");
    await app.waitFor("id:activity-card-task-a");
    expect(app.accessibility("id:activity-card-task-a-toggle")?.expanded).toBe(true);
    expect(app.shows("text:Working on task-a")).toBe(true);
    expect(app.shows("text:The operation failed.")).toBe(true);
  });

  test("the card renders all seven timeline kinds, lost events, an empty timeline, and an unanswerable approval", async () => {
    const calls: Call[] = [];
    const items: TimelineItem[] = [
      { kind: "text-activity", ...order("task-a", 0), fragments: [{ eventKey: { sourceEnvelopeId: "e", eventIndex: 0 }, text: "Hello " }, { eventKey: { sourceEnvelopeId: "e", eventIndex: 1 }, text: "world" }] },
      { kind: "tool", ...order("task-a", 1), tool: "bash", state: "output-available" },
      { kind: "artifact", ...order("task-a", 2), name: "report.md", contentType: "text/markdown" },
      { kind: "usage", ...order("task-a", 3), totalTokens: 42 },
      { kind: "error", ...order("task-a", 4), message: "boom" },
      { kind: "boundary", ...order("task-a", 5) },
      { kind: "unknown", ...order("task-a", 6), eventType: "custom.thing", classification: "unknown-event" },
    ];
    const app = await openActivity(
      activityShell(calls, () => [
        card("task-a", { items, dropped: 2, missing: 3 }),
        card("task-b", { timeline: null, approvals: [approval({ approvalId: undefined, summary: undefined })] }),
      ]),
    );
    await app.press("id:activity-card-task-a-toggle");
    await app.waitFor("text:Hello world");
    for (const text of [
      "bash: ✓ Completed",
      "Artifact report.md (text/markdown)",
      "Usage: 42 tokens",
      "✕ Activity failed",
      "—",
      "Unrecognized event custom.thing",
      "Earlier events no longer retained: 5.",
    ]) {
      expect(app.shows(`text:${text}`)).toBe(true);
    }
    for (const kind of ["text-activity", "tool", "artifact", "usage", "error", "boundary", "unknown"]) {
      expect(app.count(`id:activity-item-task-a-${kind}`)).toBe(1);
    }

    await app.press("id:activity-card-task-b-toggle");
    await app.waitFor("text:No activity retained for this task.");
    expect(app.shows("text:Approval request")).toBe(true);
    expect(app.accessibility("id:activity-approval-task-b-3-no-id")?.role).toBe("alert");
    expect(app.shows("id:activity-approval-task-b-3-approve")).toBe(false);
    expect(app.shows("id:activity-approval-task-b-3-reject")).toBe(false);
  });

  test("a failed activity.cards shows an alert with Retry and no stale cards", async () => {
    const calls: Call[] = [];
    let fail = false;
    const app = await openActivity(
      activityShell(
        calls,
        () => {
          if (fail) throw refusal("Host busy");
          return [card("task-a", { approvals: [approval()] })];
        },
        () => {
          fail = true;
          return null;
        },
      ),
    );
    app.onDialog(() => "Approve");
    await app.press("id:activity-approval-task-a-3-approve");
    await app.waitFor("id:activity-error");
    expect(app.accessibility("id:activity-error")?.role).toBe("alert");
    expect(app.shows("text:Activity unavailable: The operation failed.")).toBe(true);
    expect(app.texts().join(" ")).not.toContain("Host busy");
    expect(app.shows("id:activity-card-task-a")).toBe(false);

    fail = false;
    await app.press("id:activity-retry");
    await app.waitFor("id:activity-error", { state: "gone" });
    await app.waitFor("id:activity-card-task-a");
    expect(cardReads(calls)).toBe(3);
  });
});
