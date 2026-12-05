import { Text, View, type JSX, type ViewRef } from "nsh";
import { Tab as BaseTab, Tabs as BaseTabs } from "nsh/base";
import { Icon, type IconName } from "./Icon.tsx";
import { MOTION_CLASSES } from "./motion.ts";
import { accentClass, cx, focusRingClass, radiusClass, RAISED_CLASS } from "./tokens.ts";

export interface UiTabsProps {
  orientation?: "horizontal" | "vertical";
  accessibilityLabel?: string;
  testID?: string;
  class?: string;
  children?: JSX.Element;
}

/** iOS segmented control with `systemFill` track and native sliding `segmented-thumb` indicator. */
export function Tabs(props: UiTabsProps) {
  return (
    <BaseTabs
      testID={props.testID}
      orientation={props.orientation ?? "horizontal"}
      accessibilityLabel={props.accessibilityLabel}
      indicatorClass={cx("inset-y-0.5 bg-segmented-thumb", radiusClass("inner"))}
      class={cx(
        props.orientation === "vertical" ? "flex-col" : "flex-row items-center",
        "gap-0.5 p-0.5 bg-muted",
        radiusClass("control"),
        props.class,
      )}
    >
      {props.children}
    </BaseTabs>
  );
}

export interface UiTabProps {
  selected?: boolean;
  disabled?: boolean;
  accessibilityLabel?: string;
  testID?: string;
  /** Shares the track's width equally with the other growing tabs (a full-width segmented control). */
  grow?: boolean;
  ref?: ViewRef | ((node: ViewRef) => void);
  onPress?: () => void;
  children?: JSX.Element | string;
}

/** Individual tab option inside `<Tabs>`. */
export function Tab(props: UiTabProps) {
  return (
    <BaseTab
      testID={props.testID}
      selected={Boolean(props.selected)}
      disabled={Boolean(props.disabled)}
      accessibilityLabel={props.accessibilityLabel}
      ref={props.ref}
      onPress={props.onPress}
      class={cx(
        "h-7 px-2.5 items-center justify-center disabled:opacity-40",
        radiusClass("inner"),
        props.grow && "flex-1",
        MOTION_CLASSES.interactiveColor,
        focusRingClass(),
      )}
    >
      {typeof props.children === "string" ? (
        <Text
          class={cx(
            "text-xs",
            props.selected ? "font-semibold text-foreground" : "font-medium text-muted-foreground",
          )}
        >
          {props.children}
        </Text>
      ) : (
        props.children
      )}
    </BaseTab>
  );
}

/**
 * Browser-style tab strip (DESIGN.md §23, the Claude app's side panel): tabs as chips in a row, the selected one a
 * raised card-coloured pill that slides between them (the list's indicator). Same keyboard and screen-reader semantics
 * as `Tabs` (WAI-ARIA tab list).
 */
export function BrowserTabs(props: UiTabsProps) {
  return (
    <BaseTabs
      testID={props.testID}
      orientation="horizontal"
      accessibilityLabel={props.accessibilityLabel}
      indicatorClass={cx("inset-y-0 bg-card border border-border-subtle", RAISED_CLASS, radiusClass("inner"))}
      class={cx("flex-row items-center gap-1 min-w-0", props.class)}
    >
      {props.children}
    </BaseTabs>
  );
}

export interface UiBrowserTabProps {
  icon: IconName;
  label: string;
  /** A count beside the label (what waits on the owner); hidden at 0. */
  count?: number;
  selected?: boolean;
  accessibilityLabel?: string;
  testID?: string;
  ref?: ViewRef | ((node: ViewRef) => void);
  onPress?: () => void;
}

/** One tab of `BrowserTabs`: its icon, its label and an optional count badge. */
export function BrowserTab(props: UiBrowserTabProps) {
  return (
    <BaseTab
      testID={props.testID}
      selected={Boolean(props.selected)}
      accessibilityLabel={props.accessibilityLabel}
      ref={props.ref}
      onPress={props.onPress}
      class={cx(
        "h-8 px-2.5 flex-row items-center gap-1.5 hover:bg-accent",
        radiusClass("inner"),
        MOTION_CLASSES.interactiveColor,
        focusRingClass(),
      )}
    >
      <Icon name={props.icon} size="sm" class={props.selected ? "text-foreground" : "text-muted-foreground"} />
      <Text class={cx("text-sm", props.selected ? "font-semibold text-foreground" : "font-medium text-muted-foreground")}>
        {props.label}
      </Text>
      <If when={(props.count ?? 0) > 0}>
        <View class={cx("min-w-4.5 h-4.5 px-1 rounded-full items-center justify-center", accentClass("bar"))}>
          <Text class={cx("text-[11px] font-semibold tabular-nums", accentClass("onBar"))}>{String(props.count)}</Text>
        </View>
      </If>
    </BaseTab>
  );
}
