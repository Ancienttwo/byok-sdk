import { formatDate, t } from "../../i18n.ts";
import { signal, Text, View } from "nsh";
import { bridge, toBridgeCallError } from "../../bridge.ts";
import { openAllowedExternalUrl } from "../../links.ts";
import { reloadConnectView } from "../../store.ts";
import type { ProductAccountView } from "../../../../src/bridge/domains/connect.ts";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuItem,
  Icon,
  QrCode,
  showAlertDialog,
} from "../../ui/index.ts";
import { CopyButton } from "../../components/index.ts";
import { ErrorText } from "./SettingsLayout.tsx";

type AccountStatus = ProductAccountView["status"];
type Refusal = { readonly ok: false; readonly code: string; readonly message: string };

const isRefusal = (value: unknown): value is Refusal =>
  typeof value === "object" && value !== null && (value as { ok?: unknown }).ok === false;

/** One Connect mutation at a time; a refusal or failure shows under the section it came from. */
export function createConnectCommand() {
  const busy = signal(false);
  const error = signal<string | null>(null);
  const run = async <T,>(work: () => Promise<T>): Promise<T | undefined> => {
    if (busy()) return undefined;
    busy.set(true);
    error.set(null);
    try {
      const result = await work();
      if (isRefusal(result)) error.set(t(`connect.refusal.${result.code}`));
      return result;
    } catch (failure) {
      error.set(toBridgeCallError(failure).message);
      return undefined;
    } finally {
      busy.set(false);
      reloadConnectView();
    }
  };
  return { busy, error, run };
}

const accountCommand = createConnectCommand();

const RELAY_BADGE = {
  connected: "success",
  reconnecting: "warning",
  offline: "destructive",
} as const;

/**
 * The product account (ADR-065 D2) as one flat row, like Cloudflare's: its mark, name and state, then what the state
 * needs below it; once connected, Check again and Sign out sit in the row's ⋯ menu. Shared between Settings ›
 * Connections and the optional first-run sign-in step.
 */
export function AccountSection(props: { account: ProductAccountView }) {
  const label = () => props.account.label;
  const status = () => props.account.status;
  const connected = () => (status().state === "connected" ? (status() as Extract<AccountStatus, { state: "connected" }>) : null);
  const description = () => {
    const current = connected();
    if (current !== null) {
      const paired = current.deviceLabel === undefined
        ? t("connect.account.paired", { date: formatDate(current.pairedAt) })
        : t("connect.account.pairedAs", { device: current.deviceLabel, date: formatDate(current.pairedAt) });
      return `${current.accountLabel ?? t("connect.account.signedIn")} · ${paired}`;
    }
    return status().state === "disconnected" ? t("connect.account.benefit", { product: label() }) : null;
  };
  return (
    <View testID="connect-account" class="gap-1">
      <View class="flex-row items-center gap-3 py-3">
        <View accessibilityElementsHidden class="size-10 items-center justify-center rounded-lg bg-primary">
          <Text class="text-sm font-semibold text-primary-foreground">{label().slice(0, 1).toUpperCase()}</Text>
        </View>
        <View class="flex-1 min-w-0 gap-0.5">
          <Text class="text-sm font-medium text-foreground">{t("connect.account.title", { product: label() })}</Text>
          <If when={description()}>
            {(text) => <Text testID="connect-account-description" class="text-xs text-muted-foreground">{text()}</Text>}
          </If>
        </View>
        <If when={connected()}>
          {(current) => (
            <View class="flex-row items-center gap-2">
              <Badge
                testID="connect-account-relay"
                variant={RELAY_BADGE[current().relayState]}
                accessibilityLabel={t(`connect.relay.${current().relayState}`)}
              >
                {t(`connect.relay.${current().relayState}`)}
              </Badge>
              <DropdownMenu
                testID="connect-account-menu"
                align="end"
                trigger={
                  <Button
                    variant="ghost"
                    testID="connect-account-more"
                    size="icon-sm"
                    loading={accountCommand.busy()}
                    accessibilityLabel={t("connect.account.more", { product: label() })}
                  >
                    <Icon name="ellipsis" />
                  </Button>
                }
              >
                <DropdownMenuItem
                  testID="connect-account-refresh"
                  icon="refresh-cw"
                  disabled={accountCommand.busy()}
                  onSelect={() => void accountCommand.run(() => bridge.call("connect.accountRefresh", undefined))}
                >
                  {t("common.checkAgain")}
                </DropdownMenuItem>
                <DropdownMenuItem testID="connect-account-sign-out" icon="power" variant="destructive" disabled={accountCommand.busy()} onSelect={() => void signOut(label())}>
                  {t("connect.account.signOut")}
                </DropdownMenuItem>
              </DropdownMenu>
            </View>
          )}
        </If>
      </View>
      <View class="gap-3 pl-14">
        <AccountBody label={label()} status={status()} />
        <If when={accountCommand.error()}>
          {(message) => <ErrorText testID="connect-account-error" message={message()} />}
        </If>
      </View>
    </View>
  );
}

