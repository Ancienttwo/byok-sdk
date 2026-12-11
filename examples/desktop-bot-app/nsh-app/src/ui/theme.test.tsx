import { describe, expect, open, test } from "nsh/test";
import nshConfig from "../../nsh.json";
import { DARK_TOKENS, LIGHT_TOKENS, type TokenMap } from "./resolved-tokens.fixture.ts";

const UI_FONT_HANS = nshConfig.tailwind.fontFamily["ui-hans"];
const UI_FONT_HANT = nshConfig.tailwind.fontFamily["ui-hant"];


interface TokenSnapshot {
  colorScheme: string;
  tokens: TokenMap;
}

function readSnapshot(texts: string[]): TokenSnapshot {
  const raw = texts.find((entry) => entry.startsWith('{"colorScheme":'));
  if (!raw) throw new Error(`Missing the token snapshot in rendered texts: ${JSON.stringify(texts)}`);
  return JSON.parse(raw) as TokenSnapshot;
}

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
  return [top[0] * a + base[0] * (1 - a), top[1] * a + base[1] * (1 - a), top[2] * a + base[2] * (1 - a), 1];
}

function luminance(color: Rgba): number {
  const linear = (channel: number) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(color[0]) + 0.7152 * linear(color[1]) + 0.0722 * linear(color[2]);
}

/** A color: a token name, `white`, a `#rrggbbaa` literal, or a token at an opacity (`success/15`, as the kit's classes write it). */
function resolve(tokens: TokenMap, name: string): Rgba {
  if (name === "white") return [255, 255, 255, 1];
  if (name.startsWith("#")) return parseColor(name, name);
  const [token, percent] = name.split("/");
  const color = parseColor(tokens[token!], token!);
  return percent === undefined ? color : [color[0], color[1], color[2], color[3] * (Number(percent) / 100)];
}

