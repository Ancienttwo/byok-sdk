import { Text, View, type JSX } from "nsh";
import { captionTextClass, cx, HAIRLINE_CLASS, radiusClass } from "./tokens.ts";

export interface SurfaceProps {
  /**
   * `warning` is a tinted callout; `warningOutline` is a card outlined in `warning` for something that waits on the
   * user, such as an approval (no `attention` token, #2694 D10).
   */
  tone?: "default" | "muted" | "warning" | "warningOutline";
  testID?: string;
  class?: string;
  children?: JSX.Element;
}

const SURFACE_TONE_CLASSES: Readonly<Record<NonNullable<SurfaceProps["tone"]>, string>> = {
  default: cx(HAIRLINE_CLASS, "bg-card text-card-foreground"),
  muted: "bg-muted text-foreground",
  warning: "bg-badge-warning text-foreground",
  warningOutline: "border border-warning bg-card text-card-foreground",
};

/**
 * Inset grouped surface at the card radius: `bg-card` framed by the 1 px `border-subtle` hairline, a flat
 * `bg-muted` well, a flat `systemOrange`-tinted callout (`warning`, always paired with a glyph in its text), or
 * `bg-card` outlined in `warning` (`warningOutline`) for what waits on the user.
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
  return <Text class={cx(captionTextClass(), "text-muted-foreground")}>{props.children}</Text>;
}

export function CardContent(props: { class?: string; children?: JSX.Element }) {
  return <View class={cx("gap-3", props.class)}>{props.children}</View>;
}

export function CardFooter(props: { class?: string; children?: JSX.Element }) {
  return <View class={cx("flex-row items-center justify-end gap-2 pt-1", props.class)}>{props.children}</View>;
}
