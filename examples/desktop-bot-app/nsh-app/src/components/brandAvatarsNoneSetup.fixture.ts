import brandUi from "../../brand/ui.ts";

/**
 * Test helper: imported before `App.tsx` so `bot-avatar.tsx` renders with `brand/ui.ts` `avatars` omitted even on a
 * fork that configures brand avatars.
 */
Object.assign(brandUi, { avatars: undefined });
