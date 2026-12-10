import { formatDate, formatNumber, t, tCount } from "../../i18n.ts";
import { effect, signal, Text, untracked, View } from "nsh";
import { bridge, submitSecret, toBridgeCallError } from "../../bridge.ts";
import { bridgeErrorText } from "../../statusCopy.ts";
import { openAllowedExternalUrl } from "../../links.ts";
import { botName, clearWatchAuth, hostReady, reloadWatchView, watchAuth, watchView } from "../../store.ts";
import { CLOUDFLARE_LINK_ORIGINS, type WatchRowView, type WatchView } from "../../../../src/bridge/domains/watch.ts";
import { Alert, AlertTitle, Badge, Button, DropdownMenu, DropdownMenuItem, Icon, Input, QrCode, Select, Spinner } from "../../ui/index.ts";
import { ErrorText } from "./SettingsLayout.tsx";
import { CopyButton } from "../../components/copy-button.tsx";
import { loadWatchImpactTranslations } from "./watchImpactCopy.ts";

loadWatchImpactTranslations();

type WatchUpgradeImpact = NonNullable<WatchView["upgradeImpact"]>;
type WatchUpgradeImpactItem = WatchUpgradeImpact["items"][number];
type WatchUpgradeImpactReason = WatchUpgradeImpactItem["reasons"][number];
type WatchUpgradeImpactSeverity = WatchUpgradeImpactItem["severity"];
type Connected = Extract<WatchView["connection"], { state: "connected" | "upgrade_needed" }>;
type SignedIn = Extract<WatchView["auth"], { status: "signed_in" }>;

const IMPACT_BADGE_VARIANT: Readonly<Record<WatchUpgradeImpactSeverity, "destructive" | "warning" | "success">> = {
  breaking: "destructive",
  action_required: "warning",
  recovered: "success",
};

function impactReasonText(item: WatchUpgradeImpactItem, reason: WatchUpgradeImpactReason): string {
  if (reason === "source_removed") return t("watch.upgradeImpact.reason.source_removed", { source: item.sourceId });
  if (reason === "secret_missing") return t("watch.upgradeImpact.reason.secret_missing", { secrets: item.missingSecrets.join(", ") });
  if (reason === "secret_not_in_worker") return t("watch.upgradeImpact.reason.secret_not_in_worker", { secrets: item.pendingSecrets.join(", ") });
  return t(`watch.upgradeImpact.reason.${reason}`);
}

function impactSummary(impact: WatchUpgradeImpact): string {
  const details: string[] = [];
  if (impact.breakingCount > 0) details.push(t("watch.upgradeImpact.count.breaking", { count: formatNumber(impact.breakingCount) }));
  if (impact.actionRequiredCount > 0) details.push(t("watch.upgradeImpact.count.action_required", { count: formatNumber(impact.actionRequiredCount) }));
  if (impact.recoveredCount > 0) details.push(t("watch.upgradeImpact.count.recovered", { count: formatNumber(impact.recoveredCount) }));
  return t("watch.upgradeImpact.summary", {
    affected: formatNumber(impact.affectedCount),
    total: formatNumber(impact.totalWatches),
    details: details.join(" · "),
  });
}

function UpgradeImpactSection(props: { impact: WatchUpgradeImpact }) {
  const impact = () => props.impact;
  return (
    <>
      <If when={impact().affectedCount > 0}>
        <View testID="watches-upgrade-impact" class="gap-1.5">
          <Text class="text-xs font-medium text-foreground">{t("watch.upgradeImpact.title")}</Text>
          <Text testID="watches-upgrade-impact-summary" class="text-xs text-muted-foreground">{impactSummary(impact())}</Text>
          <Each of={impact().items} key={(item) => `${item.watchId}:${item.severity}`}>
            {(item) => (
              <View testID={`watches-upgrade-impact-${item().watchId}`} class="gap-0.5">
                <View class="flex-row items-center gap-2">
                  <Text class="text-xs font-medium text-foreground flex-1">{item().title}</Text>
                  <Badge variant={IMPACT_BADGE_VARIANT[item().severity]}>{t(`watch.upgradeImpact.severity.${item().severity}`)}</Badge>
                </View>
                <Each of={item().reasons} key={(reason) => reason}>
                  {(reason) => (
                    <Text class="text-xs text-muted-foreground">{impactReasonText(item(), reason())}</Text>
                  )}
                </Each>
              </View>
            )}
          </Each>
        </View>
      </If>
      <If when={impact().totalWatches > 0 && impact().affectedCount === 0}>
        <Text testID="watches-upgrade-impact-none" class="text-xs text-muted-foreground">
          {tCount("watch.upgradeImpact.none", impact().totalWatches)}
        </Text>
      </If>
    </>
  );
}

