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

/**
 * Radius roles, outermost to innermost (DESIGN.md §2): `card` for grouped sections, dialogs and popups,
 * `control` for buttons, inputs and the segmented track, `inner` for rows and controls nested in a control
 * or popup, `composer` for the message input and message bubbles.
 */
export type RadiusRole = "card" | "control" | "inner" | "composer";

/** The platform default set the semantic tokens take their values from (Linux follows the semantic defaults). */
export type PlatformLook = "macos" | "windows";

// ADR-054 interim: NSH `2964346` themes split values only by light / dark, so the Windows platform
// defaults are the `windows-*` tokens and the tables in this file are the one place in the app that picks
// a set by platform. Components ask for a role and never read `platform`. Deleted once NSH themes carry
// per-platform values (ADR-054 D4 and its #2703 revision).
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
 * Accent roles (DESIGN.md §20): `fill` for filled primary buttons (with their hover and press washes), `onFill` for
 * text and icons on it, `text` for accent text and glyphs (links, menu checks, the spinner), `bar` for a progress
 * fill, `checked` for a checked or mixed checkbox box, `selectedRing` for a selected button's ring, `bubble` /
 * `onBubble` for the user's message bubble.
 */
export type AccentRole =
  | "fill"
  | "onFill"
  | "text"
  | "bar"
  | "onBar"
  | "checked"
  | "selectedRing"
  | "bubble"
  | "onBubble";

// ADR-054 interim, as RADIUS_CLASSES: Windows takes Fluent's accent from the `windows-primary*` tokens.
const ACCENT_CLASSES: Readonly<Record<PlatformLook, Readonly<Record<AccentRole, string>>>> = {
  macos: {
    fill: "bg-primary hover:bg-primary/90 active:bg-primary/85",
    onFill: "text-primary-foreground",
    text: "text-primary",
    bar: "bg-primary",
    onBar: "bg-primary-foreground",
    checked: "checked:bg-primary checked:border-primary indeterminate:bg-primary indeterminate:border-primary",
    selectedRing: "selected:ring-2 selected:ring-ring",
    bubble: "bg-bubble-user",
    onBubble: "text-bubble-user-foreground",
  },
  windows: {
    fill: "bg-windows-primary hover:bg-windows-primary/90 active:bg-windows-primary/80",
    onFill: "text-windows-primary-foreground",
    text: "text-windows-primary",
    bar: "bg-windows-primary",
    onBar: "bg-windows-primary-foreground",
    checked:
      "checked:bg-windows-primary checked:border-windows-primary indeterminate:bg-windows-primary indeterminate:border-windows-primary",
    selectedRing: "selected:ring-2 selected:ring-windows-primary",
    bubble: "bg-windows-bubble-user",
    onBubble: "text-windows-bubble-user-foreground",
  },
};

/** The accent class for a role in the current platform set. */
export function accentClass(role: AccentRole): string {
  return ACCENT_CLASSES[platformLook()][role];
}

// macOS rings focus in the accent; Fluent's focus visual is a stroke in the text color.
const FOCUS_RING_CLASSES: Readonly<Record<PlatformLook, string>> = {
  macos: "focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2",
  windows: "focus-visible:outline-2 focus-visible:outline-foreground focus-visible:outline-offset-2",
};

/** Focus-visible ring shared across interactive controls, in the current platform set. */
export function focusRingClass(): string {
  return FOCUS_RING_CLASSES[platformLook()];
}

const FOCUS_WITHIN_RING_CLASSES: Readonly<Record<PlatformLook, string>> = {
  macos: "focus-within:outline-2 focus-within:outline-ring focus-within:outline-offset-2",
  windows: "focus-within:outline-2 focus-within:outline-foreground focus-within:outline-offset-2",
};

/** The same ring on a frame while a view inside it has the focus: the composer's frame around its text and button. */
export function focusWithinRingClass(): string {
  return FOCUS_WITHIN_RING_CLASSES[platformLook()];
}

/** A toggle switch's parts, and whether the state word (On / Off) sits before the track. */
export interface SwitchLook {
  readonly track: string;
  readonly thumb: string;
  readonly stateWord: boolean;
}

const SWITCH_LOOKS: Readonly<Record<PlatformLook, SwitchLook>> = {
  // iOS: borderless 44 × 24 pill, systemGreen when on, white 20 pt thumb.
  macos: {
    track: "w-11 h-6 p-0.5 rounded-full bg-muted checked:bg-success flex-row items-center",
    thumb: "w-5 h-5 rounded-full bg-success-foreground checked:translate-x-5",
    stateWord: false,
  },
  // Fluent ToggleSwitch: stroked 40 × 20 track and a 14 pt thumb when off, accent-filled when on.
  windows: {
    track:
      "w-10 h-5 p-0.5 rounded-full border border-muted-foreground bg-transparent checked:bg-windows-primary checked:border-windows-primary flex-row items-center",
    thumb: "w-3.5 h-3.5 rounded-full bg-muted-foreground checked:bg-windows-primary-foreground checked:translate-x-5",
    stateWord: true,
  },
};

