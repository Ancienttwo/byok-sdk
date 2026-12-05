import { Text, View } from "nsh";
import { TitleBar as BaseTitleBar } from "nsh/base";

/**
 * The window's own title bar row, for a whole-window screen whose title bar is hidden (`src/desktop.ts`
 * `mainWindowChrome`). NSH's `TitleBar` is as tall as the system caption, moves the window when dragged and pads itself
 * clear of the system's window controls (macOS's traffic lights at the left, Windows' caption buttons at the right).
 * Our own padding sits on a view inside the bar, as `ColumnHeader`'s does: a padding class on the bar itself would
 * replace that inset and draw the title under the traffic lights. The title is hidden from screen readers, which hear
 * the system's window title (DESIGN.md §20).
 */
export function WindowTitleBar(props: { title: string }) {
  return (
    <BaseTitleBar testID="window-title-bar" class="bg-background">
      <View class="min-w-0 flex-1 flex-row items-center px-3">
        <Text testID="window-title-text" class="line-clamp-1 text-xs text-muted-foreground" accessibilityElementsHidden>
          {props.title}
        </Text>
      </View>
    </BaseTitleBar>
  );
}
