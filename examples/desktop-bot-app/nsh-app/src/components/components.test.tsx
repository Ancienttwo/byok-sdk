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
    const windows = await open("./components.fixture.tsx", { platform: "windows", width: 1000, height: 600, colorScheme: "light" });
    expect(windows.spanStyle("id:cjk-markdown >> text:中文测试").fontFamily).toBe("Microsoft YaHei UI");
    const mac = await open("./components.fixture.tsx", { platform: "macos", width: 1000, height: 600, colorScheme: "light" });
    expect(mac.spanStyle("id:cjk-markdown >> text:中文测试").fontFamily).toBeUndefined();
  });
});
