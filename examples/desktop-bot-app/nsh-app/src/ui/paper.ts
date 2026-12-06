import config from "../../nsh.json";

/**
 * The theme's light tokens as CSS custom properties (`--background`, `--foreground`, ...), for a document the app writes
 * for a browser rather than drawing it with NSH: a report's print document (ADR-056 D18). Paper is light whatever the
 * app's theme. The values are `nsh.json` `theme.cssVars.light` itself, so a brand that overrides a token there changes
 * the paper too.
 */
export function paperTokensCss(): string {
  const light: Readonly<Record<string, string>> = config.theme.cssVars.light;
  return `:root{color-scheme:light;${Object.entries(light).map(([name, value]) => `--${name}:${value}`).join(";")}}`;
}
