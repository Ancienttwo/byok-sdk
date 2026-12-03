import { Text, View } from "nsh";
import { Switch as BaseSwitch } from "nsh/base";
import { t } from "../i18n.ts";
import { MOTION_CLASSES } from "./motion.ts";
import { cx, focusRingClass, switchLook } from "./tokens.ts";

export interface UiSwitchProps {
  checked?: boolean;
  disabled?: boolean;
  label?: string;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  testID?: string;
  onChange?: (checked: boolean) => void;
}

/**
 * Controlled toggle switch in the platform's look (`switchLook`, DESIGN.md §2, §19): the iOS green pill on macOS and
 * Linux, the Fluent toggle on Windows, where the On / Off word sits before the track. The word is for sighted users
 * only: screen readers hear the switch's checked state.
 */
export function Switch(props: UiSwitchProps) {
  return (
    <View class="flex-row items-center gap-2">
      <If when={switchLook().stateWord}>
        <Text accessibilityElementsHidden class={cx("text-sm text-muted-foreground", props.disabled ? "opacity-50" : "")}>
          {props.checked ? t("ui.switch.on") : t("ui.switch.off")}
        </Text>
      </If>
      <BaseSwitch
        testID={props.testID}
        checked={Boolean(props.checked)}
        disabled={Boolean(props.disabled)}
        accessibilityLabel={props.accessibilityLabel ?? props.label}
        accessibilityHint={props.accessibilityHint}
        onChange={(e) => props.onChange?.(e.checked)}
        class={cx("flex-row items-center gap-2 disabled:opacity-50", focusRingClass())}
        trackClass={cx(switchLook().track, MOTION_CLASSES.interactiveColor)}
        thumbClass={cx(switchLook().thumb, MOTION_CLASSES.switchThumb)}
      >
        <If when={Boolean(props.label)}>
          <Text class="text-sm text-foreground">{props.label}</Text>
        </If>
      </BaseSwitch>
    </View>
  );
}
