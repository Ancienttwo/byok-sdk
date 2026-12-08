import { describe, expect, open, test } from "nsh/test";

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

  test("the user bubble is the secondary surface with its foreground", async () => {
    const app = await open("./components.fixture.tsx", { platform: "macos", width: 1000, height: 600, colorScheme: "dark" });
    const tokens = JSON.parse(app.texts().find((text) => text.startsWith('{"secondary"'))!) as Record<string, string>;
    expect(app.viewStyle("id:user-bubble")?.backgroundColor).toBe(tokens.secondary);
    expect(app.spanStyle("id:user-bubble >> text:User message").color).toBe(tokens.secondaryForeground);
  });

  test("keeps CJK Markdown on the YaHei family on Windows only (ADR-052 D4)", async () => {
    for (const platform of ["windows", "macos"] as const) {
      const app = await open("./components.fixture.tsx", { platform, width: 1000, height: 600, colorScheme: "light" });
      // Headless runs honor both overrides. A native host reports its own OS.
      const hostPlatform = app.texts().find((text) => text.startsWith("Platform: "));
      expect(hostPlatform).toBeDefined();
      expect(app.spanStyle("id:cjk-markdown >> text:中文测试").fontFamily)
        .toBe(hostPlatform === "Platform: windows" ? "Microsoft YaHei UI" : "Geist");
    }
  });

  test("sets the Bot's replies in the bundled serif, its Chinese face listed after the Latin one, on every OS", async () => {
    for (const platform of ["windows", "macos"] as const) {
      const app = await open("./components.fixture.tsx", { platform, width: 1000, height: 600, colorScheme: "light" });
      const style = app.spanStyle("id:serif-markdown >> text:回复正文");
      expect(style.fontFamily).toBe("Source Serif 4, Noto Serif SC");
      expect(style.fontSize).toBe(15);
    }
  });
});
