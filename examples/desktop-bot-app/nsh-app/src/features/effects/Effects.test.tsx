import { describe, expect, open, test } from "nsh/test";
import type { BoardView } from "../../../../src/host/conversation/types.ts";
import type { BotView, CardItem, ConversationItem } from "../../../../src/host/conversation/view.ts";
import type { EffectsView } from "../../../../src/host/effects/types.ts";
import type { ThreadSummary } from "../../../../src/host/threads/project.ts";
import { artifactsOf, mainId, mainSummary } from "../threads/testkit.ts";

type Call = { method: string; params: any };

const BOT: BotView = {
  id: "w", name: "Writer", role: "Writes", persona: "Short.", model: "zai-chat", archived: false, state: "idle", pendingApprovals: 0,
  mainThreadId: mainId("w"),
};
function card(overrides: Partial<CardItem> = {}): CardItem {
  return {
    kind: "card", key: "kc1", id: "c1", folded: false, subject: { kind: "secret", name: "FX_KEY" }, summary: "Your FX source needs its key",
    phase: "pending", expiresAt: Date.UTC(2026, 11, 6, 9, 0), ...overrides,
  };
}

const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEElEQVR4nGP4z8DwHwQZYAAAoqUJ9+zO2X0AAAAASUVORK5CYII=";

const EMPTY_EFFECTS: EffectsView = { settings: {}, browserSessions: {}, desktopSession: null, threadPreviews: {} };

interface Host {
  items: readonly ConversationItem[];
  summary: ThreadSummary;
  effects: EffectsView;
  answer?: (method: string, params: any) => unknown;
}

function board(host: Host, params: { botId: string | null; threadId: string | null }): BoardView {
  const base = { bots: [BOT], roles: [], models: [], groups: [], needsYou: 0, busy: false, deviceName: "Studio Mac" };
  if (params.botId === null) return base;
  return {
    ...base,
    bot: { botId: BOT.id, groups: [{ status: host.summary.status, threads: [host.summary], total: 1 }] },
    thread: { botId: BOT.id, threadId: host.summary.id, thread: host.summary, items: host.items, artifacts: artifactsOf(host.items), cancellable: [], forwardTargets: [] },
  };
}

function shell(calls: Call[], host: Host) {
  return {
    "byok-nsh-adapter": {
      "ByokShell.start": { started: true, alreadyStarted: false, state: { state: "running", pid: 1, activeWork: 0 } },
      "ByokShell.call": (method: string, params: any) => {
        calls.push({ method, params });
        if (method === "keys.list") return [];
        if (method === "board.view") return board(host, params);
        if (method === "bot.library") return { botId: params?.botId, threads: [] };
        if (method === "bot.memory") return { resident: null, notes: null, lastDream: null, nextDream: null };
        if (method === "activity.cards") return [];
        if (method === "effects.settings") return host.effects;
        if (method === "effects.shot") return { png: PNG, width: 2, height: 1 };
        return host.answer?.(method, params) ?? null;
      },
    },
  };
}

async function openBot(calls: Call[], host: Host) {
  const app = await open("../../../App.tsx", { platform: "macos", width: 1280, height: 900, modules: shell(calls, host) });
  await app.waitFor(`id:conv-bot-${BOT.id}`);
  await app.press(`id:conv-bot-${BOT.id}`);
  return app;
}

const sent = (calls: Call[], method: string) => calls.filter((call) => call.method === method).map((call) => call.params);
const reply: ConversationItem = { kind: "reply", key: "e2", text: "Shall I?", at: 1, folded: false, forwardable: false };

