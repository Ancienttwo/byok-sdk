import { Text, View, type JSX } from "nsh";
import { Icon, type IconName } from "./Icon.tsx";
import { captionTextClass, cx, settingsLook } from "./tokens.ts";

export interface SettingsGroupProps {
  /** The group's heading, read as a level-2 header. */
  title?: string;
  testID?: string;
  children?: JSX.Element;
}

/**
 * A titled group of `SettingsRow`s in the platform's look (`settingsLook`, DESIGN.md §20): one inset grouped card with
 * dividers on macOS and Linux (Settings-General), a stack of row cards on Windows (Win-Settings).
 */
export function SettingsGroup(props: SettingsGroupProps) {
  return (
    <View class="gap-2">
      <If when={Boolean(props.title)}>
        <Text role="header" accessibilityLevel={2} class="text-sm font-semibold text-foreground">
          {props.title}
        </Text>
      </If>
      <View testID={props.testID} class={settingsLook().group}>
        {props.children}
      </View>
    </View>
  );
}

export interface SettingsRowProps {
  title: string;
  description?: string;
  /** Leading icon, drawn where the platform's settings rows carry one (Windows). */
  icon?: IconName;
  /** The row's control (`Switch`, `Select`, `Button`); it carries its own accessible name. */
  control?: JSX.Element;
  testID?: string;
}

/** One setting: title over an optional description, the control at the end (DESIGN.md §20). */
export function SettingsRow(props: SettingsRowProps) {
  return (
    <View testID={props.testID} class={cx("flex-row items-center", settingsLook().row)}>
      <If when={settingsLook().icon && props.icon !== undefined}>
        <Icon name={props.icon!} size="lg" class="text-foreground" />
      </If>
      <View class="flex-1 min-w-0 gap-0.5">
        <Text class="text-sm text-foreground">{props.title}</Text>
        <If when={Boolean(props.description)}>
          <Text class={cx(captionTextClass(), "text-muted-foreground")}>{props.description}</Text>
        </If>
      </View>
      <If when={Boolean(props.control)}>
        <View class="shrink-0">{props.control}</View>
      </If>
    </View>
  );
}
