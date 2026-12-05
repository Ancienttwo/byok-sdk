import { Text, View, type JSX } from "nsh";
import { Radio as BaseRadio, RadioGroup as BaseRadioGroup } from "nsh/base";
import { MOTION_CLASSES } from "./motion.ts";
import { accentClass, captionTextClass, cx, focusRingClass, HAIRLINE_CLASS, radiusClass } from "./tokens.ts";

export interface UiRadioGroupProps {
  /** What screen readers call the set, said as they enter it. */
  accessibilityLabel: string;
  testID?: string;
  children?: JSX.Element;
}

/**
 * An inset grouped card holding one set of `RadioRow`s. Built on `nsh/base` `RadioGroup`: the set is one Tab stop at
 * the checked row (else the first enabled one), and the arrow keys move between the enabled rows.
 */
export function RadioGroup(props: UiRadioGroupProps) {
  return (
    <BaseRadioGroup
      testID={props.testID}
      accessibilityLabel={props.accessibilityLabel}
      class={cx(radiusClass("card"), HAIRLINE_CLASS, "bg-card overflow-hidden")}
    >
      {props.children}
    </BaseRadioGroup>
  );
}

export interface UiRadioRowProps {
  title: string;
  description?: string;
  /** A status pill or other trailing content; it is read with the row. */
  trailing?: JSX.Element;
  checked: boolean;
  disabled?: boolean;
  /** Draws the separator hairline above the row (every row but the first). */
  separated?: boolean;
  accessibilityLabel?: string;
  testID?: string;
  onSelect: () => void;
}

/** One option of a `RadioGroup`: a radio circle, a title with an optional second line, and trailing content. */
export function RadioRow(props: UiRadioRowProps) {
  return (
    <BaseRadio
      testID={props.testID}
      checked={props.checked}
      disabled={Boolean(props.disabled)}
      accessibilityLabel={props.accessibilityLabel ?? props.title}
      onChange={() => props.onSelect()}
      class={cx(
        "min-h-14 px-4 py-2 flex-row items-center gap-3 hover:bg-accent disabled:opacity-50",
        props.separated && "border-t border-border",
        MOTION_CLASSES.interactiveColor,
        focusRingClass(),
      )}
    >
      <View
        accessibilityElementsHidden
        class={cx(
          "w-5 h-5 shrink-0 rounded-full items-center justify-center",
          props.checked ? accentClass("bar") : "border border-input",
        )}
      >
        <If when={props.checked}>
          <View class={cx("w-2 h-2 rounded-full", accentClass("onBar"))} />
        </If>
      </View>
      <View class="flex-1 min-w-0 gap-0.5">
        <Text class="text-sm font-medium text-foreground">{props.title}</Text>
        <If when={Boolean(props.description)}>
          <Text class={cx(captionTextClass(), "text-muted-foreground")}>{props.description}</Text>
        </If>
      </View>
      <If when={Boolean(props.trailing)}>{props.trailing}</If>
    </BaseRadio>
  );
}
