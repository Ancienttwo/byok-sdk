import { describe, expect, open, test } from "nsh/test";
import type { BoardView } from "../../../../src/host/conversation/types.ts";
import type { BotView, ConversationItem } from "../../../../src/host/conversation/view.ts";
import type { ThreadGroup, ThreadStatus, ThreadSummary } from "../../../../src/host/threads/project.ts";
import { mainId, mainSummary } from "./testkit.ts";

type Call = { method: string; params: any };

const MODELS = [{ id: "zai-chat", label: "ZAI Chat", runtime: "pi", mcpToolsets: true, skills: true, keyProfile: false }];

function bot(id: string, name: string, overrides: Partial<BotView> = {}): BotView {
  return {
    id, name, role: "Writes", persona: "Short.", model: "zai-chat", archived: false, state: "idle", pendingApprovals: 0,
    mainThreadId: mainId(id), ...overrides,
  };
}

// Writer delegated two pieces of work to Researcher: one runs, one asks the owner a question; an older one is resolved.
const RUNNING: ThreadSummary = {
  id: "delegation:d1", botId: "r", origin: "delegation", title: "Find sources", from: "w", status: "working", at: 3,
};
const ASKING: ThreadSummary = {
  id: "delegation:d2", botId: "r", origin: "delegation", title: "Check the quote", from: "w", status: "needs_you",
  reason: { kind: "question", question: "Which year?" }, at: 4,
};
const DONE: ThreadSummary = {
  id: "delegation:d0", botId: "r", origin: "delegation", title: "Old task", from: "w", status: "resolved",
  reason: { kind: "verdict", verdict: "answered" }, at: 1,
};
const WRITER_MAIN = mainSummary("w", {
  status: "waiting", reason: { kind: "delegation", botId: "r", threadId: RUNNING.id, count: 2 }, at: 5,
});
const RESEARCHER_MAIN = mainSummary("r");

const WRITER = bot("w", "Writer", { activity: { status: "waiting", threadId: WRITER_MAIN.id, title: null } });
const RESEARCHER = bot("r", "Researcher", {
  state: "working", activity: { status: "working", threadId: RUNNING.id, title: RUNNING.title },
});

const THREADS: Readonly<Record<string, readonly ThreadSummary[]>> = {
  w: [WRITER_MAIN],
  r: [ASKING, RUNNING, RESEARCHER_MAIN, DONE],
};

const ORDER: readonly ThreadStatus[] = ["needs_you", "working", "ready_for_review", "waiting", "idle", "resolved"];

function groups(threads: readonly ThreadSummary[]): ThreadGroup[] {
  return ORDER.flatMap((status) => {
    const members = threads.filter((thread) => thread.status === status);
    return members.length === 0 ? [] : [{ status, threads: members, total: members.length }];
  });
}

const input = (key: string, text: string): ConversationItem => ({ kind: "input", key, text, at: 1, folded: false });

/** Each thread's transcript: Writer's `main` sent the delegations, so it shows their cards. */
function items(threadId: string): readonly ConversationItem[] {
  if (threadId === WRITER_MAIN.id) {
    return [
      input("i1", "Research this for me"),
      { kind: "thread", key: "dd1", folded: false, thread: RUNNING },
      { kind: "thread", key: "dd2", folded: false, thread: ASKING },
    ];
  }
  return [input(`i-${threadId}`, "Work")];
}

/** `board.view` as the Host answers it: All leaves out idle threads; a Bot's read adds its groups and the thread. */
function view(params: { botId: string | null; threadId: string | null }): BoardView {
  const base = {
    bots: [WRITER, RESEARCHER], roles: [], models: MODELS,
    groups: groups([...THREADS.w!, ...THREADS.r!].filter((thread) => thread.status !== "idle")),
    needsYou: 1, busy: false,
  };
  if (params.botId === null) return base;
  const threads = THREADS[params.botId] ?? [];
  const thread = threads.find((candidate) => candidate.id === (params.threadId ?? mainId(params.botId!)));
  return {
    ...base,
    bot: { botId: params.botId, groups: groups(threads) },
    ...(thread === undefined
      ? {}
      : { thread: { botId: params.botId, threadId: thread.id, thread, items: items(thread.id), cancellable: [] } }),
  };
}

