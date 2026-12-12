import { effect, signal, Text, untracked, View, type JSX } from "nsh";
import { t } from "../../i18n.ts";
import { toBridgeCallError } from "../../bridge.ts";
import { openAllowedExternalUrl } from "../../links.ts";
import { hostReady } from "../../store.ts";
import type { OAuthLoginEvent, OAuthLoginMode, OAuthView } from "../../../../src/bridge/domains/oauth.ts";
import { Badge, Button, DropdownMenu, DropdownMenuItem, Icon, QrCode, Spinner } from "../../ui/index.ts";
import { ConnectorMark, type ConnectorMarkId } from "./ConnectorMark.tsx";
import { ErrorText } from "./SettingsLayout.tsx";

/** One OAuth sign-in in Settings › Connections (Google ADR-0075, Microsoft 365 ADR-0078): its Host calls and its look. */
export interface OAuthConnectorSpec<Service extends string> {
  /** The prefix of every testID in the section (`drive`, `microsoft`). */
  readonly testID: string;
  readonly mark: ConnectorMarkId;
  readonly title: () => string;
  /** The pages the sign-in and the folder may open. */
  readonly origins: readonly string[];
  /** The services Connect asks for. */
  readonly services: readonly Service[];
  /** Whether the row counts as connected (the sign-in holds the services this row is for). */
  readonly connected: (view: OAuthView<Service>) => boolean;
  /** The row's second line once connected: the account, and what else names its state. */
  readonly detail: (view: OAuthView<Service>) => string | null;
  readonly folder: () => { readonly url: string; readonly label: string } | null;
  readonly auth: () => OAuthLoginEvent | null;
  readonly clearAuth: () => void;
  readonly reload: () => void;
  readonly connect: (mode: OAuthLoginMode, services: readonly Service[]) => Promise<unknown>;
  readonly cancel: () => Promise<unknown>;
  readonly disconnect: () => Promise<unknown>;
  /** Menu items before Use another account, for a connected row. */
  readonly menu?: (view: OAuthView<Service>, run: (work: () => Promise<unknown>) => void, busy: boolean) => JSX.Element;
}

/**
 * Settings › Connections row for one OAuth sign-in: the mark, the name and its state, with no description (DESIGN.md §0).
 * Connect signs in on the vendor's own page in the default browser; "Sign in with phone" shows the vendor's link,
 * one-time code and a QR code instead. Connected, the row shows the account, with the folder, a switch of account and
 * Disconnect in its ⋯ menu. One operation at a time; a refusal shows its message under the row.
 */