describe("Confirmation cards and external operations (#2714, #2856, ADR-058, DESIGN.md §26)", () => {
  test("a pending card says what it does in words; Decline has the focus; Confirm decides", async () => {
    const calls: Call[] = [];
    const host: Host = {
      items: [reply, card()], effects: EMPTY_EFFECTS,
      summary: mainSummary("w", { status: "needs_you", reason: { kind: "card" } }),
    };
    const app = await openBot(calls, host);
    await app.waitFor("id:conv-card-c1");
    expect(app.shows("text:Write a data key to your Worker")).toBe(true);
    expect(app.shows("id:conv-card-c1-subject >> text:Write the data key FX_KEY from this device into your Cloudflare Worker. The value never passes through the Bot.")).toBe(true);
    expect(app.shows("id:conv-card-c1-note >> text:Your FX source needs its key")).toBe(true);
    expect(app.shows("text:! Waiting for your confirmation")).toBe(true);
    // Decline has the focus, so Return declines; Confirm takes a deliberate press.
    await app.keyboard.press("enter");
    await app.waitUntil(() => sent(calls, "thread.decideCard").length === 1);
    await app.press("id:conv-card-c1-confirm");
    await app.waitUntil(() => sent(calls, "thread.decideCard").length === 2);
    expect(sent(calls, "thread.decideCard")).toEqual([
      { cardId: "c1", decision: "rejected" },
      { cardId: "c1", decision: "confirmed" },
    ]);
  });

  test("a refused decision shows an alert; Decline sends rejected", async () => {
    const calls: Call[] = [];
    const host: Host = {
      items: [reply, card()], effects: EMPTY_EFFECTS, summary: mainSummary("w", { status: "needs_you", reason: { kind: "card" } }),
      answer: (method) => {
        if (method === "thread.decideCard") throw Object.assign(new Error("card_expired: Card expired"), { code: "invalid_params" });
        return null;
      },
    };
    const app = await openBot(calls, host);
    await app.waitFor("id:conv-card-c1");
    await app.press("id:conv-card-c1-reject");
    await app.waitFor("id:conv-card-c1-error");
    expect(sent(calls, "thread.decideCard")).toEqual([{ cardId: "c1", decision: "rejected" }]);
    // The test harness drops a mocked error's code, so the refusal's words are checked in copy.test.ts.
    expect(app.shows("id:conv-card-c1-error")).toBe(true);
  });

  test("a running card offers Stop and its thread says what runs", async () => {
    const calls: Call[] = [];
    const running = card({ id: "c2", key: "kc2", phase: "running", deadlineAt: 9 });
    const host: Host = {
      items: [reply, running], effects: EMPTY_EFFECTS,
      summary: mainSummary("w", { status: "working", reason: { kind: "action", subject: "secret", target: "FX_KEY" } }),
    };
    const app = await openBot(calls, host);
    await app.waitFor("id:conv-card-c2");
    expect(app.shows("text:◐ Running")).toBe(true);
    expect(app.shows("id:conv-card-c2-confirm")).toBe(false);

    await app.press("id:inspector-tab-threads");
    await app.waitFor(`id:thread-row-${mainId("w")}`);
    expect(app.accessibility(`id:thread-row-${mainId("w")}`)?.label).toBe("Main, Working · Running: writing FX_KEY");

    await app.press("id:conv-card-c2-stop");
    await app.waitUntil(() => sent(calls, "thread.cancelCard").length === 1);
    expect(sent(calls, "thread.cancelCard")).toEqual([{ cardId: "c2" }]);
  });

  test("Preview lists what the thread did in the browser and on the computer, newest first, with screenshots and the open sessions", async () => {
    const calls: Call[] = [];
    const thread = mainId("w");
    const host: Host = {
      items: [reply], summary: mainSummary("w"),
      effects: {
        settings: {},
        browserSessions: { w: { state: "ready", running: null, queued: [], queueReason: null } },
        desktopSession: { state: "ready", running: null, queued: [], queueReason: null },
        threadPreviews: {
          [thread]: [
            { id: "p1", kind: "browser", botId: "w", threadId: thread, turnId: "t1", tool: "agent_browser_open", target: "shop.example.com", ok: true, at: Date.UTC(2026, 11, 7, 9, 0), shot: "shot-1" },
            { id: "p2", kind: "desktop", botId: "w", threadId: thread, turnId: "t1", tool: "cua_click", target: "Notes", ok: false, at: Date.UTC(2026, 11, 7, 9, 1) },
          ],
        },
      },
      answer: (method) => {
        if (method === "effects.closeSession") host.effects = { ...host.effects, browserSessions: {} };
        return null;
      },
    };
    const app = await openBot(calls, host);
    await app.press("id:inspector-toggle");
    await app.waitFor("id:inspector");
    await app.press("id:inspector-tab-preview");
    await app.waitFor("id:effects-preview-p1");
    expect(app.shows("id:effects-preview-p1 >> text:In the browser on shop.example.com")).toBe(true);
    expect(app.shows("id:effects-preview-p2 >> text:In Notes")).toBe(true);
    expect(app.shows("id:effects-preview-p2-failed")).toBe(true);
    expect(app.layout("id:effects-preview-p2")!.y < app.layout("id:effects-preview-p1")!.y).toBe(true);
    await app.waitFor("id:effects-preview-p1-shot-image");
    expect(sent(calls, "effects.shot")).toEqual([{ id: "shot-1" }]);
    expect(app.accessibility("id:effects-preview-p1-shot-image")?.label).toBe("Screenshot: In the browser on shop.example.com");
    expect(app.shows("text:Open, keeps the last page for 10 minutes")).toBe(true);
    expect(app.shows("text:Open, remembers the last window for 10 minutes")).toBe(true);

    await app.press("id:effects-preview-browser-close");
    await app.waitUntil(() => sent(calls, "effects.closeSession").length === 1);
    expect(sent(calls, "effects.closeSession")).toEqual([{ botId: "w" }]);
  });

  test("Settings › External operations registers paths through the file picker, shows a refusal by field, and lists sessions", async () => {
    const calls: Call[] = [];
    let picks = 0;
    const host: Host = {
      items: [], summary: mainSummary("w"),
      effects: { settings: {}, browserSessions: {}, desktopSession: { state: "ready", running: "c9", queued: ["c10"], queueReason: null }, threadPreviews: {} },
      answer: (method, params) => {
        if (method === "shell.pickFile") return { path: ["/opt/agent-browser", "/opt/chrome", "/opt/cua-driver"][picks++] };
        if (method === "effects.saveSettings") {
          if (sent(calls, "effects.saveSettings").length === 1) {
            return { ok: false, code: "effects_path_missing", field: "browser.chrome", message: "missing" };
          }
          host.effects = { ...host.effects, settings: params };
          return { ok: true, view: host.effects };
        }
        return null;
      },
    };
    const app = await openBot(calls, host);
    await app.press("id:open-settings");
    await app.waitFor("id:settings-nav-effects");
    await app.press("id:settings-nav-effects");
    await app.waitFor("id:settings-effects-browser");
    expect(app.accessibility("id:settings-effects-browser-save")?.disabled).toBe(true);

    await app.press("id:settings-effects-browser-browser.agentBrowser-pick");
    await app.waitUntil(() => picks === 1);
    await app.press("id:settings-effects-browser-browser.chrome-pick");
    await app.waitUntil(() => picks === 2);
    await app.waitUntil(() => app.accessibility("id:settings-effects-browser-save")?.disabled === false);
    await app.press("id:settings-effects-browser-save");
    await app.waitFor("id:settings-effects-browser-error");
    expect(app.shows("id:settings-effects-browser-error >> text:Chrome for Testing: the file is not there.")).toBe(true);

    await app.press("id:settings-effects-browser-save");
    await app.waitUntil(() => sent(calls, "effects.saveSettings").length === 2);
    expect(sent(calls, "effects.saveSettings").at(-1)).toEqual({ browser: { agentBrowser: "/opt/agent-browser", chrome: "/opt/chrome" } });
    await app.waitFor("id:settings-effects-browser-remove");

    // A save replaces the whole document, so the desktop section's save keeps the browser paths just saved.
    await app.press("id:settings-effects-desktop-desktop.cuaDriver-pick");
    await app.waitUntil(() => app.accessibility("id:settings-effects-desktop-save")?.disabled === false);
    await app.press("id:settings-effects-desktop-save");
    await app.waitUntil(() => sent(calls, "effects.saveSettings").length === 3);
    expect(sent(calls, "effects.saveSettings").at(-1)).toEqual({
      browser: { agentBrowser: "/opt/agent-browser", chrome: "/opt/chrome" },
      desktop: { cuaDriver: "/opt/cua-driver" },
    });

    expect(app.shows("text:Running an operation, 1 waiting")).toBe(true);
  });
});
