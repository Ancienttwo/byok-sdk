import { Text, View } from "nsh";
import type { SupervisedHostState } from "../../../src/bridge/protocol.ts";
import { formatNumber, t } from "../i18n.ts";
import { restartSeconds } from "../statusCopy.ts";
import { Badge, type BadgeVariant, cn } from "../ui/index.ts";

export type HostStateKey = SupervisedHostState["state"];

export interface HostStateMeta {
  readonly badge: BadgeVariant;
  /** The state's mark beside its words, so it never depends on color alone. */
  readonly symbol: string;
  /** The large mark's tint and its symbol's color (`HostStateMark`). */
  readonly markClass: string;
  readonly symbolClass: string;
}

/** How each Host lifecycle state shows: a badge tone and a non-color symbol. */
export const HOST_STATE_META: Readonly<Record<HostStateKey, HostStateMeta>> = {
  starting: { badge: "secondary", symbol: "◐", markClass: "bg-secondary", symbolClass: "text-secondary-foreground" },
  running: { badge: "success", symbol: "●", markClass: "bg-success/15", symbolClass: "text-success" },
  restarting: { badge: "warning", symbol: "↻", markClass: "bg-warning/15", symbolClass: "text-warning" },
  stopped: { badge: "outline", symbol: "■", markClass: "bg-muted", symbolClass: "text-muted-foreground" },
  failed: { badge: "destructive", symbol: "▲", markClass: "bg-destructive/15", symbolClass: "text-destructive" },
};

/** The Host's state as a badge: its symbol and words (with the active work or the restart countdown). */
export function HostStateBadge(props: { state: SupervisedHostState | null; testID?: string }) {
  const meta = () => HOST_STATE_META[props.state?.state ?? "stopped"];
  const label = () => {
    const current = props.state;
    if (!current) return t("host.offline");
    const name = t("host." + current.state);
    if (current.state === "running") return t("host.activeBadge", { label: name, count: formatNumber(current.activeWork) });
    if (current.state === "restarting") return t("host.restartBadge", { label: name, seconds: restartSeconds(current) });
    return name;
  };
  return (
    <Badge testID={props.testID} variant={meta().badge} accessibilityLabel={label()}>
      {meta().symbol}
      {label()}
    </Badge>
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
