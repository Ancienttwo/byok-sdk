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
    auth: { status: "signed_out", checkedAt: 1 },
    login: { status: "idle" },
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
    links: { workers: "https://dash.cloudflare.com/" },
    ...overrides,
  };
}

const CONNECTED = {
  state: "connected",
  accountId: ACCOUNT,
  url: "https://byok-watch-abc.example.workers.dev",
  scriptName: "byok-watch-abc",
  generation: 1,
} as const;
const SIGNED_IN = { status: "signed_in", accounts: [{ id: ACCOUNT, name: "Kito" }], email: "kito@example.com", checkedAt: 2 } as const;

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
        if (method === "routine.list") return [];
        if (method === "bot.memory") return { resident: null, notes: null, lastDream: null, nextDream: null };
        if (method === "watch.view") return current();
        if (method === "google.view") return { state: "unavailable", email: null, services: { drive: false }, login: null };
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
  await app.waitFor("id:connections-page");
  return app;
}

/** Opens the selected Bot's sheet (Edit Bot…) on its Tools tab. */
async function openSheetTools(modules: ReturnType<typeof watchShell>) {
  const app = await open("../../../App.tsx", { platform: "macos", width: 1280, height: 900, modules });
  await app.waitFor(`id:conv-bot-${BOT.id}`);
  await app.press(`id:conv-bot-${BOT.id}`);
  await app.press("id:conv-more");
  await app.press("id:conv-edit-profile");
  await app.press("id:bot-settings-tab-tools");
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

  test("Connect runs Cloudflare's own sign-in: the link as a QR code and the one-time code, then the Worker is set up by itself", async () => {
    const calls: Call[] = [];
    let current = view();
    const app = await openConnectors(
      watchShell(calls, () => current, (method) => {
        if (method === "watch.login") {
          current = view({ login: { status: "challenge", mode: "device-code", verificationUrl: "https://dash.cloudflare.com/oauth/device?user_code=QX4M-82LP", userCode: "QX4M-82LP", startedAt: 1 } });
          return current;
        }
        if (method === "watch.connect") {
          current = view({ connection: CONNECTED, auth: SIGNED_IN });
          return current;
        }
        return null;
      }),
    );
    await app.waitFor("id:watches-connect");
    expect(app.shows("text:Cloudflare price alerts")).toBe(true);
    expect(app.shows("id:watches-account")).toBe(false);
    calls.length = 0;
    await app.press("id:watches-connect");
    await app.waitFor("id:watches-signin-code");
    expect(app.shows("text:QX4M-82LP")).toBe(true);
    expect(app.shows("id:watches-signin-qr")).toBe(true);
    expect(app.shows("id:watches-connect")).toBe(false);
    expect(sent(calls, "watch.")).toEqual([{ method: "watch.login", params: { mode: "device-code" } }]);

    // `cf` reports the sign-in (the Host's `watch.auth` push re-reads the page; here, leaving and coming back does): one
    // account, so the Worker is set up without another press.
    current = view({ auth: SIGNED_IN });
    await app.press("id:settings-nav-general");
    await app.press("id:settings-nav-connectors");
    await app.waitUntil(() => sent(calls, "watch.connect").length === 1, { timeout: 4000 });
    expect(sent(calls, "watch.connect")).toEqual([{ method: "watch.connect", params: { accountId: ACCOUNT } }]);
    await app.waitFor("id:watches-state");
    expect(app.shows("text:Connected · kito@example.com · 0 alerts running")).toBe(true);
  });

  test("a sign-in can be cancelled, and signed in to several accounts the owner picks one; setting up says it may take a minute", async () => {
    const calls: Call[] = [];
    let current = view({ login: { status: "challenge", mode: "device-code", verificationUrl: "https://dash.cloudflare.com/oauth/device", userCode: "ABCD-1234", startedAt: 1 } });
    // `press` resolves once the app is quiet, after the connect settled; the stub reads the page while it runs.
    let shownWhileConnecting: boolean | undefined;
    const app = await openConnectors(
      watchShell(calls, () => current, (method) => {
        if (method === "watch.cancelLogin") {
          current = view({ auth: { ...SIGNED_IN, accounts: [{ id: ACCOUNT, name: "Kito" }, { id: "f".repeat(32), name: "Work" }] } });
          return current;
        }
        if (method === "watch.connect") {
          return new Promise((resolve) =>
            setTimeout(() => {
              shownWhileConnecting = app.shows("text:Setting up your Worker. This can take up to a minute…");
              resolve(null);
            }, 50),
          );
        }
        return null;
      }),
    );
    await app.waitFor("id:watches-signin-cancel");
    await app.press("id:watches-signin-cancel");
    await app.waitFor("id:watches-account");
    expect(app.accessibility("id:watches-connect")?.disabled).toBe(true);
    await app.press("id:watches-account-connect");
    await app.waitUntil(() => sent(calls, "watch.connect").length === 1);
    expect(sent(calls, "watch.").map((call) => call.method)).toEqual(["watch.cancelLogin", "watch.connect"]);
    expect(sent(calls, "watch.connect")[0]!.params).toEqual({ accountId: ACCOUNT });
    expect(shownWhileConnecting).toBe(true);
    await app.waitUntil(() => !app.shows("id:watches-connect-taking-effect"));
  });

  test("connected: a missing data key is saved to custody, a saved one is written into the Worker, and a watch pauses and is removed in two steps", async () => {
    const calls: Call[] = [];
    let current = view({
      connection: CONNECTED,
      auth: SIGNED_IN,
      secrets: [{ name: "DATA_API_KEY", state: "missing" }],
      watches: [watchRow()],
      usage: {
        projected: { checksPerDay: 79, rowWritesPerDay: 158, requestsPerDay: 79, pushWatchCount: 0, rowWritesShare: 0.00158, requestsShare: 0.00079, warn: false },
        today: { day: "2026-12-04", checks: 1200, rowWrites: 2400, alarms: 12 },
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
    await app.waitFor("id:watch-w-1");
    expect(app.shows("text:Connected · kito@example.com · 1 alert running · 2.4% of today's free quota used")).toBe(true);
    // Settings lists every Bot's watches, each with its Bot.
    expect(app.shows("text:Not checked yet. · Bot: Writer · 2 hits")).toBe(true);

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

  test("Check, Change the alert key and Disconnect sit in the row's ⋯ menu; Disconnect asks once more", async () => {
    const calls: Call[] = [];
    let current = view({ connection: CONNECTED, auth: SIGNED_IN });
    const app = await openConnectors(
      watchShell(calls, () => current, (method) => {
        if (method === "watch.disconnect") current = view({ auth: SIGNED_IN });
        return null;
      }),
    );
    await app.waitFor("id:watches-more");
    expect(app.shows("id:watches-disconnect")).toBe(false);
    await app.press("id:watches-more");
    await app.press("id:watches-rotate");
    await app.waitUntil(() => sent(calls, "watch.rotateInboxKey").length === 1);
    await app.press("id:watches-more");
    await app.press("id:watches-disconnect");
    await app.waitFor("id:watches-disconnect-detail");
    expect(sent(calls, "watch.disconnect")).toEqual([]);
    await app.press("id:watches-disconnect-cancel");
    await app.waitFor("id:watches-disconnect-detail", { state: "gone" });
    await app.press("id:watches-more");
    await app.press("id:watches-disconnect");
    await app.press("id:watches-disconnect-confirm");
    await app.waitFor("id:watches-connect");
    expect(sent(calls, "watch.disconnect").length).toBe(1);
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
    expect(app.shows("text:Setting up didn't finish, so a Worker named byok-watch-1b2ecef6742da418 may be left in your Cloudflare account. Delete it there if you see it, then clear this to start again.")).toBe(true);
    expect(app.shows("id:watches-connect")).toBe(false);
    await app.press("id:watches-clear");
    await app.waitFor("id:watches-connect");
    expect(sent(calls, "watch.").map((call) => call.method)).toEqual(["watch.disconnect"]);
  });

  test("a Worker on another template offers Update, and the press is the confirmation", async () => {
    const calls: Call[] = [];
    let current = view({ connection: { ...CONNECTED, state: "upgrade_needed" }, auth: SIGNED_IN });
    const app = await openConnectors(
      watchShell(calls, () => current, (method) => {
        if (method === "watch.upgradeTemplate") current = view({ connection: { ...CONNECTED, generation: 2 }, auth: SIGNED_IN });
        return null;
      }),
    );
    await app.waitFor("id:watches-upgrade-needed");
    await app.press("id:watches-upgrade");
    await app.waitFor("id:watches-upgrade-needed", { state: "gone" });
    expect(sent(calls, "watch.").map((call) => call.method)).toEqual(["watch.upgradeTemplate"]);
  });

  test("signed out while connected offers Sign in again", async () => {
    const calls: Call[] = [];
    const app = await openConnectors(watchShell(calls, () => view({ connection: CONNECTED })));
    await app.waitFor("id:watches-signin-again");
    await app.press("id:watches-signin-again");
    await app.waitUntil(() => sent(calls, "watch.login").length === 1);
  });

  test("upgrade_needed shows breaking, action_required and recovered watch impacts with secret names, and a clean notice when all are compatible", async () => {
    const calls: Call[] = [];
    let current = view({
      connection: { ...CONNECTED, state: "upgrade_needed" },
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

    await app.press("id:watches-more");
    await app.press("id:watches-refresh");
    await app.waitFor("id:watches-upgrade-impact-none");
    expect(app.shows("id:watches-upgrade-impact")).toBe(false);
    expect(app.shows("text:All 2 watches are compatible with this update.")).toBe(true);
  });

  test("a watch not written back after an update says so, and Write them back retries only that", async () => {
    const calls: Call[] = [];
    let current = view({ connection: { ...CONNECTED, generation: 2 }, watches: [watchRow({ restoring: true })] });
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
      watchShell(calls, () => view({ connection: CONNECTED, watches: [watchRow()] }), (method) => {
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
      pushEndpoints: [
        { sourceId: "stripe-hook", label: "Stripe payout", vendor: "stripe", url: "https://byok-watch-abc.example.workers.dev/v1/push/stripe-hook" },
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
          current = { ...current, secrets: current.secrets.map((secret) => (secret.name === params.name ? { ...secret, state: "missing" } : secret)) };
        }
        return null;
      }),
    );
    await app.waitFor("id:watches-push-endpoints");
    expect(app.shows("id:watches-push-endpoint-stripe-hook >> text:https://byok-watch-abc.example.workers.dev/v1/push/stripe-hook")).toBe(true);
    expect(app.shows("id:watches-push-disclaimer")).toBe(true);
    expect(app.texts().some((text) => text.includes("2 webhook watches active (event-driven; excluded from the pull estimate)."))).toBe(true);
    expect(app.shows("id:watches-secret-STRIPE_SECRET_OLD >> text:Rotation")).toBe(true);

    calls.length = 0;
    await app.press("id:watches-secret-delete-STRIPE_SECRET_OLD");
    await app.waitFor("id:watches-secret-delete-STRIPE_SECRET_OLD", { state: "gone" });
    expect(sent(calls, "watch.")).toEqual([{ method: "watch.deleteSecret", params: { name: "STRIPE_SECRET_OLD" } }]);
  });
});

describe("Edit Bot › Tools › Connectors (ADR-059 D14)", () => {
  const connectors = (connection: string, enabled: boolean, watches = 0) => ({ connectors: [{ id: "cloudflare", connection, enabled, watches }] });

  test("a connected Cloudflare is one switch in the Bot's settings, sent as bot.setConnector at once", async () => {
    const calls: Call[] = [];
    const app = await openSheetTools(
      watchShell(calls, () => view(), (method, params) => {
        if (method === "bot.connectors") return connectors("connected", false, 2);
        return method === "bot.setConnector" ? connectors("connected", params.enabled, 2) : null;
      }),
    );
    await app.waitFor("id:conv-connector-cloudflare-switch");
    expect(app.shows("text:Cloudflare price alerts")).toBe(true);
    expect(calls.filter((call) => call.method === "bot.connectors")).toEqual([{ method: "bot.connectors", params: { botId: BOT.id } }]);
    expect(app.accessibility("id:conv-connector-cloudflare-switch")?.checked).toBe("false");
    expect(app.shows("text:Its 2 watches keep reporting. Pause or remove them in Settings › Connectors.")).toBe(true);
    await app.press("id:conv-connector-cloudflare-switch");
    await app.waitUntil(() => app.accessibility("id:conv-connector-cloudflare-switch")?.checked === "true");
    expect(app.shows("id:conv-connector-cloudflare-watches")).toBe(false);
    await app.waitUntil(() => calls.some((call) => call.method === "bot.setConnector"));
    const sentCalls = calls.filter((call) => call.method === "bot.save" || call.method === "bot.setConnector");
    expect(sentCalls).toEqual([{ method: "bot.setConnector", params: { botId: BOT.id, connector: "cloudflare", enabled: true } }]);
    // The Library tab holds no settings: no connector switches there, and nothing reads the device-wide connection.
    await app.keyboard.press("mod+alt+2");
    await app.waitFor("id:inspector-library-tab");
    expect(app.shows("id:conv-connector-cloudflare-switch")).toBe(false);
    expect(calls.some((call) => call.method === "watch.view")).toBe(false);
  });

  test("each flip of the switch is sent in order, and the saved state shows", async () => {
    const calls: Call[] = [];
    let enabled = true;
    const app = await openSheetTools(
      watchShell(calls, () => view(), (method, params) => {
        if (method === "bot.setConnector") enabled = params.enabled;
        return method === "bot.connectors" || method === "bot.setConnector" ? connectors("connected", enabled) : null;
      }),
    );
    await app.waitFor("id:conv-connector-cloudflare-switch");
    await app.press("id:conv-connector-cloudflare-switch");
    await app.waitUntil(() => app.accessibility("id:conv-connector-cloudflare-switch")?.checked === "false");
    await app.waitUntil(() => calls.filter((call) => call.method === "bot.setConnector").length === 1);
    await app.press("id:conv-connector-cloudflare-switch");
    await app.waitUntil(() => app.accessibility("id:conv-connector-cloudflare-switch")?.checked === "true");
    await app.waitUntil(() => calls.filter((call) => call.method === "bot.setConnector").length === 2);
    expect(calls.filter((call) => call.method === "bot.setConnector").map((call) => call.params.enabled)).toEqual([false, true]);
    await app.waitFor("id:bot-settings-state >> text:Saved.");
  });

  test("a Cloudflare that is not connected has no switch, and Connect opens Settings › Connectors", async () => {
    const calls: Call[] = [];
    const app = await openSheetTools(
      watchShell(calls, () => view(), (method) => (method === "bot.connectors" ? connectors("none", false) : null)),
    );
    await app.waitFor("id:conv-connector-cloudflare-connect");
    expect(app.shows("id:conv-connector-cloudflare-switch")).toBe(false);
    await app.press("id:conv-connector-cloudflare-connect");
    await app.waitFor("id:connections-page");
    expect(app.shows("id:bot-settings")).toBe(false);
    await app.waitFor("id:watches-connect");
  });

  test("a switch the Host refuses goes back, and the settings say to connect first", async () => {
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
    await app.waitFor("id:bot-settings-state >> text:/Connect it in Settings › Connectors first\\.$/");
    await app.waitUntil(() => app.accessibility("id:conv-connector-cloudflare-switch")?.checked === "false");
  });
});

describe("Settings › Connections: the connectors one under the other, each a flat row (#2993, settings review)", () => {
  const CONNECT = {
    account: { label: "Acme", status: { state: "connected", accountLabel: "kito", pairedAt: "2026-12-09T00:00:00Z", relayState: "connected" } },
    inboundMcp: {
      enabled: true,
      endpointUrl: "http://127.0.0.1:41234/mcp",
      stdio: { command: "/Applications/Bots.app/host", args: ["byok-inbound-mcp-stdio"], envVarName: "BYOK_INBOUND_MCP_KEY" },
      scopes: [],
      keys: [],
      recentCallsCount: 0,
    },
  };
  const CF_ERROR = "cloudflare_api_error: No Cloudflare dev-server is installed in this project.\nA project must declare exactly one of @cloudflare/vite-plugin / wrangler";
  const shell = (calls: Call[]) =>
    watchShell(calls, () => view({ lastError: { code: "cloudflare_api_error", message: CF_ERROR, at: 1 } }), (method) => {
      if (method === "connect.view") return CONNECT;
      if (method === "connect.mcpCallLog") return [];
      return null;
    });

  test("Cloudflare and the product account sit on one page; Cloudflare's error is one line under its own row", async () => {
    const app = await openConnectors(shell([]));
    await app.waitFor("id:connect-account");
    expect(app.shows("id:watches-cloudflare")).toBe(true);
    // The MCP server for other apps is no connection: it lives in Advanced › Use from other apps.
    expect(app.shows("id:connect-mcp")).toBe(false);

    await app.waitFor("id:watches-error");
    expect(app.shows("id:watches-error >> text:cloudflare_api_error: No Cloudflare dev-server is installed in this project.")).toBe(true);
    expect(app.texts().some((text) => text.includes("@cloudflare/vite-plugin"))).toBe(false);
    await app.press("id:watches-error-details");
    expect(app.texts().some((text) => text.includes("@cloudflare/vite-plugin"))).toBe(true);
    // The account below is not touched by Cloudflare's error.
    expect(app.shows("id:connect-account-error")).toBe(false);

    await app.press("id:settings-nav-apps");
    await app.waitFor("id:connect-mcp");
    expect(app.shows("id:connect-account")).toBe(false);
  });
});
