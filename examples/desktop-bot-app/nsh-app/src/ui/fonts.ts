// The app's own fonts (README.md § Fonts), bundled so Latin text and serif Chinese look the same on every OS. Importing
// a font registers it before the first frame. Static instances only: NSH draws a variable font at its default weight.
import geist400 from "../../assets/fonts/Geist-400.woff2";
import geist500 from "../../assets/fonts/Geist-500.woff2";
import geist600 from "../../assets/fonts/Geist-600.woff2";
import notoSerifSc500 from "../../assets/fonts/NotoSerifSC-500.woff2";
import notoSerifSc600 from "../../assets/fonts/NotoSerifSC-600.woff2";
import sourceSerif500 from "../../assets/fonts/SourceSerif4-500.woff2";
import sourceSerif600 from "../../assets/fonts/SourceSerif4-600.woff2";

/**
 * The registered families, by role. `sans` is the theme's `font-sans` token, every text's default, and the first family
 * of `uiFont`'s lists. `serif` is `tailwind.fontFamily.serif`, a class, which keeps its whole list: Latin, then Chinese.
 */
export const FONT_FAMILIES = {
  sans: [geist400, geist500, geist600],
  serif: [sourceSerif500, sourceSerif600, notoSerifSc500, notoSerifSc600],
} as const;

/**
 * Serif type for page, section, dialog and sheet titles (DESIGN.md § 4): `font-serif`. Weights 500 and 600 are
 * bundled; ask for no other.
 */
export const SERIF = "font-serif";

/** The Bot's replies (`MarkdownView serif`): the serif face a step above body text, with room between lines. */
export const SERIF_READING = `${SERIF} text-[15px] leading-relaxed`;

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
