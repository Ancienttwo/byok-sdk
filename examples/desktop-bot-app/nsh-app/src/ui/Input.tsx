import type { InputRef, SubmitBehavior, ViewRef } from "nsh";
import { Input as BaseInput } from "nsh/base";
import { MOTION_CLASSES } from "./motion.ts";
import { cx, focusRingClass, platformTextFont, radiusClass, RAISED_CLASS } from "./tokens.ts";

export type InputVariant = "default" | "masked";
export type InputSize = "sm" | "md" | "lg";
/** `composer` is the message input: composer radius and roomier padding (DESIGN.md §2). */
export type TextareaVariant = "default" | "composer";

const SIZE_CLASSES: Readonly<Record<InputSize, string>> = {
  sm: "h-7 px-2.5 text-xs",
  md: "h-8 px-3 text-sm",
  lg: "h-10 px-3 text-base",
};

export interface UiInputProps {
  ref?: InputRef | ((ref: InputRef) => void);
  value?: string;
  defaultValue?: string;
  placeholder?: string;
  variant?: InputVariant;
  size?: InputSize;
  invalid?: boolean;
  disabled?: boolean;
  readonly?: boolean;
  autoFocus?: boolean;
  maxLength?: number;
  accessibilityLabel?: string;
  accessibilityDescribedBy?: ViewRef | null;
  testID?: string;
  onChange?: (e: { value: string }) => void;
  onSubmit?: (e: { text: string }) => void;
  onFocus?: () => void;
  onBlur?: () => void;
}

/** Text frame shared by Input and Textarea: hairline, light-mode lift, invalid and disabled states. */
function fieldFrameClass(invalid: boolean | undefined, disabled: boolean | undefined): string {
  return cx(
    "border bg-card text-foreground placeholder:text-tertiary-foreground",
    invalid ? "border-destructive" : "border-border-subtle",
    RAISED_CLASS,
    MOTION_CLASSES.interactiveColor,
    focusRingClass(),
    disabled ? "opacity-50 bg-muted" : "",
    platformTextFont(),
  );
}

/** Single-line native input with centralized Windows `font-cjk` token enforcement. */
export function Input(props: UiInputProps) {
  const size = () => props.size ?? "md";
  return (
    <BaseInput
      ref={props.ref}
      value={props.value}
      defaultValue={props.defaultValue}
      placeholder={props.placeholder}
      masked={props.variant === "masked"}
      readonly={Boolean(props.readonly || props.disabled)}
      disabled={Boolean(props.disabled)}
      autoFocus={props.autoFocus}
      maxLength={props.maxLength}
      accessibilityLabel={props.accessibilityLabel}
      accessibilityDescribedBy={props.accessibilityDescribedBy}
      accessibilityState={{
        disabled: Boolean(props.disabled),
        invalid: Boolean(props.invalid),
      }}
      testID={props.testID}
      onChange={props.onChange}
      onSubmit={props.onSubmit}
      onFocus={props.onFocus}
      onBlur={props.onBlur}
      class={cx(radiusClass("control"), SIZE_CLASSES[size()], fieldFrameClass(props.invalid, props.disabled))}
    />
  );
}

export interface UiTextareaProps {
  ref?: InputRef | ((ref: InputRef) => void);
  value?: string;
  defaultValue?: string;
  placeholder?: string;
  variant?: TextareaVariant;
  invalid?: boolean;
  disabled?: boolean;
  readonly?: boolean;
  autoFocus?: boolean;
  maxLength?: number;
  accessibilityLabel?: string;
  /** What a screen reader adds after the label: the keys a completion list under way takes. */
  accessibilityHint?: string;
  accessibilityDescribedBy?: ViewRef | null;
  testID?: string;
  /** What return does: `"newline"` (default), `"submit"` (Shift / Option+Return still inserts a line break), `"blurAndSubmit"`. */
  submitBehavior?: SubmitBehavior;
  onChange?: (e: { value: string }) => void;
  onSubmit?: (e: { text: string }) => void;
  /** Before the text changes: `key` is the typed text, `Backspace` or `Enter`. */
  onKeyPress?: (e: { key: string }) => void;
  onFocus?: () => void;
  onBlur?: () => void;
}

/** Multi-line native input with centralized Windows `font-cjk` token enforcement. */
export function Textarea(props: UiTextareaProps) {
  return (
    <BaseInput
      ref={props.ref}
      multiline
      value={props.value}
      defaultValue={props.defaultValue}
      placeholder={props.placeholder}
      readonly={Boolean(props.readonly || props.disabled)}
      disabled={Boolean(props.disabled)}
      autoFocus={props.autoFocus}
      maxLength={props.maxLength}
      accessibilityLabel={props.accessibilityLabel}
      accessibilityHint={props.accessibilityHint}
      accessibilityDescribedBy={props.accessibilityDescribedBy}
      accessibilityState={{
        disabled: Boolean(props.disabled),
        invalid: Boolean(props.invalid),
      }}
      testID={props.testID}
      submitBehavior={props.submitBehavior}
      onChange={props.onChange}
      onSubmit={props.onSubmit}
      onKeyPress={props.onKeyPress}
      onFocus={props.onFocus}
      onBlur={props.onBlur}
      class={cx(
        "text-sm",
        props.variant === "composer" ? cx("min-h-14 px-4 py-2.5", radiusClass("composer")) : cx("min-h-20 p-2.5", radiusClass("control")),
        fieldFrameClass(props.invalid, props.disabled),
      )}
    />
  );
}
