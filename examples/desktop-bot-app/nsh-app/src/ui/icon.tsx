import { Image, type ImageAsset } from "nsh";
import { cn, Foreground } from "./utils.tsx";
import archiveSvg from "../../assets/icons/archive.svg";
import arrowDownSvg from "../../assets/icons/arrow-down.svg";
import arrowUpSvg from "../../assets/icons/arrow-up.svg";
import boldSvg from "../../assets/icons/bold.svg";
import checkSvg from "../../assets/icons/check.svg";
import chevronDownSvg from "../../assets/icons/chevron-down.svg";
import chevronLeftSvg from "../../assets/icons/chevron-left.svg";
import chevronRightSvg from "../../assets/icons/chevron-right.svg";
import circleAlertSvg from "../../assets/icons/circle-alert.svg";
import circleCheckSvg from "../../assets/icons/circle-check.svg";
import circleDashedSvg from "../../assets/icons/circle-dashed.svg";
import circleDotSvg from "../../assets/icons/circle-dot.svg";
import circlePauseSvg from "../../assets/icons/circle-pause.svg";
import circleXSvg from "../../assets/icons/circle-x.svg";
import clockSvg from "../../assets/icons/clock.svg";
import copySvg from "../../assets/icons/copy.svg";
import ellipsisSvg from "../../assets/icons/ellipsis.svg";
import externalLinkSvg from "../../assets/icons/external-link.svg";
import eyeSvg from "../../assets/icons/eye.svg";
import fileTextSvg from "../../assets/icons/file-text.svg";
import folderOpenSvg from "../../assets/icons/folder-open.svg";
import folderSearchSvg from "../../assets/icons/folder-search.svg";
import gripVerticalSvg from "../../assets/icons/grip-vertical.svg";
import hashSvg from "../../assets/icons/hash.svg";
import inboxSvg from "../../assets/icons/inbox.svg";
import infoSvg from "../../assets/icons/info.svg";
import italicSvg from "../../assets/icons/italic.svg";
import keyRoundSvg from "../../assets/icons/key-round.svg";
import layoutDashboardSvg from "../../assets/icons/layout-dashboard.svg";
import layoutGridSvg from "../../assets/icons/layout-grid.svg";
import libraryBigSvg from "../../assets/icons/library-big.svg";
import lockSvg from "../../assets/icons/lock.svg";
import listChecksSvg from "../../assets/icons/list-checks.svg";
import loaderCircleSvg from "../../assets/icons/loader-circle.svg";
import maximize2Svg from "../../assets/icons/maximize-2.svg";
import menuSvg from "../../assets/icons/menu.svg";
import messageSquareSvg from "../../assets/icons/message-square.svg";
import minimize2Svg from "../../assets/icons/minimize-2.svg";
import minusSvg from "../../assets/icons/minus.svg";
import monitorSvg from "../../assets/icons/monitor.svg";
import moonSvg from "../../assets/icons/moon.svg";
import panelLeftSvg from "../../assets/icons/panel-left.svg";
import panelRightSvg from "../../assets/icons/panel-right.svg";
import pencilSvg from "../../assets/icons/pencil.svg";
import plusSvg from "../../assets/icons/plus.svg";
import powerSvg from "../../assets/icons/power.svg";
import refreshCwSvg from "../../assets/icons/refresh-cw.svg";
import searchSvg from "../../assets/icons/search.svg";
import settingsSvg from "../../assets/icons/settings.svg";
import smilePlusSvg from "../../assets/icons/smile-plus.svg";
import squareSvg from "../../assets/icons/square.svg";
import squarePenSvg from "../../assets/icons/square-pen.svg";
import sunSvg from "../../assets/icons/sun.svg";
import trash2Svg from "../../assets/icons/trash-2.svg";
import triangleAlertSvg from "../../assets/icons/triangle-alert.svg";
import userRoundSvg from "../../assets/icons/user-round.svg";
import xSvg from "../../assets/icons/x.svg";

/**
 * The Lucide icons the app ships (ISC; `assets/icons`, kept byte-equal to the pinned `lucide-static` by
 * `scripts/sync-icons.mjs`), by their Lucide names. To add one, copy its SVG from `lucide-static/icons` and list it here.
 */