function shell(calls: Call[]) {
  return {
    "byok-nsh-adapter": {
      "ByokShell.start": { started: true, alreadyStarted: false, state: { state: "running", pid: 1, activeWork: 0 } },
      "ByokShell.call": (method: string, params: any) => {
        calls.push({ method, params });
        if (method === "keys.list") return [];
        if (method === "board.view") return view(params);
        if (method === "bot.memory") return { resident: null, notes: null, lastDream: null, nextDream: null };
        if (method === "activity.cards") return [];
        return null;
      },
    },
  };
}

async function openApp(calls: Call[]) {
  const app = await open("../../../App.tsx", { platform: "macos", width: 1280, height: 900, modules: shell(calls) });
  await app.waitFor("id:board-section");
  return app;
}

const lastView = (calls: Call[]) => calls.filter((call) => call.method === "board.view").at(-1)?.params;

describe("Threads (#2711, DESIGN.md §23)", () => {
  test("All opens first: the Host's groups, each row naming its Bot, status and reason; Resolved starts closed", async () => {
    const calls: Call[] = [];
    const app = await openApp(calls);
    expect(lastView(calls)).toEqual({ botId: null, threadId: null });
    expect(app.accessibility("id:shell-all")?.selected).toBe(true);
    expect(app.accessibility("id:shell-all")?.label).toBe("All, 1 needs you");
    expect(app.accessibility("id:conv-bot-w")?.selected).toBe(false);
    expect(app.shows("id:board-need-you >> text:1 needs you")).toBe(true);

    await app.waitFor("id:board-threads-needs_you");
    expect(app.accessibility("role:header[Needs you · 1]")).not.toBeNull();
    const asking = app.accessibility(`id:thread-row-${ASKING.id}`)!;
    expect(asking.role).toBe("button");
    expect(asking.label).toBe("Researcher: Check the quote, Needs you · Asks: Which year?");
    expect(app.accessibility(`id:thread-row-${WRITER_MAIN.id}`)?.label).toBe("Writer: Main, Waiting · Waiting on Researcher");
    expect(app.shows(`id:thread-row-${RUNNING.id} >> text:Researcher`)).toBe(true);
    // Idle threads stay off All.
    expect(app.shows(`id:thread-row-${RESEARCHER_MAIN.id}`)).toBe(false);

    expect(app.accessibility("id:board-threads-resolved")?.expanded).toBe(false);
    expect(app.shows(`id:thread-row-${DONE.id}`)).toBe(false);
    await app.press("id:board-threads-resolved");
    await app.waitFor(`id:thread-row-${DONE.id}`);
    expect(app.accessibility(`id:thread-row-${DONE.id}`)?.label).toBe("Researcher: Old task, Resolved · Answered");
  });

  test("a row opens its thread under its Bot: a delegation thread names who delegated it instead of a composer", async () => {
    const calls: Call[] = [];
    const app = await openApp(calls);
    await app.press(`id:thread-row-${RUNNING.id}`);
    await app.waitFor("id:conv-thread-row");
    expect(lastView(calls)).toEqual({ botId: "r", threadId: RUNNING.id });
    expect(app.accessibility("id:conv-bot-r")?.selected).toBe(true);
    expect(app.accessibility("id:shell-all")?.selected).toBe(false);
    expect(app.shows("id:conv-thread-row >> text:Find sources")).toBe(true);
    expect(app.shows("id:conv-thread-row >> text:Working")).toBe(true);
    expect(app.shows("id:conv-thread-from")).toBe(true);
    expect(app.shows("text:Writer delegated this thread. To change the work, write to Writer.")).toBe(true);
    expect(app.shows("id:conv-composer-input")).toBe(false);

    // Back to Main returns to the Bot's `main`, which takes the owner's input.
    expect(app.accessibility("id:conv-thread-back")?.label).toBe("Back to Main");
    await app.press("id:conv-thread-back");
    await app.waitFor("id:conv-composer-input");
    expect(lastView(calls)).toEqual({ botId: "r", threadId: null });
    expect(app.shows("id:conv-thread-row")).toBe(false);

    // All returns to the board.
    await app.press("id:shell-all");
    await app.waitFor("id:board-section");
    expect(lastView(calls)).toEqual({ botId: null, threadId: null });
  });

  test("a thread card in the conversation opens the target Bot's thread, and the activity pill opens the Bot's work", async () => {
    const calls: Call[] = [];
    const app = await openApp(calls);
    await app.press("id:conv-bot-w");
    await app.waitFor("id:conv-row-dd1");
    const card = app.accessibility("id:conv-row-dd1")!;
    expect(card.role).toBe("button");
    expect(card.label).toBe("Researcher: Find sources, Working");
    expect(app.accessibility("id:conv-row-dd2")?.label).toBe("Researcher: Check the quote, Needs you · Asks: Which year?");
    expect(app.accessibility("id:conv-activity-pill")?.label).toBe("Waiting · Main");

    await app.press("id:conv-row-dd2");
    await app.waitFor("id:conv-thread-row");
    expect(lastView(calls)).toEqual({ botId: "r", threadId: ASKING.id });
    expect(app.shows("id:conv-thread-row >> text:Check the quote")).toBe(true);

    expect(app.accessibility("id:conv-activity-pill")?.label).toBe("Working · Find sources");
    await app.press("id:conv-activity-pill");
    await app.waitFor("id:conv-thread-row >> text:Find sources");
    expect(lastView(calls)).toEqual({ botId: "r", threadId: RUNNING.id });
  });

  test("the right panel's Threads tab lists the Bot's groups, idle ones too, and selects the thread shown", async () => {
    const calls: Call[] = [];
    const app = await openApp(calls);
    await app.press("id:conv-bot-r");
    await app.keyboard.press("mod+alt+1");
    await app.waitFor("id:inspector-threads");
    expect(app.accessibility("id:inspector-tab-threads")?.selected).toBe(true);
    expect(app.accessibility(`id:thread-row-${RESEARCHER_MAIN.id}`)?.selected).toBe(true);
    expect(app.accessibility(`id:thread-row-${RESEARCHER_MAIN.id}`)?.label).toBe("Main, Idle");
    // The Bot's own list leaves its name out.
    expect(app.accessibility(`id:thread-row-${ASKING.id}`)?.label).toBe("Check the quote, Needs you · Asks: Which year?");

    await app.press(`id:thread-row-${RUNNING.id}`);
    await app.waitFor("id:conv-thread-row");
    await app.waitUntil(() => app.accessibility(`id:thread-row-${RUNNING.id}`)?.selected === true);
    expect(app.accessibility(`id:thread-row-${RESEARCHER_MAIN.id}`)?.selected).toBe(false);
  });

  test("keyboard: Tab reaches All's rows and Return opens one", async () => {
    const calls: Call[] = [];
    const app = await openApp(calls);
    await app.waitFor(`id:thread-row-${ASKING.id}`);
    // The sidebar's New Bot and search field, All, the two Bots, Settings, then the board: the inspector toggle and
    // the first row (Needs you).
    for (let i = 0; i < 8; i += 1) await app.keyboard.press("tab");
    await app.keyboard.press("return");
    await app.waitFor("id:conv-thread-row");
    expect(lastView(calls)).toEqual({ botId: "r", threadId: ASKING.id });
  });
});