/**
 * Settings › Connections (ADR-058 D5, ADR-059 D9, D10, D14; the plain-app P-Connect board). A connection is made once for
 * this computer; each Bot turns it on or off in its own settings. Cloudflare is one button: it runs Cloudflare's own
 * sign-in (`cf auth login`, device code) and shows its link, one-time code and a QR code for a phone, then sets up the
 * watch Worker by itself. No account id, token or command is asked for. Once connected, the row says who is signed in,
 * how many watches run and today's share of the free tier, and the watches are listed below with pause, resume and
 * remove; each press is the confirmation.
 */
export function ConnectorsPage() {
  const failure = () => {
    const error = watchView.error();
    return error === undefined ? null : bridgeErrorText(error);
  };
  return (
    <View testID="connectors-page" class="gap-6">
      <If when={failure()}>
        {(message) => (
          <View role="alert" testID="connectors-error" class="flex-row items-center gap-3">
            <Text class="flex-1 text-xs text-destructive">{t("connectors.unavailable", { error: message() })}</Text>
            <Button testID="connectors-retry" variant="outline" size="sm" loading={watchView.loading()} onPress={reloadWatchView}>
              {t("common.retry")}
            </Button>
          </View>
        )}
      </If>
      <If when={hostReady() && failure() === null && watchView() === undefined}>
        <Spinner label={t("connectors.loading")} />
      </If>
      <If when={watchView()}>
        {(view) => (
          <View testID="watches-section">
            <WatchesBody view={view()} />
          </View>
        )}
      </If>
    </View>
  );
}

/** One owner operation at a time; a refusal shows its code's message under the section. */
const busy = signal(false);
const failure = signal<string | null>(null);
/** The owner pressed Connect while signed out: once `cf` reports a sign-in, the Worker is set up without another press. */
const connectAfterSignIn = signal(false);
/** A first connect deploys the Worker and waits until Cloudflare serves its keys, which can take most of a minute. */
const connecting = signal(false);
/** The owner picked Disconnect in the ⋯ menu: the row's body asks once more before the Worker goes. */
const confirmingDisconnect = signal(false);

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
    reloadWatchView();
  }
}

/** ADR-052 D2: the typed secret leaves this page's state before it crosses the bridge to key custody. */
function saveCredential(name: string, typed: () => string, clear: () => void): void {
  if (typed().trim() === "") return;
  void run(() => submitSecret({ clearSecret: clear, buildPayload: () => ({ op: "watch_credential", credential: `source:${name}`, secret: typed() }) }));
}

const openCloudflare = (url: string) => openAllowedExternalUrl(url, CLOUDFLARE_LINK_ORIGINS);

const connect = (accountId: string) => {
  connectAfterSignIn.set(false);
  void run(async () => {
    connecting.set(true);
    try {
      await bridge.call("watch.connect", { accountId });
    } finally {
      connecting.set(false);
    }
  });
};

const startSignIn = () => {
  clearWatchAuth();
  connectAfterSignIn.set(true);
  void run(() => bridge.call("watch.login", { mode: "device-code" }));
};

