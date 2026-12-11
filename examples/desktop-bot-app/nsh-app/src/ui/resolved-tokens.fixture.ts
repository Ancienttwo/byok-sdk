import config from "../../nsh.json";

/**
 * The theme's tokens as NSH resolves them (`#rrggbbaa`, the radius in points), derived directly from `nsh.json`
 * (`theme.cssVars`). `theme.test.tsx` holds the theme to them; other tests compare drawn colors against them instead
 * of restating values.
 */
export type TokenMap = Record<string, string | number>;

const COLOR_TOKENS = [
  "background",
  "foreground",
  "card",
  "card-foreground",
  "popover",
  "popover-foreground",
  "primary",
  "primary-foreground",
  "link",
  "progress",
  "secondary",
  "secondary-foreground",
  "muted",
  "muted-foreground",
  "accent",
  "accent-foreground",
  "destructive",
  "border",
  "input",
  "ring",
  "sidebar",
  "sidebar-foreground",
  "sidebar-primary",
  "sidebar-primary-foreground",
  "sidebar-accent",
  "sidebar-accent-foreground",
  "sidebar-border",
  "success",
  "warning",
  "status-review",
  "status-attention",
  "status-working",
  "status-idle",
  "status-unread",
  "bubble-user",
  "bubble-user-foreground",
  "ai-narrative",
  "ai-narrative-foreground",
  "ai-narrative-rule",
  "price-up",
  "price-down",
] as const;

function parseRadius(raw: string): number {
  const match = /^(\d+(?:\.\d+)?)(rem|px)$/.exec(raw.trim());
  if (match === null) throw new Error(`Unsupported theme radius in nsh.json: ${raw}`);
  const value = Number(match[1]);
  return match[2] === "rem" ? value * 16 : value;
}

function normalizeHexColor(raw: string, name: string): string {
  const hex = raw.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(hex)) return `${hex}ff`;
  if (/^#[0-9a-f]{8}$/.test(hex)) return hex;
  if (/^#[0-9a-f]{3}$/.test(hex)) return `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}ff`;
  if (/^#[0-9a-f]{4}$/.test(hex)) return `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}${hex[4]}${hex[4]}`;
  throw new Error(`Unsupported color token ${name} in nsh.json: ${raw}`);
}

function resolveColor(vars: Readonly<Record<string, string>>, name: string): string {
  const seen = new Set<string>();
  let token = name;
  for (;;) {
    const value = vars[token];
    if (value === undefined || seen.has(token)) throw new Error(`nsh.json theme does not resolve color token ${name}`);
    seen.add(token);
    const reference = /^var\(--([\w-]+)\)$/.exec(value.trim());
    if (reference === null) return normalizeHexColor(value, name);
    token = reference[1]!;
  }
}

function resolveScheme(vars: Readonly<Record<string, string>>, radius: number): TokenMap {
  const tokens: TokenMap = { radius };
  for (const name of COLOR_TOKENS) tokens[name] = resolveColor(vars, name);
  return tokens;
}

const RADIUS = parseRadius(config.theme.cssVars.theme.radius);

export const LIGHT_TOKENS: TokenMap = resolveScheme(config.theme.cssVars.light, RADIUS);
export const DARK_TOKENS: TokenMap = resolveScheme(config.theme.cssVars.dark, RADIUS);
export const RESOLVED_TOKENS = { light: LIGHT_TOKENS, dark: DARK_TOKENS } as const;
