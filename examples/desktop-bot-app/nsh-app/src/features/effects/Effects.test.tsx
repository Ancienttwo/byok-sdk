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
const DRAFT = {
  basedOn: "fresh",
  origins: ["https://shop.example.com"],
  steps: [
    { op: "open", url: "https://shop.example.com/cart" },
    { op: "fill", ref: "e5", text: "2" },
    { op: "click", ref: "e9" },
  ],
} as const;

/** What the card's basedOn observation showed: e5 only, so e9 reads as an element (#2838). */
const TARGETS = { e5: { role: "textbox", name: "Quantity" } };

function card(overrides: Partial<CardItem> = {}): CardItem {
  return {
    kind: "card", key: "kc1", id: "c1", folded: false, subject: { kind: "browser", targets: TARGETS, draft: DRAFT }, summary: "Put two in the cart",
    phase: "pending", expiresAt: Date.UTC(2026, 11, 6, 9, 0), ...overrides,
  };
}

const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEElEQVR4nGP4z8DwHwQZYAAAoqUJ9+zO2X0AAAAASUVORK5CYII=";

const ON = { settings: { browser: true, desktop: true }, tools: { browser: "ready", desktop: "ready" } } as const;
const EMPTY_EFFECTS: EffectsView = { ...ON, browserSessions: {}, desktopSession: null };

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

