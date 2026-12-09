import { describe, expect, open, test } from "nsh/test";
import nshConfig from "../../nsh.json";
import { fonts as brandFonts } from "../../brand/ui.ts";
import { serifClasses } from "../ui/fonts.ts";

const tailwindFonts = nshConfig.tailwind.fontFamily as Record<string, string | undefined>;
const CONFIGURED_SANS = nshConfig.theme.cssVars.theme["font-sans"];
const CONFIGURED_CJK_HANS = tailwindFonts["cjk-hans"]!;
const CONFIGURED_CJK_HANT = tailwindFonts["cjk-hant"]!;
const CONFIGURED_SERIF = tailwindFonts.serif;
const HAS_SERIF = brandFonts.serif !== null && brandFonts.serif.length > 0;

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
});
