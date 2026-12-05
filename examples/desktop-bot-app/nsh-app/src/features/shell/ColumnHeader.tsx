import { View, type JSX } from "nsh";
import { TitleBar } from "nsh/base";
import { drawsOwnTitleBar } from "../../desktop.ts";
import { cn } from "../../ui/index.ts";

/**
 * The top row of a window column (sidebar, page, inspector) — DESIGN.md §16, §20. Where the app draws the window's
 * title bar (macOS and Windows, `mainWindowChrome`), the column tops together are that title bar, as in a unified
 * toolbar: each row is NSH's `TitleBar`, which moves the window when dragged, keeps its controls pressable, and pads
 * itself clear of the system's window controls it overlaps (the traffic lights at the sidebar's left on macOS, the
 * caption buttons at the right on Windows). Elsewhere it is a plain row.
 *
 * `class` lays out the row's content (height, padding, gaps) in a view inside the bar, so the bar's own padding for the
 * window controls is never overridden; `frameClass` is the bar's (a bottom border that runs under the controls).
 */
export function ColumnHeader(props: { testID?: string; class: string; frameClass?: string; children?: JSX.Element }) {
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
      <TitleBar testID={props.testID} class={cn("shrink-0", props.frameClass)}>
        {content}
      </TitleBar>
    </If>
  );
}
