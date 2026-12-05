import { Text } from "nsh";
import { TitleBar as BaseTitleBar } from "nsh/base";
import { captionTextClass, cx } from "./tokens.ts";

/**
 * The window's own title bar row, for a window whose title bar is hidden (`src/desktop.ts` `mainWindowChrome`,
 * Windows). NSH's `TitleBar` is as tall as the system caption (`titleBar().height`), keeps its content clear of the
 * caption buttons NSH draws at its end, and moves the window when dragged (a double click maximizes it, a right click
 * opens the window menu). It shows the window title as the system title bar did; screen readers already hear the
 * window title from the system, so the text is hidden from them (DESIGN.md §20).
 */
export function WindowTitleBar(props: { title: string }) {
  return (
    <BaseTitleBar testID="window-title-bar" class="bg-background px-3">
      <Text class={cx(captionTextClass(), "text-muted-foreground line-clamp-1")} accessibilityElementsHidden>
        {props.title}
      </Text>
    </BaseTitleBar>
  );
}
