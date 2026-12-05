import { describe, expect, open, test } from "nsh/test";
import type { WatchRowView, WatchView } from "../../../../src/bridge/domains/watch.ts";

type Call = { method: string; params: any };

const BOT = {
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
const ACCOUNT = "0123456789abcdef0123456789abcdef";

function watchRow(overrides: Partial<WatchRowView> = {}): WatchRowView {
  return {
    id: "w-1",
    botId: BOT.id,
    threadId: "thread-w-1",
    title: "AAPL above 250",
    version: 1,
    state: "active",
    health: "ok",
    lastCheckedAt: null,
    nextCheckAt: null,
    lastValue: null,
    lastAsOf: null,
    lastError: null,
    pendingHits: 0,
    hitTurns: 2,
    unit: "USD",
    restoring: false,
    ...overrides,
  };
}

function view(overrides: Partial<WatchView> = {}): WatchView {
  return {
    connection: { state: "none" },
    credentials: { adminToken: false, editorToken: false },
    secrets: [],
    watches: [],
    usage: {
      projected: { checksPerDay: 0, rowWritesPerDay: 0, requestsPerDay: 0, rowWritesShare: 0, requestsShare: 0, warn: false },
      today: null,
      freeTier: { requestsPerDay: 100_000, rowWritesPerDay: 100_000 },
    },
    statusReadAt: null,
    lastError: null,
    links: { workers: "https://dash.cloudflare.com/", userApiTokens: "https://dash.cloudflare.com/profile/api-tokens", accountApiTokens: "https://dash.cloudflare.com/" },
    ...overrides,
  };
}

const CONNECTED = {
  state: "connected",
  accountId: ACCOUNT,
  url: "https://byok-watch-abc.example.workers.dev",
  scriptName: "byok-watch-abc",
  generation: 1,
  editorVerified: true,
} as const;

/** A started shell whose Host runs; `current` answers `watch.view` and `answer` every other watch and key call. */
function watchShell(calls: Call[], current: () => WatchView | null, answer: (method: string, params: any) => unknown = () => null) {
  return {
    "byok-nsh-adapter": {
      "ByokShell.start": { started: true, alreadyStarted: false, state: { state: "running", pid: 1, activeWork: 0 } },
      "ByokShell.call": (method: string, params: any) => {
        calls.push({ method, params });
        if (method === "keys.list") return [];
        if (method === "board.view") return { bots: [BOT], roles: [], models: [], groups: [], needsYou: 0, busy: false };
        if (method === "activity.cards") return [];
        if (method === "bot.library") return { botId: params?.botId, threads: [] };
        if (method === "bot.memory") return { resident: null, notes: null, lastDream: null, nextDream: null };
        if (method === "watch.view") return current();
        return answer(method, params);
      },
    },
  };
}

async function openProfile(modules: ReturnType<typeof watchShell>) {
  const app = await open("../../../App.tsx", { platform: "macos", width: 1280, height: 900, modules });
  await app.waitFor(`id:conv-bot-${BOT.id}`);
  await app.press(`id:conv-bot-${BOT.id}`);
  await app.keyboard.press("mod+alt+2");
  return app;
}

const sent = (calls: Call[], prefix: string) => calls.filter((call) => call.method.startsWith(prefix) && call.method !== "watch.view");

describe("Events and watches (#2715, ADR-059 D9, D10)", () => {
  test("a Host without the Worker template shows no section", async () => {
    const calls: Call[] = [];
    const app = await openProfile(watchShell(calls, () => null));
    await app.waitUntil(() => calls.some((call) => call.method === "watch.view"));
    await app.wait(50);
    expect(app.shows("id:watches-section")).toBe(false);
  });

  test("connect: the usage disclaimer shows first, the Admin token goes to key custody and is cleared, then Connect sends the account", async () => {
    const calls: Call[] = [];
    let current = view();
    const app = await openProfile(
      watchShell(calls, () => current, (method, params) => {
        if (method === "keys.submit") {
          current = view({ credentials: { adminToken: true, editorToken: false } });
          return { credential: params.credential, stored: true };
        }
        if (method === "watch.connect") {
          current = view({ connection: CONNECTED, credentials: { adminToken: false, editorToken: false } });
          return current;
        }
        return null;
      }),
    );
    await app.waitFor("id:watches-section");
    expect(app.shows("id:watches-disclaimer")).toBe(true);
    expect(app.accessibility("id:watches-connect-button")?.disabled).toBe(true);

    await app.type("id:watches-admin-token", "cf-admin-secret");
    calls.length = 0;
    await app.press("id:watches-admin-save");
    await app.waitFor("id:watches-admin-saved");
    expect(sent(calls, "keys.")).toEqual([
      { method: "keys.submit", params: { op: "watch_credential", credential: "cloudflare_admin_token", secret: "cf-admin-secret" } },
    ]);
    expect(app.shows("text:cf-admin-secret")).toBe(false);

    await app.type("id:watches-account", ACCOUNT);
    await app.press("id:watches-connect-button");
    await app.waitFor("id:watches-connected");
    expect(sent(calls, "watch.")).toEqual([{ method: "watch.connect", params: { accountId: ACCOUNT } }]);
    expect(app.shows("text:byok-watch-abc")).toBe(true);
  });

  test("connected: a missing data key is saved to custody, a saved one is written into the Worker, and a watch pauses and is removed in two steps", async () => {
    const calls: Call[] = [];
    let current = view({
      connection: CONNECTED,
      credentials: { adminToken: false, editorToken: true },
      secrets: [{ name: "DATA_API_KEY", state: "missing" }],
      watches: [watchRow()],
      usage: {
        projected: { checksPerDay: 79, rowWritesPerDay: 158, requestsPerDay: 79, rowWritesShare: 0.00158, requestsShare: 0.00079, warn: false },
        today: { day: "2026-12-04", checks: 12, rowWrites: 24, alarms: 12 },
        freeTier: { requestsPerDay: 100_000, rowWritesPerDay: 100_000 },
      },
    });
    const app = await openProfile(
      watchShell(calls, () => current, (method, params) => {
        if (method === "keys.submit") {
          current = { ...current, secrets: [{ name: "DATA_API_KEY", state: "in_custody" }] };
          return { credential: params.credential, stored: true };
        }
        if (method === "watch.putSecret") {
          current = { ...current, secrets: [{ name: "DATA_API_KEY", state: "in_worker" }] };
          return null;
        }
        if (method === "watch.setState") {
          current = { ...current, watches: params.state === "removed" ? [] : [watchRow({ state: params.state })] };
          return null;
        }
        return null;
      }),
    );
    await app.waitFor("id:watches-usage");
    expect(app.shows("text:Estimate for a full trading day: 79 checks, 158 row writes, 0.2% of the free tier.")).toBe(true);
    expect(app.shows("id:watches-usage-today")).toBe(true);
    expect(app.shows("id:watch-w-1 >> text:2 hits")).toBe(true);

    await app.type("id:watches-secret-input-DATA_API_KEY", "data-secret");
    calls.length = 0;
    await app.press("id:watches-secret-save-DATA_API_KEY");
    await app.waitFor("id:watches-secret-put-DATA_API_KEY");
    expect(sent(calls, "keys.")).toEqual([
      { method: "keys.submit", params: { op: "watch_credential", credential: "source:DATA_API_KEY", secret: "data-secret" } },
    ]);
    expect(app.shows("text:data-secret")).toBe(false);

    await app.press("id:watches-secret-put-DATA_API_KEY");
    await app.waitFor("id:watches-secret-put-DATA_API_KEY", { state: "gone" });

    await app.press("id:watch-w-1-pause");
    await app.waitFor("id:watch-w-1-resume");

    await app.press("id:watch-w-1-remove");
    expect(sent(calls, "watch.setState").length).toBe(1);
    await app.press("id:watch-w-1-remove-confirm");
    await app.waitFor("id:watch-w-1", { state: "gone" });
    expect(sent(calls, "watch.").filter((call) => call.method !== "watch.refresh")).toEqual([
      { method: "watch.putSecret", params: { name: "DATA_API_KEY" } },
      { method: "watch.setState", params: { watchId: "w-1", state: "paused" } },
      { method: "watch.setState", params: { watchId: "w-1", state: "removed" } },
    ]);
  });

  test("an unfinished connect names the Worker that may exist, and only the owner's clear ends it", async () => {
    const calls: Call[] = [];
    let current = view({ connection: { state: "interrupted", accountId: ACCOUNT, scriptName: "byok-watch-1b2ecef6742da418" } });
    const app = await openProfile(
      watchShell(calls, () => current, (method) => {
        if (method === "watch.disconnect") current = view();
        return null;
      }),
    );
    await app.waitFor("id:watches-interrupted");
    expect(app.shows("text:byok-watch-1b2ecef6742da418")).toBe(true);
    expect(app.shows("id:watches-connect-button")).toBe(false);
    await app.press("id:watches-clear");
    await app.waitFor("id:watches-connect-button");
    expect(sent(calls, "watch.").map((call) => call.method)).toEqual(["watch.disconnect"]);
  });

  test("a Worker on another template offers Update once the Editor token is checked, and the press is the confirmation", async () => {
    const calls: Call[] = [];
    let current = view({ connection: { ...CONNECTED, state: "upgrade_needed", editorVerified: false }, credentials: { adminToken: false, editorToken: true } });
    const app = await openProfile(
      watchShell(calls, () => current, (method) => {
        if (method === "watch.verifyEditor") current = view({ connection: { ...CONNECTED, state: "upgrade_needed" }, credentials: { adminToken: false, editorToken: true } });
        if (method === "watch.upgradeTemplate") current = view({ connection: { ...CONNECTED, generation: 2 }, credentials: { adminToken: false, editorToken: true } });
        return null;
      }),
    );
    await app.waitFor("id:watches-upgrade-needed");
    expect(app.accessibility("id:watches-upgrade")?.disabled).toBe(true);
    await app.press("id:watches-editor-verify");
    await app.waitUntil(() => app.accessibility("id:watches-upgrade")?.disabled === false);
    await app.press("id:watches-upgrade");
    await app.waitFor("id:watches-upgrade-needed", { state: "gone" });
    expect(sent(calls, "watch.").map((call) => call.method)).toEqual(["watch.verifyEditor", "watch.upgradeTemplate"]);
  });

  test("a watch not written back after an update says so, and Write them back retries only that", async () => {
    const calls: Call[] = [];
    let current = view({ connection: { ...CONNECTED, generation: 2 }, credentials: { adminToken: false, editorToken: true }, watches: [watchRow({ restoring: true })] });
    const app = await openProfile(
      watchShell(calls, () => current, (method) => {
        if (method === "watch.restoreWatches") current = { ...current, watches: [watchRow()] };
        return null;
      }),
    );
    await app.waitFor("id:watches-restoring");
    expect(app.shows("id:watch-w-1 >> text:Not in the Worker")).toBe(true);
    await app.press("id:watches-restore");
    await app.waitFor("id:watches-restoring", { state: "gone" });
    expect(sent(calls, "watch.").map((call) => call.method)).toEqual(["watch.restoreWatches"]);
  });

  test("a refused operation shows its message under the section", async () => {
    const calls: Call[] = [];
    const app = await openProfile(
      watchShell(calls, () => view({ connection: CONNECTED, credentials: { adminToken: false, editorToken: true }, watches: [watchRow()] }), (method) => {
        if (method === "watch.setState") throw Object.assign(new Error("upgrade_needed: update the Worker first"), { code: "invalid_params" });
        return null;
      }),
    );
    await app.waitFor("id:watch-w-1-pause");
    await app.press("id:watch-w-1-pause");
    await app.waitFor("id:watches-error");
    expect(app.shows("text:upgrade_needed: update the Worker first")).toBe(true);
  });
});