function WatchesBody(props: { view: WatchView }) {
  const connection = () => props.view.connection;
  const connected = () => (connection().state === "connected" || connection().state === "upgrade_needed" ? (connection() as Connected) : null);
  const signInFailed = () => {
    const push = watchAuth();
    return push?.state === "failed" ? push.message : null;
  };
  // Once `cf` reports the sign-in the owner started here and Cloudflare names one account, set up the Worker right away.
  effect(() => {
    const auth = props.view.auth;
    if (!connectAfterSignIn() || connection().state !== "none" || auth.status !== "signed_in" || auth.accounts.length !== 1) return;
    const accountId = auth.accounts[0]!.id;
    untracked(() => connect(accountId));
  });
  return (
    <View class="gap-1">
      <CloudflareRow view={props.view} connected={connected()} />
      <If when={props.view.login.status === "challenge" ? props.view.login : null}>
        {(challenge) => <SignInPanel verificationUrl={challenge().verificationUrl} userCode={challenge().userCode} />}
      </If>
      <If when={props.view.login.status === "starting"}>
        <View testID="watches-signin-starting" class="pl-14 py-2">
          <Spinner label={t("watch.signIn.starting")} />
        </View>
      </If>
      <If when={connecting()}>
        <View testID="watches-connect-taking-effect" class="pl-14 py-2">
          <Spinner label={t("watch.connect.takingEffect")} />
        </View>
      </If>
      <If when={connection().state === "none" && props.view.auth.status === "signed_in" && props.view.auth.accounts.length > 1 ? props.view.auth : null}>
        {(auth) => <AccountChoice auth={auth()} />}
      </If>
      <If when={connection().state === "interrupted" ? connection() : null}>
        {(pending) => <InterruptedNotice scriptName={(pending() as Extract<WatchView["connection"], { state: "interrupted" }>).scriptName} workers={props.view.links.workers} />}
      </If>
      <If when={connected()}>
        {(current) => <ConnectedBody view={props.view} connection={current()} />}
      </If>
      <If when={failure() ?? signInFailed() ?? props.view.lastError?.message}>
        {(message) => (
          <ErrorText testID="watches-error" class="pt-1" message={message()} />
        )}
      </If>
    </View>
  );
}

/** The Cloudflare row: its mark, what it is for or what is connected, and the one action that fits now. */
function CloudflareRow(props: { view: WatchView; connected: Connected | null }) {
  const auth = () => props.view.auth;
  const signingIn = () => props.view.login.status !== "idle";
  const description = () => {
    const current = props.connected;
    if (auth().status === "cli_missing") return t("watch.row.cliMissing");
    if (current === null) return t("watch.row.benefit");
    const parts = [t("watch.row.connected")];
    const signedIn = auth().status === "signed_in" ? (auth() as SignedIn) : null;
    if (signedIn?.email !== undefined) parts.push(signedIn.email);
    const running = props.view.watches.filter((watch) => watch.state === "active").length;
    parts.push(tCount("watch.row.running", running));
    const pushWatches = props.view.usage.projected.pushWatchCount;
    if (pushWatches > 0) parts.push(tCount("watch.usage.pushWatches", pushWatches));
    const today = props.view.usage.today;
    if (today !== null) parts.push(t("watch.row.today", { share: percent(today.rowWrites / props.view.usage.freeTier.rowWritesPerDay) }));
    return parts.join(" · ");
  };
  const signedInAccounts = () => (auth().status === "signed_in" ? (auth() as SignedIn).accounts : []);
  const press = () => {
    if (auth().status === "signed_in" && signedInAccounts().length === 1) connect(signedInAccounts()[0]!.id);
    else if (auth().status !== "signed_in") startSignIn();
  };
  return (
    <View testID="watches-cloudflare" class="flex-row items-center gap-3 py-3">
      <View accessibilityElementsHidden class="size-10 items-center justify-center rounded-lg bg-primary">
        <Text class="text-sm font-semibold text-primary-foreground">CF</Text>
      </View>
      <View class="flex-1 min-w-0 gap-0.5">
        <Text class="text-sm font-medium text-foreground">{t("connectors.cloudflareTitle")}</Text>
        <Text testID="watches-cloudflare-description" class="text-xs text-muted-foreground">{description()}</Text>
      </View>
      <If when={auth().status === "cli_missing"}>
        <Button testID="watches-check-again" variant="outline" size="sm" loading={busy()} onPress={() => void run(() => bridge.call("watch.refresh", undefined))}>
          {t("watch.row.checkAgain")}
        </Button>
      </If>
      <If when={auth().status !== "cli_missing" && props.connected === null && props.view.connection.state === "none" && !signingIn()}>
        <Button testID="watches-connect" size="sm" loading={busy()} disabled={!hostReady() || signedInAccounts().length > 1} onPress={press}>
          {t("watch.row.connect")}
        </Button>
      </If>
      <If when={props.connected}>
        {(current) => (
          <View class="flex-row items-center gap-2">
            <Badge testID="watches-state" variant={current().state === "connected" ? "success" : "warning"}>
              {current().state === "connected" ? <Icon name="check" /> : null}
              {t(`watch.connection.${current().state}`)}
            </Badge>
            <If when={auth().status !== "signed_in" && !signingIn()}>
              <Button testID="watches-signin-again" variant="outline" size="sm" loading={busy()} onPress={startSignIn}>
                {t("watch.row.signInAgain")}
              </Button>
            </If>
            <DropdownMenu
              testID="watches-menu"
              align="end"
              trigger={
                <Button variant="ghost" testID="watches-more" size="icon-sm" loading={busy()} accessibilityLabel={t("watch.more")}>
                  <Icon name="ellipsis" />
                </Button>
              }
            >
              <DropdownMenuItem testID="watches-refresh" icon="refresh-cw" disabled={busy()} onSelect={() => void run(() => bridge.call("watch.refresh", undefined))}>
                {t("watch.refresh")}
              </DropdownMenuItem>
              <DropdownMenuItem testID="watches-rotate" icon="key-round" disabled={busy()} onSelect={() => void run(() => bridge.call("watch.rotateInboxKey", undefined))}>
                {t("watch.rotate")}
              </DropdownMenuItem>
              <DropdownMenuItem testID="watches-disconnect" icon="power" variant="destructive" disabled={busy()} onSelect={() => confirmingDisconnect.set(true)}>
                {t("watch.disconnect")}
              </DropdownMenuItem>
            </DropdownMenu>
          </View>
        )}
      </If>
    </View>
  );
}

