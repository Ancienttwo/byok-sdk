import { View, type InputRef, type JSX, type SubmitBehavior, type ViewRef } from "nsh";
import { Input as BaseInput } from "nsh/base";
import { MOTION_CLASSES } from "./motion.ts";
import { cx, focusRingClass, focusWithinBorderClass, platformTextFont, radiusClass, RAISED_CLASS } from "./tokens.ts";

export type InputVariant = "default" | "masked";
export type InputSize = "sm" | "md" | "lg";
/**
 * `composer` is the message input (DESIGN.md §2, §19): one rounded box, as the Claude app's, with the text on top and a
 * bottom row inside the box holding the Textarea's `hint` and its `action` (the round Send / Stop button) at the trailing
 * corner.
 */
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

/** The frame of a text field: hairline, light-mode lift, invalid and disabled states. */
function frameClass(invalid: boolean | undefined, disabled: boolean | undefined): string {
  return cx(
    "border bg-card",
    invalid ? "border-destructive" : "border-border-subtle",
    RAISED_CLASS,
    MOTION_CLASSES.interactiveColor,
    disabled ? "opacity-50 bg-muted" : "",
  );
}

/** The text of a field: its colors and the platform's font (Windows `font-cjk`). */
function fieldTextClass(): string {
  return cx("text-foreground placeholder:text-tertiary-foreground", platformTextFont());
}

/** Text frame shared by Input and the plain Textarea: the frame and the text in one native view. */
function fieldFrameClass(invalid: boolean | undefined, disabled: boolean | undefined): string {
  return cx(frameClass(invalid, disabled), fieldTextClass(), focusRingClass());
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
  /**
   * `composer` only: the control inside the box at its trailing bottom corner (the round Send / Stop button). The box's
   * border takes the focus color while the text or the control has the keyboard focus.
   */
  action?: JSX.Element;
  /** `composer` only: what the bottom row shows before the action (the keys hint). */
  hint?: JSX.Element;
}

/**
 * Multi-line native input with centralized Windows `font-cjk` token enforcement. The `composer` variant draws its frame
 * as a view around the borderless text and its `action`, so the button sits inside the field (#2704).
 */
export function Textarea(props: UiTextareaProps) {
  // The variant is fixed for a field's life: it picks the tree once.
  const composer = props.variant === "composer";
  const field = (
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
      class={
        composer
          ? cx("self-stretch min-h-12 max-h-60 px-4 pt-3 pb-1 text-sm bg-transparent", fieldTextClass())
          : cx("min-h-20 p-2.5 text-sm", radiusClass("control"), fieldFrameClass(props.invalid, props.disabled))
      }
    />
  );
  if (!composer) return field;
  // Read once: a JSX prop builds its element each time it is read.
  const action = props.action;
  const hint = props.hint;
  return (
    <View
      testID={props.testID === undefined ? undefined : `${props.testID}-frame`}
      class={cx(radiusClass("composer"), frameClass(props.invalid, props.disabled), focusWithinBorderClass())}
    >
      {field}
      <View class="flex-row items-center gap-2 min-h-11 pl-4 pr-2 pb-2">
        <View class="flex-1 min-w-0">{hint ?? null}</View>
        {action ?? null}
      </View>
    </View>
  );
}
