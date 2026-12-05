import { Text, View, type JSX } from "nsh";
import { cn } from "../ui/index.ts";

export interface BubbleProps {
  testID?: string;
  class?: string;
  /** Plain text renders as a selectable message; anything else is placed as given. */
  children: JSX.Element | string;
}

/** The user's own message: the `bubble-user` fill (the theme's `secondary` by default), `rounded-2xl`. */
export function Bubble(props: BubbleProps) {
  return (
    <View testID={props.testID} class={cn("rounded-2xl bg-bubble-user px-3.5 py-2", props.class)}>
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
