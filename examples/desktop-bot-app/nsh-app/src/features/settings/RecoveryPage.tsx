import { resource, Text, View } from "nsh";
import brand from "../../../../brand.config.ts";
import { toBridgeCallError } from "../../bridge.ts";
import { formatDate, t } from "../../i18n.ts";
import { errorText } from "../../statusCopy.ts";
import { readShellView, stateHintCount } from "../../store.ts";
import { captionTextClass, cx, Spinner } from "../../ui/index.ts";
import { Row, Section } from "./SettingsLayout.tsx";

/**
 * Settings › Recovery (Settings-Recovery board): what the app keeps so it can recover, read while it runs. Restore and
 * Start fresh act only while the app cannot start, and then the whole-window startup screen offers them (#2701), so
 * this page explains them and shows the snapshot it would restore, by the date it was kept and the version it came
 * from, and the folders earlier restores and start freshes moved aside, by when (#2704). It has no update content
 * (#2694 D7).
 */
export function RecoveryPage() {
  // Read on entry and again on each Host state hint, so a snapshot taken by an update shows without a reload.
  const shellView = resource(() => stateHintCount() + 1, async () => await readShellView());
  const snapshot = () => shellView()?.restore ?? null;
  const aside = () => shellView()?.aside ?? [];
  const snapshotText = () => {
    const current = snapshot();
    if (current !== null) return t("recovery.snapshotKept", { date: formatDate(current.at), version: current.version });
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

      <Section testID="settings-recovery-aside" title={t("recovery.asideTitle")} help={[t("recovery.asideBody")]}>
        <If when={shellView() !== undefined} else={<Spinner label={t("recovery.snapshotLoading")} />}>
          <If when={aside().length > 0} else={<Row testID="settings-recovery-aside-none" label={t("recovery.asideNone")} />}>
            <Each of={aside()} key={(set) => set.at}>
              {(set) => (
                <Row testID={`settings-recovery-aside-${set().at.replaceAll(":", "-")}`} label={t("recovery.asideMoved", { date: formatDate(set().at) })} start>
                  <View selectable class="flex-1 min-w-40 gap-0.5">
                    <Each of={set().paths} key={(folder) => folder}>
                      {(folder) => <Text class={cx(captionTextClass(), "text-muted-foreground")}>{folder()}</Text>}
                    </Each>
                  </View>
                </Row>
              )}
            </Each>
          </If>
        </If>
      </Section>
    </View>
  );
}
