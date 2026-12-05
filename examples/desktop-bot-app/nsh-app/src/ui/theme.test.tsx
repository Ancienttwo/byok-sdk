import { describe, expect, open, test } from "nsh/test";

type TokenMap = Record<string, string | number>;

interface TokenSnapshot {
  appearance: string;
  colorScheme: string;
  tokens: TokenMap;
}

interface PlatformSnapshot {
  look: string;
  radius: Record<string, string>;
  accent: string;
  focusRing: string;
  switchWord: boolean;
  notice: string;
  settingsIcon: boolean;
  caption: string;
  textFont: string;
  backdrop: string;
}

function readJson<T>(texts: string[], prefix: string): T {
  const raw = texts.find((entry) => entry.startsWith(prefix));
  if (!raw) {
    throw new Error(`Missing ${prefix} snapshot in rendered texts: ${JSON.stringify(texts)}`);
  }
  return JSON.parse(raw) as T;
}

const readSnapshot = (texts: string[]) => readJson<TokenSnapshot>(texts, '{"appearance":');
const readPlatform = (texts: string[]) => readJson<PlatformSnapshot>(texts, '{"look":');

/** Radii are appearance-independent (`theme.cssVars.theme`). */
const RADII: TokenMap = {
  radius: 14,
  "radius-control": 10,
  "radius-inner": 8,
  "radius-composer": 20,
  "windows-radius": 8,
  "windows-radius-control": 4,
  "windows-radius-inner": 4,
  "windows-radius-composer": 12,
};

const LIGHT_TOKENS: TokenMap = {
  ...RADII,
  background: "#f2f2f7ff",
  foreground: "#000000ff",
  card: "#ffffffff",
  "card-foreground": "#000000ff",
  popover: "#ffffffff",
  "popover-foreground": "#000000ff",
  primary: "#007affff",
  "primary-foreground": "#ffffffff",
  "bubble-user": "#007affff",
  "bubble-user-foreground": "#ffffffff",
  "windows-primary": "#005fb8ff",
  "windows-primary-foreground": "#ffffffff",
  "windows-bubble-user": "#005fb8ff",
  "windows-bubble-user-foreground": "#ffffffff",
  secondary: "#78788033",
  "secondary-foreground": "#000000ff",
  muted: "#78788033",
  "muted-foreground": "#3c3c43bd",
  "tertiary-foreground": "#3c3c434d",
  accent: "#78788033",
  "accent-foreground": "#000000ff",
  success: "#34c759ff",
  warning: "#ff9500ff",
  destructive: "#ff3b30ff",
  "destructive-foreground": "#ffffffff",
  border: "#3c3c434a",
  "border-subtle": "#00000014",
  input: "#3c3c434a",
  "segmented-thumb": "#ffffffff",
  "ai-narrative": "#f2f1fcff",
  "ai-narrative-foreground": "#000000ff",
  "ai-narrative-rule": "#5856d6ff",
  sidebar: "#ffffffff",
  "sidebar-foreground": "#000000ff",
  "badge-primary": "#007aff29",
  "badge-success": "#34c75929",
  "badge-warning": "#ff950029",
  "badge-danger": "#ff3b3029",
  "host-starting": "#007aff29",
  "host-starting-foreground": "#000000ff",
  "host-running": "#34c75929",
  "host-running-foreground": "#000000ff",
  "host-restarting": "#ff950029",
  "host-restarting-foreground": "#000000ff",
  "host-stopped": "#78788033",
  "host-stopped-foreground": "#000000ff",
  "host-failed": "#ff3b3029",
  "host-failed-foreground": "#000000ff",
};

