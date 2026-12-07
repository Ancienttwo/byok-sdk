import { describe, expect, open, test } from "nsh/test";
import type { ConnectView, InboundMcpView } from "../../../../src/bridge/domains/connect.ts";
import type { UsageView } from "../../../../src/bridge/domains/usage.ts";
import type { PermissionRulesView } from "../../../../src/bridge/domains/permissions.ts";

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
const KEY_ID = "0123456789abcdef0123456789abcdef";
const NOW = new Date().toISOString();

const PUBLIC_CONNECT: ConnectView = { account: null, inboundMcp: null };

function mcp(overrides: Partial<InboundMcpView> = {}): InboundMcpView {
  return {
    enabled: true,
    endpointUrl: "http://127.0.0.1:41234/mcp",
    stdio: { command: "/Applications/Bots.app/host", args: ["byok-inbound-mcp-stdio"], envVarName: "BYOK_INBOUND_MCP_KEY" },
    scopes: [
      { id: "market.read", label: "Read market data", description: "Quotes and charts", defaultSelected: true },
      { id: "analytics.run", label: "Run analyses", description: "Starts a Bot analysis" },
    ],
    keys: [],
    recentCallsCount: 0,
    ...overrides,
  };
}

function usage(overrides: Partial<UsageView> = {}): UsageView {
  return {
    runtimes: [
      {
        runtimeId: "claude",
        label: "Claude Code",
        fetchedAt: NOW,
        usage: {
          kind: "available",
          plan: "Max",
          rateLimited: false,
          windows: [{ id: "five_hour", label: "5-hour window", usedRatio: 0.42, resetsAt: new Date(Date.now() + 2 * 3_600_000).toISOString() }],
        },
      },
      { runtimeId: "codex", label: "Codex", fetchedAt: NOW, usage: { kind: "reauth_required", reason: "not_authenticated" } },
      { runtimeId: "pi", label: "Pi", fetchedAt: NOW, usage: { kind: "unsupported", reason: "unsupported_auth_mode" } },
    ],
    productMeter: null,
    billingUrl: null,
    ...overrides,
  };
}

function permissions(overrides: Partial<PermissionRulesView> = {}): PermissionRulesView {
  return {
    revision: 0,
    productToolsets: [],
    userToolsets: [{ id: "notes", botAdmitted: false }, { id: "scratch", botAdmitted: false }],
    effects: { browser: false, desktop: false, cloudflare: false, watch: false },
    tools: [
      { server: "agent-browser", tool: "agent_browser_open", family: "browser", toolsetId: "agent-browser", access: "write", defaultDecision: "allow", decision: "allow" },
      { server: "agent-browser", tool: "agent_browser_snapshot", family: "browser", toolsetId: "agent-browser", access: "read", defaultDecision: "allow", decision: "deny" },
      { server: "cua-driver", tool: "kill_app", family: "desktop", toolsetId: "cua-driver", access: "high-risk", defaultDecision: "allow", decision: "allow" },
    ],
    rules: {
      local: { userToolsets: "bot_selection", workspaceAccess: "bot_resources", effectTools: "allow", confirmationMode: "prompt", routineMutations: "allow", memoryMode: "inherit" },
      cloud: { userToolsets: [], workspaceAccess: "read_only", effectTools: "refuse", confirmationMode: "refuse_typed", routineMutations: "refuse", memoryMode: "read_only" },
    },
    ...overrides,
  };
}

interface State {
  connect: () => ConnectView;
  usage?: () => UsageView;
  permissions?: () => PermissionRulesView;
  answer?: (method: string, params: any) => unknown;
}

function shell(calls: Call[], state: State) {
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
        if (method === "connect.view") return state.connect();
        if (method === "connect.mcpCallLog") return [];
        if (method === "usage.view") return (state.usage ?? usage)();
        if (method === "permissions.view") return (state.permissions ?? permissions)();
        return state.answer?.(method, params) ?? null;
      },
    },
  };
}

async function openSettingsPage(modules: ReturnType<typeof shell>, page?: string) {
  const app = await open("../../../App.tsx", { platform: "macos", width: 1280, height: 900, modules });
  await app.waitFor(`id:conv-bot-${BOT.id}`);
  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-nav-usage");
  if (page !== undefined) {
    // Connect apps lives on the Connections page.
    await app.press(`id:settings-nav-${page === "connect" ? "connectors" : page}`);
    await app.waitFor(`id:${page}-page`);
  }
  return app;
}

