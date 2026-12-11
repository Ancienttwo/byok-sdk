import { describe, expect, open, test } from "nsh/test";
import type { CcSwitchProvider, MagpieGateway } from "../../../../src/keys/import-sources.ts";

type Call = { method: string; params: any };

const BOT = {
  id: "bot-1", name: "Writer", role: "Writes", persona: "Short.", model: "claude", archived: false, state: "idle",
  pendingApprovals: 0, mainThreadId: "main:bot-1",
};

const CC_SWITCH: CcSwitchProvider[] = [
  { app: "claude", id: "official", name: "Claude Official", current: false, baseUrl: null, model: null, hasKey: false },
  { app: "claude", id: "glm", name: "Zhipu GLM en", current: true, baseUrl: "https://api.z.ai/api/anthropic", model: "GLM-4.6", hasKey: true },
  { app: "codex", id: "deepseek", name: "DeepSeek", current: true, baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", hasKey: true },
];

const MAGPIE: MagpieGateway = {
  status: "running", baseUrl: "http://127.0.0.1:3425/v1", version: "0.9.1",
  models: [
    { id: "anthropic/claude-sonnet-5", label: "Claude Sonnet 5", contextWindow: 200000, maxTokens: 64000, reasoning: true, images: true },
    { id: "local/qwen3", label: "local/qwen3", contextWindow: null, maxTokens: null, reasoning: false, images: false },
  ],
};

function shell(calls: Call[], magpie: MagpieGateway = MAGPIE, ccSwitch: CcSwitchProvider[] | null = CC_SWITCH) {
  const stored: any[] = [];
  return {
    "byok-nsh-adapter": {
      "ByokShell.start": { started: true, alreadyStarted: false, state: { state: "running", pid: 1, activeWork: 0 } },
      "ByokShell.call": (method: string, params: any) => {
        calls.push({ method, params });
        if (method === "keys.list") return stored;
        if (method === "keys.sources") return { ccSwitch };
        if (method === "keys.magpie") return magpie;
        if (method === "keys.submit") {
          const status = { ...params.configuration, kind: "model", secret_configured: params.op === "import", configuration_pending: false };
          stored.push(status);
          return status;
        }
        if (method === "board.view") return { bots: [BOT], roles: [], models: [], groups: [], needsYou: 0, busy: false };
        if (method === "activity.cards") return [];
        if (method === "bot.library") return { botId: params?.botId, threads: [] };
        if (method === "routine.list") return [];
        if (method === "bot.memory") return { resident: null, notes: null, lastDream: null, nextDream: null };
        return null;
      },
    },
  };
}

async function openAiAccounts(modules: ReturnType<typeof shell>) {
  const app = await open("../../../App.tsx", { platform: "macos", width: 1280, height: 900, modules, storage: { language: "zh-Hans" } });
  await app.waitFor(`id:conv-bot-${BOT.id}`);
  await app.keyboard.press("mod+,");
  await app.press("id:settings-nav-agents");
  await app.waitFor("id:settings-import-cc-switch-row");
  return app;
}

describe("AI accounts › bring in another app's setup (ADR-0070)", () => {
  test("cc-switch: every provider with a key starts picked, sign-ins say why not, and Add sends only names, never a key", async () => {
    const calls: Call[] = [];
    const app = await openAiAccounts(shell(calls));
    await app.press("id:settings-import-cc-switch");
    await app.waitFor("id:settings-import-offer-cc:claude:glm");
    expect(app.texts()).toContain("api.z.ai · GLM-4.6");
    expect(app.texts()).toContain("用 AI 自己的登录，不用导入");
    expect(app.accessibility("id:settings-import-pick-cc:claude:official")?.disabled).toBe(true);
    expect(app.accessibility("id:settings-import-pick-cc:codex:deepseek")?.checked).toBe("true");

    await app.press("id:settings-import-pick-cc:codex:deepseek");
    await app.waitFor("text:添加 1 个");
    await app.press("id:settings-import-confirm");
    await app.waitFor("id:settings-import-done");
    const submits = calls.filter((call) => call.method === "keys.submit");
    expect(submits).toHaveLength(1);
    expect(submits[0]!.params).toMatchObject({ op: "import", source: { app: "claude", id: "glm" }, configuration: { provider_kind: "zai", enabled: true } });
    expect(JSON.stringify(submits[0]!.params)).not.toContain("secret");
    expect(app.shows("id:settings-import-dialog")).toBe(false);
  });

  test("Magpie: Connect shows only when it runs; the owner picks the models, and each comes in with no key", async () => {
    const calls: Call[] = [];
    const app = await openAiAccounts(shell(calls));
    await app.waitFor("text:已在本机运行 · 2 个模型");
    await app.press("id:settings-import-magpie");
    await app.waitFor("id:settings-import-offer-magpie:local/qwen3");
    expect(app.accessibility("id:settings-import-confirm")?.disabled).toBe(true);
    await app.press("id:settings-import-pick-magpie:anthropic/claude-sonnet-5");
    await app.press("id:settings-import-confirm");
    await app.waitFor("id:settings-import-done");
    const submits = calls.filter((call) => call.method === "keys.submit");
    expect(submits.map((call) => call.params.op)).toEqual(["configure"]);
    expect(submits[0]!.params.configuration).toMatchObject({ auth_mode: "none", base_url: "http://127.0.0.1:3425/v1", model: "anthropic/claude-sonnet-5" });
  });

  test("a Magpie that is not running offers no Connect, and a computer without cc-switch says so", async () => {
    const calls: Call[] = [];
    const app = await openAiAccounts(shell(calls, { status: "not_running" }, null));
    await app.waitFor("text:Magpie 没有在运行，打开它后再回来。");
    expect(app.shows("id:settings-import-magpie")).toBe(false);
    await app.press("id:settings-import-cc-switch");
    await app.waitFor("text:这台电脑上没有找到 cc-switch。");
    expect(app.accessibility("id:settings-import-confirm")?.disabled).toBe(true);
  });
});
