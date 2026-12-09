import { fonts as brandFonts, type FontFile } from "../../brand/ui.ts";

/** Derives the title (`SERIF`) and reading (`SERIF_READING`) classes from `brand/ui.ts` `fonts.serif`. */
export function serifClasses(serif: readonly FontFile[] | null): { readonly serif: string; readonly reading: string } {
  const face = serif !== null && serif.length > 0 ? "font-serif" : "";
  return {
    serif: face,
    reading: face ? `${face} text-[15px] leading-relaxed` : "text-[15px] leading-relaxed",
  };
}

// Reference `brandFonts` so every font file imported by `brand/ui.ts` stays registered before the first frame.
const resolved = serifClasses(brandFonts.sans.length >= 0 ? brandFonts.serif : null);

/**
 * Serif type for page, section, dialog and sheet titles (DESIGN.md § 4): `font-serif` when `brand/ui.ts` supplies
 * serif font files, empty (`font-sans`) when `fonts.serif` is `null`.
 */
export const SERIF = resolved.serif;

/** The Bot's replies (`MarkdownView serif`): the reading face a step above body text, with room between lines. */
export const SERIF_READING = resolved.reading;
