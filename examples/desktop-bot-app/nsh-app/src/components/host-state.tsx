import { Text, View } from "nsh";
import type { SupervisedHostState } from "../../../src/bridge/protocol.ts";
import { formatNumber, t } from "../i18n.ts";
import { restartSeconds } from "../statusCopy.ts";
import { cn } from "../ui/index.ts";

export type HostStateKey = SupervisedHostState["state"];

export interface HostStateMeta {
  /** The state's mark beside its words, so it never depends on color alone. */
  readonly symbol: string;
  /** The large mark's tint and its symbol's color (`HostStateMark`). */
  readonly markClass: string;
  readonly symbolClass: string;
}

/** How each Host lifecycle state shows: a non-color symbol in the state's tone. */
export const HOST_STATE_META: Readonly<Record<HostStateKey, HostStateMeta>> = {
  starting: { symbol: "◐", markClass: "bg-secondary", symbolClass: "text-secondary-foreground" },
  running: { symbol: "●", markClass: "bg-success/15", symbolClass: "text-success" },
  restarting: { symbol: "↻", markClass: "bg-warning/15", symbolClass: "text-warning" },
  stopped: { symbol: "■", markClass: "bg-muted", symbolClass: "text-muted-foreground" },
  failed: { symbol: "▲", markClass: "bg-destructive/15", symbolClass: "text-destructive" },
};

/**
 * The Host's state as one quiet line (the sidebar footer, DESIGN.md §16): its symbol in the state's tone, then its words
 * in muted text. Running names its active work only while there is some; restarting counts down.
 */
export function HostStatus(props: { state: SupervisedHostState | null; testID?: string }) {
  const meta = () => HOST_STATE_META[props.state?.state ?? "stopped"];
  const label = () => {
    const current = props.state;
    if (!current) return t("host.offline");
    const name = t("host." + current.state);
    if (current.state === "running" && current.activeWork > 0) {
      return t("host.activeBadge", { label: name, count: formatNumber(current.activeWork) });
    }
    if (current.state === "restarting") return t("host.restartBadge", { label: name, seconds: restartSeconds(current) });
    return name;
  };
  return (
    <View testID={props.testID} accessible accessibilityLabel={label()} class="min-w-0 shrink flex-row items-center gap-1.5">
      <Text class={cn("text-xs", meta().symbolClass)}>{meta().symbol}</Text>
      <Text class="min-w-0 shrink text-xs text-muted-foreground line-clamp-1">{label()}</Text>
    </View>
  );
}

/**
 * The large mark of the whole-window Host state screen: the state's symbol on its tint. Hidden from screen readers, as
 * the label beside it says the state.
 */
export function HostStateMark(props: { state: HostStateKey; testID?: string }) {
  const meta = () => HOST_STATE_META[props.state];
  return (
    <View
      testID={props.testID}
      accessibilityElementsHidden
      class={cn("size-16 items-center justify-center rounded-full", meta().markClass)}
    >
      <Text class={cn("text-3xl leading-none", meta().symbolClass)}>{meta().symbol}</Text>
    </View>
  );
}
