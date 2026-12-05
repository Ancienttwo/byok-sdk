import { Text, View } from "nsh";
import { cx } from "./tokens.ts";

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
  | "reaction";

export type IconSize = "sm" | "md" | "lg";

const GLYPHS: Readonly<Record<IconName, string>> = {
  chevronLeft: "◂",
  chevronRight: "▸",
  chevronDown: "▾",
  check: "✓",
  minus: "−",
  close: "×",
  alert: "▲",
  info: "ℹ",
  refresh: "↻",
  key: "◈",
  quit: "⏻",
  external: "↗",
  sun: "☀",
  moon: "☾",
  monitor: "▣",
  menu: "☰",
  plus: "+",
  spinner: "◌",
  settings: "⚙",
  search: "⌕",
  more: "⋯",
  inspector: "◨",
  edit: "✎",
  archive: "▤",
  send: "↑",
  stop: "■",
  board: "▦",
  room: "#",
  reaction: "☺",
};

// The glyphs are text, and symbols such as ⋯ ◨ ⚙ ☺ draw well inside their em box: sm 16 pt, md 18 pt and lg 20 pt
// keep them legible next to 13-14 pt text (#2704 owner feedback: the 12 pt set was too small to read).
const BOX_CLASSES: Readonly<Record<IconSize, string>> = {
  sm: "w-4 h-4",
  md: "w-5 h-5",
  lg: "w-6 h-6",
};

const TEXT_CLASSES: Readonly<Record<IconSize, string>> = {
  sm: "text-base",
  md: "text-lg",
  lg: "text-xl",
};

export interface IconProps {
  name: IconName;
  size?: IconSize;
  accessibilityLabel?: string;
  class?: string;
}

/** Fixed-slot glyph container keeping button/row baselines aligned regardless of glyph width. */
export function Icon(props: IconProps) {
  const size = () => props.size ?? "md";
  return (
    <View
      accessible={Boolean(props.accessibilityLabel)}
      accessibilityLabel={props.accessibilityLabel}
      accessibilityElementsHidden={!props.accessibilityLabel}
      class={cx("items-center justify-center shrink-0", BOX_CLASSES[size()])}
    >
      <Text class={cx("font-medium leading-none", TEXT_CLASSES[size()], props.class)}>
        {GLYPHS[props.name]}
      </Text>
    </View>
  );
}
