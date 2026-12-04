import { View } from "nsh";
import { cx } from "./tokens.ts";

/**
 * A 1 px rule. `default` is the `separator` hairline (`border`) for dividers between sections; `subtle` is the card
 * hairline (`border-subtle`) for a divider inside a card, such as a widget card's footer (DESIGN.md §2, §12).
 */
export function Separator(props: { orientation?: "horizontal" | "vertical"; tone?: "default" | "subtle"; class?: string }) {
  return (
    <View
      class={cx(
        props.tone === "subtle" ? "bg-border-subtle" : "bg-border",
        "shrink-0",
        props.orientation === "vertical" ? "w-px h-full" : "h-px w-full",
        props.class,
      )}
    />
  );
}
