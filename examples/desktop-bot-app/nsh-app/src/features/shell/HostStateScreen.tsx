import brand from "../../../../brand.config.ts";
import { t } from "../../i18n.ts";
import { restartSeconds } from "../../statusCopy.ts";
import { Scroll, Text, View } from "nsh";
import { hostState, type HostGate } from "../../store.ts";
import { HostStateMark, Progress } from "../../ui/index.ts";
import { UpdateFailureNotice } from "../settings/UpdateSettings.tsx";
import { RecoveryPanel } from "./RecoveryPanel.tsx";

/** The screen's copy: a refused store and a daemon halt are both a stopped Host, told apart for the user. */
type HostScreenKind = "starting" | "restarting" | "refused" | "halted" | "failed";

function screenKind(gate: HostGate): HostScreenKind {
  if (gate !== "stopped") {
    return gate;
  }
  const current = hostState();
  return current?.state === "stopped" && current.storeRefused ? "refused" : "halted";
}

/**
 * The whole window while the Host does not run (#2701, HostState and Win-HostState boards): its state's mark, label,
 * title and explanation; while it starts or restarts a progress bar, and while it is stopped or failed the recovery
 * block (`RecoveryPanel`), after the last update failure when there is one. The text column is a polite live region, so a screen reader hears each new state.
 */
export function HostStateScreen(props: { gate: HostGate }) {
  const kind = () => screenKind(props.gate);
  const busy = () => props.gate === "starting" || props.gate === "restarting";
  const copy = (part: "label" | "title" | "body") => t(`startup.${kind()}.${part}`, { product: brand.productName });
  const progressValue = () => {
    const current = hostState();
    return current?.state === "restarting"
      ? t("startup.retryIn", { seconds: restartSeconds(current) })
      : t("startup.working");
  };

  return (
    <Scroll testID="host-state-scroll" class="flex-1" contentClass="grow items-center justify-center px-8 py-10">
      <View testID="host-state-screen" class="w-full max-w-lg items-center gap-5">
        <HostStateMark testID="host-state-mark" state={props.gate} />
        <View testID="host-state-text" accessibilityLiveRegion="polite" class="items-center gap-1.5">
          <Text class="text-xs font-semibold text-muted-foreground">{copy("label")}</Text>
          <Text role="header" accessibilityLevel={1} class="text-xl font-semibold text-foreground text-center">
            {copy("title")}
          </Text>
          <Text class="text-sm text-muted-foreground text-center">{copy("body")}</Text>
        </View>
        <If when={busy()}>
          <View testID="host-state-progress" class="w-full max-w-xs">
            <Progress testID="host-state-progressbar" label={t("startup.progress")} valueText={progressValue()} />
          </View>
        </If>
        <If when={!busy()}>
          {/* An update whose Host recovery failed lands here instead of Settings › Updates: keep its explanation. */}
          <UpdateFailureNotice prefix="host-state-update" />
          <RecoveryPanel />
        </If>
      </View>
    </Scroll>
  );
}
