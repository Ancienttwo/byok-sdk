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
    pushEndpoints: [],
    watches: [],
    usage: {
      projected: { checksPerDay: 0, rowWritesPerDay: 0, requestsPerDay: 0, pushWatchCount: 0, rowWritesShare: 0, requestsShare: 0, warn: false },
      today: null,
      freeTier: { requestsPerDay: 100_000, rowWritesPerDay: 100_000, workerRequestsPerDay: 100_000 },
    },
    statusReadAt: null,
    lastError: null,
    upgradeImpact: null,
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

async function openConnectors(modules: ReturnType<typeof watchShell>) {
  const app = await open("../../../App.tsx", { platform: "macos", width: 1280, height: 900, modules });
  await app.waitFor(`id:conv-bot-${BOT.id}`);
  await app.keyboard.press("mod+,");
  await app.press("id:settings-nav-connectors");
  await app.waitFor("id:connectors-page");
  return app;
}

/** Opens the selected Bot's sheet (Edit Bot…) on its Tools tab. */
async function openSheetTools(modules: ReturnType<typeof watchShell>) {
  const app = await open("../../../App.tsx", { platform: "macos", width: 1280, height: 900, modules });
  await app.waitFor(`id:conv-bot-${BOT.id}`);
  await app.press(`id:conv-bot-${BOT.id}`);
  await app.press("id:conv-more");
  await app.press("id:conv-edit-profile");
  await app.press("id:conv-profile-tab-tools");
  return app;
}

const sent = (calls: Call[], prefix: string) => calls.filter((call) => call.method.startsWith(prefix) && call.method !== "watch.view");

