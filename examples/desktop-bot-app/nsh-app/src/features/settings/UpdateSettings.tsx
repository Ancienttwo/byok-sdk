import { appInfo, cleanup, signal, Text, View, type ViewRef } from "nsh";
import brand from "../../../../brand.config.ts";
import { t } from "../../i18n.ts";
import {
  autoUpdate,
  checkForUpdate,
  discardUpdate,
  installUpdate,
  isCorruptedInstall,
  isQuitting,
  isRecoveryBusy,
  restartHostAfterUpdate,
  setAutoUpdate,
  stageUpdate,
  updateView,
} from "../../store.ts";
import { ReleasePageLink } from "./ReleasePageLink.tsx";
import { Row, SettingsGroup } from "./SettingsLayout.tsx";
import { recoveryFailureCode, UpdateFailureText } from "./UpdateFailure.tsx";
import { Button, Dialog, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Switch } from "../../ui/index.ts";

/**
 * Settings › Updates (Settings-Updates board, #2694 D7; settings review 2026-12-10): one row with this version, its
 * update status and the one action that fits (Check for updates, Download, Restart and update), then the Update
 * automatically switch (#2929, on by default). Only the switch's rounds (`store.ts`
 * `runAutoUpdate`) check and download by themselves, and with it on a staged update installs once the app is idle
 * (`idleForInstall`, ADR-0072); nothing runs on mount, on a Host hint or on quit, and a press here asks first.
 */
export function UpdateSettings(props: { releasePageUrl: string | undefined; allowedOrigins: readonly string[] }) {
  const confirming = signal(false);
  let installButton: ViewRef | undefined;
  let cancelInstallButton: ViewRef | undefined;
  cleanup(() => {
    installButton = undefined;
    cancelInstallButton = undefined;
  });
  const running = () => updateView().running;
  const available = () => updateView().update ?? null;
  const staged = () => updateView().staged;
  const installable = () => available()?.canInstall === true;
  const failure = () => updateView().failure;
  const corrupted = () => {
    const current = failure();
    return current !== null && isCorruptedInstall(current);
  };
  const recoveryCode = () => {
    const current = failure();
    return current === null ? null : recoveryFailureCode(current);
  };
  const manual = () => corrupted() || available()?.canInstall === false;

  return (
    <SettingsGroup testID="update-card">
      <Row start>
        <View class="flex-1 min-w-48 gap-1">
          <Text class="text-sm font-medium text-foreground">
            {t("update.appVersion", { product: brand.productName, version: appInfo().version ?? "" })}
          </Text>
          <If when={updateView().update === undefined}>
            <Text testID="update-unchecked" class="text-xs text-muted-foreground">{t("update.unchecked")}</Text>
          </If>
          <If when={updateView().update === null}>
            <Text testID="update-none" class="text-xs text-muted-foreground">{t("update.none")}</Text>
          </If>
          <If when={available()}>
            {(update) => (
              <View testID="update-available" class="gap-1">
                <Text class="text-xs text-foreground">
                  {t(staged() ? "update.staged" : "update.available", { version: update().version })}
                </Text>
                <If when={update().notes}>
                  {(notes) => <Text class="text-xs text-muted-foreground">{notes()}</Text>}
                </If>
              </View>
            )}
          </If>
          <If when={failure()}>{(failed) => <UpdateFailureText failure={failed()} />}</If>
          <If when={manual()}>
            <ReleasePageLink
              testID="update-manual-link"
              label={t("update.releasePage")}
              releasePageUrl={props.releasePageUrl}
              allowedOrigins={props.allowedOrigins}
              fallback={<Text testID="update-manual-text" class="text-xs text-muted-foreground">{t("update.manual")}</Text>}
            />
          </If>
        </View>
        <View class="flex-row flex-wrap items-center gap-2">
          <If when={recoveryCode() !== null}>
            <Button
              testID="update-restart-host"
              size="sm"
              loading={running() === "restart"}
              disabled={running() !== null || isQuitting() || isRecoveryBusy()}
              onPress={() => void restartHostAfterUpdate()}
            >
              {t("update.restartApp")}
            </Button>
          </If>
          <If when={installable()}>
            <Button
              testID="update-discard"
              variant="outline"
              size="sm"
              loading={running() === "discard"}
              disabled={running() !== null}
              onPress={() => void discardUpdate()}
            >
              {t("update.discard")}
            </Button>
          </If>
          <If when={installable() && !staged()}>
            <Button
              testID="update-download"
              size="sm"
              loading={running() === "stage"}
              disabled={running() !== null}
              onPress={() => void stageUpdate()}
            >
              {t("update.download")}
            </Button>
          </If>
          <If when={staged()}>
            <Button
              testID="update-install"
              size="sm"
              loading={running() === "install"}
              disabled={running() !== null || isQuitting() || isRecoveryBusy()}
              ref={(node) => {
                installButton = node;
              }}
              onPress={() => confirming.set(true)}
            >
              {t("update.installAsk")}
            </Button>
          </If>
          <If when={!staged()}>
            <Button
              testID="update-check"
              variant="outline"
              size="sm"
              loading={running() === "check"}
              disabled={running() !== null}
              onPress={() => void checkForUpdate()}
            >
              {t("update.check")}
            </Button>
          </If>
        </View>
      </Row>
      <Row label={t("update.auto")} description={t("update.autoDetail")}>
        <Switch
          testID="update-auto-switch"
          accessibilityLabel={t("update.auto")}
          checked={autoUpdate().on}
          onChange={(checked) => void setAutoUpdate(checked)}
        />
      </Row>
      <If when={autoUpdate().saveFailed}>
        <View testID="update-auto-error" role="alert" class="pb-2">
          <Text class="text-xs text-destructive">{t("update.autoSaveFailed")}</Text>
        </View>
      </If>
      <Dialog
        testID="update-install-dialog"
        role="alertdialog"
        open={confirming()}
        onOpenChange={(open) => {
          if (!open) confirming.set(false);
        }}
        initialFocusRef={() => cancelInstallButton}
        onReturnFocus={() => installButton?.focus()}
      >
        <DialogHeader>
          <DialogTitle>{t("update.confirmTitle")}</DialogTitle>
          <DialogDescription>{t("update.confirmDetail", { version: available()?.version ?? "" })}</DialogDescription>
        </DialogHeader>
        <Text class="text-xs text-muted-foreground">{t("update.confirmTasks")}</Text>
        <DialogFooter>
          <View class="flex-row flex-wrap items-center gap-2">
            <Button
              testID="update-install-cancel"
              variant="outline"
              ref={(node) => {
                cancelInstallButton = node;
              }}
              onPress={() => confirming.set(false)}
            >
              {t("common.cancel")}
            </Button>
            <Button
              testID="update-install-confirm"
              disabled={isQuitting() || isRecoveryBusy()}
              onPress={() => {
                confirming.set(false);
                void installUpdate();
              }}
            >
              {t("update.install")}
            </Button>
          </View>
        </DialogFooter>
      </Dialog>
    </SettingsGroup>
  );
}
