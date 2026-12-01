import { Text, View } from "nsh";
import { Progress as BaseProgress } from "nsh/base";
import { cx } from "./tokens.ts";

export interface UiProgressProps {
  label: string;
  /** 0 to 100. Without it the bar is indeterminate. */
  value?: number;
  /** The progress in words, such as a percentage, so it never depends on the bar alone. */
  valueText: string;
  testID?: string;
}

/** Labelled progress bar. The indeterminate indicator pulses, and stays still under reduced motion. */
export function Progress(props: UiProgressProps) {
  const indeterminate = () => props.value === undefined;
  return (
    <BaseProgress
      testID={props.testID}
      value={props.value ?? 0}
      indeterminate={indeterminate()}
      accessibilityLabel={props.label}
      class="gap-1"
      trackClass="h-2 overflow-hidden rounded-full bg-muted"
      indicatorClass={cx(
        "h-full rounded-full bg-primary",
        indeterminate() && "w-1/3 animate-pulse motion-reduce:animate-none",
      )}
    >
      <View class="flex-row items-center gap-2">
        <Text class="flex-1 text-sm text-foreground">{props.label}</Text>
        <Text class="text-xs text-muted-foreground tabular-nums">{props.valueText}</Text>
      </View>
    </BaseProgress>
  );
}