/** Dark surfaces are three layered system grays, never pure black (#2694 D8). */
const DARK_TOKENS: TokenMap = {
  ...RADII,
  background: "#1c1c1eff",
  foreground: "#ffffffff",
  card: "#2c2c2eff",
  "card-foreground": "#ffffffff",
  popover: "#3a3a3cff",
  "popover-foreground": "#ffffffff",
  primary: "#0a84ffff",
  "primary-foreground": "#ffffffff",
  "bubble-user": "#0a84ffff",
  "bubble-user-foreground": "#ffffffff",
  "windows-primary": "#60cdffff",
  "windows-primary-foreground": "#000000ff",
  "windows-bubble-user": "#60cdffff",
  "windows-bubble-user-foreground": "#000000ff",
  secondary: "#7878805c",
  "secondary-foreground": "#ffffffff",
  muted: "#7878805c",
  "muted-foreground": "#ebebf599",
  "tertiary-foreground": "#ebebf54d",
  accent: "#7878805c",
  "accent-foreground": "#ffffffff",
  success: "#30d158ff",
  warning: "#ff9f0aff",
  destructive: "#ff453aff",
  "destructive-foreground": "#ffffffff",
  border: "#54545899",
  "border-subtle": "#ffffff14",
  input: "#54545899",
  "segmented-thumb": "#636366ff",
  "ai-narrative": "#34344bff",
  "ai-narrative-foreground": "#ffffffff",
  "ai-narrative-rule": "#7d7affff",
  sidebar: "#1c1c1eff",
  "sidebar-foreground": "#ffffffff",
  "badge-primary": "#0a84ff3d",
  "badge-success": "#30d1583d",
  "badge-warning": "#ff9f0a3d",
  "badge-danger": "#ff453a3d",
  "host-starting": "#0a84ff3d",
  "host-starting-foreground": "#ffffffff",
  "host-running": "#30d1583d",
  "host-running-foreground": "#ffffffff",
  "host-restarting": "#ff9f0a3d",
  "host-restarting-foreground": "#ffffffff",
  "host-stopped": "#7878805c",
  "host-stopped-foreground": "#ffffffff",
  "host-failed": "#ff453a3d",
  "host-failed-foreground": "#ffffffff",
};

/** What `src/ui/tokens.ts` picks for the macOS (and Linux) set. */
const MAC_SET = {
  radius: {
    card: "rounded-(--radius)",
    control: "rounded-(--radius-control)",
    inner: "rounded-(--radius-inner)",
    composer: "rounded-(--radius-composer)",
  },
  accent: "bg-primary hover:bg-primary/90 active:bg-primary/85",
  focusRing: "focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2",
  switchWord: false,
  notice: "rounded-(--radius) bg-card",
  settingsIcon: false,
  caption: "text-xs",
};

/** What it picks for the Windows (Fluent) set: radii 8 / 4 / 4, composer 12, the accent, focus stroke, InfoBar and 13 px captions. */
const WINDOWS_SET = {
  radius: {
    card: "rounded-(--windows-radius)",
    control: "rounded-(--windows-radius-control)",
    inner: "rounded-(--windows-radius-inner)",
    composer: "rounded-(--windows-radius-composer)",
  },
  accent: "bg-windows-primary hover:bg-windows-primary/90 active:bg-windows-primary/80",
  focusRing: "focus-visible:outline-2 focus-visible:outline-foreground focus-visible:outline-offset-2",
  switchWord: true,
  notice: "rounded-(--windows-radius-inner) bg-badge-success",
  settingsIcon: true,
  caption: "text-[13px]",
};

// --- WCAG 2.x contrast over resolved tokens -------------------------------------------------------

type Rgba = readonly [number, number, number, number];

function parseColor(value: string | number | undefined, name: string): Rgba {
  if (typeof value !== "string" || !/^#[0-9a-f]{8}$/.test(value)) {
    throw new Error(`Token ${name} is not a resolved #rrggbbaa color: ${String(value)}`);
  }
  const channel = (at: number) => parseInt(value.slice(at, at + 2), 16);
  return [channel(1), channel(3), channel(5), channel(7) / 255];
}

/** Source-over compositing of a (possibly translucent) color onto an opaque one. */
function over(top: Rgba, base: Rgba): Rgba {
  const a = top[3];
  return [
    top[0] * a + base[0] * (1 - a),
    top[1] * a + base[1] * (1 - a),
    top[2] * a + base[2] * (1 - a),
    1,
  ];
}

