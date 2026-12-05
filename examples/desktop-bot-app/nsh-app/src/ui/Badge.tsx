import { formatNumber, t } from "../i18n.ts";
import { restartSeconds } from "../statusCopy.ts";
import { Text, View, type JSX } from "nsh";
import type { SupervisedHostState } from "../../../src/bridge/protocol.ts";
import { cx, HOST_STATE_META, type BadgeVariant, type HostStateKey } from "./tokens.ts";

const VARIANT_CLASSES: Readonly<Record<BadgeVariant, string>> = {
  quiet: "bg-transparent",
  neutral: "bg-secondary",
  primary: "bg-badge-primary",
  success: "bg-badge-success",
  warning: "bg-badge-warning",
  danger: "bg-badge-danger",
  hostStarting: "bg-host-starting",
  hostRunning: "bg-host-running",
  hostRestarting: "bg-host-restarting",
  hostStopped: "bg-host-stopped",
  hostFailed: "bg-host-failed",
};

const TEXT_CLASSES: Readonly<Record<BadgeVariant, string>> = {
  quiet: "text-muted-foreground",
  neutral: "text-secondary-foreground",
  primary: "text-foreground",
  success: "text-foreground",
  warning: "text-foreground",
  danger: "text-foreground",
  hostStarting: "text-host-starting-foreground",
  hostRunning: "text-host-running-foreground",
  hostRestarting: "text-host-restarting-foreground",
  hostStopped: "text-host-stopped-foreground",
  hostFailed: "text-host-failed-foreground",
};

export interface BadgeProps {
  variant?: BadgeVariant;
  size?: "sm" | "md";
  symbol?: string;
  /** Drawn before the label in place of `symbol`: a glyph that is not text (the working dots). */
  leading?: JSX.Element;
  label: string;
  /** What a screen reader reads instead of `label`, when the label alone (a bare count) does not say what it counts. */
  accessibilityLabel?: string;
  testID?: string;
}

/**
 * Semantic status pill pairing color with explicit text label and optional symbol. `quiet` is the status that needs
 * nothing from the user: no fill and no inset, the symbol and label in the secondary text color (StatusGlyphs board).
 */
export function Badge(props: BadgeProps) {
  const variant = () => props.variant ?? "neutral";
  const size = () => props.size ?? "sm";
  const quiet = () => variant() === "quiet";
  const textClass = () => cx("text-xs leading-none", quiet() ? "font-normal" : "font-medium", TEXT_CLASSES[variant()]);
  return (
    <View
      testID={props.testID}
      accessible
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      class={cx(
        "flex-row items-center rounded-full",
        size() === "sm" ? "h-5 gap-1" : "h-6 gap-1.5",
        quiet() ? "px-0" : size() === "sm" ? "px-2" : "px-2.5",
        VARIANT_CLASSES[variant()],
      )}
    >
      <If when={Boolean(props.leading)} else={
        <If when={Boolean(props.symbol)}>
          <Text class={textClass()}>
            {props.symbol}
          </Text>
        </If>
      }>
        {props.leading}
      </If>
      <Text class={textClass()}>
        {props.label}
      </Text>
    </View>
  );
}

/** Host lifecycle indicator pairing Host-state color tokens with non-color symbol and label. */
export function HostStateBadge(props: { state: SupervisedHostState | null; testID?: string }) {
  const key = () => props.state?.state ?? "stopped";
  const meta = () => HOST_STATE_META[key()];
  const detailLabel = () => {
    const current = props.state;
    if (!current) return t("host.offline");
    const label = t("host." + current.state);
    if (current.state === "running") {
      return t("host.activeBadge", { label, count: formatNumber(current.activeWork) });
    }
    if (current.state === "restarting") {
      return t("host.restartBadge", { label, seconds: restartSeconds(current) });
    }
    return label;
  };
  return (
    <Badge
      testID={props.testID}
      variant={meta().badgeVariant}
      symbol={meta().symbol}
      label={detailLabel()}
    />
  );
}

/**
 * The large mark of the whole-window Host state screen: the state's glyph on its `host-*` tint. Hidden from screen
 * readers, as the label beside it says the state.
 */
export function HostStateMark(props: { state: HostStateKey; testID?: string }) {
  const meta = () => HOST_STATE_META[props.state];
  return (
    <View
      testID={props.testID}
      accessibilityElementsHidden
      class={cx("w-16 h-16 rounded-full items-center justify-center", VARIANT_CLASSES[meta().badgeVariant])}
    >
      <Text class={cx("text-3xl leading-none", TEXT_CLASSES[meta().badgeVariant])}>{meta().symbol}</Text>
    </View>
  );
}