export function createOAuthConnector<Service extends string>(spec: OAuthConnectorSpec<Service>) {
  const busy = signal(false);
  const failure = signal<string | null>(null);
  const open = (url: string) => openAllowedExternalUrl(url, spec.origins);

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
      spec.reload();
    }
  }

  const connect = (mode: OAuthLoginMode, services: readonly Service[] = spec.services) => {
    spec.clearAuth();
    void run(() => spec.connect(mode, services));
  };

  function Row(props: { view: OAuthView<Service>; connected: boolean }) {
    const state = () => props.view.state;
    const id = spec.testID;
    return (
      <View testID={`${id}-row`} class="flex-row items-center gap-3 py-3">
        <ConnectorMark connector={spec.mark} size="default" />
        <View class="flex-1 min-w-0 gap-0.5">
          <Text class="text-sm font-medium text-foreground">{spec.title()}</Text>
          <If when={props.connected ? spec.detail(props.view) : null}>
            {(line) => <Text testID={`${id}-account`} class="text-xs text-muted-foreground">{line()}</Text>}
          </If>
        </View>
        <If when={!props.connected && state() !== "signing_in"}>
          <View class="flex-row items-center gap-2">
            <Button testID={`${id}-connect-phone`} variant="ghost" size="sm" disabled={!hostReady() || busy()} onPress={() => connect("device-code")}>
              {t("drive.connectPhone")}
            </Button>
            <Button testID={`${id}-connect`} size="sm" loading={busy()} disabled={!hostReady()} onPress={() => connect("browser")}>
              {state() === "expired" ? t("drive.reconnect") : t("watch.row.connect")}
            </Button>
          </View>
        </If>
        <If when={props.connected}>
          <View class="flex-row items-center gap-2">
            <Badge testID={`${id}-state`} variant="success">
              <Icon name="check" />
              {t("watch.connection.connected")}
            </Badge>
            <DropdownMenu
              testID={`${id}-menu`}
              align="end"
              trigger={
                <Button variant="ghost" testID={`${id}-more`} size="icon-sm" loading={busy()} accessibilityLabel={t("watch.more")}>
                  <Icon name="ellipsis" />
                </Button>
              }
            >
              <If when={spec.folder()}>
                {(folder) => (
                  <DropdownMenuItem testID={`${id}-open-folder`} icon="external-link" onSelect={() => void open(folder().url)}>
                    {folder().label}
                  </DropdownMenuItem>
                )}
              </If>
              {spec.menu?.(props.view, (work) => void run(work), busy())}
              <DropdownMenuItem
                testID={`${id}-switch-account`}
                icon="refresh-cw"
                disabled={busy()}
                onSelect={() => void run(async () => {
                  const services = (Object.keys(props.view.services) as Service[]).filter((service) => props.view.services[service]);
                  await spec.disconnect();
                  spec.clearAuth();
                  await spec.connect("browser", services);
                })}
              >
                {t("drive.switchAccount")}
              </DropdownMenuItem>
              <DropdownMenuItem testID={`${id}-disconnect`} icon="power" variant="destructive" disabled={busy()} onSelect={() => void run(spec.disconnect)}>
                {t("drive.disconnect")}
              </DropdownMenuItem>
            </DropdownMenu>
          </View>
        </If>
      </View>
    );
  }

  /** The browser sign-in while the vendor's page is open: what to do there, and Cancel. The row fills in once done. */
  function BrowserSignIn() {
    return (
      <View testID={`${spec.testID}-signin-browser`} class="ml-14 flex-row items-center gap-3 rounded-lg border border-border bg-card px-4 py-3">
        <Spinner />
        <Text class="flex-1 text-sm text-foreground">{t("drive.signIn.browser")}</Text>
        <Button testID={`${spec.testID}-signin-cancel`} variant="ghost" size="sm" onPress={() => void run(spec.cancel)}>
          {t("common.cancel")}
        </Button>
      </View>
    );
  }

  return function OAuthConnector(props: { view: OAuthView<Service> }) {
    const view = () => props.view;
    const signInFailed = () => {
      const push = spec.auth();
      return push?.state === "failed" ? push.message : null;
    };
    return (
      <View testID={`${spec.testID}-section`} class="gap-1">
        <Row view={view()} connected={spec.connected(view())} />
        <If when={view().state === "signing_in" ? view().login : null}>
          {(login) => {
            const current = login();
            return current.mode === "device-code"
              ? (
                <DeviceSignIn
                  testID={spec.testID}
                  verificationUrl={current.verificationUrl}
                  userCode={current.userCode}
                  open={open}
                  onCancel={() => void run(spec.cancel)}
                />
              )
              : <BrowserSignIn />;
          }}
        </If>
        <If when={failure() ?? signInFailed()}>
          {(message) => <ErrorText testID={`${spec.testID}-error`} class="pl-14 pt-1" message={message()} />}
        </If>
      </View>
    );
  };
}

/**
 * A device sign-in (OAuth device code, or a CLI's device login): the vendor's page as a QR code for a phone, the
 * one-time code when there is one, Open and Cancel. The page opens by itself once per code.
 */
export function DeviceSignIn(props: {
  testID: string;
  verificationUrl: string;
  userCode?: string | undefined;
  title?: string | undefined;
  open: (url: string) => Promise<boolean>;
  onCancel: () => void;
}) {
  const opened = signal<boolean | null>(null);
  const open = async () => opened.set(await props.open(props.verificationUrl));
  effect(() => {
    if (props.verificationUrl === "") return;
    untracked(() => void open());
  });
  return (
    <View testID={`${props.testID}-signin-device`} class="ml-14 flex-row flex-wrap items-start gap-4 rounded-lg bg-muted p-4">
      <QrCode testID={`${props.testID}-signin-qr`} text={props.verificationUrl} moduleSize={3} accessibilityLabel={t("drive.signIn.qr")} />
      <View class="flex-1 min-w-56 gap-2">
        <Text role="header" accessibilityLevel={3} class="text-sm font-semibold text-foreground">
          {props.title ?? (props.userCode ? t("drive.signIn.deviceTitle") : t("drive.signIn.qr"))}
        </Text>
        <If when={props.userCode}>
          {(code) => (
            <View selectable>
              <Text testID={`${props.testID}-signin-code`} class="text-2xl font-mono font-semibold text-foreground">{code()}</Text>
            </View>
          )}
        </If>
        <If when={opened() === false}>
          <Text role="alert" class="text-xs text-destructive">{t("watch.signIn.openFailed")}</Text>
        </If>
        <View class="flex-row flex-wrap gap-2">
          <Button testID={`${props.testID}-signin-open`} variant="outline" size="sm" onPress={() => void open()}>
            <Icon name="external-link" />
            {t("watch.signIn.openAgain")}
          </Button>
          <Button testID={`${props.testID}-signin-device-cancel`} variant="ghost" size="sm" onPress={props.onCancel}>
            {t("common.cancel")}
          </Button>
        </View>
      </View>
    </View>
  );
}
