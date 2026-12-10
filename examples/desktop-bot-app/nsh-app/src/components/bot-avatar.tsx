import type { ImageAsset } from "nsh";
import brand from "../../../brand.config.ts";
import type { RolePreset } from "../../../src/host/conversation/catalog.ts";
import type { BotProfile } from "../../../src/host/store/types.ts";
import brandUi, { type BrandAvatars } from "../../brand/ui.ts";
import { Avatar, type AvatarSize } from "../ui/index.ts";

/** Validates that every key in `avatars` names a role preset in `roles`; throws at startup on an unknown id. */
export function validateBrandAvatars(roles: readonly RolePreset[], avatars?: BrandAvatars): void {
  if (avatars === undefined) return;
  const known = new Set(roles.map((role) => role.id));
  for (const id of Object.keys(avatars)) {
    if (!known.has(id)) throw new Error(`Unknown role preset: ${id}`);
  }
}

validateBrandAvatars(brand.roles, brandUi.avatars);

export type BotAvatarTarget = Pick<BotProfile, "name" | "preset">;

export interface BotAvatarSource {
  readonly name: string;
  readonly src?: ImageAsset;
}

/**
 * Resolves the avatar for a Bot: the brand image for `bot.preset` when `brand/ui.ts` defines one, else initials from
 * `bot.name` (`src` omitted).
 */
export function botAvatar(
  bot: BotAvatarTarget,
  avatars: BrandAvatars | undefined = brandUi.avatars,
): BotAvatarSource {
  const preset = bot.preset;
  const src = preset !== undefined && avatars !== undefined && Object.hasOwn(avatars, preset)
    ? avatars[preset]
    : undefined;
  return src === undefined ? { name: bot.name } : { name: bot.name, src };
}

export interface BotAvatarProps {
  /** The Bot to draw, or a `{ name, preset? }` fallback when the Bot is no longer listed. */
  bot: BotAvatarTarget;
  /** `md` (`size-8`) by default; `xs` (`size-5`) for compact rows and cards. */
  size?: AvatarSize;
  /** Overrides size classes when a surface needs another size (such as `size-12` in Inspector). */
  class?: string;
  /** Decorative (`""`) by default because every Bot surface sits beside the Bot's name. */
  accessibilityLabel?: string;
  testID?: string;
}

/** One Bot avatar component for every surface: brand picture for `bot.preset`, falling back to initials from `bot.name`. */
export function BotAvatar(props: BotAvatarProps) {
  const resolved = () => botAvatar(props.bot);
  return (
    <Avatar
      testID={props.testID}
      name={resolved().name}
      src={resolved().src}
      // Brand avatars are bundled local ImageAssets; skip the loading-initials flash while keeping immediate fallback on missing/failed assets.
      fallbackDelay={Infinity}
      size={props.size}
      accessibilityLabel={props.accessibilityLabel ?? ""}
      class={props.class}
    />
  );
}
