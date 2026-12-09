import { describe, expect, open, test, type App } from "nsh/test";
import nshConfig from "../../nsh.json";
import trayIcon from "../../assets/tray/tray.png";
import brandUi from "../../brand/ui.ts";
import type { BoardView } from "../../../src/host/conversation/types.ts";
import type { BotView, ConversationItem } from "../../../src/host/conversation/view.ts";
import type { RoomSummary, RoomView } from "../../../src/host/rooms/view.ts";
import type { ThreadSummary } from "../../../src/host/threads/project.ts";
import { artifactsOf, mainId, mainSummary } from "../features/threads/testkit.ts";
import { botAvatar, validateBrandAvatars } from "./bot-avatar.tsx";
import { serifClasses } from "../ui/fonts.ts";

const tailwindFonts = nshConfig.tailwind.fontFamily as Record<string, string | undefined>;
const CONFIGURED_SANS = nshConfig.theme.cssVars.theme["font-sans"];
const CONFIGURED_CJK_HANS = tailwindFonts["cjk-hans"]!;
const CONFIGURED_CJK_HANT = tailwindFonts["cjk-hant"]!;
const CONFIGURED_SERIF = tailwindFonts.serif;
const HAS_SERIF = brandUi.fonts.serif !== null && brandUi.fonts.serif.length > 0;

