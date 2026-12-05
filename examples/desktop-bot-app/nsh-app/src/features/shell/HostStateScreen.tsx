import brand from "../../../../brand.config.ts";
import { t } from "../../i18n.ts";
import { restartSeconds } from "../../statusCopy.ts";
import { Scroll, Text, View } from "nsh";
import { hostState, updateView, type HostGate } from "../../store.ts";
import { captionTextClass, cx, HostStateMark, Progress } from "../../ui/index.ts";
import { ReleasePageLink } from "../settings/ReleasePageLink.tsx";
import { stoppedTheApp, UpdateFailureText } from "../settings/UpdateFailure.tsx";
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
 * block (`RecoveryPanel`). The text column is a polite live region, so a screen reader hears each new state. When an
 * update's recovery left the app not running, the update's failure (Settings › Updates' own text, which the gate
 * unmounts) says what happened under it, as an alert, until the app runs again (`store.ts` `mirrorHost` clears it).
 * While the app cannot start (its data needs another version, or it failed for good), the brand's release page closes
 * the screen as a link, when `links.ts` allows it.
 */
export function HostStateScreen(props: { gate: HostGate }) {
  const kind = () => screenKind(props.gate);
  const updateFailure = () => {
    const failure = updateView().failure;
    return failure !== null && stoppedTheApp(failure) ? failure : null;
  };
  const busy = () => props.gate === "starting" || props.gate === "restarting";
  const cannotStart = () => kind() === "refused" || kind() === "failed";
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
          <Text class={cx(captionTextClass(), "font-semibold text-muted-foreground")}>{copy("label")}</Text>
          <Text role="header" accessibilityLevel={1} class="text-xl font-semibold text-foreground text-center">
            {copy("title")}
          </Text>
          <Text class="text-sm text-muted-foreground text-center">{copy("body")}</Text>
        </View>
        <If when={updateFailure()}>
          {(failure) => <UpdateFailureText failure={failure()} centered />}
        </If>
        <If when={busy()}>
          <View testID="host-state-progress" class="w-full max-w-xs">
            <Progress testID="host-state-progressbar" label={t("startup.progress")} valueText={progressValue()} />
          </View>
        </If>
        <If when={!busy()}>
          <RecoveryPanel />
        </If>
        <If when={cannotStart()}>
          <ReleasePageLink
            testID="host-state-download"
            label={t("startup.download")}
            releasePageUrl={brand.releasePageUrl}
            allowedOrigins={brand.externalOrigins}
            centered
          />
        </If>
      </View>
    </Scroll>
  );
}
