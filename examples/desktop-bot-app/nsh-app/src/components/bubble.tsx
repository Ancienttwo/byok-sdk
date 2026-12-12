import { Text, View, type JSX } from "nsh";
import { cn } from "../ui/index.ts";

export interface BubbleProps {
  testID?: string;
  class?: string;
  /** Who speaks: the owner (`bubble-user`, the default) or the Bot (`muted`). */
  tone?: "user" | "bot";
  /** Plain text renders as a selectable message; anything else is placed as given. */
  children: JSX.Element | string;
}

/**
 * A message bubble, `rounded-2xl` (owner 2026-12-12, Claude Projects style): the owner's on the clay-tinted
 * `bubble-user` fill, the Bot's on `muted`, so who speaks reads from the colour alone.
 */
export function Bubble(props: BubbleProps) {
  const bot = () => props.tone === "bot";
  return (
    <View testID={props.testID} class={cn("rounded-2xl", bot() ? "bg-muted px-4 py-2.5" : "bg-bubble-user px-3.5 py-2", props.class)}>
      {typeof props.children === "string" ? (
        <View selectable>
          <Text class={cn("text-sm", bot() ? "text-foreground" : "text-bubble-user-foreground")}>{props.children}</Text>
        </View>
      ) : (
        props.children
      )}
    </View>
  );
}