describe("External operations (#2714, ADR-058, DESIGN.md §26)", () => {
  test("a pending browser card shows the sites, the start and every step in words; Decline has the focus; Confirm decides", async () => {
    const calls: Call[] = [];
    const host: Host = {
      items: [reply, card()], effects: EMPTY_EFFECTS,
      summary: mainSummary("w", { status: "needs_you", reason: { kind: "card" } }),
    };
    const app = await openBot(calls, host);
    await app.waitFor("id:conv-card-c1");
    expect(app.shows("text:Use the browser")).toBe(true);
    expect(app.shows("id:conv-card-c1-subject >> text:https://shop.example.com")).toBe(true);
    expect(app.shows("text:A page outside these sites stops the run.")).toBe(true);
    expect(app.shows("text:Starts from a blank browser page.")).toBe(true);
    expect(app.shows("id:conv-card-c1-steps >> text:Open https://shop.example.com/cart")).toBe(true);
    expect(app.shows("id:conv-card-c1-steps >> text:Type “2” into the “Quantity” text field")).toBe(true);
    expect(app.shows("id:conv-card-c1-steps >> text:Click an element")).toBe(true);
    expect(app.shows("id:conv-card-c1-note >> text:Put two in the cart")).toBe(true);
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

  test("a desktop card says it acts as you; a running card offers Stop and its thread says what runs", async () => {
    const calls: Call[] = [];
    const desktop = card({
      id: "c2", key: "kc2", phase: "running", deadlineAt: 9,
      subject: { kind: "desktop", targets: {}, draft: { basedOn: "obs-1", app: "Notes", steps: [{ op: "focus" }, { op: "type", text: "Hello" }] } },
    });
    const host: Host = {
      items: [reply, desktop], effects: EMPTY_EFFECTS,
      summary: mainSummary("w", { status: "working", reason: { kind: "action", subject: "desktop", target: "Notes", queued: false } }),
    };
    const app = await openBot(calls, host);
    await app.waitFor("id:conv-card-c2");
    expect(app.shows("text:Operate Notes")).toBe(true);
    expect(app.shows("text:It acts as you in Notes, on your own screen.")).toBe(true);
    expect(app.shows("text:Continues from the window it last saw.")).toBe(true);
    expect(app.shows("text:Continues on the page it last saw.")).toBe(false);
    expect(app.shows("id:conv-card-c2-steps >> text:Bring Notes to the front")).toBe(true);
    expect(app.shows("text:◐ Running")).toBe(true);
    expect(app.shows("id:conv-card-c2-confirm")).toBe(false);

    await app.keyboard.press("mod+alt+1");
    await app.waitFor(`id:thread-row-${mainId("w")}`);
    expect(app.accessibility(`id:thread-row-${mainId("w")}`)?.label).toBe("Main, Working · Running: Notes");

    await app.press("id:conv-card-c2-stop");
    await app.waitUntil(() => sent(calls, "thread.cancelCard").length === 1);
    expect(sent(calls, "thread.cancelCard")).toEqual([{ cardId: "c2" }]);
  });

  test("a settled run shows each step's result, and Preview shows its steps, screenshots and the Bot's browser session", async () => {
    const calls: Call[] = [];
    const settled = card({
      phase: "succeeded", deadlineAt: 9,
      run: {
        outcome: "ref_unknown", previewUnavailable: false,
        steps: [{ index: 0, op: "open", ok: true, shot: "shot-0" }, { index: 1, op: "fill", ok: false, code: "ref_unknown" }],
      },
    });
    const host: Host = {
      items: [reply, settled], summary: mainSummary("w"),
      effects: { ...ON, browserSessions: { w: { state: "ready", running: null, queued: [], latestObservation: "obs-1" } }, desktopSession: null },
      answer: (method) => {
        if (method === "effects.closeSession") host.effects = EMPTY_EFFECTS;
        return null;
      },
    };
    const app = await openBot(calls, host);
    await app.waitFor("id:conv-card-c1-run");
    expect(app.shows("text:✕ Stopped on a step")).toBe(true);
    expect(app.shows("text:✓ Stopped on a step")).toBe(false);
    expect(app.accessibility("label:Done: Open https://shop.example.com/cart")).not.toBeNull();
    expect(app.accessibility("label:Stopped here: Type “2” into the “Quantity” text field")).not.toBeNull();
    expect(app.accessibility("label:Not run: Click an element")).not.toBeNull();
    expect(app.shows("id:conv-card-c1-run >> text:Type “2” into the “Quantity” text field · An element the Bot had not seen")).toBe(true);

    await app.press("id:conv-card-c1-preview");
    await app.waitFor("id:effects-preview-c1");
    expect(app.shows("id:effects-preview-c1 >> text:Use the browser")).toBe(true);
    await app.waitFor("id:effects-preview-c1-shot-0-image");
    expect(sent(calls, "effects.shot")).toEqual([{ id: "shot-0" }]);
    expect(app.accessibility("id:effects-preview-c1-shot-0-image")?.label).toBe("Screenshot after step 1");
    expect(app.shows("text:Open, keeps the last page for 10 minutes")).toBe(true);

    await app.press("id:effects-preview-browser-close");
    await app.waitUntil(() => sent(calls, "effects.closeSession").length === 1);
    expect(sent(calls, "effects.closeSession")).toEqual([{ botId: "w" }]);
  });

  test("a fresh desktop card starts from the app, never a blank browser page (#2714 win2 bug 2)", async () => {
    const calls: Call[] = [];
    const desktop = card({
      id: "c3", key: "kc3",
      subject: { kind: "desktop", targets: {}, draft: { basedOn: "fresh", app: "Notepad", steps: [{ op: "type", text: "hi" }] } },
    });
    const host: Host = { items: [reply, desktop], effects: EMPTY_EFFECTS, summary: mainSummary("w", { status: "needs_you", reason: { kind: "card" } }) };
    const app = await openBot(calls, host);
    await app.waitFor("id:conv-card-c3");
    expect(app.shows("text:Starts by looking at the app as it is now.")).toBe(true);
    expect(app.shows("text:Starts from a blank browser page.")).toBe(false);
  });

  test("a desktop run the device refused says so on the card and in Preview; the desktop session keeps its window (#2714)", async () => {
    const calls: Call[] = [];
    const refused = card({
      id: "c4", key: "kc4", phase: "succeeded", deadlineAt: 9,
      subject: { kind: "desktop", targets: {}, draft: { basedOn: "obs-1", app: "Notepad", steps: [{ op: "type", text: "hi" }, { op: "press", chord: "enter" }] } },
      run: { outcome: "device_denied", previewUnavailable: false, steps: [{ index: 0, op: "type", ok: false, code: "device_denied" }] },
    });
    const host: Host = {
      items: [reply, refused], summary: mainSummary("w"),
      effects: { ...ON, browserSessions: {}, desktopSession: { state: "ready", running: null, queued: [], latestObservation: "obs-2" } },
    };
    const app = await openBot(calls, host);
    await app.waitFor("id:conv-card-c4-run");
    expect(app.shows("text:✕ Stopped: the device refused a step")).toBe(true);
    expect(app.shows("text:✓ Stopped: the device refused a step")).toBe(false);
    expect(app.shows("id:conv-card-c4-run >> text:Type “hi” · The device refused this step")).toBe(true);
    expect(app.shows("id:conv-card-c4-device-denied")).toBe(true);
    expect(app.shows("text:You confirmed, but this device blocked the operation. Trying again will not help until the device allows it.")).toBe(true);

    await app.press("id:conv-card-c4-preview");
    await app.waitFor("id:effects-preview-c4");
    expect(app.shows("id:effects-preview-c4 >> text:Operate Notepad")).toBe(true);
    expect(app.shows("id:effects-preview-c4-device-denied")).toBe(true);
    expect(app.shows("text:Open, remembers the last window for 10 minutes")).toBe(true);
    expect(app.shows("text:Open, keeps the last page for 10 minutes")).toBe(false);
  });

  test("a step that failed for another reason is not a device refusal", async () => {
    const calls: Call[] = [];
    const failed = card({
      id: "c5", key: "kc5", phase: "succeeded", deadlineAt: 9,
      subject: { kind: "desktop", targets: {}, draft: { basedOn: "obs-1", app: "Notepad", steps: [{ op: "type", text: "hi" }] } },
      run: { outcome: "tool_failed", previewUnavailable: false, steps: [{ index: 0, op: "type", ok: false, code: "tool_failed" }] },
    });
    const host: Host = { items: [reply, failed], summary: mainSummary("w"), effects: EMPTY_EFFECTS };
    const app = await openBot(calls, host);
    await app.waitFor("id:conv-card-c5-run");
    expect(app.shows("text:✕ Stopped on a step")).toBe(true);
    expect(app.shows("id:conv-card-c5-device-denied")).toBe(false);
  });

  test("Preview StepWalkthrough steps through anchor, trail, screenshots, buttons, and keyboard arrows", async () => {
    const calls: Call[] = [];
    const settled = card({
      phase: "succeeded", deadlineAt: 9,
      run: {
        outcome: "ref_unknown", previewUnavailable: false,
        steps: [
          { index: 0, op: "open", ok: true, shot: "shot-0" },
          { index: 1, op: "fill", ok: false, code: "ref_unknown" },
        ],
      },
    });
    const host: Host = { items: [reply, settled], summary: mainSummary("w"), effects: EMPTY_EFFECTS };
    const app = await openBot(calls, host);
    await app.waitFor("id:conv-card-c1-preview");
    await app.press("id:conv-card-c1-preview");
    await app.waitFor("id:effects-preview-c1");
    await app.waitFor("id:effects-preview-c1-shot-0-image");

    // Step 1 anchor (initial state): Done, canonical screenshot, Previous disabled, Next enabled.
    expect(app.shows("id:effects-preview-c1-trail")).toBe(true);
    expect(app.shows("id:effects-preview-c1-edge-0-1")).toBe(true);
    expect(app.shows("id:effects-preview-c1-edge-1-2")).toBe(true);
    const unvisitedEdgeBg = app.viewStyle("id:effects-preview-c1-edge-0-1")?.backgroundColor;
    expect(app.shows("id:effects-preview-c1-anchor >> text:Step 1 of 3")).toBe(true);
    expect(app.shows("id:effects-preview-c1-semantic >> text:Browser · Open")).toBe(true);
    expect(app.shows("id:effects-preview-c1-status >> text:✓ Done")).toBe(true);
    expect(app.accessibility("id:effects-preview-c1-status")?.label).toBe("Done");
    expect(app.shows("id:effects-preview-c1-summary >> text:Open https://shop.example.com/cart")).toBe(true);
    expect(app.accessibility("id:effects-preview-c1-step-0")?.selected).toBe(true);
    expect(app.accessibility("id:effects-preview-c1-prev")?.disabled).toBe(true);
    expect(app.accessibility("id:effects-preview-c1-next")?.disabled).toBe(false);

    // Step forward via Next to step 2 (failed, no screenshot, visited edge highlights).
    await app.press("id:effects-preview-c1-next");
    await app.waitFor("id:effects-preview-c1-no-shot");
    expect(app.shows("id:effects-preview-c1-anchor >> text:Step 2 of 3")).toBe(true);
    expect(app.shows("id:effects-preview-c1-semantic >> text:Browser · Fill")).toBe(true);
    expect(app.shows("id:effects-preview-c1-status >> text:✕ Stopped here")).toBe(true);
    expect(app.shows("id:effects-preview-c1-summary >> text:Type “2” into the “Quantity” text field")).toBe(true);
    expect(app.shows("id:effects-preview-c1-summary >> text:An element the Bot had not seen")).toBe(true);
    // At the inspector's default 360 px the badges sit on their own row, clear of Previous and Next (#2839).
    expect(app.layout("id:inspector")?.width).toBe(360);
    const status = app.layout("id:effects-preview-c1-status")!;
    for (const button of ["id:effects-preview-c1-prev", "id:effects-preview-c1-next"]) {
      const box = app.layout(button)!;
      const apart = status.x + status.width <= box.x || box.x + box.width <= status.x
        || status.y + status.height <= box.y || box.y + box.height <= status.y;
      expect(apart).toBe(true);
    }
    expect(app.shows("id:effects-preview-c1-failure")).toBe(true);
    expect(app.shows("id:effects-preview-c1-shot-0-image")).toBe(false);
    expect(app.accessibility("id:effects-preview-c1-step-1")?.selected).toBe(true);
    expect(app.accessibility("id:effects-preview-c1-prev")?.disabled).toBe(false);
    expect(app.accessibility("id:effects-preview-c1-next")?.disabled).toBe(false);
    expect(app.viewStyle("id:effects-preview-c1-edge-0-1")?.backgroundColor).not.toBe(unvisitedEdgeBg);

    // Step forward again via Next to step 3 (unrun, Next disabled).
    await app.press("id:effects-preview-c1-next");
    await app.waitFor("id:effects-preview-c1-unrun");
    expect(app.shows("id:effects-preview-c1-anchor >> text:Step 3 of 3")).toBe(true);
    expect(app.shows("id:effects-preview-c1-semantic >> text:Browser · Click")).toBe(true);
    expect(app.shows("id:effects-preview-c1-status >> text:○ Not run")).toBe(true);
    expect(app.shows("id:effects-preview-c1-summary >> text:Click an element")).toBe(true);
    expect(app.accessibility("id:effects-preview-c1-step-2")?.selected).toBe(true);
    expect(app.accessibility("id:effects-preview-c1-prev")?.disabled).toBe(false);
    expect(app.accessibility("id:effects-preview-c1-next")?.disabled).toBe(true);

    // Step back via Previous to step 2.
    await app.press("id:effects-preview-c1-prev");
    await app.waitFor("id:effects-preview-c1-no-shot");
    expect(app.shows("id:effects-preview-c1-anchor >> text:Step 2 of 3")).toBe(true);
    expect(app.accessibility("id:effects-preview-c1-step-1")?.selected).toBe(true);

    // Direct trail selection: jump straight to step 3, then back to step 1.
    await app.press("id:effects-preview-c1-step-2");
    await app.waitFor("id:effects-preview-c1-unrun");
    expect(app.shows("id:effects-preview-c1-anchor >> text:Step 3 of 3")).toBe(true);
    expect(app.accessibility("id:effects-preview-c1-step-2")?.selected).toBe(true);

    await app.press("id:effects-preview-c1-step-0");
    await app.waitFor("id:effects-preview-c1-shot-0-image");
    expect(app.shows("id:effects-preview-c1-anchor >> text:Step 1 of 3")).toBe(true);
    expect(app.accessibility("id:effects-preview-c1-step-0")?.selected).toBe(true);

    // Keyboard navigation on the focused trail tab: Shift-Tab past Next reaches the trail tab list.
    await app.keyboard.press("shift+tab");
    await app.keyboard.press("shift+tab");
    await app.keyboard.press("right");
    await app.waitFor("id:effects-preview-c1-no-shot");
    expect(app.shows("id:effects-preview-c1-anchor >> text:Step 2 of 3")).toBe(true);
    expect(app.accessibility("id:effects-preview-c1-step-1")?.selected).toBe(true);

    await app.keyboard.press("right");
    await app.waitFor("id:effects-preview-c1-unrun");
    expect(app.shows("id:effects-preview-c1-anchor >> text:Step 3 of 3")).toBe(true);
    expect(app.accessibility("id:effects-preview-c1-step-2")?.selected).toBe(true);

    await app.keyboard.press("left");
    await app.waitFor("id:effects-preview-c1-no-shot");
    expect(app.shows("id:effects-preview-c1-anchor >> text:Step 2 of 3")).toBe(true);
    expect(app.accessibility("id:effects-preview-c1-step-1")?.selected).toBe(true);

    await app.keyboard.press("left");
    await app.waitFor("id:effects-preview-c1-shot-0-image");
    expect(app.shows("id:effects-preview-c1-anchor >> text:Step 1 of 3")).toBe(true);
    expect(app.accessibility("id:effects-preview-c1-step-0")?.selected).toBe(true);
  });

  test("Settings › Browser and computer: two switches, the programs' state with Try again, and the macOS permission list", async () => {
    const calls: Call[] = [];
    let access = { accessibility: false, screenRecording: false };
    const host: Host = {
      items: [], summary: mainSummary("w"),
      effects: {
        settings: { browser: true, desktop: true }, tools: { browser: "failed", desktop: "ready" },
        browserSessions: {}, desktopSession: { state: "ready", running: "c9", queued: ["c10"], latestObservation: null },
      },
      answer: (method, params) => {
        if (method === "effects.retryInstall") {
          host.effects = { ...host.effects, tools: { ...host.effects.tools, [params.backend]: "ready" } };
          return host.effects;
        }
        if (method === "effects.setEnabled") {
          const settings = { ...host.effects.settings, [params.backend]: params.enabled };
          host.effects = { ...host.effects, settings, tools: { browser: settings.browser ? "ready" : "off", desktop: settings.desktop ? "ready" : "off" } };
          return host.effects;
        }
        if (method === "shell.computerAccess") return access;
        if (method === "shell.requestComputerAccess") {
          access = { ...access, [params.kind]: true };
          return access;
        }
        return null;
      },
    };
    const app = await openBot(calls, host);
    await app.keyboard.press("mod+,");
    await app.waitFor("id:settings-nav-effects");
    await app.press("id:settings-nav-effects");
    await app.waitFor("id:settings-effects-browser");
    expect(app.shows("text:Let Bots use a browser")).toBe(true);
    expect(app.shows("text:Let Bots use apps on this computer")).toBe(true);
    // No program names or paths anywhere on the page.
    expect(app.shows("text:agent-browser")).toBe(false);
    expect(app.shows("text:Chrome for Testing")).toBe(false);

    // A failed download says so in plain words, and Try again installs again.
    expect(app.shows("id:settings-effects-browser-status >> text:Couldn't get ready. Check your internet connection and try again.")).toBe(true);
    await app.press("id:settings-effects-browser-status-retry");
    expect(sent(calls, "effects.retryInstall")).toEqual([{ backend: "browser" }]);
    await app.waitFor("id:settings-effects-browser-status >> text:Ready");

    // Computer use waits for Accessibility; Open Settings asks macOS, and the list follows what was allowed.
    await app.waitFor("id:settings-effects-access");
    expect(app.shows("id:settings-effects-desktop-status >> text:One more step: allow Accessibility below.")).toBe(true);
    expect(app.shows("id:settings-effects-access-accessibility-needed")).toBe(true);
    await app.press("id:settings-effects-access-accessibility-open");
    await app.waitFor("id:settings-effects-access-accessibility-allowed");
    expect(sent(calls, "shell.requestComputerAccess")).toEqual([{ kind: "accessibility" }]);
    expect(app.shows("id:settings-effects-desktop-status >> text:Ready")).toBe(true);
    expect(app.shows("id:settings-effects-access-screenRecording-open")).toBe(true);

    // The switches: off hides the state; turning computer use on again goes straight to a permission it still lacks.
    await app.press("id:settings-effects-browser-switch");
    await app.waitUntil(() => sent(calls, "effects.setEnabled").length === 1);
    expect(sent(calls, "effects.setEnabled")).toEqual([{ backend: "browser", enabled: false }]);
    await app.waitUntil(() => !app.shows("id:settings-effects-browser-status"));
    access = { accessibility: false, screenRecording: false };
    await app.press("id:settings-effects-desktop-switch");
    await app.waitUntil(() => sent(calls, "effects.setEnabled").length === 2);
    await app.waitUntil(() => !app.shows("id:settings-effects-access"));
    await app.press("id:settings-effects-desktop-switch");
    await app.waitUntil(() => sent(calls, "effects.setEnabled").length === 3);
    expect(sent(calls, "effects.setEnabled").at(-1)).toEqual({ backend: "desktop", enabled: true });
    await app.waitUntil(() => sent(calls, "shell.requestComputerAccess").length === 2);
    expect(sent(calls, "shell.requestComputerAccess").at(-1)).toEqual({ kind: "accessibility" });

    expect(app.shows("text:Running an operation, 1 waiting")).toBe(true);
  });

  test("a computer run macOS stopped for permission offers System Settings on the card; Preview explains a missing screenshot", async () => {
    const calls: Call[] = [];
    const blocked = card({
      id: "c6", key: "kc6", phase: "succeeded", deadlineAt: 9,
      subject: { kind: "desktop", targets: {}, draft: { basedOn: "fresh", app: "TextEdit", steps: [{ op: "observe" }] } },
      run: { outcome: "needs_permission", previewUnavailable: false, steps: [{ index: 0, op: "observe", ok: false, code: "needs_permission" }] },
    });
    const host: Host = {
      items: [reply, blocked], summary: mainSummary("w"), effects: EMPTY_EFFECTS,
      answer: (method, params) => {
        if (method === "shell.computerAccess") return { accessibility: false, screenRecording: false };
        if (method === "shell.requestComputerAccess") return { accessibility: params.kind === "accessibility", screenRecording: false };
        return null;
      },
    };
    const app = await openBot(calls, host);
    await app.waitFor("id:conv-card-c6-needs-permission");
    expect(app.shows("text:This app needs your OK to control the computer.")).toBe(true);
    expect(app.shows("id:conv-card-c6-run >> text:Look at the window · This app is not allowed to control the computer yet")).toBe(true);
    await app.press("id:conv-card-c6-open-access");
    await app.waitUntil(() => sent(calls, "shell.requestComputerAccess").length === 1);
    expect(sent(calls, "shell.requestComputerAccess")).toEqual([{ kind: "accessibility" }]);

    await app.press("id:conv-card-c6-preview");
    await app.waitFor("id:effects-preview-c6-no-shot");
    await app.waitFor("id:effects-preview-c6-allow-screen");
    expect(app.shows("text:No screenshot: allow Screen Recording so Preview can show one.")).toBe(true);
    await app.press("id:effects-preview-c6-allow-screen");
    await app.waitUntil(() => sent(calls, "shell.requestComputerAccess").length === 2);
    expect(sent(calls, "shell.requestComputerAccess").at(-1)).toEqual({ kind: "screenRecording" });
  });

  test("a webhook push watch card shows its endpoint and push disclaimer without window or a fabricated reading (ADR-063 O3)", async () => {
    const calls: Call[] = [];
    const pushCard = card({
      id: "cw1",
      key: "kcw1",
      summary: "Alert when a payout exceeds 1,000 USD",
      subject: {
        kind: "watch",
        action: "watch_create",
        watchId: "w-push",
        source: { label: "Stripe payout", unit: "USD" },
        config: {
          title: "Payout above 1000",
          source: { id: "stripe-hook", params: { account: "acct_1" } },
          condition: { op: "gt", value: 1000 },
          sustain: 1,
          cooldown: "1h",
        },
        preview: {
          pushPath: "/v1/push/stripe-hook",
          vendor: "stripe",
          usage: {
            checksPerDay: 0,
            hitsPerDayMax: 0,
            alarmsPerDay: 0,
            rowWritesPerDay: 0,
            durableObjectRequestsPerDay: 0,
            pushWatchCount: 1,
            share: { durableObjectRowWrites: 0, durableObjectRequests: 0 },
            warn: false,
          },
        },
      },
    });
    const host: Host = {
      items: [reply, pushCard],
      effects: EMPTY_EFFECTS,
      summary: mainSummary("w", { status: "needs_you", reason: { kind: "card" } }),
    };
    const app = await openBot(calls, host);
    await app.waitFor("id:conv-card-cw1-watch");
    expect(app.shows("text:Create a watch")).toBe(true);
    expect(app.shows("id:conv-card-cw1-watch >> text:Payout above 1000")).toBe(true);
    expect(app.shows("id:conv-card-cw1-watch >> text:Stripe payout (account acct_1)")).toBe(true);
    expect(app.shows("id:conv-card-cw1-watch >> text:Above 1,000 USD")).toBe(true);
    expect(app.shows("id:conv-card-cw1-watch >> text:On each push from the source")).toBe(true);
    expect(app.shows("id:conv-card-cw1-watch >> text:Webhook push from stripe to /v1/push/stripe-hook")).toBe(true);
    expect(app.shows("id:conv-card-cw1-watch >> text:1 webhook watch active (event-driven; excluded from the pull estimate).")).toBe(true);
    expect(app.shows("id:conv-card-cw1-watch >> text:When")).toBe(false);
  });
});
