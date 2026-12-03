import { Text, View, type JSX } from "nsh";
import { cx, HAIRLINE_CLASS, radiusClass } from "./tokens.ts";

export interface SurfaceProps {
  tone?: "default" | "muted" | "warning";
  testID?: string;
  class?: string;
  children?: JSX.Element;
}

const SURFACE_TONE_CLASSES: Readonly<Record<NonNullable<SurfaceProps["tone"]>, string>> = {
  default: cx(HAIRLINE_CLASS, "bg-card text-card-foreground"),
  muted: "bg-muted text-foreground",
  warning: "bg-badge-warning text-foreground",
};

/**
 * Inset grouped surface at the card radius: `bg-card` framed by the 1 px `border-subtle` hairline, a flat
 * `bg-muted` well, or a flat `systemOrange`-tinted callout (`warning`, always paired with a glyph in its text).
 */
export function Surface(props: SurfaceProps) {
  return (
    <View
      testID={props.testID}
      class={cx(radiusClass("card"), SURFACE_TONE_CLASSES[props.tone ?? "default"], props.class)}
    >
      {props.children}
    </View>
  );
}

export function Card(props: { testID?: string; class?: string; children?: JSX.Element }) {
  return <Surface testID={props.testID} class={cx("p-4 gap-3", props.class)}>{props.children}</Surface>;
}

export function CardHeader(props: { class?: string; children?: JSX.Element }) {
  return <View class={cx("gap-1", props.class)}>{props.children}</View>;
}

export function CardTitle(props: { children: string; level?: number }) {
  return (
    <Text role="header" accessibilityLevel={props.level ?? 2} class="text-sm font-semibold text-card-foreground">
      {props.children}
    </Text>
  );
}

export function CardDescription(props: { children: string }) {
  return <Text class="text-xs text-muted-foreground">{props.children}</Text>;
}

export function CardContent(props: { class?: string; children?: JSX.Element }) {
  return <View class={cx("gap-3", props.class)}>{props.children}</View>;
}

export function CardFooter(props: { class?: string; children?: JSX.Element }) {
  return <View class={cx("flex-row items-center justify-end gap-2 pt-1", props.class)}>{props.children}</View>;
}