/**
 * Cloudflare's sign-in while it waits for the owner (P-Connect board): the page opened by itself in the browser; for
 * when it did not, the link as a QR code for a phone, the one-time code, Open again and Cancel. The page fills itself
 * in once the sign-in finishes.
 */
function SignInPanel(props: { verificationUrl: string; userCode: string }) {
  const opened = signal<boolean | null>(null);
  const open = async () => opened.set(await openCloudflare(props.verificationUrl));
  // The browser opens by itself once per code, as the board says; a refusal leaves the QR code and Open again.
  effect(() => {
    const code = props.userCode;
    if (code === "") return;
    untracked(() => void open());
  });
  return (
    <View testID="watches-signin" class="flex-row flex-wrap items-start gap-4 rounded-lg bg-muted p-4">
      <QrCode testID="watches-signin-qr" text={props.verificationUrl} moduleSize={3} accessibilityLabel={t("watch.signIn.qr")} />
      <View class="flex-1 min-w-56 gap-2">
        <Text role="header" accessibilityLevel={3} class="text-sm font-semibold text-foreground">{t("watch.signIn.title")}</Text>
        <Text class="text-xs text-muted-foreground">{t("watch.signIn.hint")}</Text>
        <View selectable>
          <Text testID="watches-signin-code" class="text-2xl font-mono font-semibold text-foreground">{props.userCode}</Text>
        </View>
        <If when={opened() === false}>
          <Text role="alert" class="text-xs text-destructive">{t("watch.signIn.openFailed")}</Text>
        </If>
        <View class="flex-row flex-wrap gap-2">
          <Button testID="watches-signin-open" variant="outline" size="sm" onPress={() => void open()}>
            <Icon name="external-link" />
            {t("watch.signIn.openAgain")}
          </Button>
          <Button
            testID="watches-signin-cancel"
            variant="ghost"
            size="sm"
            onPress={() => {
              connectAfterSignIn.set(false);
              void run(() => bridge.call("watch.cancelLogin", undefined));
            }}
          >
            {t("common.cancel")}
          </Button>
        </View>
      </View>
    </View>
  );
}

