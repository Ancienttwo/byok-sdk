import writerAvatar from "../../assets/tray/tray.png";
import brandUi from "../../brand/ui.ts";

/**
 * Test helper (#2983): imported before `App.tsx` so `bot-avatar.tsx` validates and reads a configured `brand/ui.ts`
 * `avatars` map at startup through the real `brand/ui.ts` boundary.
 */
Object.assign(brandUi, { avatars: { writer: writerAvatar } });