/** The toggle switch of the current platform set. */
export function switchLook(): SwitchLook {
  return SWITCH_LOOKS[platformLook()];
}

// Caption text (descriptions, hints, errors, section labels): 12 pt suits macOS's Retina default, but at
// Windows' 100 % scale it reads too small beside 14 pt body text, so the Windows set draws it at 13 px.
// Fixed-size chrome (badges, small buttons and inputs, segmented tabs, glyphs) keeps `text-xs` on both.
const CAPTION_TEXT_CLASSES: Readonly<Record<PlatformLook, string>> = {
  macos: "text-xs",
  windows: "text-[13px]",
};

/** Font size of caption text in the current platform set. */
export function captionTextClass(): string {
  return CAPTION_TEXT_CLASSES[platformLook()];
}

export type NoticeTone = "info" | "success" | "warning" | "danger";

/** A notice's frame, glyph and description text for a tone: the glyph sits in `glyphBox` when the set draws one. */
export interface NoticeLook {
  readonly frame: string;
  readonly glyphBox: string;
  readonly glyph: string;
  readonly description: string;
}

const NOTICE_GLYPH_TEXT = "text-xs font-bold leading-none";

// HostState board: a plain card, the glyph and the description in secondary text, whatever the tone.
const CARD_NOTICE: NoticeLook = {
  frame: cx(RADIUS_CLASSES.macos.card, "bg-card"),
  glyphBox: "",
  glyph: "text-sm text-muted-foreground",
  description: "text-muted-foreground",
};

const NOTICE_LOOKS: Readonly<Record<PlatformLook, Readonly<Record<NoticeTone, NoticeLook>>>> = {
  macos: {
    info: CARD_NOTICE,
    success: CARD_NOTICE,
    warning: CARD_NOTICE,
    danger: CARD_NOTICE,
  },
  // Fluent InfoBar: the severity's tint, its glyph in a filled severity circle.
  windows: {
    info: {
      frame: cx(RADIUS_CLASSES.windows.inner, "bg-muted"),
      glyphBox: "w-4 h-4 rounded-full items-center justify-center bg-windows-primary",
      glyph: cx(NOTICE_GLYPH_TEXT, "text-windows-primary-foreground"),
      description: "text-foreground",
    },
    success: {
      frame: cx(RADIUS_CLASSES.windows.inner, "bg-badge-success"),
      glyphBox: "w-4 h-4 rounded-full items-center justify-center bg-success",
      glyph: cx(NOTICE_GLYPH_TEXT, "text-success-foreground"),
      description: "text-foreground",
    },
    warning: {
      frame: cx(RADIUS_CLASSES.windows.inner, "bg-badge-warning"),
      glyphBox: "w-4 h-4 rounded-full items-center justify-center bg-warning",
      glyph: cx(NOTICE_GLYPH_TEXT, "text-warning-foreground"),
      description: "text-foreground",
    },
    danger: {
      frame: cx(RADIUS_CLASSES.windows.inner, "bg-badge-danger"),
      glyphBox: "w-4 h-4 rounded-full items-center justify-center bg-destructive",
      glyph: cx(NOTICE_GLYPH_TEXT, "text-destructive-foreground"),
      description: "text-foreground",
    },
  },
};

/** The notice of a tone in the current platform set: a card on macOS, an InfoBar on Windows. */
export function noticeLook(tone: NoticeTone): NoticeLook {
  return NOTICE_LOOKS[platformLook()][tone];
}

/** Settings rows: grouped in one card (`group` frames them) or one card per row (`row` frames each). */
export interface SettingsLook {
  readonly group: string;
  readonly row: string;
  readonly icon: boolean;
}

const SETTINGS_LOOKS: Readonly<Record<PlatformLook, SettingsLook>> = {
  // Settings-General: one inset grouped card, separator lines between 44 pt rows, no icons.
  macos: {
    group: cx(RADIUS_CLASSES.macos.card, "border border-border-subtle bg-card"),
    row: "min-h-11 px-4 py-2 gap-3 border-t border-border first:border-t-0",
    icon: false,
  },
  // Win-Settings: a card per row, 68 pt tall with a leading icon, rows 4 pt apart.
  windows: {
    group: "gap-1",
    row: cx(RADIUS_CLASSES.windows.inner, "min-h-17 px-4 py-3 gap-4 border border-border-subtle bg-card"),
    icon: true,
  },
};

/** The settings rows of the current platform set. */
export function settingsLook(): SettingsLook {
  return SETTINGS_LOOKS[platformLook()];
}

/**
 * The system material behind the window (ADR-054 interim, read when the first window opens): Mica on Windows
 * (NSH maps `"window"` to `DWMSBT_MAINWINDOW`, Windows 11 22H2+), none elsewhere. Follows the real OS, not the Gallery
 * preview: the window opens once.
 */
export function windowBackdrop(): "window" | "none" {
  return platform.os === "windows" ? "window" : "none";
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