function AccountBody(props: { label: string; status: AccountStatus }) {
  const start = () => void accountCommand.run(() => bridge.call("connect.accountStart", undefined));
  return (
    <>
      <If when={props.status.state === "disconnected" ? props.status : null}>
        {(state) => (
          <View testID="connect-account-disconnected" class="gap-3">
            <If when={state().lastError}>
              {(error) => (
                <Alert variant="destructive" testID="connect-account-last-error">
                  <AlertTitle>{t("connect.account.lastError")}</AlertTitle>
                  <AlertDescription>{error().message}</AlertDescription>
                </Alert>
              )}
            </If>
            <View class="flex-row">
              <Button testID="connect-account-sign-in" loading={accountCommand.busy()} onPress={start}>
                {t("connect.account.signIn")}
              </Button>
            </View>
          </View>
        )}
      </If>
      <If when={props.status.state === "authorizing" ? props.status : null}>
        {(state) => <Authorizing label={props.label} sessionId={state().sessionId} userCode={state().userCode} url={state().verificationUrl} expiresAt={state().expiresAt} />}
      </If>
      <If when={props.status.state === "connected" ? props.status : null}>
        {(state) => (
          <View testID="connect-account-connected" class="gap-3">
            <Text class="text-xs text-muted-foreground">{t("connect.account.cloudRules", { product: props.label })}</Text>
            <If when={state().lastError}>
              {(error) => (
                <Alert variant="warning" testID="connect-account-last-error">
                  <AlertTitle>{t("connect.account.lastError")}</AlertTitle>
                  <AlertDescription>{error().message}</AlertDescription>
                </Alert>
              )}
            </If>
          </View>
        )}
      </If>
      <If when={props.status.state === "reauth_required" ? props.status : null}>
        {(state) => (
          <View testID="connect-account-reauth" class="gap-3">
            <Alert variant="warning">
              <AlertTitle>{t("connect.account.reauth", { product: props.label })}</AlertTitle>
              <AlertDescription>{state().message}</AlertDescription>
            </Alert>
            <View class="flex-row">
              <Button testID="connect-account-sign-in" loading={accountCommand.busy()} onPress={start}>
                {t("connect.account.signInAgain")}
              </Button>
            </View>
          </View>
        )}
      </If>
    </>
  );
}

async function signOut(label: string): Promise<void> {
  const answer = await showAlertDialog({
    title: t("connect.account.signOutTitle", { product: label }),
    description: t("connect.account.signOutDetail", { product: label }),
    actions: [
      { label: t("common.cancel"), role: "cancel", id: "cancel" },
      { label: t("connect.account.signOut"), role: "destructive", id: "sign-out" },
    ],
    closeOnEscape: true,
  });
  if (answer.action === "sign-out") await accountCommand.run(() => bridge.call("connect.accountUnpair", undefined));
}

/**
 * The device approval (owner 2026-12-07: a CLI's own login, never a stored token): the code to type, the https link the
 * Host checked against the brand's origins, and the same link as a QR code for a phone.
 */
function Authorizing(props: { label: string; sessionId: string; userCode: string; url: string; expiresAt: string }) {
  const opened = signal<boolean | null>(null);
  const open = async () => opened.set(await openAllowedExternalUrl(props.url));
  return (
    <View testID="connect-account-authorizing" class="gap-3">
      <Text class="text-sm text-foreground">{t("connect.auth.title", { product: props.label })}</Text>
      <View class="flex-row flex-wrap items-start gap-4">
        <View class="flex-1 min-w-56 gap-3">
          <View class="gap-1">
            <Text class="text-xs text-muted-foreground">{t("connect.auth.code")}</Text>
            <View class="flex-row items-center gap-2">
              <View selectable>
                <Text testID="connect-auth-code" class="text-2xl font-mono font-semibold text-foreground">{props.userCode}</Text>
              </View>
              <CopyButton text={props.userCode} accessibilityLabel={t("connect.auth.copyCode")} />
            </View>
          </View>
          <View class="gap-1">
            <Text class="text-xs text-muted-foreground">{t("connect.auth.link")}</Text>
            <View class="flex-row items-center gap-2">
              <View class="flex-1 min-w-0" selectable>
                <Text testID="connect-auth-url" class="text-xs font-mono text-foreground">{props.url}</Text>
              </View>
              <CopyButton text={props.url} accessibilityLabel={t("connect.auth.copyLink")} />
            </View>
          </View>
          <Text class="text-xs text-muted-foreground">{t("connect.auth.expires", { time: formatDate(props.expiresAt) })}</Text>
          <If when={opened() === false}>
            <Text role="alert" class="text-xs text-destructive">{t("connect.auth.openFailed")}</Text>
          </If>
          <View class="flex-row flex-wrap gap-2">
            <Button testID="connect-auth-open" size="sm" onPress={() => void open()}>
              <Icon name="external-link" />
              {t("connect.auth.open")}
            </Button>
            <Button
              testID="connect-auth-cancel"
              variant="ghost"
              size="sm"
              loading={accountCommand.busy()}
              onPress={() => void accountCommand.run(() => bridge.call("connect.accountCancel", { sessionId: props.sessionId }))}
            >
              {t("common.cancel")}
            </Button>
          </View>
        </View>
        <View class="items-center gap-1.5">
          <QrCode testID="connect-auth-qr" text={props.url} accessibilityLabel={t("connect.auth.qr")} />
          <Text class="text-xs text-muted-foreground">{t("connect.auth.qrHint")}</Text>
        </View>
      </View>
    </View>
  );
}
