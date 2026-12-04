import { Text, View, type JSX } from "nsh";
import { captionTextClass, cx } from "../../ui/index.ts";

/** A titled group of the Bot sheet: a muted section title with an optional trailing action, then its content. */
export function SheetSection(props: { title: string; testID?: string; action?: JSX.Element; children?: JSX.Element }) {
  return (
    <View testID={props.testID} class="gap-1.5">
      <View class="min-h-6 px-1 flex-row items-center justify-between gap-2">
        <Text role="header" accessibilityLevel={3} class={cx(captionTextClass(), "flex-1 min-w-0 font-semibold text-muted-foreground")}>
          {props.title}
        </Text>
        {props.action}
      </View>
      {props.children}
    </View>
  );
}
