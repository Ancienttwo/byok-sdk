import { Image, type ImageAsset } from "nsh";
import { cx } from "./tokens.ts";
import appWindowSvg from "../../assets/icons/app-window.svg";
import archiveSvg from "../../assets/icons/archive.svg";
import arrowUpSvg from "../../assets/icons/arrow-up.svg";
import checkSvg from "../../assets/icons/check.svg";
import chevronDownSvg from "../../assets/icons/chevron-down.svg";
import chevronLeftSvg from "../../assets/icons/chevron-left.svg";
import chevronRightSvg from "../../assets/icons/chevron-right.svg";
import circleUserRoundSvg from "../../assets/icons/circle-user-round.svg";
import ellipsisSvg from "../../assets/icons/ellipsis.svg";
import externalLinkSvg from "../../assets/icons/external-link.svg";
import fileTextSvg from "../../assets/icons/file-text.svg";
import hashSvg from "../../assets/icons/hash.svg";
import infoSvg from "../../assets/icons/info.svg";
import keyRoundSvg from "../../assets/icons/key-round.svg";
import layoutDashboardSvg from "../../assets/icons/layout-dashboard.svg";
import layoutGridSvg from "../../assets/icons/layout-grid.svg";
import loaderCircleSvg from "../../assets/icons/loader-circle.svg";
import maximize2Svg from "../../assets/icons/maximize-2.svg";
import menuSvg from "../../assets/icons/menu.svg";
import messagesSquareSvg from "../../assets/icons/messages-square.svg";
import minimize2Svg from "../../assets/icons/minimize-2.svg";
import minusSvg from "../../assets/icons/minus.svg";
import monitorSvg from "../../assets/icons/monitor.svg";
import moonSvg from "../../assets/icons/moon.svg";
import panelRightSvg from "../../assets/icons/panel-right.svg";
import pencilSvg from "../../assets/icons/pencil.svg";
import plusSvg from "../../assets/icons/plus.svg";
import powerSvg from "../../assets/icons/power.svg";
import refreshCwSvg from "../../assets/icons/refresh-cw.svg";
import searchSvg from "../../assets/icons/search.svg";
import settingsSvg from "../../assets/icons/settings.svg";
import smilePlusSvg from "../../assets/icons/smile-plus.svg";
import squareSvg from "../../assets/icons/square.svg";
import sunSvg from "../../assets/icons/sun.svg";
import triangleAlertSvg from "../../assets/icons/triangle-alert.svg";
import xSvg from "../../assets/icons/x.svg";

export type IconName =
  | "chevronLeft"
  | "chevronRight"
  | "chevronDown"
  | "check"
  | "minus"
  | "close"
  | "alert"
  | "info"
  | "refresh"
  | "key"
  | "quit"
  | "external"
  | "sun"
  | "moon"
  | "monitor"
  | "menu"
  | "plus"
  | "spinner"
  | "settings"
  | "search"
  | "more"
  | "inspector"
  | "edit"
  | "archive"
  | "send"
  | "stop"
  | "board"
  | "room"
  | "reaction"
  | "threads"
  | "profile"
  | "preview"
  | "expand"
  | "shrink"
  | "widget"
  | "report";

export type IconSize = "sm" | "md" | "lg";

// Lucide's icons (ISC, assets/icons, kept equal to the pinned lucide-static by scripts/sync-icons.mjs): one stroke set
// drawn as vectors, so they stay sharp and legible at any scale (#2704 owner feedback: the text glyphs were too small and
// blurry, a gear drawn by the font).
const ICONS: Readonly<Record<IconName, ImageAsset>> = {
  chevronLeft: chevronLeftSvg,
  chevronRight: chevronRightSvg,
  chevronDown: chevronDownSvg,
  check: checkSvg,
  minus: minusSvg,
  close: xSvg,
  alert: triangleAlertSvg,
  info: infoSvg,
  refresh: refreshCwSvg,
  key: keyRoundSvg,
  quit: powerSvg,
  external: externalLinkSvg,
  sun: sunSvg,
  moon: moonSvg,
  monitor: monitorSvg,
  menu: menuSvg,
  plus: plusSvg,
  spinner: loaderCircleSvg,
  settings: settingsSvg,
  search: searchSvg,
  more: ellipsisSvg,
  inspector: panelRightSvg,
  edit: pencilSvg,
  archive: archiveSvg,
  send: arrowUpSvg,
  stop: squareSvg,
  board: layoutGridSvg,
  room: hashSvg,
  reaction: smilePlusSvg,
  threads: messagesSquareSvg,
  profile: circleUserRoundSvg,
  preview: appWindowSvg,
  expand: maximize2Svg,
  shrink: minimize2Svg,
  widget: layoutDashboardSvg,
  report: fileTextSvg,
};

// 16 pt next to 13-14 pt text in rows and small buttons, 20 pt in regular buttons, 24 pt where an icon stands alone.
const BOX_CLASSES: Readonly<Record<IconSize, string>> = {
  sm: "w-4 h-4",
  md: "w-5 h-5",
  lg: "w-6 h-6",
};

export interface IconProps {
  name: IconName;
  size?: IconSize;
  accessibilityLabel?: string;
  /** Its color as text-color classes (`text-muted-foreground`, `hover:text-foreground`): the same classes as the label
   * beside it, so an icon and its text never drift apart. */
  class?: string;
}

/** A template image takes its color from `tint-*`, not `text-*`: the one place the text color becomes the icon's. */
function tintClasses(textClasses: string | undefined): string | undefined {
  return textClasses?.replace(/(^|[\s:])text-/g, "$1tint-");
}

/** A Lucide icon in a fixed square, tinted like the text beside it. */
export function Icon(props: IconProps) {
  const size = () => props.size ?? "md";
  return (
    <Image
      src={ICONS[props.name]}
      accessible={Boolean(props.accessibilityLabel)}
      accessibilityLabel={props.accessibilityLabel}
      accessibilityElementsHidden={!props.accessibilityLabel}
      class={cx("shrink-0", BOX_CLASSES[size()], tintClasses(props.class))}
    />
  );
}
