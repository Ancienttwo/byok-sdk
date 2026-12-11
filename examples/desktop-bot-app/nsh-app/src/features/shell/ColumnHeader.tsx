import { View, type JSX } from "nsh";
import { TitleBarRow, type TitleBarEdges } from "../../components/index.ts";
import { drawsOwnTitleBar } from "../../desktop.ts";
import { inspectorShown, sidebarHidden } from "../../store.ts";
import { cn } from "../../ui/index.ts";

/** The shell's columns, left to right (DESIGN.md §16): the sidebar, the page and the inspector when it shows. */
export type ShellColumn = "sidebar" | "page" | "inspector";

/**
 * The window edges a column reaches: the sidebar the left, the inspector the right, the page the left while the sidebar
 * is folded away and the right while no inspector shows.
 */
export function columnEdges(column: ShellColumn): TitleBarEdges {
  return {
    left: column === "sidebar" || (column === "page" && sidebarHidden()),
    right: column === "inspector" || (column === "page" && !inspectorShown()),
  };
}

/**
 * The top row of a window column (sidebar, page, inspector) — DESIGN.md §16, §20. Where the app draws the window's
 * title bar (macOS and Windows, `mainWindowChrome`), the column tops together are that title bar, as in a unified
 * toolbar: each row is a `TitleBarRow`, which moves the window when dragged, keeps its controls pressable, and keeps
 * clear of the system's window controls at the window edges its column reaches (the traffic lights at the sidebar's
 * left on macOS, the caption buttons at the rightmost column's right on Windows). Elsewhere it is a plain row.
 *
 * `class` lays out the row's content (height, padding, gaps) in a view inside the bar, so the bar's own padding for the
 * window controls is never overridden; `frameClass` is the bar's (a bottom border that runs under the controls).
 */
export function ColumnHeader(props: {
  testID?: string;
  column: ShellColumn;
  class: string;
  frameClass?: string;
  children?: JSX.Element;
}) {
  const content = <View class={cn("flex-1 min-w-0", props.class)}>{props.children}</View>;
  return (
    <If
      when={drawsOwnTitleBar()}
      else={
        <View testID={props.testID} class={cn("shrink-0 flex-row", props.frameClass)}>
          {content}
        </View>
      }
    >
      <TitleBarRow testID={props.testID} edges={columnEdges(props.column)} class={props.frameClass}>
        {content}
      </TitleBarRow>
    </If>
  );
}