/** Signed in to several Cloudflare accounts: the owner picks the one whose Worker runs the watches. */
function AccountChoice(props: { auth: SignedIn }) {
  const chosen = signal(props.auth.accounts[0]!.id);
  return (
    <View testID="watches-account" class="flex-row flex-wrap items-center gap-2 pl-14 pb-2">
      <Text class="text-xs text-muted-foreground">{t("watch.account.which")}</Text>
      <View class="min-w-56">
        <Select
          testID="watches-account-select"
          size="sm"
          accessibilityLabel={t("watch.account.which")}
          value={chosen()}
          items={props.auth.accounts.map((account) => ({ value: account.id, title: account.name ?? account.id }))}
          onValueChange={(value) => { if (value !== null) chosen.set(value); }}
        />
      </View>
      <Button testID="watches-account-connect" size="sm" loading={busy()} onPress={() => connect(chosen())}>
        {t("watch.row.connect")}
      </Button>
    </View>
  );
}

/** A setup that stopped half-way: the Worker may exist; once the owner deleted it (or it is not there), clear and retry. */
function InterruptedNotice(props: { scriptName: string; workers: string }) {
  return (
    <View testID="watches-interrupted" class="gap-2 pl-14 pb-2">
      <Alert variant="warning">
        <AlertTitle>{t("watch.connect.interrupted", { name: props.scriptName })}</AlertTitle>
      </Alert>
      <View class="flex-row flex-wrap gap-2">
        <Button testID="watches-interrupted-open" variant="outline" size="sm" onPress={() => void openCloudflare(props.workers)}>
          <Icon name="external-link" />
          {t("watch.openWorkers")}
        </Button>
        <Button testID="watches-clear" variant="ghost" size="sm" loading={busy()} onPress={() => void run(() => bridge.call("watch.disconnect", undefined))}>
          {t("watch.connect.interruptedClear")}
        </Button>
      </View>
    </View>
  );
}

/** Connected: an update when the Worker runs another template, data keys, the watches, usage, and Disconnect. */
function ConnectedBody(props: { view: WatchView; connection: Connected }) {
  return (
    <View class="gap-4 pl-14">
      <If when={props.connection.state === "upgrade_needed"}>
        <View testID="watches-upgrade-needed" class="gap-2">
          <Alert variant="warning">
            <AlertTitle>{t("watch.upgradeNeeded")}</AlertTitle>
          </Alert>
          <Text class="text-xs text-muted-foreground">{t("watch.upgradeDetail")}</Text>
          <If when={props.view.upgradeImpact}>
            {(impact) => <UpgradeImpactSection impact={impact()} />}
          </If>
          <View class="flex-row">
            <Button testID="watches-upgrade" size="sm" loading={busy()} onPress={() => void run(() => bridge.call("watch.upgradeTemplate", undefined))}>
              {t("watch.upgrade")}
            </Button>
          </View>
        </View>
      </If>
      <PushEndpointsList view={props.view} />
      <SecretsList view={props.view} />
      <WatchList view={props.view} />
      <If when={props.view.usage.projected.warn}>
        <Alert variant="warning" testID="watches-usage-warn">
          <AlertTitle>{t("watch.usage.warn")}</AlertTitle>
        </Alert>
      </If>
      <If when={confirmingDisconnect()}>
        <View testID="watches-disconnect-detail" role="alert" class="gap-2">
          <Text class="text-sm text-foreground">{t("watch.disconnectDetail")}</Text>
          <View class="flex-row flex-wrap items-center gap-2">
            <Button
              testID="watches-disconnect-confirm"
              variant="destructive"
              size="sm"
              loading={busy()}
              onPress={() => void run(() => bridge.call("watch.disconnect", undefined)).then(() => confirmingDisconnect.set(false))}
            >
              {t("watch.disconnectConfirm")}
            </Button>
            <Button testID="watches-disconnect-cancel" variant="ghost" size="sm" disabled={busy()} onPress={() => confirmingDisconnect.set(false)}>
              {t("common.cancel")}
            </Button>
            <Button testID="watches-disconnect-open" variant="ghost" size="sm" onPress={() => void openCloudflare(props.view.links.workers)}>
              <Icon name="external-link" />
              {t("watch.openWorkers")}
            </Button>
          </View>
        </View>
      </If>
    </View>
  );
}