describe("Settings › Connectors › Cloudflare (#2715, ADR-059 D9, D10, D14)", () => {
  test("a Host without the Worker template has no connectors", async () => {
    const calls: Call[] = [];
    const app = await openConnectors(watchShell(calls, () => null));
    await app.waitFor("id:connectors-none");
    expect(app.shows("id:watches-section")).toBe(false);
  });

  test("connect: the usage disclaimer shows first, the Admin token goes to key custody and is cleared, then Connect sends the account", async () => {
    const calls: Call[] = [];
    let current = view();
    const app = await openConnectors(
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
        projected: { checksPerDay: 79, rowWritesPerDay: 158, requestsPerDay: 79, pushWatchCount: 0, rowWritesShare: 0.00158, requestsShare: 0.00079, warn: false },
        today: { day: "2026-12-04", checks: 12, rowWrites: 24, alarms: 12 },
        freeTier: { requestsPerDay: 100_000, rowWritesPerDay: 100_000, workerRequestsPerDay: 100_000 },
      },
    });
    const app = await openConnectors(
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
    // Settings lists every Bot's watches, each with its Bot.
    expect(app.shows("text:Bot: Writer")).toBe(true);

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
    const app = await openConnectors(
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
    const app = await openConnectors(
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

  test("upgrade_needed shows breaking, action_required and recovered watch impacts with secret names, and a clean notice when all are compatible", async () => {
    const calls: Call[] = [];
    let current = view({
      connection: { ...CONNECTED, state: "upgrade_needed" },
      credentials: { adminToken: false, editorToken: true },
      upgradeImpact: {
        totalWatches: 4,
        affectedCount: 3,
        breakingCount: 1,
        actionRequiredCount: 1,
        recoveredCount: 1,
        items: [
          {
            watchId: "w-break",
            title: "Legacy quote",
            sourceId: "legacy-feed",
            state: "active",
            severity: "breaking",
            reasons: ["source_removed"],
            configMessage: 'source "legacy-feed" is not in the catalog',
            missingSecrets: [],
            pendingSecrets: [],
          },
          {
            watchId: "w-secret",
            title: "Keyed quote",
            sourceId: "keyed",
            state: "paused",
            severity: "action_required",
            reasons: ["secret_missing", "secret_not_in_worker"],
            missingSecrets: ["NEW_FEED_KEY"],
            pendingSecrets: ["OLD_FEED_KEY"],
          },
          {
            watchId: "w-recover",
            title: "HKEX quote",
            sourceId: "hk-quote",
            state: "active",
            severity: "recovered",
            reasons: ["calendar_recovered"],
            missingSecrets: [],
            pendingSecrets: [],
          },
        ],
      },
    });
    const app = await openConnectors(
      watchShell(calls, () => current, (method) => {
        if (method === "watch.refresh") {
          current = view({
            connection: { ...CONNECTED, state: "upgrade_needed" },
            credentials: { adminToken: false, editorToken: true },
            upgradeImpact: {
              totalWatches: 2,
              affectedCount: 0,
              breakingCount: 0,
              actionRequiredCount: 0,
              recoveredCount: 0,
              items: [],
            },
          });
        }
        return null;
      }),
    );
    await app.waitFor("id:watches-upgrade-impact");
    expect(app.shows("id:watches-upgrade-impact-none")).toBe(false);
    expect(app.shows("id:watches-upgrade-impact >> text:3 of 4 affected · 1 breaking · 1 action needed · 1 recovers")).toBe(true);
    expect(app.shows("id:watches-upgrade-impact-w-break >> text:Legacy quote")).toBe(true);
    expect(app.shows("id:watches-upgrade-impact-w-break >> text:Breaking")).toBe(true);
    expect(app.shows("id:watches-upgrade-impact-w-break >> text:Data source legacy-feed was removed in this update.")).toBe(true);
    expect(app.shows("id:watches-upgrade-impact-w-secret >> text:Keyed quote")).toBe(true);
    expect(app.shows("id:watches-upgrade-impact-w-secret >> text:Action needed")).toBe(true);
    expect(app.shows("id:watches-upgrade-impact-w-secret >> text:Missing data key: NEW_FEED_KEY")).toBe(true);
    expect(app.shows("id:watches-upgrade-impact-w-secret >> text:Data key saved on this device, not yet written into the Worker: OLD_FEED_KEY")).toBe(true);
    expect(app.shows("id:watches-upgrade-impact-w-recover >> text:HKEX quote")).toBe(true);
    expect(app.shows("id:watches-upgrade-impact-w-recover >> text:Recovers")).toBe(true);
    expect(app.shows("id:watches-upgrade-impact-w-recover >> text:Holiday table is renewed; checking will resume after updating.")).toBe(true);

    await app.press("id:watches-refresh");
    await app.waitFor("id:watches-upgrade-impact-none");
    expect(app.shows("id:watches-upgrade-impact")).toBe(false);
    expect(app.shows("text:All 2 watches are compatible with this update.")).toBe(true);
  });

  test("a watch not written back after an update says so, and Write them back retries only that", async () => {
    const calls: Call[] = [];
    let current = view({ connection: { ...CONNECTED, generation: 2 }, credentials: { adminToken: false, editorToken: true }, watches: [watchRow({ restoring: true })] });
    const app = await openConnectors(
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
    const app = await openConnectors(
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

  test("push endpoints show their webhook URL and disclaimer, rotation keys show their badge, and Delete removes an in-Worker key (ADR-063 D2.3)", async () => {
    const calls: Call[] = [];
    let current = view({
      connection: CONNECTED,
      credentials: { adminToken: false, editorToken: true },
      pushEndpoints: [
        {
          sourceId: "stripe-hook",
          label: "Stripe payout",
          vendor: "stripe",
          url: "https://byok-watch-abc.example.workers.dev/v1/push/stripe-hook",
        },
      ],
      secrets: [
        { name: "STRIPE_SECRET", state: "in_worker" },
        { name: "STRIPE_SECRET_OLD", state: "in_worker", optional: true },
      ],
      usage: {
        projected: { checksPerDay: 0, rowWritesPerDay: 0, requestsPerDay: 0, pushWatchCount: 2, rowWritesShare: 0, requestsShare: 0, warn: false },
        today: null,
        freeTier: { requestsPerDay: 100_000, rowWritesPerDay: 100_000, workerRequestsPerDay: 100_000 },
      },
    });
    const app = await openConnectors(
      watchShell(calls, () => current, (method, params) => {
        if (method === "watch.deleteSecret") {
          current = {
            ...current,
            secrets: current.secrets.map((secret) => (secret.name === params.name ? { ...secret, state: "missing" } : secret)),
          };
        }
        return null;
      }),
    );
    await app.waitFor("id:watches-push-endpoints");
    expect(app.shows("id:watches-push-url-stripe-hook")).toBe(true);
    expect(app.shows("id:watches-push-endpoint-stripe-hook >> text:https://byok-watch-abc.example.workers.dev/v1/push/stripe-hook")).toBe(true);
    expect(app.shows("id:watches-push-disclaimer")).toBe(true);
    expect(app.shows("id:watches-usage-push")).toBe(true);
    expect(app.shows("id:watches-usage >> text:2 webhook watches active (event-driven; excluded from the pull estimate).")).toBe(true);
    expect(app.shows("id:watches-secret-STRIPE_SECRET_OLD >> text:Rotation")).toBe(true);

    calls.length = 0;
    await app.press("id:watches-secret-delete-STRIPE_SECRET_OLD");
    await app.waitFor("id:watches-secret-delete-STRIPE_SECRET_OLD", { state: "gone" });
    expect(sent(calls, "watch.")).toEqual([{ method: "watch.deleteSecret", params: { name: "STRIPE_SECRET_OLD" } }]);
  });
});

describe("Edit Bot › Tools › Connectors (ADR-059 D14)", () => {
  const connectors = (connection: string, enabled: boolean, watches = 0) => ({ connectors: [{ id: "cloudflare", connection, enabled, watches }] });

  test("a connected Cloudflare is one switch in the Bot sheet; Done saves the Bot, then sends bot.setConnector", async () => {
    const calls: Call[] = [];
    const app = await openSheetTools(
      watchShell(calls, () => view(), (method) => (method === "bot.connectors" ? connectors("connected", false, 2) : null)),
    );
    await app.waitFor("id:conv-connector-cloudflare-switch");
    expect(calls.filter((call) => call.method === "bot.connectors")).toEqual([{ method: "bot.connectors", params: { botId: BOT.id } }]);
    expect(app.accessibility("id:conv-connector-cloudflare-switch")?.checked).toBe("false");
    expect(app.shows("text:Its 2 watches keep reporting. Pause or remove them in Settings › Connectors.")).toBe(true);
    await app.press("id:conv-connector-cloudflare-switch");
    await app.waitUntil(() => app.accessibility("id:conv-connector-cloudflare-switch")?.checked === "true");
    expect(app.shows("id:conv-connector-cloudflare-watches")).toBe(false);
    // The switch is a draft until Done.
    expect(calls.some((call) => call.method === "bot.setConnector")).toBe(false);
    await app.press("id:conv-profile-save");
    await app.waitUntil(() => !app.shows("id:conv-profile"));
    const order = calls.filter((call) => call.method === "bot.save" || call.method === "bot.setConnector");
    expect(order.map((call) => call.method)).toEqual(["bot.save", "bot.setConnector"]);
    expect(order[1].params).toEqual({ botId: BOT.id, connector: "cloudflare", enabled: true });
    // The right panel holds no settings: no connector switches there, and nothing reads the device-wide connection.
    await app.keyboard.press("mod+alt+2");
    await app.waitFor("id:inspector-library-tab");
    expect(app.shows("id:conv-connector-cloudflare-switch")).toBe(false);
    expect(calls.some((call) => call.method === "watch.view")).toBe(false);
  });

  test("a switch put back before Done sends nothing", async () => {
    const calls: Call[] = [];
    const app = await openSheetTools(
      watchShell(calls, () => view(), (method) => (method === "bot.connectors" ? connectors("connected", true) : null)),
    );
    await app.waitFor("id:conv-connector-cloudflare-switch");
    await app.press("id:conv-connector-cloudflare-switch");
    await app.waitUntil(() => app.accessibility("id:conv-connector-cloudflare-switch")?.checked === "false");
    await app.press("id:conv-connector-cloudflare-switch");
    await app.waitUntil(() => app.accessibility("id:conv-connector-cloudflare-switch")?.checked === "true");
    await app.press("id:conv-profile-save");
    await app.waitUntil(() => !app.shows("id:conv-profile"));
    expect(calls.some((call) => call.method === "bot.setConnector")).toBe(false);
  });

  test("a Cloudflare that is not connected has no switch, and Connect leaves the sheet for Settings › Connectors", async () => {
    const calls: Call[] = [];
    const app = await openSheetTools(
      watchShell(calls, () => view(), (method) => (method === "bot.connectors" ? connectors("none", false) : null)),
    );
    await app.waitFor("id:conv-connector-cloudflare-connect");
    expect(app.shows("id:conv-connector-cloudflare-switch")).toBe(false);
    await app.press("id:conv-connector-cloudflare-connect");
    await app.waitFor("id:connectors-page");
    expect(app.shows("id:conv-profile")).toBe(false);
    await app.waitFor("id:watches-connect");
  });

  test("a switch the Host refuses on Done keeps the sheet open and says to connect first", async () => {
    const calls: Call[] = [];
    const app = await openSheetTools(
      watchShell(calls, () => view(), (method) => {
        if (method === "bot.connectors") return connectors("connected", false);
        if (method === "bot.setConnector") {
          throw Object.assign(new Error("connector_not_connected: connect Cloudflare in Settings › Connectors first"), { code: "invalid_params" });
        }
        return null;
      }),
    );
    await app.waitFor("id:conv-connector-cloudflare-switch");
    await app.press("id:conv-connector-cloudflare-switch");
    await app.press("id:conv-profile-save");
    await app.waitFor("id:conv-profile-error");
    expect(app.shows("text:Connect it in Settings › Connectors first.")).toBe(true);
    expect(app.shows("id:conv-profile")).toBe(true);
  });
});
