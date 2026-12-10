import type { ImageAsset } from "nsh";
import geist400 from "./assets/fonts/Geist-400.woff2";
import geist500 from "./assets/fonts/Geist-500.woff2";
import geist600 from "./assets/fonts/Geist-600.woff2";
import notoSerifSc500 from "./assets/fonts/NotoSerifSC-500.woff2";
import notoSerifSc600 from "./assets/fonts/NotoSerifSC-600.woff2";
import sourceSerif500 from "./assets/fonts/SourceSerif4-500.woff2";
import sourceSerif600 from "./assets/fonts/SourceSerif4-600.woff2";

/** A bundled font import (`*.woff2`, `*.ttf`, `*.otf`, `*.woff`), which NSH registers before the first frame. */
export type FontFile = string;

export interface BrandFonts {
  readonly sans: readonly FontFile[];
  /** `null` removes the serif face so page, section, dialog and sheet titles and Bot replies use sans, and bundles no serif files. */
  readonly serif: readonly FontFile[] | null;
}

export interface BrandMark {
  readonly light: ImageAsset;
  readonly dark?: ImageAsset;
}

/** Brand-owned Bot avatar images keyed by role preset id from `brand.config.ts`. */
export type BrandAvatars = Readonly<Record<string, ImageAsset>>;

/** UI-only brand configuration (fork-owned, mirroring `brand.config.ts`). */
export interface BrandUi {
  /**
   * The UI's bundled fonts. Static instances only: NSH draws a variable font at its default weight.
   * Importing a font file registers it before the first frame; unimported files stay out of the NSH bundle.
   * Set `serif: null` and remove its imports for a sans-only build.
   */
  readonly fonts: BrandFonts;
  /** Optional brand mark drawn with `productName` at the start of the sidebar's top row (omitted in the default brand). */
  readonly mark?: BrandMark;
  /** Optional Bot avatars keyed by role preset id from `brand.config.ts` (omitted in the default brand). Every key must name a role preset. */
  readonly avatars?: BrandAvatars;
}

const brandUi: BrandUi = {
  fonts: {
    sans: [geist400, geist500, geist600],
    serif: [sourceSerif500, sourceSerif600, notoSerifSc500, notoSerifSc600],
  },
};

export default brandUi;
