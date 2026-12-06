import { effect, reduceMotion, Text, View, type JSX, type ViewRef } from "nsh";
import { titleBar } from "nsh/desktop";
import { cn } from "../ui/index.ts";

/** The window's side edges a title bar row reaches: the system's window controls sit at those it reaches. */
export interface TitleBarEdges {
  readonly left: boolean;
  readonly right: boolean;
}

/**
 * A row of the window's own title bar, where the title bar is hidden (`src/desktop.ts` `mainWindowChrome`, DESIGN.md
 * §20): it is as tall as the system caption at least, moves the window when dragged (a double click does what the
 * system's title bar does) and keeps its content clear of the window controls (the traffic lights at the left on
 * macOS, the caption buttons at the right on Windows) at the window edges it reaches, `edges`. The caller says which
 * edges those are, as the shell's layout decides them; the row never measures where it is. NSH's `TitleBar` measures
 * its place in the window, but it hears only changes of its frame in its parent and of the window's width: a fixed
 * width column moved by a maximize or a restore keeps its frame, and on Windows the mode change arrives before the
 * window's new size is laid out, so its inset went stale (#2811).
 *
 * `class` styles the row (a background, a bottom border that runs under the controls); the content's own padding goes
 * on a view inside it, so it never replaces the controls' inset. When the controls come and go in a row that keeps its
 * height (macOS's traffic lights in full screen), the content moves aside and back, as fast as the system brings them.
 */
export function TitleBarRow(props: { testID?: string; edges: TitleBarEdges; class?: string; children?: JSX.Element }) {
  let row: ViewRef | undefined;
  let last = titleBar();
  effect(() => {
    const now = titleBar();
    const before = last;
    last = now;
    if (row && now.height === before.height && (now.left !== before.left || now.right !== before.right) && !reduceMotion()) {
      row.animateLayout({ type: "easeOut", duration: 180 });
    }
  });
  return (
    <View
      ref={(node) => (row = node)}
      testID={props.testID}
      desktop={{ windowDrag: true }}
      class={cn("shrink-0 flex-row items-center", props.class)}
      style={{
        minHeight: titleBar().height,
        paddingLeft: props.edges.left ? titleBar().left : 0,
        paddingRight: props.edges.right ? titleBar().right : 0,
      }}
    >
      {props.children}
    </View>
  );
}

/**
 * The window's own title bar row, for a whole-window screen whose title bar is hidden: it reaches both window edges.
 * The title is hidden from screen readers, which hear the system's window title (DESIGN.md §20).
 */
export function WindowTitleBar(props: { title: string }) {
  return (
    <TitleBarRow testID="window-title-bar" edges={{ left: true, right: true }} class="bg-background">
      <View class="min-w-0 flex-1 flex-row items-center px-3">
        <Text testID="window-title-text" class="line-clamp-1 text-xs text-muted-foreground" accessibilityElementsHidden>
          {props.title}
        </Text>
      </View>
    </TitleBarRow>
  );
}
