import { effect, signal, Text, untracked, View } from "nsh";
import { t } from "../../i18n.ts";
import { bridge, toBridgeCallError } from "../../bridge.ts";
import { openAllowedExternalUrl } from "../../links.ts";
import { clearGoogleAuth, driveView, googleAuth, hostReady, reloadGoogleView } from "../../store.ts";
import type { GoogleView } from "../../../../src/bridge/domains/google.ts";
import { DRIVE_LINK_ORIGINS } from "../../../../src/bridge/domains/drive.ts";
import { Badge, Button, DropdownMenu, DropdownMenuItem, Icon, QrCode, Spinner } from "../../ui/index.ts";
import { ConnectorMark } from "./ConnectorMark.tsx";
import { ErrorText } from "./SettingsLayout.tsx";

const openGoogle = (url: string) => openAllowedExternalUrl(url, DRIVE_LINK_ORIGINS);

/** One owner operation at a time; a refusal shows its message under the row. */
const busy = signal(false);
const failure = signal<string | null>(null);

async function run(work: () => Promise<unknown>): Promise<void> {
  if (busy()) return;
  busy.set(true);
  failure.set(null);
  try {
    await work();
  } catch (error) {
    failure.set(toBridgeCallError(error).message);
  } finally {
    busy.set(false);
    reloadGoogleView();
  }
}

const connect = (mode: "browser" | "device-code") => {
  clearGoogleAuth();
  void run(() => bridge.call("google.connect", { mode, services: ["drive"] }));
};

/**
 * Settings › Connections › Google Drive (ADR-0075), on the shared Google sign-in: the mark, the name and its state, with
 * no description (DESIGN.md §0). Connect signs in on Google's own page in the default browser; "Sign in with phone"
 * shows Google's link, one-time code and a QR code instead. Connected, the row shows the account, with the folder, a
 * switch of account and Disconnect in its ⋯ menu.
 */
export function DriveConnector(props: { view: GoogleView }) {
  const view = () => props.view;
  const connected = () => view().state === "connected" && view().services.drive;
  const signInFailed = () => {
    const push = googleAuth();
    return push?.state === "failed" ? push.message : null;
  };
  return (
    <View testID="drive-section" class="gap-1">
      <DriveRow view={view()} connected={connected()} />
      <If when={view().state === "signing_in" ? view().login : null}>
        {(login) => {
          const current = login();
          return current.mode === "device-code"
            ? <DeviceSignIn verificationUrl={current.verificationUrl} userCode={current.userCode} />
            : <BrowserSignIn />;
        }}
      </If>
      <If when={failure() ?? signInFailed()}>
        {(message) => <ErrorText testID="drive-error" class="pl-14 pt-1" message={message()} />}
      </If>
    </View>
  );
}

function DriveRow(props: { view: GoogleView; connected: boolean }) {
  const state = () => props.view.state;
  return (
    <View testID="drive-row" class="flex-row items-center gap-3 py-3">
      <ConnectorMark connector="google_drive" size="default" />
      <View class="flex-1 min-w-0 gap-0.5">
        <Text class="text-sm font-medium text-foreground">{t("connectors.google_driveTitle")}</Text>
        <If when={props.connected ? props.view.email : null}>
          {(email) => <Text testID="drive-account" class="text-xs text-muted-foreground">{email()}</Text>}
        </If>
      </View>
      <If when={!props.connected && state() !== "signing_in"}>
        <View class="flex-row items-center gap-2">
          <Button testID="drive-connect-phone" variant="ghost" size="sm" disabled={!hostReady() || busy()} onPress={() => connect("device-code")}>
            {t("drive.connectPhone")}
          </Button>
          <Button testID="drive-connect" size="sm" loading={busy()} disabled={!hostReady()} onPress={() => connect("browser")}>
            {state() === "expired" ? t("drive.reconnect") : t("watch.row.connect")}
          </Button>
        </View>
      </If>
      <If when={props.connected}>
        <View class="flex-row items-center gap-2">
          <Badge testID="drive-state" variant="success">
            <Icon name="check" />
            {t("watch.connection.connected")}
          </Badge>
          <DropdownMenu
            testID="drive-menu"
            align="end"
            trigger={
              <Button variant="ghost" testID="drive-more" size="icon-sm" loading={busy()} accessibilityLabel={t("watch.more")}>
                <Icon name="ellipsis" />
              </Button>
            }
          >
            <If when={driveView()?.folderUrl}>
              {(url) => (
                <DropdownMenuItem testID="drive-open-folder" icon="external-link" onSelect={() => void openGoogle(url())}>
                  {t("drive.openFolder")}
                </DropdownMenuItem>
              )}
            </If>
            <DropdownMenuItem
              testID="drive-switch-account"
              icon="refresh-cw"
              disabled={busy()}
              onSelect={() => void run(async () => {
                await bridge.call("google.disconnect", undefined);
                clearGoogleAuth();
                await bridge.call("google.connect", { mode: "browser", services: ["drive"] });
              })}
            >
              {t("drive.switchAccount")}
            </DropdownMenuItem>
            <DropdownMenuItem testID="drive-disconnect" icon="power" variant="destructive" disabled={busy()} onSelect={() => void run(() => bridge.call("google.disconnect", undefined))}>
              {t("drive.disconnect")}
            </DropdownMenuItem>
          </DropdownMenu>
        </View>
      </If>
    </View>
  );
}

/** The browser sign-in while Google's page is open: what to do there, and Cancel. The row fills itself in once done. */
function BrowserSignIn() {
  return (
    <View testID="drive-signin-browser" class="ml-14 flex-row items-center gap-3 rounded-lg border border-border bg-card px-4 py-3">
      <Spinner />
      <Text class="flex-1 text-sm text-foreground">{t("drive.signIn.browser")}</Text>
      <Button testID="drive-signin-cancel" variant="ghost" size="sm" onPress={() => void run(() => bridge.call("google.cancel", undefined))}>
        {t("common.cancel")}
      </Button>
    </View>
  );
}

/** Google's device sign-in: its page as a QR code for a phone, the one-time code, Open and Cancel. */
function DeviceSignIn(props: { verificationUrl: string; userCode: string }) {
  const opened = signal<boolean | null>(null);
  const open = async () => opened.set(await openGoogle(props.verificationUrl));
  effect(() => {
    if (props.userCode === "") return;
    untracked(() => void open());
  });
  return (
    <View testID="drive-signin-device" class="ml-14 flex-row flex-wrap items-start gap-4 rounded-lg bg-muted p-4">
      <QrCode testID="drive-signin-qr" text={props.verificationUrl} moduleSize={3} accessibilityLabel={t("drive.signIn.qr")} />
      <View class="flex-1 min-w-56 gap-2">
        <Text role="header" accessibilityLevel={3} class="text-sm font-semibold text-foreground">{t("drive.signIn.deviceTitle")}</Text>
        <View selectable>
          <Text testID="drive-signin-code" class="text-2xl font-mono font-semibold text-foreground">{props.userCode}</Text>
        </View>
        <If when={opened() === false}>
          <Text role="alert" class="text-xs text-destructive">{t("watch.signIn.openFailed")}</Text>
        </If>
        <View class="flex-row flex-wrap gap-2">
          <Button testID="drive-signin-open" variant="outline" size="sm" onPress={() => void open()}>
            <Icon name="external-link" />
            {t("watch.signIn.openAgain")}
          </Button>
          <Button testID="drive-signin-device-cancel" variant="ghost" size="sm" onPress={() => void run(() => bridge.call("google.cancel", undefined))}>
            {t("common.cancel")}
          </Button>
        </View>
      </View>
    </View>
  );
}
