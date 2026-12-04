import { Text, View, type JSX } from "nsh";
import { accentClass, cx, radiusClass } from "./tokens.ts";

export interface BubbleProps {
  testID?: string;
  class?: string;
  /** Plain text renders as a selectable message; anything else is placed as given. */
  children: JSX.Element | string;
}

/**
 * The user's own message: the platform's bubble fill (`bubble-user`, on Windows `windows-bubble-user`) at the composer
 * radius. Each defaults to its platform's accent, so a brand can give messages and the primary button different colors
 * (DESIGN.md §3, §20).
 */
export function Bubble(props: BubbleProps) {
  return (
    <View
      testID={props.testID}
      class={cx("px-3.5 py-2", accentClass("bubble"), radiusClass("composer"), props.class)}
    >
      {typeof props.children === "string" ? (
        <View selectable>
          <Text class={cx("text-sm", accentClass("onBubble"))}>{props.children}</Text>
        </View>
      ) : (
        props.children
      )}
    </View>
  );
}
