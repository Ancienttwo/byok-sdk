import writerAvatar from "../../assets/tray/tray.png";
import brand from "../../../brand.config.ts";
import brandUi from "../../brand/ui.ts";

const firstRoleId = brand.roles[0]?.id;
if (firstRoleId === undefined) throw new Error("brand.config.ts must define at least one role preset");

/**
 * Test helper: imported before `App.tsx` so `bot-avatar.tsx` validates and reads a configured `brand/ui.ts`
 * `avatars` map at startup through the real `brand/ui.ts` boundary.
 */
Object.assign(brandUi, { avatars: { [firstRoleId]: writerAvatar } });