/** Inbound webhook URLs for `signed_vendor_push` sources while connected (ADR-063 D2.3, O7). */
function PushEndpointsList(props: { view: WatchView }) {
  return (
    <If when={props.view.pushEndpoints.length > 0}>
      <View testID="watches-push-endpoints" class="gap-2">
        <Text role="header" accessibilityLevel={3} class="text-xs font-semibold text-muted-foreground">{t("watch.push.title")}</Text>
        <Each of={props.view.pushEndpoints} key={(endpoint) => endpoint.sourceId}>
          {(endpoint) => (
            <View testID={`watches-push-endpoint-${endpoint().sourceId}`} class="gap-0.5">
              <View class="flex-row items-center gap-2">
                <Text class="text-xs font-medium text-foreground flex-1">{endpoint().label}</Text>
                <Badge variant="outline">{endpoint().vendor}</Badge>
              </View>
              <View class="flex-row items-center gap-2">
                <View class="flex-1" selectable>
                  <Text testID={`watches-push-url-${endpoint().sourceId}`} class="text-xs font-mono text-muted-foreground">
                    {endpoint().url}
                  </Text>
                </View>
                <CopyButton text={endpoint().url} accessibilityLabel={t("watch.copyLink")} />
              </View>
            </View>
          )}
        </Each>
        <Text testID="watches-push-disclaimer" class="text-xs text-muted-foreground">{t("watch.pushDisclaimer")}</Text>
      </View>
    </If>
  );
}

/**
 * Data-source keys (ADR-059 D9, ADR-063 D2.3): missing → saved on this computer → written into the Worker, or deleted
 * after rotation. A value never comes back.
 */
function SecretsList(props: { view: WatchView }) {
  return (
    <If when={props.view.secrets.length > 0}>
      <View testID="watches-secrets" class="gap-2">
        <Text role="header" accessibilityLevel={3} class="text-xs font-semibold text-muted-foreground">{t("watch.secrets.title")}</Text>
        <Each of={props.view.secrets} key={(secret) => secret.name}>
          {(secret) => <SecretRow name={secret().name} state={secret().state} optional={secret().optional === true} />}
        </Each>
      </View>
    </If>
  );
}

function SecretRow(props: { name: string; state: "in_worker" | "in_custody" | "missing"; optional: boolean }) {
  const typed = signal("");
  return (
    <View testID={`watches-secret-${props.name}`} class="gap-1">
      <View class="flex-row items-center gap-2">
        <Text class="text-xs font-medium text-foreground flex-1">{props.name}</Text>
        <If when={props.optional}>
          <Badge variant="outline">{t("watch.secret.optional")}</Badge>
        </If>
        <Badge variant={props.state === "in_worker" ? "success" : props.state === "in_custody" ? "secondary" : "outline"}>{t(`watch.secret.${props.state}`)}</Badge>
      </View>
      <If when={props.state === "missing"}>
        <View class="flex-row gap-2 items-center">
          <View class="flex-1">
            <Input
              testID={`watches-secret-input-${props.name}`}
              size="sm"
              value={typed()}
              disabled={busy()}
              accessibilityLabel={props.name}
              placeholder={props.name}
              onChange={(e) => typed.set(e.value)}
              onSubmit={() => saveCredential(props.name, typed, () => typed.set(""))}
              type="password"
            />
          </View>
          <Button
            testID={`watches-secret-save-${props.name}`}
            variant="secondary"
            size="sm"
            loading={busy()}
            onPress={() => saveCredential(props.name, typed, () => typed.set(""))}
          >
            {t("watch.saveKey")}
          </Button>
        </View>
      </If>
      <If when={props.state === "in_custody"}>
        <View class="flex-row">
          <Button
            testID={`watches-secret-put-${props.name}`}
            variant="secondary"
            size="sm"
            loading={busy()}
            onPress={() => void run(() => bridge.call("watch.putSecret", { name: props.name }))}
          >
            {t("watch.secret.put")}
          </Button>
        </View>
      </If>
      <If when={props.state === "in_worker"}>
        <View class="flex-row">
          <Button
            testID={`watches-secret-delete-${props.name}`}
            variant="ghost"
            size="sm"
            loading={busy()}
            onPress={() => void run(() => bridge.call("watch.deleteSecret", { name: props.name }))}
          >
            {t("watch.secret.delete")}
          </Button>
        </View>
      </If>
    </View>
  );
}

