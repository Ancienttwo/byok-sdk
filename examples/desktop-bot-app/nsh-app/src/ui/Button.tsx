import { Text, View, type JSX, type ViewRef } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { Icon, type IconName } from "./Icon.tsx";
import { MOTION_CLASSES } from "./motion.ts";
import { accentClass, cx, focusRingClass, radiusClass, type RadiusRole } from "./tokens.ts";

/**
 * `link`: an in-app navigation action that reads as a link (tinted text, no fill), never an external URL (`LinkText`).
 * `dangerGhost`: a destructive action that opens a confirmation, without the filled weight of `danger`.
 */
export type ButtonVariant = "primary" | "secondary" | "outline" | "ghost" | "danger" | "link" | "dangerGhost";
export type ButtonSize = "sm" | "md" | "lg";

// `primary` (fill) and `link` (text) take the platform accent (`accentClass`); the other variants are the same on every
// platform.
const VARIANT_CLASSES: Readonly<Record<Exclude<ButtonVariant, "primary">, string>> = {
  secondary:
    "bg-secondary hover:opacity-85 active:opacity-75",
  outline:
    "bg-card hover:bg-accent active:opacity-80 border border-border",
  ghost:
    "bg-transparent hover:bg-accent active:opacity-80",
  danger:
    "bg-destructive hover:bg-destructive/90 active:bg-destructive/85",
  link:
    "bg-transparent hover:opacity-80 active:opacity-70",
  dangerGhost:
    "bg-transparent hover:bg-badge-danger active:opacity-80",
};

const TEXT_CLASSES: Readonly<Record<Exclude<ButtonVariant, "primary" | "link">, string>> = {
  secondary: "text-secondary-foreground",
  outline: "text-foreground",
  ghost: "text-foreground",
  danger: "text-destructive-foreground",
  dangerGhost: "text-destructive",
};

const variantClass = (variant: ButtonVariant): string =>
  variant === "primary" ? accentClass("fill") : VARIANT_CLASSES[variant];

const textClass = (variant: ButtonVariant): string =>
  variant === "primary" ? accentClass("onFill") : variant === "link" ? accentClass("text") : TEXT_CLASSES[variant];

const TEXT_WEIGHT_CLASSES: Readonly<Record<ButtonVariant, string>> = {
  primary: "font-semibold",
  secondary: "font-medium",
  outline: "font-medium",
  ghost: "font-medium",
  danger: "font-semibold",
  link: "font-normal",
  dangerGhost: "font-medium",
};

const SIZE_CLASSES: Readonly<Record<ButtonSize, string>> = {
  sm: "h-6 px-2.5 gap-1",
  md: "h-8 px-3 gap-2",
  lg: "h-9 px-4 gap-2",
};

const ICON_BTN_SIZES: Readonly<Record<ButtonSize, string>> = {
  sm: "w-6 h-6",
  md: "w-8 h-8",
  lg: "w-9 h-9",
};

/** Compact `sm` buttons sit inside rows and toolbars, so they take the inner radius. */
const SIZE_RADIUS: Readonly<Record<ButtonSize, RadiusRole>> = {
  sm: "inner",
  md: "control",
  lg: "control",
};

export interface UiButtonProps {
  variant?: ButtonVariant;
  size?: ButtonSize;
  disabled?: boolean;
  loading?: boolean;
  selected?: boolean;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  testID?: string;
  onPress?: () => void;
  /** Forwarded to the base button, so that an owner can give it the focus back. */
  ref?: ViewRef | ((node: ViewRef) => void);
  children?: JSX.Element | string;
}

/**
 * Styled desktop button built on `nsh/base` `Button`.
 * Preserves default OS cursor (never `cursor-pointer` per NSH Design Guides).
 */
export function Button(props: UiButtonProps) {
  const variant = () => props.variant ?? "primary";
  const size = () => props.size ?? "md";
  const isDisabled = () => Boolean(props.disabled || props.loading);

  return (
    <BaseButton
      testID={props.testID}
      disabled={isDisabled()}
      busy={Boolean(props.loading)}
      selected={Boolean(props.selected)}
      accessibilityLabel={props.accessibilityLabel}
      accessibilityHint={props.accessibilityHint}
      onPress={props.onPress}
      ref={props.ref}
      class={cx(
        "flex-row items-center justify-center",
        MOTION_CLASSES.buttonPress,
        focusRingClass(),
        SIZE_CLASSES[size()],
        radiusClass(SIZE_RADIUS[size()]),
        variantClass(variant()),
        accentClass("selectedRing"),
        "disabled:opacity-50",
      )}
    >
      <If when={props.loading}>
        <Icon name="spinner" size={size() === "sm" ? "sm" : "md"} class={textClass(variant())} />
      </If>
      {typeof props.children === "string" ? (
        <Text
          class={cx(
            size() === "sm" ? "text-xs" : "text-sm",
            TEXT_WEIGHT_CLASSES[variant()],
            textClass(variant()),
          )}
        >
          {props.children}
        </Text>
      ) : (
        <View class="flex-row items-center gap-1.5">{props.children}</View>
      )}
    </BaseButton>
  );
}

export interface IconButtonProps {
  icon: IconName;
  accessibilityLabel: string;
  accessibilityHint?: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
  disabled?: boolean;
  loading?: boolean;
  selected?: boolean;
  /** A circle instead of the size's radius: the composer's Send / Stop button (DESIGN.md §17). */
  round?: boolean;
  testID?: string;
  onPress?: () => void;
  /** Forwarded to the base button, so that an owner can give it the focus back. */
  ref?: ViewRef | ((node: ViewRef) => void);
}

/** Square (or `round`) icon button requiring an explicit screen-reader `accessibilityLabel`. */
export function IconButton(props: IconButtonProps) {
  const variant = () => props.variant ?? "ghost";
  const size = () => props.size ?? "md";
  const isDisabled = () => Boolean(props.disabled || props.loading);

  return (
    <BaseButton
      testID={props.testID}
      disabled={isDisabled()}
      busy={Boolean(props.loading)}
      selected={Boolean(props.selected)}
      accessibilityLabel={props.accessibilityLabel}
      accessibilityHint={props.accessibilityHint}
      onPress={props.onPress}
      ref={props.ref}
      class={cx(
        "flex-row items-center justify-center",
        MOTION_CLASSES.iconButtonPress,
        focusRingClass(),
        ICON_BTN_SIZES[size()],
        props.round ? "rounded-full" : radiusClass(SIZE_RADIUS[size()]),
        variantClass(variant()),
        accentClass("selectedRing"),
        "disabled:opacity-50",
      )}
    >
      <Icon
        name={props.loading ? "spinner" : props.icon}
        size={size() === "lg" ? "md" : "sm"}
        class={textClass(variant())}
      />
    </BaseButton>
  );
}