describe("app components on the kit", () => {
  test("the Host status pairs a glyph in the state's tone with muted words", async () => {
    const app = await open("./components.fixture.tsx", { platform: "macos", width: 1000, height: 600, colorScheme: "light" });
    const cases = [
      ["id:host-starting", "◐", "Starting"],
      ["id:host-running", "●", "Running (2 active)"],
      ["id:host-idle", "●", "Running"],
      ["id:host-restarting", "↻", "Restarting (2s)"],
      ["id:host-stopped", "■", "Stopped"],
      ["id:host-failed", "▲", "Failed"],
      ["id:host-offline", "■", "Offline"],
    ] as const;
    for (const [selector, glyph, label] of cases) {
      expect(app.shows(`${selector} >> text:${glyph}`)).toBe(true);
      expect(app.shows(`${selector} >> text:${label}`)).toBe(true);
      expect(app.accessibility(selector)?.label).toBe(label);
    }
    // A quiet line, no pill: running's glyph takes the success tone and failed's the destructive one; the words stay muted.
    expect(app.viewStyle("id:host-running")?.backgroundColor ?? null).toBeNull();
    expect(app.spanStyle("id:host-running >> text:●").color).not.toBe(app.spanStyle("id:host-failed >> text:▲").color);
    expect(app.spanStyle("id:host-running >> text:Running (2 active)").color).toBe(app.spanStyle("id:host-failed >> text:Failed").color);
  });

  test("the user bubble is the secondary surface with its foreground, and LinkText uses the link token", async () => {
    const app = await open("./components.fixture.tsx", { platform: "macos", width: 1000, height: 600, colorScheme: "dark" });
    const tokens = JSON.parse(app.texts().find((text) => text.startsWith('{"secondary"'))!) as Record<string, string>;
    expect(app.viewStyle("id:user-bubble")?.backgroundColor).toBe(tokens.secondary);
    expect(app.spanStyle("id:user-bubble >> text:User message").color).toBe(tokens.secondaryForeground);
    expect(app.spanStyle("id:link-text >> text:Docs").color).toBe(tokens.link);
  });

  test("uses locale-aware CJK families on Windows and keeps configured sans on macOS (#2982)", async () => {
    for (const platform of ["windows", "macos"] as const) {
      const app = await open("./components.fixture.tsx", { platform, width: 1000, height: 600, colorScheme: "light" });
      // Headless runs honor both overrides. A native host reports its own OS.
      const hostPlatform = app.texts().find((text) => text.startsWith("Platform: "));
      expect(hostPlatform).toBeDefined();
      const isWindows = hostPlatform === "Platform: windows";
      expect(app.spanStyle("id:cjk-markdown >> text:中文测试").fontFamily)
        .toBe(isWindows ? CONFIGURED_CJK_HANS : CONFIGURED_SANS);

      await app.setLocaleSettings({ languages: ["zh-HK"] });
      expect(app.spanStyle("id:cjk-markdown >> text:中文测试").fontFamily)
        .toBe(isWindows ? CONFIGURED_CJK_HANT : CONFIGURED_SANS);

      await app.setLocaleSettings({ languages: ["zh-CN"] });
      expect(app.spanStyle("id:cjk-markdown >> text:中文测试").fontFamily)
        .toBe(isWindows ? CONFIGURED_CJK_HANS : CONFIGURED_SANS);
    }
  });

  test("sets the Bot's replies in the configured face, and renders sans-only replies when brand/ui.ts sets serif to null (#2982)", async () => {
    for (const platform of ["windows", "macos"] as const) {
      const app = await open("./components.fixture.tsx", { platform, width: 1000, height: 600, colorScheme: "light" });
      const hostPlatform = app.texts().find((text) => text.startsWith("Platform: "));
      expect(hostPlatform).toBeDefined();
      const isWindows = hostPlatform === "Platform: windows";
      const style = app.spanStyle("id:serif-markdown >> text:回复正文");
      expect(style.fontFamily).toBe(HAS_SERIF ? CONFIGURED_SERIF : isWindows ? CONFIGURED_CJK_HANS : CONFIGURED_SANS);
      expect(style.fontSize).toBe(15);
    }

    for (const platform of ["windows", "macos"] as const) {
      const app = await open("./sansOnly.fixture.tsx", { platform, width: 1000, height: 600, colorScheme: "light" });
      const hostPlatform = app.texts().find((text) => text.startsWith("Platform: "));
      expect(hostPlatform).toBeDefined();
      const isWindows = hostPlatform === "Platform: windows";
      const style = app.spanStyle("id:serif-markdown >> text:回复正文");
      expect(style.fontFamily).toBe(isWindows ? CONFIGURED_CJK_HANS : CONFIGURED_SANS);
      expect(style.fontSize).toBe(15);

      await app.setLocaleSettings({ languages: ["zh-HK"] });
      expect(app.spanStyle("id:serif-markdown >> text:回复正文").fontFamily)
        .toBe(isWindows ? CONFIGURED_CJK_HANT : CONFIGURED_SANS);
    }

    expect(serifClasses(null)).toEqual({ serif: "", reading: "text-[15px] leading-relaxed" });
    expect(serifClasses(["Source Serif 4"])).toEqual({
      serif: "font-serif",
      reading: "font-serif text-[15px] leading-relaxed",
    });
  });

  test("botAvatar resolves brand avatars by preset, falls back to initials, and startup rejects unknown preset keys (#2983)", async () => {
    const roles = [{ id: "writer" }, { id: "researcher" }] as const;
    expect(() => validateBrandAvatars(roles, undefined)).not.toThrow();
    expect(() => validateBrandAvatars(roles, {})).not.toThrow();
    expect(() => validateBrandAvatars(roles, { writer: trayIcon })).not.toThrow();
    expect(() => validateBrandAvatars(roles, { missing: trayIcon })).toThrow(/Unknown role preset: missing/);

    expect(botAvatar({ name: "Writer", preset: "writer" }, { writer: trayIcon })).toEqual({ name: "Writer", src: trayIcon });
    expect(botAvatar({ name: "Chief Editor", preset: "writer" }, { writer: trayIcon })).toEqual({ name: "Chief Editor", src: trayIcon });
    expect(botAvatar({ name: "Researcher", preset: "researcher" }, { writer: trayIcon })).toEqual({ name: "Researcher" });
    expect(botAvatar({ name: "Custom Helper" }, { writer: trayIcon })).toEqual({ name: "Custom Helper" });
    expect(botAvatar({ name: "Writer", preset: "writer" }, undefined)).toEqual({ name: "Writer" });
    expect(botAvatar({ name: "Proto", preset: "toString" }, { writer: trayIcon })).toEqual({ name: "Proto" });

    // An unknown preset key in brand/ui.ts avatars fails startup before the first frame.
    await expect(
      open("./invalidBrandAvatars.fixture.tsx", { platform: "macos", width: 800, height: 600 }),
    ).rejects.toThrow(/Unknown role preset: unknown-preset/);
  });

  test("every Bot surface shows the brand avatar for preset Bots before and after rename and restart, and falls back to initials (#2983)", async () => {
    const MODELS = [{ id: "claude", label: "Claude Code", runtime: "claude", mcpToolsets: true, skills: true, keyProfile: false, resources: true }];
    let writerBot: BotView = {
      id: "w",
      name: "Writer",
      role: "Writes",
      persona: "Short.",
      model: "claude",
      preset: "writer",
      archived: false,
      state: "idle",
      pendingApprovals: 0,
      mainThreadId: mainId("w"),
    };
    const customBot: BotView = {
      id: "c",
      name: "Custom Helper",
      role: "Helps",
      persona: "Direct.",
      model: "claude",
      archived: false,
      state: "idle",
      pendingApprovals: 0,
      mainThreadId: mainId("c"),
    };
    const researcherBot: BotView = {
      id: "r",
      name: "Research Lead",
      role: "Researches",
      persona: "Thorough.",
      model: "claude",
      preset: "researcher",
      archived: false,
      state: "idle",
      pendingApprovals: 0,
      mainThreadId: mainId("r"),
    };
    const THREAD_W: ThreadSummary = {
      id: "delegation:dw",
      botId: "w",
      origin: "delegation",
      title: "Draft memo",
      from: "c",
      state: "open",
      status: "working",
      approvals: 0,
      at: 3,
    };
    const THREAD_C: ThreadSummary = {
      id: "delegation:dc",
      botId: "c",
      origin: "delegation",
      title: "Review checklist",
      from: "w",
      state: "open",
      status: "working",
      approvals: 0,
      at: 2,
    };
    const ROOM: RoomSummary = { id: "room-1", name: "Hive", members: ["w", "c", "r"], announcement: null, at: Date.now() };
    const calls: { method: string; params: any }[] = [];

    const makeModules = () => ({
      "byok-nsh-adapter": {
        "ByokShell.start": { started: true, alreadyStarted: false, state: { state: "running", pid: 1, activeWork: 0 } },
        "ByokShell.call": (method: string, params: any) => {
          calls.push({ method, params });
          if (method === "keys.list" || method === "activity.cards" || method === "routine.list") return [];
          if (method === "connect.view") return { account: null, inboundMcp: null };
          if (method === "room.list") return [ROOM];
          if (method === "room.view") {
            const view: RoomView = {
              room: ROOM,
              messages: [
                { id: "m-w", from: "w", text: "Draft is ready.", late: false, at: Date.now() - 20_000 },
                { id: "m-c", from: "c", text: "Checking now.", late: false, at: Date.now() - 10_000 },
                { id: "m-r", from: "r", text: "Sources verified.", late: false, at: Date.now() - 5_000 },
              ],
              earlier: 0,
              replying: [],
            };
            return view;
          }
          if (method === "bot.save") {
            if (params.id === writerBot.id) {
              // Matches HostStore.saveBot: omitting preset preserves the stored preset across renames.
              writerBot = {
                ...writerBot,
                name: params.name,
                role: params.role,
                persona: params.persona,
                model: params.model,
                ...(params.preset === undefined ? {} : { preset: params.preset }),
              };
            }
            return null;
          }
          if (method === "board.view") {
            const bots = [writerBot, customBot, researcherBot];
            const base: BoardView = {
              bots,
              roles: [{ id: "writer" }, { id: "researcher" }],
              models: MODELS,
              groups: [{ status: "working", threads: [THREAD_W, THREAD_C], total: 2 }],
              needsYou: 0,
              busy: false,
              deviceName: "Studio Mac",
            };
            if (params?.botId === null || params?.botId === undefined) return base;
            const thread = mainSummary(params.botId);
            const items: readonly ConversationItem[] = params.botId === "c"
              ? [
                  { kind: "thread", key: "dw", folded: false, thread: THREAD_W },
                  { kind: "thread", key: "dc", folded: false, thread: THREAD_C },
                ]
              : [];
            return {
              ...base,
              bot: { botId: params.botId, groups: [{ status: "idle", threads: [thread], total: 1 }] },
              thread: { botId: params.botId, threadId: thread.id, thread, items, artifacts: artifactsOf(items), cancellable: [], forwardTargets: [] },
            };
          }
          if (method === "bot.library") return { botId: params?.botId, threads: [] };
          if (method === "bot.memory") return { resident: null, notes: null, lastDream: null, nextDream: null };
          if (method === "bot.autonomy") return { autonomy: "observe", suggested: [] };
          if (method === "settings.device") {
            return {
              paired: true, deviceId: "dev-1", lifecycle: { phase: "running", connection: "open" },
              activeTaskCount: 0, pendingTerminalCommits: 0,
              runtimes: [{ id: "claude", present: true, outcome: "available", version: "2.1.0", verdict: "allow", authPresent: true }],
              clockSkew: { status: "unknown", reason: "not-observed" },
              doctor: { generatedAt: "2026-12-01T00:00:00.000Z", worst: "pass", checks: [] },
            };
          }
          return null;
        },
      },
    });

    /** Checks all 5 Bot surfaces: sidebar, board thread rows, delegation thread cards, Inspector Library, RoomScreen messages. */
    async function assertSurfaces(
      app: App,
      options: { writerInitials: string; writerHasImage: boolean },
    ): Promise<void> {
      const expectAvatar = async (selector: string, initials: string, hasImage: boolean) => {
        await app.waitFor(selector);
        expect(app.layout(selector)?.width).toBeGreaterThan(0);
        if (hasImage) {
          await app.waitUntil(() => !app.shows(`${selector} >> text:${initials}`));
        } else {
          expect(app.shows(`${selector} >> text:${initials}`)).toBe(true);
        }
      };

      // 1. Board thread rows (`BoardScreen` -> `ThreadList` with `withBot`)
      await app.waitFor("id:board-section");
      await expectAvatar(`id:thread-row-${THREAD_W.id}-avatar`, options.writerInitials, options.writerHasImage);
      await expectAvatar(`id:thread-row-${THREAD_C.id}-avatar`, "CH", false);

      // 2. ShellSidebar rows
      await expectAvatar("id:conv-bot-w-avatar", options.writerInitials, options.writerHasImage);
      await expectAvatar("id:conv-bot-c-avatar", "CH", false);
      await expectAvatar("id:conv-bot-r-avatar", "RL", false);

      // 3. RoomScreen messages
      await app.waitFor("id:room-row-room-1");
      await app.press("id:room-row-room-1");
      await app.waitFor("id:room-section");
      await expectAvatar("id:room-message-m-w-avatar", options.writerInitials, options.writerHasImage);
      await expectAvatar("id:room-message-m-c-avatar", "CH", false);
      await expectAvatar("id:room-message-m-r-avatar", "RL", false);

      // 4. Delegation ThreadCard rows in transcript
      await app.press("id:conv-bot-c");
      await app.waitFor("id:conv-row-dw");
      await expectAvatar("id:conv-row-dw-avatar", options.writerInitials, options.writerHasImage);
      await expectAvatar("id:conv-row-dc-avatar", "CH", false);

      // 5. Inspector Library tab
      await app.keyboard.press("mod+alt+2");
      await app.waitFor(`id:inspector-library-tab >> text:${customBot.name}`);
      await expectAvatar("id:inspector-library-avatar", "CH", false);
      await app.press("id:conv-bot-w");
      await app.waitFor(`id:inspector-library-tab >> text:${writerBot.name}`);
      await expectAvatar("id:inspector-library-avatar", options.writerInitials, options.writerHasImage);
    }

    // With brand/ui.ts avatars configured: Writer shows its image on every surface, Custom & unmapped Researcher fall back to initials.
    const branded = await open("./brandAvatars.fixture.tsx", {
      platform: "macos",
      width: 1280,
      height: 900,
      modules: makeModules(),
    });
    await assertSurfaces(branded, { writerInitials: "WR", writerHasImage: true });

    // Rename Writer -> Chief Editor in BotSettingsPane: bot.save omits preset so the Host keeps preset: "writer".
    await branded.press("id:inspector-edit-bot");
    await branded.waitFor("id:bot-settings");
    await branded.clear("id:bot-settings-name");
    await branded.type("id:bot-settings-name", "Chief Editor");
    await branded.press("id:inspector-tab-settings-close");
    await branded.waitUntil(() => calls.some((call) => call.method === "bot.save"));
    const renameParams = calls.filter((call) => call.method === "bot.save").at(-1)!.params;
    expect(renameParams).toMatchObject({ id: "w", name: "Chief Editor" });
    expect("preset" in renameParams).toBe(false);
    expect(writerBot.preset).toBe("writer");

    // Immediately after rename (before restart): returning to All reloads board.view and every surface keeps the brand picture.
    await branded.press("id:shell-all");
    await branded.waitFor("id:conv-bot-w >> text:Chief Editor");
    await assertSurfaces(branded, { writerInitials: "CE", writerHasImage: true });

    // Reopen fresh app instance (restart): Chief Editor still shows the brand picture on every surface, not "CE" initials.
    const restarted = await open("./brandAvatars.fixture.tsx", {
      platform: "macos",
      width: 1280,
      height: 900,
      modules: makeModules(),
    });
    await assertSurfaces(restarted, { writerInitials: "CE", writerHasImage: true });

    // Failing the exact bundled brand asset URL proves all 5 surfaces bound that ImageAsset and fall back to "CE" initials.
    await restarted.failImages(trayIcon.url);
    await restarted.press("id:shell-all");
    await assertSurfaces(restarted, { writerInitials: "CE", writerHasImage: false });

    // Default brand (brand/ui.ts omits avatars): even a Bot with preset: "writer" falls back to initials on every surface.
    const defaultBrand = await open("../../App.tsx", {
      platform: "macos",
      width: 1280,
      height: 900,
      modules: makeModules(),
    });
    await assertSurfaces(defaultBrand, { writerInitials: "CE", writerHasImage: false });
  });
});
