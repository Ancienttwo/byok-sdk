import { View, type JSX } from "nsh";
import { Button, type ButtonProps } from "./button.tsx";
import { Input as BaseInput } from "nsh/base";
import { fieldText, type InputProps } from "./input.tsx";
import { TextareaBase, type TextareaProps } from "./textarea.tsx";
import { cn, focusWithinRing, motion } from "./utils.tsx";

export interface InputGroupProps {
  invalid?: boolean;
  disabled?: boolean;
  testID?: string;
  /** Layout, and the corner radius where a screen rounds it further (the chat composer's `rounded-2xl`). */
  class?: string;
  children?: JSX.Element;
}

/**
 * shadcn/ui's InputGroup: one field frame around a borderless control and its addons (a hint, a send button), ringed
 * while anything inside has the focus.
 */
export function InputGroup(props: InputGroupProps) {
  return (
    <View
      testID={props.testID}
      class={cn(
        "min-w-0 rounded-md border bg-transparent shadow-xs dark:bg-input/30",
        props.invalid ? "border-destructive ring-[3px] ring-destructive/20" : "border-input",
        motion.color,
        focusWithinRing,
        props.disabled ? "opacity-50" : "",
        props.class,
      )}
    >
      {props.children}
    </View>
  );
}

/** The group's borderless multi-line input (`InputGroupTextarea`), growing with its text up to a limit. */
export function InputGroupTextarea(props: TextareaProps) {
  return <TextareaBase {...props} frame="min-h-12 max-h-60 self-stretch bg-transparent px-3 pt-3 pb-1" />;
}

/**
 * The group's borderless one-line input (shadcn/ui's `InputGroupInput`): the search field with its icon and shortcut
 * inside the frame. The group's `class` sets its height (`h-8`, `h-9`).
 */
export function InputGroupInput(props: Omit<InputProps, "size" | "invalid" | "type">) {
  return (
    <BaseInput
      ref={props.ref}
      value={props.value}
      defaultValue={props.defaultValue}
      placeholder={props.placeholder}
      readonly={Boolean(props.readonly || props.disabled)}
      disabled={Boolean(props.disabled)}
      autoFocus={props.autoFocus}
      maxLength={props.maxLength}
      accessibilityLabel={props.accessibilityLabel}
      accessibilityDescribedBy={props.accessibilityDescribedBy}
      accessibilityState={{ disabled: Boolean(props.disabled) }}
      testID={props.testID}
      onChange={props.onChange}
      onSubmit={props.onSubmit}
      onFocus={props.onFocus}
      onBlur={props.onBlur}
      class={cn("flex-1 self-stretch min-w-0 bg-transparent px-2", fieldText(), props.class)}
    />
  );
}

export interface InputGroupAddonProps {
  /**
   * `block-end`: a row under the control (shadcn/ui's chat composer); `inline-start` / `inline-end`: before or after
   * an `InputGroupInput` (a search icon, a shortcut).
   */
  align?: "block-end" | "inline-start" | "inline-end";
  class?: string;
  children?: JSX.Element;
}

export function InputGroupAddon(props: InputGroupAddonProps) {
  return (
    <View
      class={cn(
        "flex-row items-center gap-2",
        props.align === "inline-end" ? "pr-2" : props.align === "inline-start" ? "pl-2.5" : "min-h-11 px-3 pb-2",
        props.class,
      )}
    >
      {props.children}
    </View>
  );
}

/** A button in an addon: `xs` / `icon-xs` by default, and round for the composer's Send / Stop (`class="rounded-full"`). */
export function InputGroupButton(props: ButtonProps) {
  return <Button {...props} variant={props.variant ?? "ghost"} size={props.size ?? "icon-xs"} />;
}
