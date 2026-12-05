import { describe, expect, open, test } from "nsh/test";
import type { BotAutonomyView } from "../../../../src/host/autonomy/view.ts";
import type { RoutineView } from "../../../../src/host/routines/view.ts";
import { mainThread } from "../threads/testkit.ts";

type Call = { method: string; params: any };

const WRITER = {
  id: "writer", name: "Writer", role: "Writes", persona: "Short.", model: "claude", archived: false, state: "idle", pendingApprovals: 0,
  mainThreadId: "main:writer",
};
const READER = { ...WRITER, id: "reader", name: "Reader", mainThreadId: "main:reader" };
const NEXT = Date.UTC(2026, 11, 5, 9, 0);

function routine(overrides: Partial<RoutineView> = {}): RoutineView {
  return {
    id: "routine-1", botId: "writer", threadId: "routine:writer:routine-1", title: "Summarise the news", prompt: "Summarise the news",
    schedule: { minute: 0, hour: 9, daysOfWeek: ["wed", "mon"], tz: "UTC" }, lifecycle: "active", nextRunAt: NEXT, ...overrides,
  };
}

function profileShell(calls: Call[], routines: () => RoutineView[], autonomy: () => BotAutonomyView) {
  return {
    "byok-nsh-adapter": {
      "ByokShell.start": { started: true, alreadyStarted: false, state: { state: "running", pid: 1, activeWork: 0 } },
      "ByokShell.call": (method: string, params: any) => {
        calls.push({ method, params });
        if (method === "keys.list") return [];
        if (method === "board.view") {
          return { bots: [WRITER, READER], roles: [], models: [], groups: [], needsYou: 0, busy: false, ...(params?.botId ? mainThread(params.botId) : {}) };
        }
        if (method === "activity.cards") return [];
        if (method === "bot.library") return { botId: params?.botId, threads: [] };
        if (method === "bot.memory") return { resident: null, notes: null, lastDream: null, nextDream: null };
        if (method === "routine.list") return routines();
        if (method === "bot.autonomy") return autonomy();
        if (method === "room.list") return [];
        return null;
      },
    },
  };
}

async function openProfile(modules: ReturnType<typeof profileShell>) {
  const app = await open("../../../App.tsx", { platform: "macos", width: 1280, height: 900, modules });
  await app.waitFor("id:conv-bot-writer");
  await app.press("id:conv-bot-writer");
  await app.keyboard.press("mod+alt+2");
  return app;
}

describe("Profile › Activity: Scheduled, Suggested and Act on its own (#2713)", () => {
  test("Scheduled lists the Bot's routines; Pause, Resume and a confirmed End reach the Host; a row opens its thread", async () => {
    const calls: Call[] = [];
    let lifecycle: RoutineView["lifecycle"] = "active";
    const shell = profileShell(calls, () => [routine({ lifecycle, nextRunAt: lifecycle === "paused" ? null : NEXT })],
      () => ({ autonomy: "auto", suggested: [] }));
    const call = shell["byok-nsh-adapter"]["ByokShell.call"];
    shell["byok-nsh-adapter"]["ByokShell.call"] = (method: string, params: any) => {
      if (method === "routine.setLifecycle" && params.lifecycle !== "completed") lifecycle = params.lifecycle;
      return call(method, params);
    };
    const app = await openProfile(shell);
    await app.waitFor("id:activity-routine-routine-1");
    expect(app.shows("id:activity-scheduled >> text:Scheduled")).toBe(true);
    expect(app.shows("id:activity-routine-routine-1 >> text:Summarise the news")).toBe(true);
    expect(app.shows("id:activity-routine-routine-1 >> text:Mon & Wed at 9:00 AM (UTC)")).toBe(true);
    expect(app.shows("id:activity-routine-routine-1 >> text:/^Next run /")).toBe(true);

    await app.press("id:activity-routine-routine-1-pause");
    await app.waitFor("id:activity-routine-routine-1-resume");
    expect(app.shows("id:activity-routine-routine-1 >> text:Paused")).toBe(true);
    await app.press("id:activity-routine-routine-1-resume");
    await app.waitFor("id:activity-routine-routine-1-pause");

    app.onDialog(() => "Cancel");
    await app.press("id:activity-routine-routine-1-end");
    app.onDialog(() => "End");
    await app.press("id:activity-routine-routine-1-end");
    await app.waitUntil(() => calls.some((entry) => entry.method === "routine.setLifecycle" && entry.params.lifecycle === "completed"));
    expect(calls.filter((entry) => entry.method === "routine.setLifecycle").map((entry) => entry.params.lifecycle)).toEqual([
      "paused", "active", "completed",
    ]);

    await app.press("id:activity-routine-routine-1-open");
    await app.waitUntil(() => calls.some((entry) => entry.method === "board.view" && entry.params.threadId === "routine:writer:routine-1"));
  });

  test("an observing Bot's suggestions list what it would have done; the switch turns autonomy on", async () => {
    const calls: Call[] = [];
    let autonomy: BotAutonomyView["autonomy"] = "observe";
    const shell = profileShell(calls, () => [], () => ({
      autonomy,
      suggested: [
        { id: "w2", turnId: "t2", at: Date.now(), action: "delegate", to: "reader", title: "Check sources" },
        { id: "w1", turnId: "t1", at: Date.now() - 1000, action: "create_routine", prompt: "Summarise the news\nShort", schedule: { minute: 30, hour: 8, tz: "UTC" } },
      ],
    }));
    const call = shell["byok-nsh-adapter"]["ByokShell.call"];
    shell["byok-nsh-adapter"]["ByokShell.call"] = (method: string, params: any) => {
      if (method === "bot.setAutonomy") autonomy = params.autonomy;
      return call(method, params);
    };
    const app = await openProfile(shell);
    await app.waitFor("id:activity-suggested-w2");
    expect(app.shows("id:activity-scheduled >> text:/^No scheduled routines/")).toBe(true);
    expect(app.shows("id:activity-suggested-w2 >> text:Hand “Check sources” to Reader")).toBe(true);
    expect(app.shows("id:activity-suggested-w1 >> text:Schedule “Summarise the news”: Every day at 8:30 AM (UTC)")).toBe(true);
    expect(app.accessibility("id:inspector-autonomy-switch")?.checked).toBe("false");

    await app.press("id:inspector-autonomy-switch");
    await app.waitUntil(() => app.accessibility("id:inspector-autonomy-switch")?.checked === "true");
    expect(calls.filter((entry) => entry.method === "bot.setAutonomy").map((entry) => entry.params)).toEqual([{ botId: "writer", autonomy: "auto" }]);
  });
});