function luminance(color: Rgba): number {
  const linear = (channel: number) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(color[0]) + 0.7152 * linear(color[1]) + 0.0722 * linear(color[2]);
}

/**
 * A text token over a fill token that sits on an opaque surface token: the fill is composited onto
 * the surface, then the text onto the fill, as they are drawn.
 */
function contrast(tokens: TokenMap, text: string, fill: string, surface = fill): number {
  const base = parseColor(tokens[surface], surface);
  const back = over(parseColor(tokens[fill], fill), base);
  const front = over(parseColor(tokens[text], text), back);
  const [hi, lo] = [luminance(front), luminance(back)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** [text, fill, opaque surface under the fill] */
type Pair = readonly [string, string, string?];

/** Body text: WCAG AA 4.5:1 (DESIGN.md §3 contrast gate). */
const BODY_PAIRS: readonly Pair[] = [
  ["foreground", "background"],
  ["card-foreground", "card"],
  ["popover-foreground", "popover"],
  ["sidebar-foreground", "sidebar"],
  ["secondary-foreground", "secondary", "card"],
  ["accent-foreground", "accent", "popover"],
  ["foreground", "muted", "card"],
  ["muted-foreground", "background"],
  ["muted-foreground", "card"],
  ["muted-foreground", "popover"],
];

/** Status pills: label text on a system-color tint over a card, 3:1. */
const PILL_PAIRS: readonly Pair[] = [
  ["foreground", "badge-primary", "card"],
  ["foreground", "badge-success", "card"],
  ["foreground", "badge-warning", "card"],
  ["foreground", "badge-danger", "card"],
  ["host-starting-foreground", "host-starting", "sidebar"],
  ["host-running-foreground", "host-running", "sidebar"],
  ["host-restarting-foreground", "host-restarting", "sidebar"],
  ["host-stopped-foreground", "host-stopped", "sidebar"],
  ["host-failed-foreground", "host-failed", "sidebar"],
];

/**
 * The Windows (Fluent) accent and the `Notice` InfoBar tints (DESIGN.md §3, §20): no trade-off, body text 4.5:1. The
 * tints are translucent, so they sit over the window background they are drawn on.
 */
const WINDOWS_PAIRS: readonly Pair[] = [
  ["windows-primary-foreground", "windows-primary"],
  ["windows-bubble-user-foreground", "windows-bubble-user", "background"],
  ["windows-primary", "background"],
  ["windows-primary", "card"],
  ["foreground", "badge-success", "background"],
  ["foreground", "badge-warning", "background"],
  ["foreground", "badge-danger", "background"],
  ["foreground", "muted", "background"],
];

/**
 * The AI narrative look (ADR-056 D9, DESIGN.md §3): its text and the cited block titles are body text on
 * `ai-narrative`; its rule and label symbol are a non-text mark, 3:1 on `ai-narrative` and on the `card` beside it.
 */
const AI_NARRATIVE_TEXT_PAIRS: readonly Pair[] = [
  ["ai-narrative-foreground", "ai-narrative"],
  ["muted-foreground", "ai-narrative"],
];
const AI_NARRATIVE_MARK_PAIRS: readonly Pair[] = [
  ["ai-narrative-rule", "ai-narrative"],
  ["ai-narrative-rule", "card"],
];

/** The accepted iOS trade-offs (DESIGN.md §3, #2540), held at a 3:1 floor. */
const TRADE_OFF_PAIRS: readonly Pair[] = [
  ["primary-foreground", "primary"],
  ["destructive-foreground", "destructive"],
  ["bubble-user-foreground", "bubble-user", "background"],
];

function contrastFailures(tokens: TokenMap, pairs: readonly Pair[], minimum: number): string[] {
  return pairs
    .map(([text, fill, surface]) => ({ pair: `${text} on ${fill}${surface ? ` over ${surface}` : ""}`, ratio: contrast(tokens, text, fill, surface) }))
    .filter((entry) => entry.ratio < minimum)
    .map((entry) => `${entry.pair}: ${entry.ratio.toFixed(2)}:1 < ${minimum}:1`);
}

describe("iOS-native theme tokens and src/ui variants (#2540, #2695)", () => {
  test("resolves the complete light/dark token sets, cold-starts in OS dark under system mode, and follows OS switches", async () => {
    const app = await open("./theme.fixture.tsx", {
      platform: "macos",
      width: 1000,
      height: 900,
      colorScheme: "dark",
    });

    // Cold start in OS dark mode: initial appearance follows system and resolves the dark set.
    expect(readSnapshot(app.texts())).toEqual({ appearance: "system", colorScheme: "dark", tokens: DARK_TOKENS });
    expect(app.viewStyle("id:theme-root")?.backgroundColor).toBe("#1c1c1eff");
    expect(app.viewStyle("id:grouped-card")?.backgroundColor).toBe("#2c2c2eff");
    expect(app.viewStyle("id:muted-surface")?.backgroundColor).toBe("#7878805c");
    expect(app.viewStyle("id:btn-primary")?.backgroundColor).toBe("#0a84ffff");
    expect(app.viewStyle("id:user-bubble")?.backgroundColor).toBe("#0a84ffff");
    expect(app.spanStyle("id:user-bubble >> text:User message").color).toBe("#ffffffff");
    expect(app.viewStyle("id:host-running")?.backgroundColor).toBe("#30d1583d");
    expect(app.spanStyle("id:host-running >> text:Running (2 active)").color).toBe("#ffffffff");

    // Switching OS appearance while System is selected updates tokens reactively.
    await app.setColorScheme("light");
    expect(readSnapshot(app.texts())).toEqual({ appearance: "system", colorScheme: "light", tokens: LIGHT_TOKENS });
    expect(app.viewStyle("id:theme-root")?.backgroundColor).toBe("#f2f2f7ff");
    expect(app.viewStyle("id:grouped-card")?.backgroundColor).toBe("#ffffffff");
    expect(app.viewStyle("id:muted-surface")?.backgroundColor).toBe("#78788033");
    expect(app.viewStyle("id:btn-primary")?.backgroundColor).toBe("#007affff");
    expect(app.viewStyle("id:user-bubble")?.backgroundColor).toBe("#007affff");
    expect(app.spanStyle("id:user-bubble >> text:User message").color).toBe("#ffffffff");
    expect(app.viewStyle("id:host-running")?.backgroundColor).toBe("#34c75929");
    expect(app.spanStyle("id:host-running >> text:Running (2 active)").color).toBe("#000000ff");

    // Explicit Dark and Light overrides ignore OS switches until switched back to System.
    await app.press("id:mode-dark");
    expect(readSnapshot(app.texts()).colorScheme).toBe("dark");
    await app.setColorScheme("light");
    expect(readSnapshot(app.texts()).colorScheme).toBe("dark");

    await app.setColorScheme("dark");
    await app.press("id:mode-light");
    expect(readSnapshot(app.texts()).colorScheme).toBe("light");

    await app.press("id:mode-system");
    expect(readSnapshot(app.texts()).appearance).toBe("system");
    expect(readSnapshot(app.texts()).colorScheme).toBe("dark");
  });

  test("gates text-on-surface contrast of the resolved tokens in both appearances", async () => {
    const app = await open("./theme.fixture.tsx", {
      platform: "macos",
      width: 1000,
      height: 900,
      colorScheme: "light",
    });

    for (const scheme of ["light", "dark"] as const) {
      await app.setColorScheme(scheme);
      const { tokens } = readSnapshot(app.texts());
      expect(readSnapshot(app.texts()).colorScheme).toBe(scheme);
      expect({ scheme, failures: contrastFailures(tokens, BODY_PAIRS, 4.5) }).toEqual({ scheme, failures: [] });
      expect({ scheme, failures: contrastFailures(tokens, PILL_PAIRS, 3) }).toEqual({ scheme, failures: [] });
      expect({ scheme, failures: contrastFailures(tokens, TRADE_OFF_PAIRS, 3) }).toEqual({ scheme, failures: [] });
      expect({ scheme, failures: contrastFailures(tokens, WINDOWS_PAIRS, 4.5) }).toEqual({ scheme, failures: [] });
      expect({ scheme, failures: contrastFailures(tokens, AI_NARRATIVE_TEXT_PAIRS, 4.5) }).toEqual({ scheme, failures: [] });
      expect({ scheme, failures: contrastFailures(tokens, AI_NARRATIVE_MARK_PAIRS, 3) }).toEqual({ scheme, failures: [] });
    }
  });

  test("picks the platform set only inside the UI layer (ADR-054 interim, #2703)", async () => {
    const mac = await open("./theme.fixture.tsx", { platform: "macos", width: 1000, height: 900, colorScheme: "light" });
    expect(readPlatform(mac.texts())).toEqual({ look: "macos", ...MAC_SET, textFont: "", backdrop: "none" });

    // The dev Gallery previews the Windows set without changing the OS-bound text font or window backdrop.
    await mac.press("id:look-windows");
    expect(readPlatform(mac.texts())).toEqual({ look: "windows", ...WINDOWS_SET, textFont: "", backdrop: "none" });
    expect(mac.viewStyle("id:btn-primary")?.backgroundColor).toBe("#005fb8ff");
    await mac.press("id:look-os");
    expect(readPlatform(mac.texts()).look).toBe("macos");
    expect(mac.viewStyle("id:btn-primary")?.backgroundColor).toBe("#007affff");

    const windows = await open("./theme.fixture.tsx", { platform: "windows", width: 1000, height: 900, colorScheme: "dark" });
    expect(readPlatform(windows.texts())).toEqual({ look: "windows", ...WINDOWS_SET, textFont: "font-cjk", backdrop: "window" });
    // The semantic tokens are the same on every platform; Windows draws its accent from the `windows-*` tokens.
    expect(readSnapshot(windows.texts()).tokens).toEqual(DARK_TOKENS);
    expect(windows.viewStyle("id:btn-primary")?.backgroundColor).toBe("#60cdffff");
    expect(windows.spanStyle("id:btn-primary >> text:Primary").color).toBe("#000000ff");
    expect(windows.viewStyle("id:user-bubble")?.backgroundColor).toBe("#60cdffff");
    expect(windows.spanStyle("id:user-bubble >> text:User message").color).toBe("#000000ff");
    await windows.setColorScheme("light");
    expect(windows.viewStyle("id:btn-primary")?.backgroundColor).toBe("#005fb8ff");
    expect(windows.spanStyle("id:btn-primary >> text:Primary").color).toBe("#ffffffff");
    expect(windows.viewStyle("id:user-bubble")?.backgroundColor).toBe("#005fb8ff");

    const linux = await open("./theme.fixture.tsx", { platform: "linux", width: 1000, height: 900, colorScheme: "light" });
    expect(readPlatform(linux.texts())).toEqual({ look: "macos", ...MAC_SET, textFont: "", backdrop: "none" });
  });

  test("draws Windows settings rows, the Fluent switch and the InfoBar notice; macOS keeps grouped rows and a card", async () => {
    const windows = await open("./theme.fixture.tsx", { platform: "windows", width: 1000, height: 1400, colorScheme: "light" });
    // Win-Settings: each row is its own 68 pt card; the switch shows its state word, hidden from screen readers.
    expect(windows.layout("id:settings-row")?.height ?? 0).toBeGreaterThanOrEqual(68);
    expect(windows.viewStyle("id:settings-row")?.backgroundColor).toBe("#ffffffff");
    expect(windows.shows("id:settings-row >> text:On")).toBe(true);
    expect(windows.accessibility("id:settings-switch")?.checked).toBe("true");
    await windows.press("id:settings-switch");
    expect(windows.accessibility("id:settings-switch")?.checked).toBe("false");
    expect(windows.shows("id:settings-row >> text:Off")).toBe(true);
    // Win-HostState: the InfoBar takes the tone's tint and reads as one note with its title and description.
    expect(windows.viewStyle("id:notice-success")?.backgroundColor).toBe("#34c75929");
    expect(windows.accessibility("id:notice-success")?.role).toBe("text");
    expect(windows.accessibility("id:notice-success")?.label).toBe("Notice Title. Notice description");
    await windows.setColorScheme("dark");
    expect(windows.viewStyle("id:notice-success")?.backgroundColor).toBe("#30d1583d");

    const mac = await open("./theme.fixture.tsx", { platform: "macos", width: 1000, height: 1400, colorScheme: "light" });
    // Settings-General: rows sit in one grouped card at 44 pt; no state word; the notice is a plain card.
    expect(mac.viewStyle("id:settings-group")?.backgroundColor).toBe("#ffffffff");
    expect(mac.viewStyle("id:settings-row")?.backgroundColor ?? null).toBeNull();
    expect(mac.layout("id:settings-row")?.height ?? 0).toBeGreaterThanOrEqual(44);
    expect(mac.layout("id:settings-row")?.height ?? 0).toBeLessThan(68);
    expect(mac.shows("id:settings-row >> text:On")).toBe(false);
    expect(mac.viewStyle("id:notice-success")?.backgroundColor).toBe("#ffffffff");
    expect(mac.accessibility("id:notice-success")?.role).toBe("text");
  });

  test("keeps CJK text on the YaHei family on Windows only (ADR-052 D4)", async () => {
    const windows = await open("./theme.fixture.tsx", { platform: "windows", width: 1000, height: 1400, colorScheme: "light" });
    expect(windows.spanStyle("id:cjk-markdown >> text:中文测试").fontFamily).toBe("Microsoft YaHei UI");
    await windows.type("id:cjk-input", "你好世界");
    expect(windows.value("id:cjk-input")).toBe("你好世界");

    const mac = await open("./theme.fixture.tsx", { platform: "macos", width: 1000, height: 1400, colorScheme: "light" });
    expect(mac.spanStyle("id:cjk-markdown >> text:中文测试").fontFamily).toBeUndefined();
  });

  test("applies iOS component metrics and variants across Card, ListItem, Button, Switch, Tabs, and HostStateBadge", async () => {
    const app = await open("./theme.fixture.tsx", {
      platform: "macos",
      width: 1000,
      height: 1400,
      colorScheme: "light",
    });

    // Inset grouped row meets iOS 44 pt minimum height.
    expect(app.layout("id:grouped-row")?.height ?? 0).toBeGreaterThanOrEqual(44);

    // Filled buttons use systemBlue/systemRed with white label and iOS semibold (600) text weight;
    // quiet variants keep medium (500) weight with label text.
    expect(app.viewStyle("id:btn-primary")?.backgroundColor).toBe("#007affff");
    expect(app.spanStyle("id:btn-primary >> text:Primary").color).toBe("#ffffffff");
    expect(app.spanStyle("id:btn-primary >> text:Primary").fontWeight).toBe(600);

    expect(app.viewStyle("id:btn-danger")?.backgroundColor).toBe("#ff3b30ff");
    expect(app.spanStyle("id:btn-danger >> text:Danger").color).toBe("#ffffffff");
    expect(app.spanStyle("id:btn-danger >> text:Danger").fontWeight).toBe(600);

    expect(app.spanStyle("id:btn-secondary >> text:Secondary").color).toBe("#000000ff");
    expect(app.spanStyle("id:btn-secondary >> text:Secondary").fontWeight).toBe(500);
    expect(app.viewStyle("id:btn-outline")?.backgroundColor).toBe("#ffffffff");
    expect(app.spanStyle("id:btn-outline >> text:Outline").fontWeight).toBe(500);
    expect(app.viewStyle("id:btn-ghost")?.backgroundColor ?? null).toBeNull();
    expect(app.spanStyle("id:btn-ghost >> text:Ghost").fontWeight).toBe(500);

    // Switch toggles checked state cleanly.
    expect(app.accessibility("id:ios-switch")?.checked).toBe("false");
    await app.press("id:ios-switch");
    expect(app.accessibility("id:ios-switch")?.checked).toBe("true");

    // Segmented control uses semibold on selected tab and medium on unselected tab.
    expect(app.spanStyle("id:seg-a >> text:First").fontWeight).toBe(600);
    expect(app.spanStyle("id:seg-b >> text:Second").fontWeight).toBe(500);
    await app.press("id:seg-b");
    expect(app.spanStyle("id:seg-b >> text:Second").fontWeight).toBe(600);
    expect(app.spanStyle("id:seg-a >> text:First").fontWeight).toBe(500);

    // Host state pills pair distinct non-color glyphs + labels with label text on system-color tints.
    const hostCases = [
      ["id:host-starting", "◐", "Starting"],
      ["id:host-running", "●", "Running (2 active)"],
      ["id:host-restarting", "↻", "Restarting (2s)"],
      ["id:host-stopped", "■", "Stopped"],
      ["id:host-failed", "▲", "Failed"],
      ["id:host-offline", "■", "Offline"],
    ] as const;
    for (const [selector, glyph, label] of hostCases) {
      expect(app.shows(`${selector} >> text:${glyph}`)).toBe(true);
      expect(app.shows(`${selector} >> text:${label}`)).toBe(true);
      expect(app.spanStyle(`${selector} >> text:${label}`).color).toBe("#000000ff");
      expect(app.viewStyle(selector)?.backgroundColor).toBeTruthy();
    }

    // Semantic Badge variants use the Host badge pattern: system-color tint with label text (light and dark).
    const lightBadges = [
      ["id:badge-neutral", null, "Neutral", "#78788033"],
      ["id:badge-primary", null, "Primary", "#007aff29"],
      ["id:badge-success", "✓", "Success", "#34c75929"],
      ["id:badge-warning", "!", "Warning", "#ff950029"],
      ["id:badge-danger", "×", "Danger", "#ff3b3029"],
    ] as const;
    for (const [selector, glyph, label, bg] of lightBadges) {
      expect(app.viewStyle(selector)?.backgroundColor).toBe(bg);
      expect(app.spanStyle(`${selector} >> text:${label}`).color).toBe("#000000ff");
      if (glyph) {
        expect(app.spanStyle(`${selector} >> text:${glyph}`).color).toBe("#000000ff");
      }
    }

    await app.setColorScheme("dark");
    const darkBadges = [
      ["id:badge-neutral", null, "Neutral", "#7878805c"],
      ["id:badge-primary", null, "Primary", "#0a84ff3d"],
      ["id:badge-success", "✓", "Success", "#30d1583d"],
      ["id:badge-warning", "!", "Warning", "#ff9f0a3d"],
      ["id:badge-danger", "×", "Danger", "#ff453a3d"],
    ] as const;
    for (const [selector, glyph, label, bg] of darkBadges) {
      expect(app.viewStyle(selector)?.backgroundColor).toBe(bg);
      expect(app.spanStyle(`${selector} >> text:${label}`).color).toBe("#ffffffff");
      if (glyph) {
        expect(app.spanStyle(`${selector} >> text:${glyph}`).color).toBe("#ffffffff");
      }
    }
  });

  test("App cold start in OS dark mode selects System Appearance on Settings › General", async () => {
    const app = await open("../../App.tsx", {
      platform: "macos",
      width: 1200,
      height: 820,
      colorScheme: "dark",
      modules: {
        "byok-nsh-adapter": {
          // No packaged Host: the app shows Offline rather than the whole-window starting screen.
          "ByokShell.start": () => {
            throw Object.assign(new Error("No packaged Host binary"), { code: "host_exited" });
          },
        },
      },
    });

    await app.keyboard.press("mod+,");
    await app.waitFor("id:appearance-tabs");
    expect(app.accessibility("id:theme-system")?.selected).toBe(true);
    expect(app.accessibility("id:theme-light")?.selected).toBe(false);
    expect(app.accessibility("id:theme-dark")?.selected).toBe(false);

    await app.setColorScheme("light");
    expect(app.accessibility("id:theme-system")?.selected).toBe(true);
  });
});
