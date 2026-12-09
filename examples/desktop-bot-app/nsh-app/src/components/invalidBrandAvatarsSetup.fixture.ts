import writerAvatar from "../../assets/tray/tray.png";
import brandUi from "../../brand/ui.ts";

/**
 * Test helper (#2983): imported before `App.tsx` to verify that an unknown role preset key in `brand/ui.ts` `avatars`
 * throws at startup.
 */
Object.assign(brandUi, { avatars: { "unknown-preset": writerAvatar } });
