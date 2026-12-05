import { formatDate, t } from "../../i18n.ts";
import { errorText } from "../../statusCopy.ts";
import { appInfo, cleanup, resource, signal, Text, View, type ViewRef } from "nsh";
import type { ShellView } from "../../../../src/bridge/domains/shell.ts";
import type { SupervisedHostState } from "../../../../src/bridge/protocol.ts";
import { toBridgeCallError } from "../../bridge.ts";
import {
  exportDiagnostics,
  isQuitting,
  isRecoveryBusy,
  readShellView,
  restartHost,
  runShellRestore,
  runShellStartFresh,
  stateHintCount,
} from "../../store.ts";
import { Button, type ButtonVariant, Card, Collapsible, CollapsibleTrigger, Dialog, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Spinner, cn } from "../../ui/index.ts";

/**
 * What the recovery block calls: the shell's bridge methods in the app ({@link LIVE_RECOVERY}), stand-ins in the
 * Foundations Gallery's preview of the Host state screen, so a press there never restarts or restores the real Host.
 */
export interface RecoveryCalls {
  readonly readShellView: () => Promise<ShellView>;
  readonly restartHost: () => Promise<void>;
  readonly restore: () => Promise<unknown>;
  readonly startFresh: () => Promise<unknown>;
  readonly exportDiagnostics: () => Promise<{ path: string }>;
}

/** The app's recovery calls: `shell.state`, the supervised restart, `shell.restore`, `shell.startFresh`, the export. */
export const LIVE_RECOVERY: RecoveryCalls = {
  readShellView,
  restartHost,
  restore: runShellRestore,
  startFresh: runShellStartFresh,
  exportDiagnostics,
};

/** One `settings.exportDiagnostics` run at a time, with the path it wrote or the code it was refused with. */
function createDiagnosticsExport(exportCall: RecoveryCalls["exportDiagnostics"]) {
  const busy = signal(false);
  const path = signal<string | null>(null);
  const errorCode = signal<string | null>(null);
  const run = async (disabled: boolean) => {
    if (busy() || disabled) {
      return;
    }
    busy.set(true);
    path.set(null);
    errorCode.set(null);
    try {
      const out = await exportCall();
      path.set(out.path);
    } catch (error) {
      errorCode.set(toBridgeCallError(error).code);
    } finally {
      busy.set(false);
    }
  };
  return { busy, path, errorCode, run };
}

type DiagnosticsExport = ReturnType<typeof createDiagnosticsExport>;

/** The export's output path (a polite live region) or its refusal (`role="alert"`). */
function DiagnosticsExportStatus(props: { testID: string; state: DiagnosticsExport }) {
  return (
    <>
      <If when={props.state.path()}>
        {(savedPath) => (
          <View
            testID={`${props.testID}-status`}
            role="region"
            accessibilityLiveRegion="polite"
            accessible
            accessibilityLabel={t("recovery.exported", { path: savedPath() })}
          >
            <View selectable>
              <Text class={cn("text-xs", "font-mono text-muted-foreground")}>{t("recovery.exported", { path: savedPath() })}</Text>
            </View>
          </View>
        )}
      </If>
      <If when={props.state.errorCode()}>
        {(code) => (
          <View testID={`${props.testID}-error`} role="alert">
            <Text class={cn("text-xs", "text-destructive")}>{t("recovery.exportError", { error: errorText(code()) })}</Text>
          </View>
        )}
      </If>
    </>
  );
}

/** Triggers `settings.exportDiagnostics` and announces the output path via a polite live region. */
export function DiagnosticsExportButton(props: { testID: string; disabled?: boolean }) {
  const diagnostics = createDiagnosticsExport(exportDiagnostics);
  return (
    <View class="gap-1.5">
      <View class="flex-row items-center gap-2">
        <Button
          testID={props.testID}
          variant="outline"
          size="sm"
          loading={diagnostics.busy()}
          disabled={diagnostics.busy() || Boolean(props.disabled)}
          onPress={() => void diagnostics.run(Boolean(props.disabled))}
        >
          {t("recovery.export")}
        </Button>
      </View>
      <DiagnosticsExportStatus testID={props.testID} state={diagnostics} />
    </View>
  );
}

