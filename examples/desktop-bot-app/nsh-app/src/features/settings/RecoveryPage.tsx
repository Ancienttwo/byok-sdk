import brand from "../../../../brand.config.ts";
import { t } from "../../i18n.ts";
import { errorText } from "../../statusCopy.ts";
import { cleanup, resource, signal, Text, View, type ViewRef } from "nsh";
import { toBridgeCallError } from "../../bridge.ts";
import {
  hostState,
  isQuitting,
  isRecoveryBusy,
  readShellView,
  runShellRestore,
  runShellStartFresh,
  stateHintCount,
} from "../../store.ts";
import { Button, Dialog, Spinner } from "../../ui/index.ts";
import { Row, Section } from "./SettingsLayout.tsx";

type Action = "restore" | "startFresh";

/**
 * Settings › Recovery (Settings-Recovery board): going back to the snapshot taken before the last update, and starting
 * fresh. Both act only while the app cannot start (the Host is stopped; Start fresh also needs a refused store), and
 * each asks first. It shows no update content (#2694 D7). The snapshot's date is not projected yet (#2694 D6), so the
 * snapshot is named by its version only. The whole-window state of a stopped or failed app is the shell's.
 */
export function RecoveryPage() {
  const stopped = () => {
    const current = hostState();
    return current?.state === "stopped" ? current : null;
  };
  // Read on entry and again on each Host state hint, so the actions follow the app's state.
  const shellView = resource(() => stateHintCount() + 1, async () => await readShellView());
  const snapshot = () => shellView()?.restore ?? null;
  const snapshotUnavailable = () => shellView()?.restoreError != null;
  const shellViewError = () => {
    const error = shellView.error();
    return error === undefined ? null : toBridgeCallError(error).code;
  };
  const blocked = () => isRecoveryBusy() || isQuitting();
  const canRestore = () => stopped() !== null && snapshot() !== null && !blocked();
  const canStartFresh = () => stopped()?.storeRefused === true && !blocked();

  const confirming = signal<Action | null>(null);
  const failure = signal<{ readonly action: Action; readonly code: string } | null>(null);
  let restoreButton: ViewRef | undefined;
  let restoreCancel: ViewRef | undefined;
  let freshButton: ViewRef | undefined;
  let freshCancel: ViewRef | undefined;
  cleanup(() => {
    restoreButton = undefined;
    restoreCancel = undefined;
    freshButton = undefined;
    freshCancel = undefined;
  });

  const run = async (action: Action) => {
    if (blocked()) return;
    confirming.set(null);
    failure.set(null);
    try {
      if (action === "restore") await runShellRestore();
      else await runShellStartFresh();
    } catch (error) {
      failure.set({ action, code: toBridgeCallError(error).code });
    }
  };

  return (
    <View testID="settings-recovery" class="gap-6">
      <If when={shellViewError()}>
        {(code) => (
          <View role="alert">
            <Text class="text-xs text-destructive">{t("recovery.shellError", { error: errorText(code()) })}</Text>
          </View>
        )}
      </If>
      <If when={failure()}>
        {(failed) => (
          <View testID="recovery-error" role="alert">
            <Text class="text-xs text-destructive">
              {t(failed().action === "restore" ? "recovery.restoreError" : "recovery.freshError", { error: errorText(failed().code) })}
            </Text>
          </View>
        )}
      </If>

      <Section testID="settings-recovery-snapshot" title={t("recovery.snapshotTitle")}>
        <Row testID="settings-recovery-snapshot-version">
          <If when={shellView.loading() && shellView() === undefined}>
            <Spinner label={t("recovery.snapshotLoading")} />
          </If>
          <If when={shellView() !== undefined}>
            <Text class="flex-1 min-w-0 text-sm text-foreground">
              {snapshot() !== null
                ? t("recovery.snapshotVersion", { version: snapshot()!.version })
                : snapshotUnavailable() ? t("recovery.snapshotError") : t("recovery.noSnapshot")}
            </Text>
          </If>
        </Row>
        <Row divided label={t("recovery.restore")} description={t("recovery.restoreHelp")}>
          <Button
            testID="recovery-restore-btn"
            variant="outline"
            size="sm"
            disabled={!canRestore()}
            ref={(node) => {
              restoreButton = node;
            }}
            onPress={() => confirming.set("restore")}
          >
            {t("recovery.restoreAction")}
          </Button>
        </Row>
      </Section>

      <Section testID="settings-recovery-fresh" title={t("recovery.startFresh")}>
        <Row label={t("recovery.freshBody", { product: brand.productName })} description={t("recovery.freshHelp")}>
          <Button
            testID="recovery-start-fresh-btn"
            variant="danger"
            size="sm"
            disabled={!canStartFresh()}
            ref={(node) => {
              freshButton = node;
            }}
            onPress={() => confirming.set("startFresh")}
          >
            {t("recovery.startFreshAction")}
          </Button>
        </Row>
      </Section>

      <Dialog
        testID="recovery-restore-dialog"
        open={confirming() === "restore"}
        role="alertdialog"
        title={t("recovery.confirmRestore")}
        description={snapshot() ? t("recovery.confirmRestoreDetail", { version: snapshot()!.version }) : undefined}
        onOpenChange={(open) => {
          if (!open && !isRecoveryBusy()) confirming.set(null);
        }}
        initialFocusRef={() => restoreCancel}
        onReturnFocus={() => restoreButton?.focus()}
        footer={
          <View class="flex-row items-center gap-2">
            <Button
              testID="recovery-restore-cancel"
              variant="outline"
              size="sm"
              disabled={isRecoveryBusy()}
              ref={(node) => {
                restoreCancel = node;
              }}
              onPress={() => confirming.set(null)}
            >
              {t("common.cancel")}
            </Button>
            <Button
              testID="recovery-restore-confirm"
              size="sm"
              loading={isRecoveryBusy()}
              disabled={isRecoveryBusy()}
              onPress={() => void run("restore")}
            >
              {t("recovery.restoreAndRestart")}
            </Button>
          </View>
        }
      >
        <Text class="text-xs text-muted-foreground">{t("recovery.keepsDirectories")}</Text>
      </Dialog>

      <Dialog
        testID="recovery-start-fresh-dialog"
        open={confirming() === "startFresh"}
        role="alertdialog"
        title={t("recovery.confirmFresh")}
        description={t("recovery.confirmFreshDetail")}
        onOpenChange={(open) => {
          if (!open && !isRecoveryBusy()) confirming.set(null);
        }}
        initialFocusRef={() => freshCancel}
        onReturnFocus={() => freshButton?.focus()}
        footer={
          <View class="flex-row items-center gap-2">
            <Button
              testID="recovery-start-fresh-cancel"
              variant="outline"
              size="sm"
              disabled={isRecoveryBusy()}
              ref={(node) => {
                freshCancel = node;
              }}
              onPress={() => confirming.set(null)}
            >
              {t("common.cancel")}
            </Button>
            <Button
              testID="recovery-start-fresh-confirm"
              variant="danger"
              size="sm"
              loading={isRecoveryBusy()}
              disabled={isRecoveryBusy()}
              onPress={() => void run("startFresh")}
            >
              {t("recovery.moveAndRestart")}
            </Button>
          </View>
        }
      >
        <Text class="text-xs text-muted-foreground">{t("recovery.keepsKeys")}</Text>
      </Dialog>
    </View>
  );
}
