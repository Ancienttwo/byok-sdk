import { describe, expect, open, test } from "nsh/test";

describe("app components on the kit", () => {
  test("Host state badges pair a glyph and words with the kit's badge tones", async () => {
    const app = await open("./components.fixture.tsx", { platform: "macos", width: 1000, height: 600, colorScheme: "light" });
    const cases = [
      ["id:host-starting", "◐", "Starting"],
      ["id:host-running", "●", "Running (2 active)"],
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
    // Running and failed take the success and destructive tones; the stopped badge is the outline one.
    expect(app.viewStyle("id:host-running")?.backgroundColor).not.toBe(app.viewStyle("id:host-failed")?.backgroundColor);
    expect(app.viewStyle("id:host-stopped")?.backgroundColor ?? null).toBeNull();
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