const percent = (share: number) => formatNumber(share, { style: "percent", maximumFractionDigits: 1 });

function WatchList(props: { view: WatchView }) {
  return (
    <View testID="watches-list" class="gap-2">
      <Text role="header" accessibilityLevel={3} class="text-xs font-semibold text-muted-foreground">
        {t("watch.heading")}
      </Text>
      <If when={props.view.watches.some((watch) => watch.restoring)}>
        <Alert variant="warning" testID="watches-restoring">
          <AlertTitle>{t("watch.restoring")}</AlertTitle>
        </Alert>
        <View class="flex-row">
          <Button testID="watches-restore" variant="secondary" size="sm" loading={busy()} onPress={() => void run(() => bridge.call("watch.restoreWatches", undefined))}>
            {t("watch.restore")}
          </Button>
        </View>
      </If>
      <If when={props.view.watches.length > 0} else={<Text class="text-xs text-muted-foreground">{t("watch.empty")}</Text>}>
        <View class="gap-0">
          <Each of={props.view.watches} key={(watch) => watch.id}>
            {(watch) => <WatchRow watch={watch()} />}
          </Each>
        </View>
      </If>
    </View>
  );
}

function WatchRow(props: { watch: WatchRowView }) {
  const confirmingRemove = signal(false);
  const watch = () => props.watch;
  const set = (state: "active" | "paused" | "removed") => void run(() => bridge.call("watch.setState", { watchId: watch().id, state }));
  const health = () => (watch().restoring ? t("watch.state.restoring") : watch().state === "paused" ? t("watch.state.paused") : watch().health === null ? t("watch.health.unknown") : t(`watch.health.${watch().health}`));
  const line = () => [
    watch().lastCheckedAt === null
      ? t("watch.neverChecked")
      : t("watch.lastCheck", {
        time: formatDate(watch().lastCheckedAt!),
        value: watch().lastValue === null ? "–" : `${formatNumber(watch().lastValue!)}${watch().unit ? ` ${watch().unit}` : ""}`,
      }),
    t("connectors.watchBot", { bot: botName(watch().botId) ?? t("connectors.archivedBot") }),
    tCount("watch.hits", watch().hitTurns),
  ].join(" · ");
  return (
    <View testID={`watch-${watch().id}`} class="flex-row items-center gap-3 border-b border-border py-2.5">
      <View class="flex-1 min-w-0 gap-0.5">
        <View class="flex-row items-center gap-2">
          <Text class="text-sm font-medium text-foreground shrink">{watch().title}</Text>
          <Badge variant={!watch().restoring && watch().state === "active" && (watch().health ?? "ok") === "ok" ? "success" : "warning"}>{health()}</Badge>
        </View>
        <Text testID={`watch-${watch().id}-checked`} class="text-xs text-muted-foreground">{line()}</Text>
        <If when={watch().nextCheckAt}>
          {(next) => <Text class="text-xs text-muted-foreground">{t("watch.nextCheck", { time: formatDate(next()) })}</Text>}
        </If>
      </View>
      <If
        when={watch().state === "active"}
        else={<Button testID={`watch-${watch().id}-resume`} variant="ghost" size="sm" loading={busy()} onPress={() => set("active")}>{t("watch.resume")}</Button>}
      >
        <Button testID={`watch-${watch().id}-pause`} variant="ghost" size="sm" loading={busy()} onPress={() => set("paused")}>{t("watch.pause")}</Button>
      </If>
      <If
        when={confirmingRemove()}
        else={<Button testID={`watch-${watch().id}-remove`} variant="ghost" size="sm" onPress={() => confirmingRemove.set(true)}>{t("watch.remove")}</Button>}
      >
        <Button testID={`watch-${watch().id}-remove-confirm`} variant="destructive" size="sm" loading={busy()} onPress={() => set("removed")}>
          {t("watch.removeConfirm")}
        </Button>
      </If>
    </View>
  );
}
