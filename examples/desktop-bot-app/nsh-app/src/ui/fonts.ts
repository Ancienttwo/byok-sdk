import brandUi, { type FontFile } from "../../brand/ui.ts";

/** Derives the title (`SERIF`) and reading (`SERIF_READING`) classes from `brand/ui.ts` `fonts.serif`. */
export function serifClasses(serif: readonly FontFile[] | null): { readonly serif: string; readonly reading: string } {
  const face = serif !== null && serif.length > 0 ? "font-serif" : "";
  return {
    serif: face,
    reading: face ? `${face} text-[15px] leading-relaxed` : "text-[15px] leading-relaxed",
  };
}

// Reference `brandUi.fonts.sans` so every sans font file imported by `brand/ui.ts` stays registered before the first frame.
void brandUi.fonts.sans;
const resolved = serifClasses(brandUi.fonts.serif);

/**
 * Serif type for page, section, dialog and sheet titles (DESIGN.md § 4): `font-serif` when `brand/ui.ts` supplies
 * serif font files, empty (`font-sans`) when `fonts.serif` is `null`.
 */
export const SERIF = resolved.serif;

/** The Bot's replies (`MarkdownView serif`): the reading face a step above body text, with room between lines. */
export const SERIF_READING = resolved.reading;

/**
 * The UI's type for the app's language, on the root view of a window: Geist, then the Chinese sans of that script
 * (`tailwind.fontFamily.ui-hans` / `ui-hant`: PingFang on macOS, Microsoft YaHei UI / JhengHei UI on Windows, Noto
 * Sans CJK on Linux). Every text, field and Markdown view inside inherits it, so one label never mixes two Chinese
 * faces. NSH keeps only the first family of the theme's `font-sans` token, which would leave Chinese to the OS's
 * fallback: on a Traditional Chinese Windows that is JhengHei with YaHei filling the simplified characters it lacks.
 * English takes the Simplified list.
 */
export function uiFont(language: string): string {
  return language === "zh-Hant" ? "font-ui-hant" : "font-ui-hans";
}
