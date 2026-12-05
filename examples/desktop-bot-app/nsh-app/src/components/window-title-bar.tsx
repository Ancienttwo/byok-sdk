import { Text } from "nsh";
import { TitleBar as BaseTitleBar } from "nsh/base";

/**
 * The window's own title bar row, for a whole-window screen whose title bar is hidden (`src/desktop.ts`
 * `mainWindowChrome`). NSH's `TitleBar` is as tall as the system caption, keeps clear of the window controls and moves
 * the window when dragged. The title is hidden from screen readers, which hear the system's window title (DESIGN.md §20).
 */
export function WindowTitleBar(props: { title: string }) {
  return (
    <BaseTitleBar testID="window-title-bar" class="bg-background px-3">
      <Text class="line-clamp-1 text-xs text-muted-foreground" accessibilityElementsHidden>
        {props.title}
      </Text>
    </BaseTitleBar>
  );
}
