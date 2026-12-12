import config from '../../nsh-app/nsh.json' with { type: 'json' };

const LIGHT: Readonly<Record<string, string>> = config.theme.cssVars.light;
const DARK: Readonly<Record<string, string>> = config.theme.cssVars.dark;

const cssDeclarations = (tokens: Readonly<Record<string, string>>): string =>
  Object.entries(tokens).map(([name, value]) => `--${name}:${value}`).join(';');

export type PageShellTheme = 'light' | 'dark' | 'system';

/**
 * Semantic theme tokens from `nsh-app/nsh.json`, emitted as CSS custom properties the same way
 * `nsh-app/src/ui/paper.ts` does so the page shell carries no hardcoded color literals.
 */
export function pageShellTokensCss(theme: PageShellTheme = 'system'): string {
  if (theme === 'light') return `:root{color-scheme:light;${cssDeclarations(LIGHT)}}`;
  if (theme === 'dark') return `:root{color-scheme:dark;${cssDeclarations(DARK)}}`;
  return `:root{color-scheme:light dark;${cssDeclarations(LIGHT)}}@media (prefers-color-scheme:dark){:root{${cssDeclarations(DARK)}}}`;
}

export function pageShellFontFamily(): string {
  return `${config.tailwind.fontFamily['ui-hans']},-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif`;
}
