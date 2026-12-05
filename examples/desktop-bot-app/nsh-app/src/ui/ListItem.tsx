import { Text, View, type JSX } from "nsh";
import { MOTION_CLASSES } from "./motion.ts";
import { captionTextClass, cx, focusRingClass, radiusClass } from "./tokens.ts";

export interface ListItemProps {
  title: string;
  description?: string;
  /** Sits before the description on its line, such as a status glyph (StatusGlyphs board). */
  descriptionLeading?: JSX.Element;
  leading?: JSX.Element;
  trailing?: JSX.Element;
  selected?: boolean;
  disabled?: boolean;
  accessibilityLabel?: string;
  testID?: string;
  onPress?: () => void;
}

/**
 * Inset grouped row (44 pt minimum height) supporting leading/trailing slots and interactive/static modes. The title
 * keeps one line and the description at most two, each ending in an ellipsis, so a long preview never grows the row.
 */
export function ListItem(props: ListItemProps) {
  return (
    <View
      testID={props.testID}
      accessible
      role={props.onPress ? "button" : undefined}
      focusable={Boolean(props.onPress && !props.disabled)}
      disabled={Boolean(props.disabled)}
      accessibilityLabel={props.accessibilityLabel ?? props.title}
      accessibilityState={{
        selected: Boolean(props.selected),
        disabled: Boolean(props.disabled),
      }}
      onPress={props.disabled ? undefined : props.onPress}
      class={cx(
        "min-h-11 px-3 py-2 flex-row items-center justify-between gap-3",
        radiusClass("inner"),
        MOTION_CLASSES.interactiveColor,
        props.onPress ? cx("hover:bg-accent active:opacity-80", focusRingClass()) : "",
        props.selected ? "bg-sidebar-accent text-sidebar-accent-foreground" : "bg-transparent",
        props.disabled ? "opacity-50" : "",
      )}
    >
      <View class="flex-row items-center gap-2.5 flex-1 min-w-0">
        <If when={Boolean(props.leading)}>{props.leading}</If>
        <View class="gap-0.5 flex-1 min-w-0">
          <Text class="text-sm font-medium text-foreground truncate">{props.title}</Text>
          <If when={Boolean(props.description)}>
            <View class="flex-row items-start gap-1">
              <If when={Boolean(props.descriptionLeading)}>{props.descriptionLeading}</If>
              <Text class={cx(captionTextClass(), "text-muted-foreground flex-1 min-w-0 line-clamp-2")}>{props.description}</Text>
            </View>
          </If>
        </View>
      </View>
      <If when={Boolean(props.trailing)}>{props.trailing}</If>
    </View>
  );
}
