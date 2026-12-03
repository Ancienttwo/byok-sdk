import { platform, signal } from "nsh";
import type { SupervisedHostState } from "../../../src/bridge/protocol.ts";

/** Joins truthy class strings cleanly without emitting `undefined` or extra spaces. */
export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter((part): part is string => typeof part === "string" && part.length > 0).join(" ");
}

export type HostStateKey = SupervisedHostState["state"];

export type BadgeVariant =
  | "quiet"
  | "neutral"
  | "primary"
  | "success"
  | "warning"
  | "danger"
  | "hostStarting"
  | "hostRunning"
  | "hostRestarting"
  | "hostStopped"
  | "hostFailed";

export interface HostStateMeta {
  readonly badgeVariant: BadgeVariant;
  readonly symbol: string;

}

/** Semantic + non-color presentation metadata for every Host lifecycle state. */
export const HOST_STATE_META: Readonly<Record<HostStateKey, HostStateMeta>> = {
  starting: { badgeVariant: "hostStarting", symbol: "◐" },
  running: { badgeVariant: "hostRunning", symbol: "●" },
  restarting: { badgeVariant: "hostRestarting", symbol: "↻" },
  stopped: { badgeVariant: "hostStopped", symbol: "■" },
  failed: { badgeVariant: "hostFailed", symbol: "▲" },
};

/** Focus-visible ring shared across interactive controls. */
export const FOCUS_RING_CLASS =
  "focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2";

/**
 * Radius roles, outermost to innermost (DESIGN.md §2): `card` for grouped sections, dialogs and popups,
 * `control` for buttons, inputs and the segmented track, `inner` for rows and controls nested in a control
 * or popup, `composer` for the message input and message bubbles.
 */
export type RadiusRole = "card" | "control" | "inner" | "composer";

/** The platform default set the semantic tokens take their values from (Linux follows the semantic defaults). */
export type PlatformLook = "macos" | "windows";

// ADR-054 interim: NSH `2964346` themes split values only by light / dark, so the Windows platform
// defaults are the `windows-radius*` tokens and this map is the one place in the app that picks a set
// by platform. Components ask for a role and never read `platform`. Deleted once NSH themes carry
// per-platform values (ADR-054 §3).
const RADIUS_CLASSES: Readonly<Record<PlatformLook, Readonly<Record<RadiusRole, string>>>> = {
  macos: {
    card: "rounded-(--radius)",
    control: "rounded-(--radius-control)",
    inner: "rounded-(--radius-inner)",
    composer: "rounded-(--radius-composer)",
  },
  windows: {
    card: "rounded-(--windows-radius)",
    control: "rounded-(--windows-radius-control)",
    inner: "rounded-(--windows-radius-inner)",
    composer: "rounded-(--windows-radius-composer)",
  },
};

const osLook = (): PlatformLook => (platform.os === "windows" ? "windows" : "macos");
const lookPreview = signal<PlatformLook | null>(null);

/** The platform set the UI layer draws with: the OS's, or the dev Gallery's preview of the other one. */
export function platformLook(): PlatformLook {
  return lookPreview() ?? osLook();
}

/** Dev Gallery only: draw the UI layer with another platform's set; `null` follows the OS again. */
export function setPlatformLookPreview(look: PlatformLook | null): void {
  lookPreview.set(look);
}

/** The radius class for a role in the current platform set. */
export function radiusClass(role: RadiusRole): string {
  return RADIUS_CLASSES[platformLook()][role];
}

/**
 * ADR-052 D4: editable and selectable text on Windows uses the `font-cjk` family so CJK never renders as
 * tofu. Follows the real OS, not the Gallery preview, because the fallback it prevents is the OS's.
 */
export function platformTextFont(): string {
  return platform.os === "windows" ? "font-cjk" : "";
}

/** 1 px hairline frame of cards and text inputs (`border-subtle`). */
export const HAIRLINE_CLASS = "border border-border-subtle";

/** Very light lift of text inputs in light mode only (`shadow-raised`); dark mode layers by surface gray. */
export const RAISED_CLASS = "shadow-raised dark:shadow-none";

/** Elevated surface chrome shared by Popover, Menu, Select, Toast and Dialog. */
export function popoverSurfaceClass(role: RadiusRole = "card"): string {
  return cx(radiusClass(role), "border border-border bg-popover text-popover-foreground");
}
