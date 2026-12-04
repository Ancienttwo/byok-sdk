import { Text, View } from "nsh";
import { t } from "../../i18n.ts";
import { errorText } from "../../statusCopy.ts";
import type { UpdateFailure as Failure } from "../../store.ts";

const UPDATE_ERROR_CODES: ReadonlySet<string> = new Set([
  "maintenance_busy",
  "update_in_progress",
  "update_check_failed",
  "update_verify_failed",
  "update_download_failed",
  "update_stage_failed",
  "update_host_stop_failed",
  "update_snapshot_failed",
  "update_install_failed",
  "update_install_corrupted",
  "update_host_recovery_failed",
]);

function updateErrorText(code: string): string {
  return UPDATE_ERROR_CODES.has(code) ? t(`update.error.${code}`) : errorText(code);
}

/** A corrupted install can come with recovery fields too. It must never offer a restart. */
export const isCorruptedInstall = (failure: Failure) => failure.code === "update_install_corrupted";

/** The failed recovery of a refused update step, while it still says something: never for a corrupted install. */
export const recoveryFailureCode = (failure: Failure): string | null =>
  isCorruptedInstall(failure) ? null : failure.recoveryCode;

/**
 * Whether a refused update step can be why the app does not run: its recovery failed (Rust stopped the Host for the
 * update and could not start it again), or the install damaged the app folder. Any other refusal (a failed check, an
 * install whose Host recovered) says nothing about a Host that stops later, so the startup screen leaves it out.
 */
export const stoppedTheApp = (failure: Failure): boolean =>
  failure.recoveryCode !== null || isCorruptedInstall(failure);

/**
 * The one presentation of a refused update step (`updateView().failure`, ADR-052 D5): what failed, then the repair a
 * corrupted install needs, or whether the current version runs again, as one alert. Settings › Updates shows it in
 * its status column; the whole-window startup screen shows it `centered` under its title while an update's recovery
 * left the app not running (DESIGN.md §13, §18).
 */
export function UpdateFailureText(props: { failure: Failure; centered?: boolean }) {
  const corrupted = () => isCorruptedInstall(props.failure);
  const recovered = () => !corrupted() && props.failure.hostRecovered;
  const recoveryCode = () => recoveryFailureCode(props.failure);
  const failedLine = () => (props.centered ? "text-xs text-center text-destructive" : "text-xs text-destructive");
  const noteLine = () => (props.centered ? "text-xs text-center text-foreground" : "text-xs text-foreground");
  return (
    <View testID="update-error" role="alert" class={props.centered ? "w-full items-center gap-1" : "gap-1"}>
      <Text class={failedLine()}>{updateErrorText(props.failure.code)}</Text>
      <If when={corrupted()}>
        <Text testID="update-repair" class={noteLine()}>{t("update.repair")}</Text>
      </If>
      <If when={recovered()}>
        <Text testID="update-recovered" class={noteLine()}>{t("update.recovered")}</Text>
      </If>
      <If when={recoveryCode()}>
        {(code) => (
          <Text testID="update-recovery-failed" class={failedLine()}>
            {updateErrorText(code())}
          </Text>
        )}
      </If>
    </View>
  );
}
