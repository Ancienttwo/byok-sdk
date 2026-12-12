import { context, Text, View, type JSX } from "nsh";
import { Radio as BaseRadio, RadioGroup as BaseRadioGroup } from "nsh/base";
import { cn, focusRing, motion } from "./utils.tsx";

interface RadioGroupState {
  value: () => string | null | undefined;
  select: (value: string) => void;
}

const RadioGroupContext = context<RadioGroupState>({ value: () => undefined, select: () => {} });

export interface RadioGroupProps {
  value?: string | null;
  onValueChange?: (value: string) => void;
  /** What screen readers call the set, said as they enter it. */
  accessibilityLabel: string;
  testID?: string;
  class?: string;
  children?: JSX.Element;
}

/**
 * shadcn/ui's RadioGroup on `nsh/base`'s: one Tab stop at the checked item (else the first enabled one), the arrow
 * keys moving between the enabled items.
 */
export function RadioGroup(props: RadioGroupProps) {
  return (
    <RadioGroupContext.Provider
      value={{ value: () => props.value, select: (value) => props.onValueChange?.(value) }}
    >
      <BaseRadioGroup testID={props.testID} accessibilityLabel={props.accessibilityLabel} class={cn("gap-1", props.class)}>
        {props.children}
      </BaseRadioGroup>
    </RadioGroupContext.Provider>
  );
}

export interface RadioGroupItemProps {
  value: string;
  label: string;
  description?: string;
  disabled?: boolean;
  accessibilityLabel?: string;
  testID?: string;
  /** A picture between the ring and the label (a service's mark). */
  leading?: JSX.Element;
  /** Trailing content read with the item (a status badge). */
  children?: JSX.Element;
}

/** One option: a 16 pt ring that fills with `primary` and a `primary-foreground` dot when checked, its label and an optional description, pressable whole. */
export function RadioGroupItem(props: RadioGroupItemProps) {
  const group = RadioGroupContext();
  const checked = () => group.value() === props.value;
  return (
    <BaseRadio
      testID={props.testID}
      checked={checked()}
      disabled={Boolean(props.disabled)}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      onChange={() => group.select(props.value)}
      class={cn("flex-row items-center gap-3 rounded-md px-3 py-2 hover:bg-accent disabled:opacity-50", motion.color, focusRing)}
    >
      <View
        testID={props.testID ? `${props.testID}-disc` : undefined}
        accessibilityElementsHidden
        class={cn(
          "size-4 shrink-0 items-center justify-center rounded-full border shadow-xs",
          checked() ? "border-primary bg-primary dark:bg-primary" : "border-input dark:bg-input/30",
        )}
      >
        <If when={checked()}>
          <View testID={props.testID ? `${props.testID}-dot` : undefined} class="size-1.5 rounded-full bg-primary-foreground" />
        </If>
      </View>
      {props.leading}
      <View class="min-w-0 flex-1 gap-1">
        <Text class="text-sm font-medium leading-snug text-foreground">{props.label}</Text>
        <If when={Boolean(props.description)}>
          <Text class="text-sm text-muted-foreground">{props.description}</Text>
        </If>
      </View>
      {props.children}
    </BaseRadio>
  );
}