/** What a stopped or failed Host lets the user do; the first is the screen's one primary button. */
export type RecoveryAction = "restore" | "startFresh" | "restart";

/**
 * The actions in the order the screen shows them (and Tab reaches them). A refused store is fixed by the snapshot
 * of this version when there is one, else by starting fresh; a daemon halt is first tried again. A failed Host has
 * exited after its restarts, and main offers restore and start fresh only while a Host is stopped.
 */
export function recoveryActions(host: SupervisedHostState, snapshot: { readonly version: string; readonly at: string } | null): readonly RecoveryAction[] {
  if (host.state === "failed") {
    return ["restart"];
  }
  if (host.state !== "stopped") {
    return [];
  }
  if (host.storeRefused) {
    return snapshot !== null ? ["restore", "startFresh"] : ["startFresh"];
  }
  return snapshot !== null ? ["restart", "restore"] : ["restart"];
}

type StoppedHost = Extract<SupervisedHostState, { readonly state: "stopped" }>;
type FailedHost = Extract<SupervisedHostState, { readonly state: "failed" }>;

/** One label/value line of Technical details. */
function DetailRow(props: { label: string; value: string; mono?: boolean; testID?: string }) {
  return (
    <View class="flex-row gap-3">
      <Text class={cn("text-xs", "w-28 shrink-0 text-muted-foreground")}>{props.label}</Text>
      <View testID={props.testID} selectable class="flex-1 min-w-0">
        <Text class={props.mono ? cn("text-xs", "font-mono text-foreground") : cn("text-xs", "text-foreground")}>{props.value}</Text>
      </View>
    </View>
  );
}

/**
 * The recovery block of the whole-window Host state screen (#2701) while the Host is stopped or failed: the "Your
 * data is safe" note, one primary action with the others as links (primary → Start fresh… → Export diagnostics), the
 * confirmations, and Technical details, the one place that names the Host, its store check and its reason. Renders
 * nothing while the Host runs, starts or restarts. `host` is the state it answers and `calls` what its presses run.
 */
