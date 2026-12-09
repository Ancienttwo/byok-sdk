import brand from "../../../../brand.config.ts";
import { t } from "../../i18n.ts";
import { restartSeconds } from "../../statusCopy.ts";
import { Scroll, Text, View } from "nsh";
import type { SupervisedHostState } from "../../../../src/bridge/protocol.ts";
import { updateView, type HostGate } from "../../store.ts";
import { ReleasePageLink } from "../settings/ReleasePageLink.tsx";
import { stoppedTheApp, UpdateFailureText } from "../settings/UpdateFailure.tsx";
import { RecoveryPanel, type RecoveryCalls } from "./RecoveryPanel.tsx";
import { Progress, SERIF } from "../../ui/index.ts";
import { HostStateMark } from "../../components/index.ts";

/** The screen's copy: a refused store and a daemon halt are both a stopped Host, told apart for the user. */
type HostScreenKind = "starting" | "restarting" | "refused" | "halted" | "failed";

/**
 * A stop the user can be told more about: another copy of the app's data holds this computer's sign-in (the Host's
 * `storeNotBound`, which Start over fixes), or the device was removed from the account (`device_revoked` in the Host's
 * reason, whose codes are the SDK's, not words for people). Any other reason gets the screen's general line; the reason
 * itself goes only into the problem report.
 */
export type StopCause = "otherCopy" | "removed";

export function stopCause(host: SupervisedHostState | null): StopCause | null {
  if (host?.state !== "stopped") return null;
  if (host.storeNotBound) return "otherCopy";
  if (/\bdevice_revoked\b/u.test(host.reason)) return "removed";
  return null;
}

function screenKind(gate: HostGate, host: SupervisedHostState | null): HostScreenKind {
  if (gate !== "stopped") {
    return gate;
  }
  return host?.state === "stopped" && host.storeRefused ? "refused" : "halted";
}

/**
 * The whole window while the Host does not run (#2701, HostState and Win-HostState boards): its state's mark, label,
 * title and explanation; while it starts or restarts a progress bar, and while it is stopped or failed the recovery
 * block (`RecoveryPanel`). The text column is a polite live region, so a screen reader hears each new state. When an
 * update's recovery left the app not running, the update's failure (Settings › Updates' own text, which the gate
 * unmounts) says what happened under it, as an alert, until the app runs again (`store.ts` `mirrorHost` clears it).
 * While the app cannot start (its data needs another version, or it failed for good), the brand's release page closes
 * the screen as a link, when `links.ts` allows it.
 *
 * `host` is the Host state it shows and `recovery` what the recovery block's presses call: the live state and
 * `LIVE_RECOVERY` in the app, a preview state and stand-ins in the Foundations Gallery.
 */
export function HostStateScreen(props: { gate: HostGate; host: SupervisedHostState | null; recovery: RecoveryCalls }) {
  const kind = () => screenKind(props.gate, props.host);
  const updateFailure = () => {
    const failure = updateView().failure;
    return failure !== null && stoppedTheApp(failure) ? failure : null;
  };
  const busy = () => props.gate === "starting" || props.gate === "restarting";
  const cannotStart = () => kind() === "refused" || kind() === "failed";
  const copy = (part: "label" | "title" | "body") => t(`startup.${kind()}.${part}`, { product: brand.productName });
  const progressValue = () => {
    const current = props.host;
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
          <Text role="header" accessibilityLevel={1} class={`${SERIF} text-xl font-semibold text-foreground text-center`}>
            {copy("title")}
          </Text>
          <Text class="text-sm text-muted-foreground text-center">
            {stopCause(props.host) === null ? copy("body") : t(`startup.cause.${stopCause(props.host)!}`, { product: brand.productName })}
          </Text>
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
          <RecoveryPanel host={props.host} calls={props.recovery} />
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
