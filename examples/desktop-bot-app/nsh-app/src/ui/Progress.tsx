import { Text, View } from "nsh";
import { Progress as BaseProgress } from "nsh/base";
import { accentClass, captionTextClass, cx } from "./tokens.ts";

export interface UiProgressProps {
  label: string;
  /** 0 to 100. Without it the bar is indeterminate. */
  value?: number;
  /** The progress in words, such as a percentage, so it never depends on the bar alone. */
  valueText: string;
  testID?: string;
}

/**
 * Labelled progress bar. The `nsh/base` bar cannot give screen readers its value in words, so this view is the one
 * progress bar they hear, and the bar inside is hidden from them. The indeterminate indicator pulses, and stays still
 * under reduced motion.
 */
export function Progress(props: UiProgressProps) {
  const indeterminate = () => props.value === undefined;
  return (
    <View
      testID={props.testID}
      accessible
      role="progressbar"
      accessibilityLabel={props.label}
      accessibilityValue={{ min: 0, max: 100, now: props.value, text: props.valueText }}
      class="gap-1"
    >
      <View accessibilityElementsHidden>
        <BaseProgress
          value={props.value ?? 0}
          indeterminate={indeterminate()}
          trackClass="h-2 overflow-hidden rounded-full bg-muted"
          indicatorClass={cx(
            "h-full rounded-full",
            accentClass("bar"),
            indeterminate() && "w-1/3 animate-pulse motion-reduce:animate-none",
          )}
        />
      </View>
      <View class="flex-row items-center gap-2">
        <Text class="flex-1 text-sm text-foreground">{props.label}</Text>
        <Text class={cx(captionTextClass(), "text-muted-foreground tabular-nums")}>{props.valueText}</Text>
      </View>
    </View>
  );
}
