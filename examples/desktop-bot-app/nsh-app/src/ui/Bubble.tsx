import { Text, View, type JSX } from "nsh";
import { cx, radiusClass } from "./tokens.ts";

export interface BubbleProps {
  testID?: string;
  class?: string;
  /** Plain text renders as a selectable message; anything else is placed as given. */
  children: JSX.Element | string;
}

/**
 * The user's own message: `bubble-user` fill at the composer radius. `bubble-user` defaults to `primary`,
 * so a brand can give messages and the primary button different colors (DESIGN.md §3).
 */
export function Bubble(props: BubbleProps) {
  return (
    <View
      testID={props.testID}
      class={cx("px-3.5 py-2 bg-bubble-user", radiusClass("composer"), props.class)}
    >
      {typeof props.children === "string" ? (
        <View selectable>
          <Text class="text-sm text-bubble-user-foreground">{props.children}</Text>
        </View>
      ) : (
        props.children
      )}
    </View>
  );
}
