import config from "../../nsh.json";

const LIGHT: Readonly<Record<string, string>> = config.theme.cssVars.light;

/**
 * The theme's light tokens as CSS custom properties (`--background`, `--foreground`, ...), for a document the app writes
 * for a browser rather than drawing it with NSH: a report's print document (ADR-056 D18). Paper is light whatever the
 * app's theme. The values are `nsh.json` `theme.cssVars.light` itself, so a brand that overrides a token there changes
 * the paper too.
 */
export function paperTokensCss(): string {
  return `:root{color-scheme:light;${Object.entries(LIGHT).map(([name, value]) => `--${name}:${value}`).join(";")}}`;
}

/**
 * The literal value of light token `name`, following tokens that name another (`var(--primary)`), for markup that
 * cannot read custom properties, such as fin-ui's print SVG with its colors in presentation attributes.
 */
export function paperColor(name: string): string {
  const seen = new Set<string>();
  let token = name;
  for (;;) {
    const value = LIGHT[token];
    if (value === undefined || seen.has(token)) throw new Error(`The light theme does not resolve the token ${name}`);
    seen.add(token);
    const reference = /^var\(--([\w-]+)\)$/.exec(value.trim());
    if (reference === null) return value;
    token = reference[1]!;
  }
}