/** Text over a fill that sits on an opaque surface: the fill is composited onto the surface, then the text onto it. */
function contrast(tokens: TokenMap, text: string, fill: string, surface = fill): number {
  const back = over(resolve(tokens, fill), resolve(tokens, surface));
  const front = over(resolve(tokens, text), back);
  const [hi, lo] = [luminance(front), luminance(back)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** [text, fill, opaque surface under the fill] */
type Pair = readonly [string, string, string?];

/** Body text, WCAG AA 4.5:1: each surface's foreground, secondary text, and the filled controls' labels. */
const BODY_PAIRS: readonly Pair[] = [
  ["foreground", "background"],
  ["card-foreground", "card"],
  ["popover-foreground", "popover"],
  ["sidebar-foreground", "sidebar"],
  ["primary-foreground", "primary"],
  ["secondary-foreground", "secondary"],
  ["accent-foreground", "accent"],
  ["sidebar-accent-foreground", "sidebar-accent"],
  ["sidebar-primary-foreground", "sidebar-primary"],
  ["bubble-user-foreground", "bubble-user"],
  ["muted-foreground", "background"],
  ["muted-foreground", "card"],
  ["muted-foreground", "popover"],
  // An inactive tab's label on the tab list: shadcn/ui's zinc left it at 4.39:1; palette A clears 4.5:1.
  ["muted-foreground", "muted"],
  ["ai-narrative-foreground", "ai-narrative"],
  ["link", "background"],
  ["link", "card"],
  ["link", "popover"],
];

/**
 * Status text, 4.5:1: `success` / `warning` / `destructive` words on the page and on a card, the `success` and
 * `warning` badges (their text on their own `/15` tint), and white on the filled destructive button and badge
 * (shadcn/ui's `dark:bg-destructive/60`), and the price colors on a card.
 */
function statusPairs(scheme: "light" | "dark"): readonly Pair[] {
  return [
    ["success", "background"],
    ["success", "card"],
    ["warning", "background"],
    ["warning", "card"],
    ["destructive", "background"],
    ["destructive", "card"],
    ["success", "success/15", "card"],
    ["warning", "warning/15", "card"],
    ["white", scheme === "light" ? "destructive" : "destructive/60", "card"],
    ["price-up", "card"],
    ["price-down", "card"],
  ];
}

/** Non-text marks, 3:1: the AI narrative's rule and label symbol on its fill and on the card beside it. */
const MARK_PAIRS: readonly Pair[] = [
  ["ai-narrative-rule", "ai-narrative"],
  ["ai-narrative-rule", "card"],
  // Thread status marks (Threads tab): icons and the unread dot, on the panel and on a selected row.
  ["status-review", "background"],
  ["status-attention", "background"],
  ["status-working", "background"],
  ["status-unread", "background"],
  ["status-review", "accent"],
  ["status-attention", "accent"],
  ["status-unread", "accent"],
];

/**
 * Mica (`DWMSBT_MAINWINDOW`, Windows 11 22H2+) behind the app's canvas (DESIGN.md §20). Its luminosity layer takes the
 * base tint's luminosity, so the material keeps that tint's luminance whatever the wallpaper, and an inactive window
 * shows the flat tint itself: light `#f3f3f3`, dark `#202020`.
 */
const MICA = { light: "#f3f3f3ff", dark: "#202020ff" } as const;

/** The app root's canvas over Mica (`App.tsx`, `drawsWindowBackdrop`): the sidebar, the page and the inspector sit on it. */
const MICA_CANVAS = "background/50";

/** Text on the canvas over Mica, 4.5:1: each column's foreground and secondary text and the page's status words. */
function micaBodyPairs(scheme: "light" | "dark"): readonly Pair[] {
  return (["foreground", "muted-foreground", "sidebar-foreground", "sidebar-foreground/70", "link", "success", "warning", "destructive"] as const).map(
    (text) => [text, MICA_CANVAS, MICA[scheme]] as const,
  );
}

/** Thread status marks (Threads tab) on the canvas over Mica, 3:1. */
function micaMarkPairs(scheme: "light" | "dark"): readonly Pair[] {
  return (["status-review", "status-attention", "status-working", "status-unread"] as const).map(
    (mark) => [mark, MICA_CANVAS, MICA[scheme]] as const,
  );
}

function contrastFailures(tokens: TokenMap, pairs: readonly Pair[], minimum: number): string[] {
  return pairs
    .map(([text, fill, surface]) => ({
      pair: `${text} on ${fill}${surface ? ` over ${surface}` : ""}`,
      ratio: contrast(tokens, text, fill, surface),
    }))
    .filter((entry) => entry.ratio < minimum)
    .map((entry) => `${entry.pair}: ${entry.ratio.toFixed(2)}:1 < ${minimum}:1`);
}

const OPEN = { platform: "macos", width: 1000, height: 900 } as const;

describe("the kit's theme (src/ui/README.md § Tokens)", () => {
  test("resolves the complete light and dark token sets and follows the OS appearance", async () => {
    const app = await open("./theme.fixture.tsx", { ...OPEN, colorScheme: "dark" });
    expect(readSnapshot(app.texts())).toEqual({ colorScheme: "dark", tokens: DARK_TOKENS });
    expect(app.viewStyle("id:theme-root")?.backgroundColor).toBe(DARK_TOKENS.background);

    await app.setColorScheme("light");
    expect(readSnapshot(app.texts())).toEqual({ colorScheme: "light", tokens: LIGHT_TOKENS });
    expect(app.viewStyle("id:theme-root")?.backgroundColor).toBe(LIGHT_TOKENS.background);
  });

  test("gates text and mark contrast of the resolved tokens in both appearances", async () => {
    const app = await open("./theme.fixture.tsx", { ...OPEN, colorScheme: "light" });
    for (const scheme of ["light", "dark"] as const) {
      await app.setColorScheme(scheme);
      const { tokens, colorScheme } = readSnapshot(app.texts());
      expect(colorScheme).toBe(scheme);
      expect({ scheme, failures: contrastFailures(tokens, BODY_PAIRS, 4.5) }).toEqual({ scheme, failures: [] });
      expect({ scheme, failures: contrastFailures(tokens, statusPairs(scheme), 4.5) }).toEqual({ scheme, failures: [] });
      expect({ scheme, failures: contrastFailures(tokens, MARK_PAIRS, 3) }).toEqual({ scheme, failures: [] });
      expect({ scheme, failures: contrastFailures(tokens, micaBodyPairs(scheme), 4.5) }).toEqual({ scheme, failures: [] });
      expect({ scheme, failures: contrastFailures(tokens, micaMarkPairs(scheme), 3) }).toEqual({ scheme, failures: [] });
    }
  });

  test("passes every contrast gate for a light-accent brand (#fbcb0a primary with dark primary-foreground and link)", () => {
    const honeyLight: TokenMap = {
      ...LIGHT_TOKENS,
      primary: "#fbcb0aff",
      "primary-foreground": "#1a1310ff",
      "sidebar-primary": "#fbcb0aff",
      "sidebar-primary-foreground": "#1a1310ff",
      link: "#855c00ff",
      progress: "#21201cff",
      "status-unread": "#855c00ff",
      "ai-narrative-rule": "#855c00ff",
    };
    const honeyDark: TokenMap = {
      ...DARK_TOKENS,
      primary: "#fbcb0aff",
      "primary-foreground": "#1a1310ff",
      "sidebar-primary": "#fbcb0aff",
      "sidebar-primary-foreground": "#1a1310ff",
      link: "#fbcb0aff",
      progress: "#eeeeecff",
      "status-unread": "#fbcb0aff",
      "ai-narrative-rule": "#fbcb0aff",
    };
    for (const [scheme, tokens] of [["light", honeyLight], ["dark", honeyDark]] as const) {
      expect({ scheme, failures: contrastFailures(tokens, BODY_PAIRS, 4.5) }).toEqual({ scheme, failures: [] });
      expect({ scheme, failures: contrastFailures(tokens, statusPairs(scheme), 4.5) }).toEqual({ scheme, failures: [] });
      expect({ scheme, failures: contrastFailures(tokens, MARK_PAIRS, 3) }).toEqual({ scheme, failures: [] });
      expect({ scheme, failures: contrastFailures(tokens, micaBodyPairs(scheme), 4.5) }).toEqual({ scheme, failures: [] });
      expect({ scheme, failures: contrastFailures(tokens, micaMarkPairs(scheme), 3) }).toEqual({ scheme, failures: [] });
    }
    // Setting `link` to the light `#fbcb0a` accent in light mode fails the 4.5:1 link contrast gate.
    const badLink: TokenMap = { ...honeyLight, link: "#fbcb0aff" };
    const linkFailures = contrastFailures(badLink, BODY_PAIRS, 4.5);
    expect(linkFailures.some((entry) => entry.startsWith("link on background:"))).toBe(true);
    expect(linkFailures.some((entry) => entry.startsWith("link on card:"))).toBe(true);
    expect(linkFailures.some((entry) => entry.startsWith("link on popover:"))).toBe(true);
  });

  test("draws shadcn/ui's variants from the tokens", async () => {
    const app = await open("./theme.fixture.tsx", { ...OPEN, colorScheme: "light" });
    const fill = (id: string) => app.viewStyle(`id:${id}`)?.backgroundColor ?? null;
    const text = (id: string, label: string) => app.spanStyle(`id:${id} >> text:${label}`).color;

    expect(fill("btn-default")).toBe(LIGHT_TOKENS.primary);
    expect(text("btn-default", "Default")).toBe(LIGHT_TOKENS["primary-foreground"]);
    expect(fill("btn-secondary")).toBe(LIGHT_TOKENS.secondary);
    expect(text("btn-secondary", "Secondary")).toBe(LIGHT_TOKENS["secondary-foreground"]);
    expect(fill("btn-outline")).toBe(LIGHT_TOKENS.background);
    expect(fill("btn-ghost")).toBeNull();
    expect(fill("btn-destructive")).toBe(LIGHT_TOKENS.destructive);
    expect(text("btn-destructive", "Destructive")).toBe("#ffffffff");
    expect(fill("btn-link")).toBeNull();
    expect(text("btn-link", "Link")).toBe(LIGHT_TOKENS.link);
    expect(app.layout("id:btn-default")?.height).toBe(36);
    expect(app.layout("id:btn-sm")?.height).toBe(32);
    expect(app.layout("id:btn-lg")?.height).toBe(40);

    expect(fill("badge-default")).toBe(LIGHT_TOKENS.primary);
    expect(fill("badge-secondary")).toBe(LIGHT_TOKENS.secondary);
    expect(fill("badge-outline")).toBeNull();
    expect(fill("badge-destructive")).toBe(LIGHT_TOKENS.destructive);
    expect(text("badge-success", "Success")).toBe(LIGHT_TOKENS.success);
    expect(text("badge-warning", "Warning")).toBe(LIGHT_TOKENS.warning);

    expect(fill("card")).toBe(LIGHT_TOKENS.card);
    expect(text("alert-destructive", "Alert Title")).toBe(LIGHT_TOKENS.destructive);

    expect(app.accessibility("id:tab-a")?.selected).toBe(true);
    await app.press("id:tab-b");
    expect(app.accessibility("id:tab-b")?.selected).toBe(true);
    expect(app.accessibility("id:tab-a")?.selected).toBe(false);

    // Text children that read a signal follow it (the kit renders children in a binding, not once).
    expect(app.accessibility("id:switch")?.checked).toBe("false");
    expect(app.texts()).toContain("Badge off");
    expect(app.texts()).toContain("Button off");
    expect(app.texts()).toContain("text-secondary-foreground");
    await app.press("id:switch");
    expect(app.accessibility("id:switch")?.checked).toBe("true");
    expect(app.texts()).toContain("Badge on");
    expect(app.texts()).toContain("Button on");
    // A button's icon color follows its variant (the composer's Send turns from secondary to default).
    expect(app.texts()).toContain("text-primary-foreground");
    expect(app.texts()).not.toContain("text-secondary-foreground");

    expect(app.accessibility("id:radio-a")?.checked).toBe("true");
    expect(fill("radio-a-disc")).toBe(LIGHT_TOKENS.primary);
    expect(fill("radio-a-dot")).toBe(LIGHT_TOKENS["primary-foreground"]);
    expect(fill("radio-b-disc")).toBeNull();

    await app.setColorScheme("dark");
    expect(fill("btn-default")).toBe(DARK_TOKENS.primary);
    expect(text("btn-link", "Link")).toBe(DARK_TOKENS.link);
    expect(fill("radio-a-disc")).toBe(DARK_TOKENS.primary);
    expect(fill("radio-a-dot")).toBe(DARK_TOKENS["primary-foreground"]);
    expect(fill("card")).toBe(DARK_TOKENS.card);
  });

  test("sets UI text in the configured sans face, then the Chinese sans of the app's language, on every OS (uiFont)", async () => {
    for (const platform of ["windows", "macos"] as const) {
      const app = await open("./theme.fixture.tsx", { ...OPEN, platform, colorScheme: "light" });
      expect(app.spanStyle("text:设置").fontFamily).toBe(UI_FONT_HANS);
      expect(app.spanStyle("text:設定").fontFamily).toBe(UI_FONT_HANT);
    }
  });

  test("keeps CJK typed into Input intact on Windows (ADR-052 D4)", async () => {
    const windows = await open("./theme.fixture.tsx", { ...OPEN, platform: "windows", colorScheme: "light" });
    await windows.type("id:cjk-input", "你好世界");
    expect(windows.value("id:cjk-input")).toBe("你好世界");
  });
});
