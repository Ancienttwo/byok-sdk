import { cleanup, signal, Text, View, type ViewRef } from "nsh";
import { t } from "../../i18n.ts";
import { openAllowedExternalUrl, parseAllowedExternalUrl } from "../../links.ts";
import { errorText } from "../../statusCopy.ts";
import {
  checkForUpdate,
  discardUpdate,
  installUpdate,
  isQuitting,
  isRecoveryBusy,
  restartHostAfterUpdate,
  stageUpdate,
  updateView,
} from "../../store.ts";
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Dialog, LinkText } from "../../ui/index.ts";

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

/** Never a link from the update feed: its URLs are archives for the updater (ADR-052 D5). */
function ManualDownload(props: { releasePageUrl: string | undefined; allowedOrigins: readonly string[] }) {
  return (
    <If
      when={parseAllowedExternalUrl(props.releasePageUrl ?? "", props.allowedOrigins)}
      else={<Text testID="update-manual-text" class="text-xs text-muted-foreground">{t("update.manual")}</Text>}
    >
      {(href) => (
        <View class="items-start">
          <LinkText
            testID="update-manual-link"
            label={t("update.releasePage")}
            href={href()}
            onOpen={(target) => void openAllowedExternalUrl(target, props.allowedOrigins)}
          />
        </View>
      )}
    </If>
  );
}

/** Settings > Updates. Each updater call follows a press: none runs on mount, on a Host hint or on quit. */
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
  // A corrupted install can come with recovery fields too. It must never offer a restart.
  const corrupted = () => failure()?.code === "update_install_corrupted";
  const recovered = () => !corrupted() && failure()?.hostRecovered === true;
  const recoveryCode = () => (corrupted() ? null : (failure()?.recoveryCode ?? null));
  const manual = () => corrupted() || available()?.canInstall === false;

  return (
    <Card testID="update-card">
      <CardHeader>
        <CardTitle>{t("update.title")}</CardTitle>
        <CardDescription>{t("update.description")}</CardDescription>
      </CardHeader>
      <CardContent>
        <If when={updateView().update === null}>
          <Text testID="update-none" class="text-xs text-muted-foreground">{t("update.none")}</Text>
        </If>
        <If when={available()}>
          {(update) => (
            <View testID="update-available" class="gap-1">
              <Text class="text-sm text-foreground">
                {t(staged() ? "update.staged" : "update.available", { version: update().version })}
              </Text>
              <If when={update().notes}>
                {(notes) => <Text class="text-xs text-muted-foreground">{notes()}</Text>}
              </If>
            </View>
          )}
        </If>
        <If when={failure()}>
          {(failed) => (
            <View testID="update-error" role="alert" class="gap-1">
              <Text class="text-xs text-destructive">{updateErrorText(failed().code)}</Text>
              <If when={corrupted()}>
                <Text testID="update-repair" class="text-xs text-foreground">{t("update.repair")}</Text>
              </If>
              <If when={recovered()}>
                <Text testID="update-recovered" class="text-xs text-foreground">{t("update.recovered")}</Text>
              </If>
              <If when={recoveryCode()}>
                {(code) => (
                  <Text testID="update-recovery-failed" class="text-xs text-destructive">
                    {updateErrorText(code())}
                  </Text>
                )}
              </If>
            </View>
          )}
        </If>
        <If when={manual()}>
          <ManualDownload releasePageUrl={props.releasePageUrl} allowedOrigins={props.allowedOrigins} />
        </If>
        <View class="flex-row flex-wrap items-center gap-2">
          <If when={recoveryCode() !== null}>
            <Button
              testID="update-restart-host"
              size="sm"
              loading={running() === "restart"}
              disabled={running() !== null || isQuitting() || isRecoveryBusy()}
              onPress={() => void restartHostAfterUpdate()}
            >
              {t("host.restart")}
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
              {t("update.install")}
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
      </CardContent>
      <Dialog
        testID="update-install-dialog"
        role="alertdialog"
        open={confirming()}
        title={t("update.confirmTitle")}
        description={t("update.confirmDetail", { version: available()?.version ?? "" })}
        onOpenChange={(open) => {
          if (!open) confirming.set(false);
        }}
        initialFocusRef={() => cancelInstallButton}
        onReturnFocus={() => installButton?.focus()}
        footer={
          <View class="flex-row flex-wrap items-center gap-2">
            <Button
              testID="update-install-cancel"
              variant="outline"
              size="sm"
              ref={(node) => {
                cancelInstallButton = node;
              }}
              onPress={() => confirming.set(false)}
            >
              {t("common.cancel")}
            </Button>
            <Button
              testID="update-install-confirm"
              size="sm"
              disabled={isQuitting() || isRecoveryBusy()}
              onPress={() => {
                confirming.set(false);
                void installUpdate();
              }}
            >
              {t("update.install")}
            </Button>
          </View>
        }
      >
        <Text class="text-xs text-muted-foreground">{t("update.confirmTasks")}</Text>
      </Dialog>
    </Card>
  );
}
