import { formatDate, formatListTime, formatNumber, t } from "../../i18n.ts";
import { resource, signal, Text, View } from "nsh";
import { bridge, toBridgeCallError } from "../../bridge.ts";
import { openAllowedExternalUrl } from "../../links.ts";
import { bridgeErrorText } from "../../statusCopy.ts";
import { connectView, hostReady, reloadConnectView, stateHintCount } from "../../store.ts";
import type {
  InboundMcpCallLogEntry,
  InboundMcpKeyView,
  InboundMcpView,
  ProductAccountView,
} from "../../../../src/bridge/domains/connect.ts";
import type { McpTestResult } from "../../../../src/host/connect/types.ts";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Card,
  Checkbox,
  Dialog,
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldLabel,
  Icon,
  Input,
  QrCode,
  Spinner,
  Switch,
  showAlertDialog,
} from "../../ui/index.ts";
import { CopyButton } from "../../components/index.ts";
import { PageIntro, Row, Section } from "./SettingsLayout.tsx";

type AccountStatus = ProductAccountView["status"];
type Refusal = { readonly ok: false; readonly code: string; readonly message: string };

const isRefusal = (value: unknown): value is Refusal =>
  typeof value === "object" && value !== null && (value as { ok?: unknown }).ok === false;

/** One Connect mutation at a time; a refusal or failure shows under the section it came from. */
function createCommand() {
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

/**
 * Settings › Connect apps (ADR-065 D2): the product account this build signs in to (device approval in the browser, so
 * no password or token enters the app) and the MCP server other apps on this computer use, with keys shown once and a
 * log of their calls. Each part shows only when the build has it; a build with neither has no such page.
 */
export function ConnectAppsPage() {
  const failure = () => {
    const error = connectView.error();
    return error === undefined ? null : bridgeErrorText(error);
  };
  return (
    <View testID="connect-page" class="gap-6">
      <PageIntro text={hostReady() ? t("connect.intro") : t("settings.wait")} />
      <If when={failure()}>
        {(message) => (
          <View role="alert" testID="connect-error" class="flex-row items-center gap-3">
            <Text class="flex-1 text-xs text-destructive">{t("connect.unavailable", { error: message() })}</Text>
            <Button testID="connect-retry" variant="outline" size="sm" loading={connectView.loading()} onPress={reloadConnectView}>
              {t("common.retry")}
            </Button>
          </View>
        )}
      </If>
      <If when={hostReady() && failure() === null && connectView() === undefined}>
        <Spinner label={t("connect.loading")} />
      </If>
      <If when={connectView()?.account}>
        {(account) => <AccountSection account={account()} />}
      </If>
      <If when={connectView()?.inboundMcp}>
        {(mcp) => <InboundMcpSection mcp={mcp()} />}
      </If>
    </View>
  );
}

const accountCommand = createCommand();

const RELAY_BADGE = {
  connected: "success",
  reconnecting: "warning",
  offline: "destructive",
} as const;

function AccountSection(props: { account: ProductAccountView }) {
  const label = () => props.account.label;
  const status = () => props.account.status;
  return (
    <Section testID="connect-account" title={t("connect.account.title", { product: label() })} kind="card">
      <View class="gap-3">
        <AccountBody label={label()} status={status()} />
        <If when={accountCommand.error()}>
          {(message) => <Text role="alert" testID="connect-account-error" class="text-xs text-destructive">{message()}</Text>}
        </If>
      </View>
    </Section>
  );
}

function AccountBody(props: { label: string; status: AccountStatus }) {
  const start = () => void accountCommand.run(() => bridge.call("connect.accountStart", undefined));
  return (
    <>
      <If when={props.status.state === "disconnected" ? props.status : null}>
        {(state) => (
          <View testID="connect-account-disconnected" class="gap-3">
            <Text class="text-sm text-muted-foreground">{t("connect.account.benefit", { product: props.label })}</Text>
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
            <View class="flex-row flex-wrap items-center gap-2">
              <Text class="flex-1 min-w-40 text-sm font-medium text-foreground">
                {state().accountLabel ?? t("connect.account.signedIn")}
              </Text>
              <Badge
                testID="connect-account-relay"
                variant={RELAY_BADGE[state().relayState]}
                accessibilityLabel={t(`connect.relay.${state().relayState}`)}
              >
                {t(`connect.relay.${state().relayState}`)}
              </Badge>
            </View>
            <Text class="text-xs text-muted-foreground">
              {state().deviceLabel === undefined
                ? t("connect.account.paired", { date: formatDate(state().pairedAt) })
                : t("connect.account.pairedAs", { device: state().deviceLabel ?? "", date: formatDate(state().pairedAt) })}
            </Text>
            <Text class="text-xs text-muted-foreground">{t("connect.account.cloudRules", { product: props.label })}</Text>
            <If when={state().lastError}>
              {(error) => (
                <Alert variant="warning" testID="connect-account-last-error">
                  <AlertTitle>{t("connect.account.lastError")}</AlertTitle>
                  <AlertDescription>{error().message}</AlertDescription>
                </Alert>
              )}
            </If>
            <View class="flex-row flex-wrap gap-2">
              <Button
                testID="connect-account-refresh"
                variant="outline"
                size="sm"
                loading={accountCommand.busy()}
                onPress={() => void accountCommand.run(() => bridge.call("connect.accountRefresh", undefined))}
              >
                {t("common.checkAgain")}
              </Button>
              <Button testID="connect-account-sign-out" variant="ghost" size="sm" disabled={accountCommand.busy()} onPress={() => void signOut(props.label)}>
                {t("connect.account.signOut")}
              </Button>
            </View>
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

const mcpCommand = createCommand();

function InboundMcpSection(props: { mcp: InboundMcpView }) {
  const creating = signal(false);
  const activeKeys = () => props.mcp.keys.filter((key) => key.revokedAt === null);
  const revokedKeys = () => props.mcp.keys.filter((key) => key.revokedAt !== null);
  return (
    <>
      <Section
        testID="connect-mcp"
        title={t("connect.mcp.title")}
        help={[t("connect.mcp.help")]}
      >
        <Row label={t("connect.mcp.enable")} description={t("connect.mcp.enableDetail")}>
          <Switch
            testID="connect-mcp-enabled"
            checked={props.mcp.enabled}
            disabled={mcpCommand.busy()}
            accessibilityLabel={t("connect.mcp.enable")}
            onChange={(enabled) => void mcpCommand.run(() => bridge.call("connect.mcpSetEnabled", { enabled }))}
          />
        </Row>
        <If when={props.mcp.enabled}>
          <If when={props.mcp.endpointUrl}>
            {(url) => (
              <Row label={t("connect.mcp.http")} description={t("connect.mcp.httpDetail")} start>
                <View class="flex-row items-center gap-2 min-w-0">
                  <View selectable>
                    <Text testID="connect-mcp-endpoint" class="text-xs font-mono text-foreground">{url()}</Text>
                  </View>
                  <CopyButton text={url()} accessibilityLabel={t("connect.mcp.copyEndpoint")} />
                </View>
              </Row>
            )}
          </If>
          <Row
            label={t("connect.mcp.stdio")}
            description={t("connect.mcp.stdioDetail", { variable: props.mcp.stdio.envVarName })}
            start
          >
            <View class="flex-row items-center gap-2 min-w-0">
              <View selectable class="min-w-0 flex-1">
                <Text testID="connect-mcp-stdio" class="text-xs font-mono text-foreground">{stdioLine(props.mcp)}</Text>
              </View>
              <CopyButton text={stdioLine(props.mcp)} accessibilityLabel={t("connect.mcp.copyCommand")} />
            </View>
          </Row>
          <McpTestRow />
        </If>
        <If when={mcpCommand.error()}>
          {(message) => (
            <Row>
              <Text role="alert" testID="connect-mcp-error" class="flex-1 text-xs text-destructive">{message()}</Text>
            </Row>
          )}
        </If>
      </Section>

      <Section
        testID="connect-mcp-keys"
        title={t("connect.keys.title")}
        help={[t("connect.keys.help")]}
        trailing={
          <Button testID="connect-key-new" variant="outline" size="sm" disabled={mcpCommand.busy()} onPress={() => creating.set(true)}>
            <Icon name="plus" />
            {t("connect.keys.new")}
          </Button>
        }
      >
        <If when={props.mcp.keys.length === 0}>
          <Row>
            <Text testID="connect-keys-none" class="flex-1 text-xs text-muted-foreground">{t("connect.keys.none")}</Text>
          </Row>
        </If>
        <Each of={activeKeys()} key={(key) => key.keyId}>
          {(key) => <KeyRow mcp={props.mcp} keyView={key()} />}
        </Each>
        <Each of={revokedKeys()} key={(key) => key.keyId}>
          {(key) => <KeyRow mcp={props.mcp} keyView={key()} />}
        </Each>
      </Section>

      <CallLog mcp={props.mcp} />

      <NewKeyDialog mcp={props.mcp} open={creating()} onClose={() => creating.set(false)} />
    </>
  );
}

const quote = (part: string) => (/^[\w@%+=:,./-]+$/.test(part) ? part : `'${part.replaceAll("'", "'\\''")}'`);
const stdioLine = (mcp: InboundMcpView) => [mcp.stdio.command, ...mcp.stdio.args].map(quote).join(" ");

function scopeLabel(mcp: InboundMcpView, scope: string): string {
  return mcp.scopes.find((spec) => spec.id === scope)?.label ?? scope;
}

function McpTestRow() {
  const result = signal<McpTestResult | null>(null);
  const testing = signal(false);
  const test = async () => {
    testing.set(true);
    try {
      result.set(await bridge.call("connect.mcpTest", undefined));
    } catch (error) {
      result.set({ ok: false, code: "mcp_unavailable", message: toBridgeCallError(error).message, latencyMs: 0 });
    } finally {
      testing.set(false);
    }
  };
  return (
    <Row label={t("connect.mcp.test")} description={t("connect.mcp.testDetail")}>
      <View class="flex-row flex-wrap items-center gap-2">
        <If when={result()}>
          {(shown) => (
            <Badge
              testID="connect-mcp-test-result"
              variant={shown().ok ? "success" : "destructive"}
              accessibilityLabel={testText(shown())}
            >
              {testText(shown())}
            </Badge>
          )}
        </If>
        <Button testID="connect-mcp-test" variant="outline" size="sm" loading={testing()} onPress={() => void test()}>
          {t("connect.mcp.testRun")}
        </Button>
      </View>
    </Row>
  );
}

function testText(result: McpTestResult): string {
  return result.ok
    ? t("connect.mcp.testOk", { tools: formatNumber(result.toolCount), ms: formatNumber(result.latencyMs) })
    : t("connect.mcp.testFailed", { error: result.message });
}

function KeyRow(props: { mcp: InboundMcpView; keyView: InboundMcpKeyView }) {
  const key = () => props.keyView;
  const revoked = () => key().revokedAt !== null;
  const revoke = async () => {
    const answer = await showAlertDialog({
      title: t("connect.keys.revokeTitle", { name: key().name }),
      description: t("connect.keys.revokeDetail"),
      actions: [
        { label: t("common.cancel"), role: "cancel", id: "cancel" },
        { label: t("connect.keys.revoke"), role: "destructive", id: "revoke" },
      ],
      closeOnEscape: true,
    });
    if (answer.action === "revoke") await mcpCommand.run(() => bridge.call("connect.mcpRevokeKey", { keyId: key().keyId }));
  };
  const used = () => {
    const at = key().lastUsedAt;
    return at === null ? t("connect.keys.neverUsed") : t("connect.keys.lastUsed", { time: formatListTime(at) });
  };
  return (
    <Row testID={`connect-key-${key().keyId}`}>
      <View class="flex-1 min-w-40 gap-1">
        <View class="flex-row flex-wrap items-center gap-2">
          <Icon name="key-round" class={revoked() ? "text-muted-foreground" : "text-foreground"} />
          <Text class={revoked() ? "text-sm text-muted-foreground" : "text-sm text-foreground"}>{key().name}</Text>
          <If when={revoked()}>
            <Badge variant="outline" accessibilityLabel={t("connect.keys.revoked")}>{t("connect.keys.revoked")}</Badge>
          </If>
        </View>
        <Text class="text-xs text-muted-foreground">
          {key().scopes.map((scope) => scopeLabel(props.mcp, scope)).join(" · ")}
        </Text>
        <Text class="text-xs text-muted-foreground">
          {revoked()
            ? t("connect.keys.revokedAt", { time: formatListTime(key().revokedAt ?? 0) })
            : t("connect.keys.created", { time: formatListTime(key().createdAt), used: used() })}
        </Text>
      </View>
      <If when={!revoked()}>
        <Button testID={`connect-key-revoke-${key().keyId}`} variant="ghost" size="sm" disabled={mcpCommand.busy()} onPress={() => void revoke()}>
          {t("connect.keys.revoke")}
        </Button>
      </If>
    </Row>
  );
}

/**
 * New key (ADR-065 D2b): a name and its scopes; the Host answers with the key once. It shows here, selectable with a
 * Copy button, until Done: the Host keeps only its hash, so it cannot be shown again.
 */
function NewKeyDialog(props: { mcp: InboundMcpView; open: boolean; onClose: () => void }) {
  const name = signal("");
  const scopes = signal<ReadonlySet<string>>(new Set());
  const secret = signal<string | null>(null);
  const error = signal<string | null>(null);
  const busy = signal(false);
  const reset = () => {
    name.set("");
    scopes.set(new Set(props.mcp.scopes.filter((scope) => scope.defaultSelected === true).map((scope) => scope.id)));
    secret.set(null);
    error.set(null);
  };
  reset();
  const close = () => {
    if (busy()) return;
    reset();
    props.onClose();
  };
  const toggle = (scope: string, on: boolean) => {
    const next = new Set(scopes());
    if (on) next.add(scope);
    else next.delete(scope);
    scopes.set(next);
  };
  const ready = () => name().trim() !== "" && scopes().size > 0 && !busy();
  const create = async () => {
    if (!ready()) return;
    busy.set(true);
    error.set(null);
    try {
      const created = await bridge.call("connect.mcpCreateKey", { name: name().trim(), scopes: [...scopes()] });
      secret.set(created.secretOnce);
    } catch (failure) {
      error.set(toBridgeCallError(failure).message);
    } finally {
      busy.set(false);
      reloadConnectView();
    }
  };
  return (
    <Dialog testID="connect-key-dialog" open={props.open} onOpenChange={(open) => !open && close()} closeOnBackdropPress={false}>
      <DialogHeader>
        <DialogTitle>{secret() === null ? t("connect.keys.newTitle") : t("connect.keys.createdTitle")}</DialogTitle>
        <DialogDescription>{secret() === null ? t("connect.keys.newDetail") : t("connect.keys.createdDetail")}</DialogDescription>
      </DialogHeader>
      <DialogBody class="gap-4">
        <If
          when={secret()}
          else={
            <>
              <Field>
                <FieldLabel>{t("connect.keys.name")}</FieldLabel>
                <Input
                  testID="connect-key-name"
                  value={name()}
                  maxLength={64}
                  placeholder={t("connect.keys.namePlaceholder")}
                  accessibilityLabel={t("connect.keys.name")}
                  onChange={(event) => name.set(event.value)}
                />
              </Field>
              <View class="gap-2" role="group" accessibilityLabel={t("connect.keys.scopes")}>
                <Text class="text-sm font-medium text-foreground">{t("connect.keys.scopes")}</Text>
                <Each of={props.mcp.scopes} key={(scope) => scope.id}>
                  {(scope) => (
                    <View class="flex-row items-start gap-3">
                      <Checkbox
                        testID={`connect-key-scope-${scope().id}`}
                        checked={scopes().has(scope().id)}
                        accessibilityLabel={scope().label}
                        onChange={(on) => toggle(scope().id, on)}
                      />
                      <View class="flex-1 gap-0.5">
                        <Text class="text-sm text-foreground">{scope().label}</Text>
                        <Text class="text-xs text-muted-foreground">{scope().description}</Text>
                      </View>
                    </View>
                  )}
                </Each>
              </View>
              <If when={error()}>
                {(message) => <Text role="alert" testID="connect-key-error" class="text-xs text-destructive">{message()}</Text>}
              </If>
            </>
          }
        >
          {(shown) => (
            <Card size="xs" variant="warning" class="gap-2">
              <View class="flex-row items-center gap-2">
                <View selectable class="flex-1 min-w-0">
                  <Text testID="connect-key-secret" class="text-xs font-mono text-foreground">{shown()}</Text>
                </View>
                <CopyButton text={shown()} accessibilityLabel={t("connect.keys.copy")} />
              </View>
              <Text class="text-xs text-muted-foreground">{t("connect.keys.once")}</Text>
            </Card>
          )}
        </If>
      </DialogBody>
      <DialogFooter>
        <View class="flex-row flex-wrap items-center gap-2">
          <If
            when={secret() === null}
            else={
              <Button testID="connect-key-done" onPress={close}>
                {t("common.done")}
              </Button>
            }
          >
            <Button testID="connect-key-cancel" variant="outline" disabled={busy()} onPress={close}>
              {t("common.cancel")}
            </Button>
            <Button testID="connect-key-create" loading={busy()} disabled={!ready()} onPress={() => void create()}>
              {t("connect.keys.create")}
            </Button>
          </If>
        </View>
      </DialogFooter>
    </Dialog>
  );
}

const OUTCOME_BADGE: Readonly<Record<InboundMcpCallLogEntry["outcome"], "success" | "warning" | "destructive" | "outline">> = {
  ok: "success",
  unauthorized: "destructive",
  forbidden: "destructive",
  invalid_params: "warning",
  tool_error: "warning",
  rate_limited: "warning",
  cancelled: "outline",
  unavailable: "destructive",
};

const LOG_PAGE = 20;

/**
 * The call log (ADR-065 D2b): metadata only, newest first, read again when the Host says something changed (a new
 * call bumps `recentCallsCount`). More loads the next page before the oldest row shown.
 */
function CallLog(props: { mcp: InboundMcpView }) {
  // Every row loaded so far, newest first. A refresh puts the newest page on top and keeps the older pages when the two
  // meet (ids are sequential); after a gap it starts again from the newest page.
  const loaded = signal<readonly InboundMcpCallLogEntry[]>([]);
  const exhausted = signal(false);
  const loadingMore = signal(false);
  const latest = resource(
    () => (hostReady() ? { tick: stateHintCount(), count: props.mcp.recentCallsCount } : false),
    async () => {
      const page = await bridge.call("connect.mcpCallLog", { limit: LOG_PAGE });
      const previous = loaded();
      const oldestNew = page.at(-1);
      const meets = previous.length > 0 && (oldestNew === undefined || oldestNew.id <= previous[0]!.id + 1);
      if (meets) {
        const newestOld = previous[0]!.id;
        loaded.set([...page.filter((row) => row.id > newestOld), ...previous]);
      } else {
        loaded.set(page);
        exhausted.set(page.length < LOG_PAGE);
      }
      return page;
    },
  );
  const rows = () => loaded();
  const more = async () => {
    const last = rows().at(-1);
    if (last === undefined || loadingMore()) return;
    loadingMore.set(true);
    try {
      const page = await bridge.call("connect.mcpCallLog", { limit: LOG_PAGE, beforeId: last.id });
      // A refresh that restarted the list meanwhile makes this page stale.
      if (loaded().at(-1)?.id !== last.id) return;
      loaded.set([...loaded(), ...page]);
      exhausted.set(page.length < LOG_PAGE);
    } finally {
      loadingMore.set(false);
    }
  };
  const failure = () => {
    const error = latest.error();
    return error === undefined ? null : bridgeErrorText(error);
  };
  return (
    <Section testID="connect-mcp-log" title={t("connect.log.title")} help={[t("connect.log.help")]}>
      <If when={failure()}>
        {(message) => (
          <Row>
            <Text role="alert" class="flex-1 text-xs text-destructive">{t("connect.log.error", { error: message() })}</Text>
          </Row>
        )}
      </If>
      <If when={latest() !== undefined && rows().length === 0}>
        <Row>
          <Text testID="connect-log-none" class="flex-1 text-xs text-muted-foreground">{t("connect.log.none")}</Text>
        </Row>
      </If>
      <Each of={rows()} key={(row) => row.id}>
        {(row) => <CallRow row={row()} />}
      </Each>
      <If when={rows().length > 0 && !exhausted()}>
        <Row>
          <Button testID="connect-log-more" variant="ghost" size="sm" loading={loadingMore()} onPress={() => void more()}>
            {t("connect.log.more")}
          </Button>
        </Row>
      </If>
    </Section>
  );
}

function CallRow(props: { row: InboundMcpCallLogEntry }) {
  const what = () => (props.row.method === "tools/call" && props.row.toolName !== null ? props.row.toolName : props.row.method);
  const who = () => props.row.keyName ?? t("connect.log.noKey");
  return (
    <Row testID={`connect-log-${props.row.id}`}>
      <View class="flex-1 min-w-40 gap-0.5">
        <Text class="text-sm font-mono text-foreground">{what()}</Text>
        <Text class="text-xs text-muted-foreground">
          {t("connect.log.meta", {
            key: who(),
            transport: t(`connect.log.transport.${props.row.transport}`),
            time: formatListTime(props.row.at),
            ms: formatNumber(props.row.durationMs),
          })}
        </Text>
      </View>
      <Badge variant={OUTCOME_BADGE[props.row.outcome]} accessibilityLabel={t(`connect.log.outcome.${props.row.outcome}`)}>
        {t(`connect.log.outcome.${props.row.outcome}`)}
      </Badge>
    </Row>
  );
}