export function RecoveryPanel(props: { host: SupervisedHostState | null; calls: RecoveryCalls }) {
  const stoppedHost = (): StoppedHost | null => {
    const current = props.host;
    return current?.state === "stopped" ? current : null;
  };
  const failedHost = (): FailedHost | null => {
    const current = props.host;
    return current?.state === "failed" ? current : null;
  };
  const shownHost = (): StoppedHost | FailedHost | null => stoppedHost() ?? failedHost();

  // Only a stopped Host can be restored: a failed one has exited, so main is not asked about a snapshot.
  const shellView = resource(
    () => (stoppedHost() !== null ? stateHintCount() + 1 : false),
    async () => await props.calls.readShellView(),
  );
  const shellViewError = (): string | null => {
    const err = shellView.error();
    return err === undefined ? null : toBridgeCallError(err).code;
  };
  const snapshot = () => shellView()?.restore ?? null;
  // The actions wait for the first snapshot read, so the primary button never changes under the pointer.
  const snapshotPending = () => stoppedHost() !== null && shellView() === undefined && shellViewError() === null;
  const actions = (): readonly RecoveryAction[] => {
    const host = shownHost();
    return host === null || snapshotPending() ? [] : recoveryActions(host, snapshot());
  };

  const confirmAction = signal<"restore" | "startFresh" | null>(null);
  const recoveryError = signal<{ action: "restore" | "startFresh"; code: string } | null>(null);
  const restarting = signal(false);
  const detailsOpen = signal(false);
  const diagnostics = createDiagnosticsExport(props.calls.exportDiagnostics);
  let restoreTrigger: ViewRef | undefined;
  let restoreCancelButton: ViewRef | undefined;
  let startFreshTrigger: ViewRef | undefined;
  let startFreshCancelButton: ViewRef | undefined;
  cleanup(() => {
    restoreTrigger = undefined;
    restoreCancelButton = undefined;
    startFreshTrigger = undefined;
    startFreshCancelButton = undefined;
  });

  const locked = () => isRecoveryBusy() || isQuitting();

  const runRecovery = async (action: "restore" | "startFresh") => {
    if (locked()) {
      return;
    }
    confirmAction.set(null);
    recoveryError.set(null);
    try {
      if (action === "restore") {
        await props.calls.restore();
      } else {
        await props.calls.startFresh();
      }
    } catch (error) {
      recoveryError.set({ action, code: toBridgeCallError(error).code });
    }
  };

  const handleRestart = () => {
    if (restarting() || locked()) {
      return;
    }
    restarting.set(true);
    void props.calls.restartHost().finally(() => {
      restarting.set(false);
    });
  };

  const actionLabel = (action: RecoveryAction): string => {
    if (action === "restore") {
      const kept = snapshot();
      return kept ? t("recovery.restoreSnapshot", { date: formatDate(kept.at), version: kept.version }) : "";
    }
    return action === "startFresh" ? t("recovery.startFresh") : t("recovery.tryAgain");
  };

  const ActionButton = (props: { action: RecoveryAction; variant: ButtonVariant; size: "default" | "lg" }) => (
    <Button
      testID={`recovery-${props.action === "startFresh" ? "start-fresh" : props.action}`}
      variant={props.variant}
      size={props.size}
      loading={props.action === "restart" && restarting()}
      disabled={locked() || (props.action === "restart" && restarting())}
      ref={(node) => {
        if (props.action === "restore") restoreTrigger = node;
        if (props.action === "startFresh") startFreshTrigger = node;
      }}
      onPress={() => {
        if (props.action === "restart") {
          handleRestart();
        } else {
          confirmAction.set(props.action);
        }
      }}
    >
      {actionLabel(props.action)}
    </Button>
  );

  const dataSafeDetail = () => {
    const first = actions()[0];
    if (first === "restore") return t("recovery.dataSafeRestore");
    if (first === "startFresh") return t("recovery.dataSafeFresh");
    return t("recovery.dataSafeRetry");
  };

  const snapshotDetail = (): string => {
    const view = shellView();
    if (view?.restore) return t("recovery.detail.snapshotKept", { date: formatDate(view.restore.at), version: view.restore.version });
    if (view?.restoreError) return t("recovery.detail.snapshotUnreadable", { error: view.restoreError });
    const code = shellViewError();
    if (code !== null) return t("recovery.detail.snapshotUnreadable", { error: code });
    return snapshotPending() ? t("recovery.snapshotLoading") : t("recovery.detail.snapshotNone");
  };

  return (
    <If when={shownHost()}>
      {(host) => (
        <View testID="recovery-panel" class="w-full gap-4">
          <Card size="sm" testID="recovery-data-safe" class="flex-row gap-2.5">
            <View accessibilityElementsHidden>
              <Text class="text-sm text-muted-foreground">✓</Text>
            </View>
            <View class="flex-1 min-w-0 gap-0.5">
              <Text class="text-sm font-semibold text-foreground">{t("recovery.dataSafe")}</Text>
              <Text class="text-sm text-muted-foreground">{dataSafeDetail()}</Text>
            </View>
          </Card>

          <If when={snapshotPending()}>
            <View class="items-center">
              <Spinner label={t("recovery.snapshotLoading")} />
            </View>
          </If>

          <If when={actions()[0]}>
            {(primary) => (
              <View testID="recovery-actions" class="gap-2">
                <ActionButton action={primary()} variant="default" size="lg" />
                <View class="flex-row flex-wrap items-center justify-center gap-4">
                  <Each of={actions().slice(1)} key={(action) => action}>
                    {(action) => <ActionButton action={action()} variant="link" size="default" />}
                  </Each>
                  {/* A failed Host has exited, so an export could only refuse with host_exited. */}
                  <If when={host().state === "stopped"}>
                    <Button
                      testID="recovery-export-diagnostics"
                      variant="link"
                      loading={diagnostics.busy()}
                      disabled={diagnostics.busy() || locked()}
                      onPress={() => void diagnostics.run(locked())}
                    >
                      {t("recovery.export")}
                    </Button>
                  </If>
                </View>
              </View>
            )}
          </If>

          <DiagnosticsExportStatus testID="recovery-export-diagnostics" state={diagnostics} />
          <If when={recoveryError()}>
            {(failure) => (
              <View testID="recovery-error" role="alert">
                <Text class={cn("text-xs", "text-destructive")}>
                  {t(failure().action === "restore" ? "recovery.restoreError" : "recovery.freshError", {
                    error: errorText(failure().code),
                  })}
                </Text>
              </View>
            )}
          </If>

          <Card size="xs">
            <Collapsible
              open={detailsOpen()}
              trigger={<CollapsibleTrigger testID="recovery-details" open={detailsOpen()} onOpenChange={(next) => detailsOpen.set(next)}>{t("recovery.details")}</CollapsibleTrigger>}
            >
              <View class="gap-2 border-t border-border pt-2">
              <DetailRow label={t("recovery.detail.version")} value={appInfo().version ?? "—"} />
              <DetailRow label={t("recovery.detail.state")} value={host().state} mono />
              <If when={stoppedHost()}>
                {(stopped) => (
                  <>
                    <DetailRow
                      label={t("recovery.detail.storeCheck")}
                      value={stopped().storeRefused ? t("recovery.detail.storeCheckRefused") : t("recovery.detail.storeCheckPassed")}
                    />
                    <DetailRow label={t("recovery.detail.snapshot")} value={snapshotDetail()} />
                  </>
                )}
              </If>
              <DetailRow testID="recovery-details-reason" label={t("recovery.detail.reason")} value={host().reason} mono />
              </View>
            </Collapsible>
          </Card>

          <Dialog
            testID="recovery-restore-dialog"
            open={confirmAction() === "restore"}
            role="alertdialog"
            onOpenChange={(open) => {
              if (!open && !isRecoveryBusy()) {
                confirmAction.set(null);
              }
            }}
            initialFocusRef={() => restoreCancelButton}
            onReturnFocus={() => restoreTrigger?.focus()}
          >
            <DialogHeader>
              <DialogTitle>{t("recovery.confirmRestore")}</DialogTitle>
              <If when={snapshot()}>
                {(shot) => (
                  <DialogDescription>
                    {t("recovery.confirmRestoreDetail", { date: formatDate(shot().at), version: shot().version })}
                  </DialogDescription>
                )}
              </If>
            </DialogHeader>
            <Text class={cn("text-xs", "text-muted-foreground")}>{t("recovery.keepsDirectories")}</Text>
            <DialogFooter>
              <Button
                testID="recovery-restore-cancel"
                variant="outline"
                disabled={isRecoveryBusy()}
                ref={(node) => {
                  restoreCancelButton = node;
                }}
                onPress={() => confirmAction.set(null)}
              >
                {t("common.cancel")}
              </Button>
              <Button
                testID="recovery-restore-confirm"
                loading={isRecoveryBusy()}
                disabled={isRecoveryBusy()}
                onPress={() => void runRecovery("restore")}
              >
                {t("recovery.restoreAndRestart")}
              </Button>
            </DialogFooter>
          </Dialog>

          <Dialog
            testID="recovery-start-fresh-dialog"
            open={confirmAction() === "startFresh"}
            role="alertdialog"
            onOpenChange={(open) => {
              if (!open && !isRecoveryBusy()) {
                confirmAction.set(null);
              }
            }}
            initialFocusRef={() => startFreshCancelButton}
            onReturnFocus={() => startFreshTrigger?.focus()}
          >
            <DialogHeader>
              <DialogTitle>{t("recovery.confirmFresh")}</DialogTitle>
              <DialogDescription>{t("recovery.confirmFreshDetail")}</DialogDescription>
            </DialogHeader>
            <Text class={cn("text-xs", "text-muted-foreground")}>{t("recovery.keepsKeys")}</Text>
            <DialogFooter>
              <Button
                testID="recovery-start-fresh-cancel"
                variant="outline"
                disabled={isRecoveryBusy()}
                ref={(node) => {
                  startFreshCancelButton = node;
                }}
                onPress={() => confirmAction.set(null)}
              >
                {t("common.cancel")}
              </Button>
              <Button
                testID="recovery-start-fresh-confirm"
                variant="destructive"
                loading={isRecoveryBusy()}
                disabled={isRecoveryBusy()}
                onPress={() => void runRecovery("startFresh")}
              >
                {t("recovery.moveAndRestart")}
              </Button>
            </DialogFooter>
          </Dialog>
        </View>
      )}
    </If>
  );
}
