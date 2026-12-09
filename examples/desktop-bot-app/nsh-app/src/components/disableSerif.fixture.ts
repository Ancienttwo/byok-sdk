import brandUi, { type BrandFonts } from "../../brand/ui.ts";

/**
 * Test helper (#2982, R5): imported before `components.fixture.tsx` so `src/ui/fonts.ts` evaluates with `serif: null`
 * through the real `brand/ui.ts` boundary.
 */
(brandUi.fonts as { serif: BrandFonts["serif"] }).serif = null;
