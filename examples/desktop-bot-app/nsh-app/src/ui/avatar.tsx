import { type ImageAsset } from "nsh";
import { Avatar as BaseAvatar } from "nsh/base";
import { cn } from "./utils.tsx";

export type AvatarSize = "xs" | "md";

export interface AvatarProps {
  /** Its initials are the fallback while the image loads, or without one. */
  name: string;
  src?: string | ImageAsset | null;
  /** Milliseconds to wait before showing initials while `src` loads (`Infinity` skips the flash for bundled assets). */
  fallbackDelay?: number;
  /** `md` (`size-8`) by default; `xs` (`size-5`) scales the fallback initials down for compact rows. */
  size?: AvatarSize;
  /** `size-8` by default; `size-6` / `size-10` / `size-12` and so on. */
  class?: string;
  accessibilityLabel?: string;
  testID?: string;
}

/** shadcn/ui's Avatar (image with an initials fallback) on `nsh/base`'s: round, `bg-muted` behind the initials. */
export function Avatar(props: AvatarProps) {
  const small = () => props.size === "xs";
  return (
    <BaseAvatar
      testID={props.testID}
      name={props.name}
      src={props.src}
      fallbackDelay={props.fallbackDelay}
      accessibilityLabel={props.accessibilityLabel ?? props.name}
      class={cn(small() ? "size-5" : "size-8", "shrink-0 overflow-hidden rounded-full", props.class)}
      fallbackClass={cn(
        "size-full items-center justify-center rounded-full bg-muted font-medium text-muted-foreground",
        small() ? "text-[10px]" : "text-xs",
      )}
      imageClass="size-full"
    />
  );
}