export type IconName =
  | "archive"
  | "arrow-down"
  | "arrow-up"
  | "bold"
  | "check"
  | "chevron-down"
  | "chevron-left"
  | "chevron-right"
  | "circle-alert"
  | "circle-check"
  | "circle-dashed"
  | "circle-dot"
  | "circle-pause"
  | "circle-x"
  | "clock"
  | "copy"
  | "ellipsis"
  | "external-link"
  | "eye"
  | "file-text"
  | "folder-open"
  | "folder-search"
  | "grip-vertical"
  | "hash"
  | "inbox"
  | "info"
  | "italic"
  | "key-round"
  | "layout-dashboard"
  | "layout-grid"
  | "library-big"
  | "list-checks"
  | "lock"
  | "loader-circle"
  | "maximize-2"
  | "menu"
  | "message-square"
  | "minimize-2"
  | "minus"
  | "monitor"
  | "moon"
  | "panel-left"
  | "panel-right"
  | "pencil"
  | "plus"
  | "power"
  | "refresh-cw"
  | "search"
  | "settings"
  | "smile-plus"
  | "square"
  | "square-pen"
  | "sun"
  | "trash-2"
  | "triangle-alert"
  | "user-round"
  | "x";

const ICONS: Readonly<Record<IconName, ImageAsset>> = {
  "archive": archiveSvg,
  "arrow-down": arrowDownSvg,
  "arrow-up": arrowUpSvg,
  "bold": boldSvg,
  "check": checkSvg,
  "chevron-down": chevronDownSvg,
  "chevron-left": chevronLeftSvg,
  "chevron-right": chevronRightSvg,
  "circle-alert": circleAlertSvg,
  "circle-check": circleCheckSvg,
  "circle-dashed": circleDashedSvg,
  "circle-dot": circleDotSvg,
  "circle-pause": circlePauseSvg,
  "circle-x": circleXSvg,
  "clock": clockSvg,
  "copy": copySvg,
  "ellipsis": ellipsisSvg,
  "external-link": externalLinkSvg,
  "eye": eyeSvg,
  "file-text": fileTextSvg,
  "folder-open": folderOpenSvg,
  "folder-search": folderSearchSvg,
  "grip-vertical": gripVerticalSvg,
  "hash": hashSvg,
  "inbox": inboxSvg,
  "info": infoSvg,
  "italic": italicSvg,
  "key-round": keyRoundSvg,
  "layout-dashboard": layoutDashboardSvg,
  "layout-grid": layoutGridSvg,
  "library-big": libraryBigSvg,
  "list-checks": listChecksSvg,
  "lock": lockSvg,
  "loader-circle": loaderCircleSvg,
  "maximize-2": maximize2Svg,
  "menu": menuSvg,
  "message-square": messageSquareSvg,
  "minimize-2": minimize2Svg,
  "minus": minusSvg,
  "monitor": monitorSvg,
  "moon": moonSvg,
  "panel-left": panelLeftSvg,
  "panel-right": panelRightSvg,
  "pencil": pencilSvg,
  "plus": plusSvg,
  "power": powerSvg,
  "refresh-cw": refreshCwSvg,
  "search": searchSvg,
  "settings": settingsSvg,
  "smile-plus": smilePlusSvg,
  "square": squareSvg,
  "square-pen": squarePenSvg,
  "sun": sunSvg,
  "trash-2": trash2Svg,
  "triangle-alert": triangleAlertSvg,
  "user-round": userRoundSvg,
  "x": xSvg,
};

export interface IconProps {
  name: IconName;
  /** Size and color, as shadcn/ui writes them on a Lucide icon: `size-4` (the default), `text-muted-foreground`. Without a
   * `text-*` color the icon takes its control's (`Foreground`): a button's icon is the color of its label. */
  class?: string;
  /** Read by screen readers; an icon without one is decorative and hidden from them. */
  accessibilityLabel?: string;
}

/** A template image takes its color from `tint-*`, not `text-*`: the one place a text color becomes an icon's. */
function tint(classes: string): string {
  return classes.replace(/(^|[\s:])text-/g, "$1tint-");
}

/** A Lucide icon drawn as a vector template image, tinted like the text beside it. */
export function Icon(props: IconProps) {
  const foreground = Foreground();
  const classes = () => {
    const own = props.class ?? "";
    const sized = /(^|\s)(size|w|h)-/.test(own) ? "" : "size-4";
    const colored = /(^|[\s:])text-/.test(own) ? "" : foreground;
    return tint(cn("shrink-0", sized, colored, own));
  };
  return (
    <Image
      src={ICONS[props.name]}
      accessible={Boolean(props.accessibilityLabel)}
      accessibilityLabel={props.accessibilityLabel}
      accessibilityElementsHidden={!props.accessibilityLabel}
      class={classes()}
    />
  );
}
