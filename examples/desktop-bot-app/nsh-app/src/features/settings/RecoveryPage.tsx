import { resource, Text, View } from "nsh";
import brand from "../../../../brand.config.ts";
import { toBridgeCallError } from "../../bridge.ts";
import { t } from "../../i18n.ts";
import { errorText } from "../../statusCopy.ts";
import { readShellView, stateHintCount } from "../../store.ts";
import { captionTextClass, cx, Spinner } from "../../ui/index.ts";
import { Row, Section } from "./SettingsLayout.tsx";

/**
 * Settings › Recovery (Settings-Recovery board): what the app keeps so it can recover, read while it runs. Restore and
 * Start fresh act only while the app cannot start, and then the whole-window startup screen offers them (#2701), so
 * this page explains them and shows the snapshot it would restore. It has no update content (#2694 D7). The
 * snapshot's date is not projected yet (#2694 D6), so the snapshot is named by its version only; the folders moved
 * aside are not projected either, so the page says where they go without listing them.
 */
export function RecoveryPage() {
  // Read on entry and again on each Host state hint, so a snapshot taken by an update shows without a reload.
  const shellView = resource(() => stateHintCount() + 1, async () => await readShellView());
  const snapshot = () => shellView()?.restore ?? null;
  const snapshotText = () => {
    const current = snapshot();
    if (current !== null) return t("recovery.snapshotVersion", { version: current.version });
    return shellView()?.restoreError != null ? t("recovery.snapshotError") : t("recovery.noSnapshot");
  };
  const readError = () => {
    const error = shellView.error();
    return error === undefined ? null : toBridgeCallError(error).code;
  };

  return (
    <View testID="settings-recovery" class="gap-6">
      <If when={readError()}>
        {(code) => (
          <View testID="settings-recovery-error" role="alert">
            <Text class={cx(captionTextClass(), "text-destructive")}>{t("recovery.shellError", { error: errorText(code()) })}</Text>
          </View>
        )}
      </If>

      <Section
        testID="settings-recovery-snapshot"
        title={t("recovery.snapshotTitle")}
        help={[t("recovery.restoreHelp")]}
      >
        <Row testID="settings-recovery-snapshot-version" label={t("recovery.restore")}>
          <If
            when={shellView() !== undefined}
            else={<Spinner label={t("recovery.snapshotLoading")} />}
          >
            <Text class="shrink min-w-0 text-sm text-muted-foreground">{snapshotText()}</Text>
          </If>
        </Row>
      </Section>

      <Section testID="settings-recovery-fresh" title={t("recovery.freshTitle")} help={[t("recovery.freshHelp")]}>
        <Row label={t("recovery.freshBody", { product: brand.productName })} />
      </Section>

      <Section testID="settings-recovery-aside" title={t("recovery.asideTitle")}>
        <Row>
          <Text class="flex-1 min-w-0 text-sm text-muted-foreground">{t("recovery.asideBody")}</Text>
        </Row>
      </Section>
    </View>
  );
}