const sent = (calls: Call[], prefix: string) =>
  calls.filter((call) => call.method.startsWith(prefix) && !call.method.endsWith(".view") && call.method !== "connect.mcpCallLog");

describe("Settings › Connect apps, Usage, Permissions (ADR-065 Slice 4, #2692)", () => {
  test("a build with no product account and no inbound MCP shows no Connect apps section and no web rules", async () => {
    const calls: Call[] = [];
    const app = await openSettingsPage(shell(calls, { connect: () => PUBLIC_CONNECT }));
    await app.waitUntil(() => calls.some((call) => call.method === "connect.view"));
    await app.press("id:settings-nav-connectors");
    await app.waitFor("id:settings-page-connectors");
    expect(app.shows("id:settings-page-connect")).toBe(false);
    await app.press("id:settings-nav-permissions");
    await app.waitFor("id:permissions-local");
    expect(app.shows("id:permissions-cloud")).toBe(false);
    expect(app.shows("id:permissions-product")).toBe(false);
  });

  test("a failed Connect read keeps the section with its Retry", async () => {
    const calls: Call[] = [];
    let fail = true;
    const app = await openSettingsPage(
      shell(calls, {
        connect: () => {
          if (fail) throw Object.assign(new Error("Host busy"), { code: "method_failed" });
          return { account: null, inboundMcp: mcp() };
        },
      }),
    );
    await app.press("id:settings-nav-connectors");
    await app.waitFor("id:connect-retry");
    fail = false;
    await app.press("id:connect-retry");
    await app.waitFor("id:connect-mcp");
  });

  test("sign-in shows the code, the checked link and its QR code, and Cancel names the session", async () => {
    const calls: Call[] = [];
    let current: ConnectView = { account: { label: "Acme", status: { state: "disconnected" } }, inboundMcp: null };
    const authorizing: ConnectView = {
      account: {
        label: "Acme",
        status: {
          state: "authorizing",
          sessionId: "s-1",
          userCode: "WDJB-MJHT",
          verificationUrl: "https://acme.example/device",
          expiresAt: new Date(Date.now() + 600_000).toISOString(),
        },
      },
      inboundMcp: null,
    };
    const app = await openSettingsPage(
      shell(calls, {
        connect: () => current,
        answer: (method) => {
          if (method === "connect.accountStart") {
            current = authorizing;
            return current.account;
          }
          if (method === "connect.accountCancel") {
            current = { account: { label: "Acme", status: { state: "disconnected" } }, inboundMcp: null };
            return current.account;
          }
          return null;
        },
      }),
      "connect",
    );
    await app.waitFor("id:connect-account-disconnected");
    expect(app.shows("id:connect-mcp")).toBe(false);
    await app.press("id:connect-account-sign-in");
    await app.waitFor("id:connect-account-authorizing");
    expect(app.shows("text:WDJB-MJHT")).toBe(true);
    expect(app.shows("text:https://acme.example/device")).toBe(true);
    expect(app.accessibility("id:connect-auth-qr")?.label).toBe("Sign-in link as a QR code");
    await app.press("id:connect-auth-cancel");
    await app.waitFor("id:connect-account-disconnected");
    expect(sent(calls, "connect.")).toEqual([
      { method: "connect.accountStart", params: null },
      { method: "connect.accountCancel", params: { sessionId: "s-1" } },
    ]);
  });

  test("a connected account shows its relay state, and Sign out asks first", async () => {
    const calls: Call[] = [];
    const app = await openSettingsPage(
      shell(calls, {
        connect: () => ({
          account: { label: "Acme", status: { state: "connected", accountLabel: "me@acme", pairedAt: NOW, relayState: "reconnecting" } },
          inboundMcp: null,
        }),
      }),
      "connect",
    );
    await app.waitFor("id:connect-account-connected");
    expect(app.shows("id:connect-account-relay >> text:Reconnecting")).toBe(true);
    app.onDialog(() => "Cancel");
    await app.press("id:connect-account-sign-out");
    expect(sent(calls, "connect.")).toEqual([]);
    app.onDialog(() => "Sign out");
    await app.press("id:connect-account-sign-out");
    await app.waitUntil(() => sent(calls, "connect.").length === 1);
    expect(sent(calls, "connect.")).toEqual([{ method: "connect.accountUnpair", params: null }]);
  });

  test("a new key shows once with its default scope, and revoking asks first", async () => {
    const calls: Call[] = [];
    let current = mcp();
    const app = await openSettingsPage(
      shell(calls, {
        connect: () => ({ account: null, inboundMcp: current }),
        answer: (method, params) => {
          if (method === "connect.mcpCreateKey") {
            const key = { keyId: KEY_ID, name: params.name, scopes: params.scopes, createdAt: Date.now(), lastUsedAt: null, revokedAt: null };
            current = mcp({ keys: [key] });
            return { key, secretOnce: `byok_mcp_${KEY_ID}.secret-shown-once` };
          }
          if (method === "connect.mcpRevokeKey") {
            current = mcp({ keys: [{ ...current.keys[0]!, revokedAt: Date.now() }] });
            return current;
          }
          return null;
        },
      }),
      "connect",
    );
    await app.waitFor("id:connect-mcp");
    expect(app.shows("id:connect-account")).toBe(false);
    expect(app.shows("text:/^\\/Applications\\/Bots\\.app\\/host byok-inbound-mcp-stdio$/")).toBe(true);
    expect(app.shows("id:connect-keys-none")).toBe(true);

    await app.press("id:connect-key-new");
    await app.waitFor("id:connect-key-dialog");
    expect(app.accessibility("id:connect-key-scope-market.read")?.checked).toBe("true");
    expect(app.accessibility("id:connect-key-create")?.disabled).toBe(true);
    await app.type("id:connect-key-name", "My editor");
    await app.press("id:connect-key-create");
    await app.waitFor("id:connect-key-secret");
    expect(app.shows(`text:byok_mcp_${KEY_ID}.secret-shown-once`)).toBe(true);
    await app.press("id:connect-key-done");
    await app.waitUntil(() => !app.shows("id:connect-key-dialog"));
    expect(app.shows(`text:byok_mcp_${KEY_ID}.secret-shown-once`)).toBe(false);
    await app.waitFor(`id:connect-key-${KEY_ID}`);

    app.onDialog(() => "Revoke");
    await app.press(`id:connect-key-revoke-${KEY_ID}`);
    await app.waitUntil(() => app.shows(`id:connect-key-${KEY_ID} >> text:Revoked`));
    expect(sent(calls, "connect.")).toEqual([
      { method: "connect.mcpCreateKey", params: { name: "My editor", scopes: ["market.read"] } },
      { method: "connect.mcpRevokeKey", params: { keyId: KEY_ID } },
    ]);
  });

  test("usage shows quota bars, sends a signed-out agent to its sign-in, and says why an agent has no quota", async () => {
    const calls: Call[] = [];
    const app = await openSettingsPage(
      shell(calls, {
        connect: () => PUBLIC_CONNECT,
        answer: (method) => (method === "usage.refresh" ? usage() : method === "settings.device" ? { runtimes: [] } : null),
      }),
      "usage",
    );
    await app.waitFor("id:usage-runtime-claude");
    expect(app.shows("id:usage-window-claude-five_hour >> text:/^42% used · resets in /")).toBe(true);
    expect(app.shows("id:usage-runtime-pi >> text:Uses your own API keys, so there's no subscription quota.")).toBe(true);
    expect(app.shows("id:usage-product")).toBe(false);
    await app.press("id:usage-refresh");
    await app.waitUntil(() => calls.some((call) => call.method === "usage.refresh"));
    expect(calls.find((call) => call.method === "usage.refresh")?.params).toEqual({ target: "all" });
    await app.press("id:usage-runtime-codex-sign-in");
    await app.waitFor("id:settings-page-agents");
  });

  test("a product meter shows its rows and the billing link", async () => {
    const calls: Call[] = [];
    const app = await openSettingsPage(
      shell(calls, {
        connect: () => PUBLIC_CONNECT,
        usage: () => usage({
          productMeter: {
            status: "available",
            title: "Acme plan",
            planLabel: "Pro",
            fetchedAt: NOW,
            rows: [
              { label: "Credits", used: 120, pending: 5, limit: 1000, unit: "credits", reset: null },
              { label: "Reports", used: 3, pending: 0, limit: null, unit: "reports", reset: null },
            ],
          },
          billingUrl: "https://acme.example/billing",
        }),
      }),
      "usage",
    );
    await app.waitFor("id:usage-product");
    expect(app.shows("text:Acme plan")).toBe(true);
    expect(app.shows("id:usage-meter-Credits >> text:120 of 1,000 credits · 5 credits pending")).toBe(true);
    expect(app.shows("id:usage-meter-Reports >> text:3 reports")).toBe(true);
    expect(app.shows("id:usage-billing")).toBe(true);
  });

  test("web rules: locked rows have no control, a tool is opted in by revision", async () => {
    const calls: Call[] = [];
    let current = permissions({
      productToolsets: [{
        id: "acme-market", label: "Market data", source: "product", locked: true, readOnly: true, attachment: "all_bots",
        servers: [{ name: "market", transport: "stdio", approveTools: ["quote"] }], allowedOrigins: ["local", "cloud"],
      }],
    });
    const app = await openSettingsPage(
      shell(calls, {
        connect: () => ({ account: { label: "Acme", status: { state: "connected", pairedAt: NOW, relayState: "connected" } }, inboundMcp: null }),
        permissions: () => current,
        answer: (method, params) => {
          if (method === "permissions.updateOrigin") {
            current = permissions({ ...current, revision: current.revision + 1, rules: { ...current.rules, cloud: { ...current.rules.cloud, userToolsets: params.userToolsets } } });
            return { ok: true, view: current };
          }
          return null;
        },
      }),
      "permissions",
    );
    await app.waitFor("id:permissions-cloud");
    expect(app.shows("id:permissions-product-acme-market >> text:Locked")).toBe(true);
    expect(app.shows("id:permissions-cloud-effects >> text:Locked")).toBe(true);
    await app.press("id:permissions-cloud-toolset-notes");
    await app.waitUntil(() => app.accessibility("id:permissions-cloud-toolset-notes")?.checked === "true");
    expect(sent(calls, "permissions.")).toEqual([
      { method: "permissions.updateOrigin", params: { origin: "cloud", expectedRevision: 0, userToolsets: ["notes"] } },
    ]);
  });

  test("each tool's allow / ask / deny: plain names, the default shown when changed, and the default clears the override (#2856)", async () => {
    const calls: Call[] = [];
    let current = permissions();
    const app = await openSettingsPage(
      shell(calls, {
        connect: () => PUBLIC_CONNECT,
        permissions: () => current,
        answer: (method, params) => {
          if (method === "permissions.setToolDecision") {
            const tools = (current.tools ?? []).map((row) =>
              row.server === params.server && row.tool === params.tool ? { ...row, decision: params.decision ?? row.defaultDecision } : row,
            );
            current = permissions({ ...current, revision: current.revision + 1, tools });
            return { ok: true, view: current };
          }
          return null;
        },
      }),
      "permissions",
    );
    await app.waitFor("id:permissions-tools");
    expect(app.shows("text:Open a web page")).toBe(true);
    expect(app.shows("text:Changes things")).toBe(true);
    expect(app.shows("text:Only looks · Default: Allow")).toBe(true);
    expect(app.shows("text:Risky: it always asks you first")).toBe(true);
    expect(app.shows("text:agent_browser_open")).toBe(false);

    await app.press("id:permissions-tool-agent-browser-agent_browser_open-decision");
    await app.press("text:Ask me each time");
    await app.waitUntil(() => sent(calls, "permissions.").length === 1);
    await app.waitFor("text:Changes things · Default: Allow");
    await app.press("id:permissions-tool-agent-browser-agent_browser_snapshot-decision");
    await app.press("text:Allow >> nth=1");
    await app.waitUntil(() => sent(calls, "permissions.").length === 2);
    expect(sent(calls, "permissions.")).toEqual([
      { method: "permissions.setToolDecision", params: { expectedRevision: 0, server: "agent-browser", tool: "agent_browser_open", decision: "ask" } },
      { method: "permissions.setToolDecision", params: { expectedRevision: 1, server: "agent-browser", tool: "agent_browser_snapshot", decision: null } },
    ]);
  });
});
