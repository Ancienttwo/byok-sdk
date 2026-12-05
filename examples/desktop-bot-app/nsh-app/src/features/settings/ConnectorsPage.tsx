import { formatDate, formatNumber, t, tCount } from "../../i18n.ts";
import { signal, Text, View } from "nsh";
import { bridge, submitSecret, toBridgeCallError } from "../../bridge.ts";
import { bridgeErrorText } from "../../statusCopy.ts";
import { botName, hostReady, reloadWatchView, watchView } from "../../store.ts";
import { Badge, Button, captionTextClass, CopyButton, cx, Empty, Input, Notice, Spinner, Surface } from "../../ui/index.ts";
import type { WatchRowView, WatchView } from "../../../../src/bridge/domains/watch.ts";
import type { WatchCredential } from "../../../../src/watch/custody/protocol.ts";
import { PageIntro, Section } from "./SettingsLayout.tsx";

/**
 * Settings › Connectors (ADR-059 D9, D10, D14). A connector is connected once for this device, here; each Bot's Profile
 * only turns it on or off for that Bot. Cloudflare: the owner connects their own account (tokens and data keys go through
 * key custody only, never through this page's state once submitted), sees every Bot's watches with their last check and
 * hits, and pauses, resumes or removes one; each press is the confirmation. The usage disclaimer sits under the heading.
 */
export function ConnectorsPage() {
  const failure = () => {
    const error = watchView.error();
    return error === undefined ? null : bridgeErrorText(error);
  };
  return (
    <View testID="connectors-page" class="gap-6">
      <PageIntro text={hostReady() ? t("connectors.intro") : t("settings.wait")} />
      <If when={failure()}>
        {(message) => (
          <View role="alert" testID="connectors-error" class="flex-row items-center gap-3">
            <Text class={cx(captionTextClass(), "flex-1 text-destructive")}>{t("connectors.unavailable", { error: message() })}</Text>
            <Button testID="connectors-retry" variant="outline" size="sm" loading={watchView.loading()} onPress={reloadWatchView}>
              {t("common.retry")}
            </Button>
          </View>
        )}
      </If>
      <If when={hostReady() && failure() === null && watchView() === undefined}>
        <Spinner label={t("connectors.loading")} />
      </If>
      <If when={watchView() === null}>
        <View testID="connectors-none"><Empty title={t("connectors.none")} /></View>
      </If>
      <If when={watchView()}>
        {(view) => (
          <Section testID="watches-section" title={t("connectors.cloudflare")} kind="bare">
            <Text testID="watches-disclaimer" class={cx(captionTextClass(), "text-muted-foreground")}>{t("watch.disclaimer")}</Text>
            <WatchesBody view={view()} />
          </Section>
        )}
      </If>
    </View>
  );
}

/** One owner operation at a time; a refusal shows its code's message under the section. */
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
    reloadWatchView();
  }
}

/** ADR-052 D2: the typed secret leaves this page's state before it crosses the bridge to key custody. */
function saveCredential(credential: WatchCredential, typed: () => string, clear: () => void): void {
  if (typed().trim() === "") return;
  void run(() => submitSecret({ clearSecret: clear, buildPayload: () => ({ op: "watch_credential", credential, secret: typed() }) }));
}

function WatchesBody(props: { view: WatchView }) {
  const connection = () => props.view.connection;
  return (
    <View class="gap-2">
      <If when={connection().state === "none" || connection().state === "interrupted"} else={<ConnectedCard view={props.view} />}>
        <ConnectCard view={props.view} />
      </If>
      <If when={connection().state === "connected" || connection().state === "upgrade_needed"}>
        <SecretsCard view={props.view} />
        <UsageCard view={props.view} />
        <WatchList view={props.view} />
      </If>
      <If when={failure() ?? props.view.lastError?.message}>
        {(message) => (
          <Text role="alert" testID="watches-error" class={cx(captionTextClass(), "px-1 text-destructive")}>{message()}</Text>
        )}
      </If>
    </View>
  );
}

/** The connect card (ADR-058 D7): the account id, the one-time Admin token, then Connect. */
function ConnectCard(props: { view: WatchView }) {
  const accountId = signal("");
  const adminToken = signal("");
  const interrupted = () => props.view.connection.state === "interrupted";
  const ready = () => /^[0-9a-f]{32}$/.test(accountId().trim()) && props.view.credentials.adminToken;
  return (
    <Surface testID="watches-connect" class="px-3 py-2.5 gap-2">
      <Text class="text-sm font-medium text-foreground">{t("watch.connect.title")}</Text>
      <Text class={cx(captionTextClass(), "text-muted-foreground")}>{t("watch.connect.benefit")}</Text>
      <Text class={cx(captionTextClass(), "text-muted-foreground")}>{t("watch.connect.scope")}</Text>
      <If when={props.view.connection.state === "interrupted" ? props.view.connection : null}>
        {(pending) => (
          <View class="gap-1.5">
            <Notice tone="warning" title={t("watch.connect.interrupted", { name: pending().scriptName })} testID="watches-interrupted" />
            <View class="flex-row items-center gap-2">
              <View class="flex-1" selectable><Text testID="watches-interrupted-script" class={cx(captionTextClass(), "font-medium text-foreground")}>{pending().scriptName}</Text></View>
              <CopyButton text={pending().scriptName} accessibilityLabel={t("watch.copyName")} />
            </View>
            <View class="flex-row items-center gap-2">
              <View class="flex-1" selectable><Text class={cx(captionTextClass(), "text-muted-foreground")}>{props.view.links.workers}</Text></View>
              <CopyButton text={props.view.links.workers} accessibilityLabel={t("watch.copyLink")} />
            </View>
            <Button testID="watches-clear" variant="outline" size="sm" loading={busy()} onPress={() => void run(() => bridge.call("watch.disconnect", undefined))}>
              {t("watch.connect.interruptedClear")}
            </Button>
          </View>
        )}
      </If>
      <If when={!interrupted()}>
        <Input
          testID="watches-account"
          size="sm"
          value={accountId()}
          placeholder={t("watch.connect.accountPlaceholder")}
          accessibilityLabel={t("watch.connect.account")}
          onChange={(e) => accountId.set(e.value)}
        />
        <If
          when={props.view.credentials.adminToken}
          else={
            <View class="flex-row gap-2 items-center">
              <View class="flex-1">
                <Input
                  testID="watches-admin-token"
                  size="sm"
                  variant="masked"
                  value={adminToken()}
                  disabled={busy()}
                  accessibilityLabel={t("watch.connect.adminToken")}
                  placeholder={t("watch.connect.adminToken")}
                  onChange={(e) => adminToken.set(e.value)}
                  onSubmit={() => saveCredential("cloudflare_admin_token", adminToken, () => adminToken.set(""))}
                />
              </View>
              <Button testID="watches-admin-save" variant="secondary" size="sm" loading={busy()}
                onPress={() => saveCredential("cloudflare_admin_token", adminToken, () => adminToken.set(""))}>
                {t("watch.saveKey")}
              </Button>
            </View>
          }
        >
          <Text testID="watches-admin-saved" class={cx(captionTextClass(), "text-muted-foreground")}>{t("watch.connect.adminSaved")}</Text>
        </If>
        <Button testID="watches-connect-button" size="sm" disabled={!ready()} loading={busy()}
          onPress={() => void run(() => bridge.call("watch.connect", { accountId: accountId().trim() }))}>
          {t("watch.connect.button")}
        </Button>
      </If>
    </Surface>
  );
}

/** The connected Worker: the Editor token, the inbox key and disconnect, with the dashboard pages it does not touch. */
function ConnectedCard(props: { view: WatchView }) {
  const editorToken = signal("");
  const confirmingDisconnect = signal(false);
  const connection = () => props.view.connection as Extract<WatchView["connection"], { state: "connected" | "upgrade_needed" }>;
  return (
    <Surface testID="watches-connected" class="px-3 py-2.5 gap-2">
      <View class="flex-row items-center gap-2">
        <Text class="text-sm font-medium text-foreground flex-1">{connection().scriptName}</Text>
        <Badge size="sm" variant={connection().state === "connected" ? "success" : "warning"} label={t(`watch.connection.${connection().state}`)} />
      </View>
      <If when={connection().state === "upgrade_needed"}>
        <Notice tone="warning" title={t("watch.upgradeNeeded")} testID="watches-upgrade-needed" />
        <Text class={cx(captionTextClass(), "text-muted-foreground")}>{t(connection().editorVerified ? "watch.upgradeDetail" : "watch.upgradeNeedsEditor")}</Text>
        <Button testID="watches-upgrade" size="sm" disabled={!connection().editorVerified} loading={busy()}
          onPress={() => void run(() => bridge.call("watch.upgradeTemplate", undefined))}>
          {t("watch.upgrade")}
        </Button>
      </If>
      <If
        when={connection().editorVerified}
        else={
          <View class="gap-1.5">
            <Text class={cx(captionTextClass(), "text-muted-foreground")}>{t("watch.editor.why")}</Text>
            <If
              when={props.view.credentials.editorToken}
              else={
                <View class="flex-row gap-2 items-center">
                  <View class="flex-1">
                    <Input testID="watches-editor-token" size="sm" variant="masked" value={editorToken()} disabled={busy()}
                      accessibilityLabel={t("watch.editor.token")} placeholder={t("watch.editor.token")}
                      onChange={(e) => editorToken.set(e.value)}
                      onSubmit={() => saveCredential("cloudflare_editor_token", editorToken, () => editorToken.set(""))} />
                  </View>
                  <Button testID="watches-editor-save" variant="secondary" size="sm" loading={busy()}
                    onPress={() => saveCredential("cloudflare_editor_token", editorToken, () => editorToken.set(""))}>
                    {t("watch.saveKey")}
                  </Button>
                </View>
              }
            >
              <Button testID="watches-editor-verify" variant="secondary" size="sm" loading={busy()}
                onPress={() => void run(() => bridge.call("watch.verifyEditor", undefined))}>
                {t("watch.editor.verify")}
              </Button>
            </If>
          </View>
        }
      >
        <Text testID="watches-editor-verified" class={cx(captionTextClass(), "text-muted-foreground")}>{t("watch.editor.verified")}</Text>
      </If>
      <View class="flex-row gap-2 flex-wrap">
        <Button testID="watches-refresh" variant="ghost" size="sm" loading={busy()} onPress={() => void run(() => bridge.call("watch.refresh", undefined))}>
          {t("watch.refresh")}
        </Button>
        <Button testID="watches-rotate" variant="ghost" size="sm" loading={busy()} disabled={!connection().editorVerified}
          onPress={() => void run(() => bridge.call("watch.rotateInboxKey", undefined))}>
          {t("watch.rotate")}
        </Button>
        <If
          when={confirmingDisconnect()}
          else={
            <Button testID="watches-disconnect" variant="dangerGhost" size="sm" onPress={() => confirmingDisconnect.set(true)}>
              {t("watch.disconnect")}
            </Button>
          }
        >
          <Button testID="watches-disconnect-confirm" variant="danger" size="sm" loading={busy()}
            onPress={() => void run(() => bridge.call("watch.disconnect", undefined)).then(() => confirmingDisconnect.set(false))}>
            {t("watch.disconnectConfirm")}
          </Button>
        </If>
      </View>
      <If when={confirmingDisconnect()}>
        <View class="gap-1">
          <Text class={cx(captionTextClass(), "text-muted-foreground")}>{t("watch.disconnectDetail")}</Text>
          <View class="flex-row items-center gap-2">
            <View class="flex-1" selectable><Text class={cx(captionTextClass(), "text-muted-foreground")}>{props.view.links.workers}</Text></View>
            <CopyButton text={props.view.links.workers} accessibilityLabel={t("watch.copyLink")} />
          </View>
          <View class="flex-row items-center gap-2">
            <View class="flex-1" selectable><Text class={cx(captionTextClass(), "text-muted-foreground")}>{props.view.links.userApiTokens}</Text></View>
            <CopyButton text={props.view.links.userApiTokens} accessibilityLabel={t("watch.copyLink")} />
          </View>
        </View>
      </If>
    </Surface>
  );
}

/** Data-source keys (ADR-059 D9): missing → saved to custody → written into the Worker. A value never comes back. */
function SecretsCard(props: { view: WatchView }) {
  return (
    <If when={props.view.secrets.length > 0}>
      <Surface testID="watches-secrets" class="px-3 py-2.5 gap-2">
        <Text class="text-sm font-medium text-foreground">{t("watch.secrets.title")}</Text>
        <Each of={props.view.secrets} key={(secret) => secret.name}>
          {(secret) => <SecretRow name={secret().name} state={secret().state} editorVerified={(props.view.connection as { editorVerified?: boolean }).editorVerified === true} />}
        </Each>
      </Surface>
    </If>
  );
}

function SecretRow(props: { name: string; state: "in_worker" | "in_custody" | "missing"; editorVerified: boolean }) {
  const typed = signal("");
  return (
    <View testID={`watches-secret-${props.name}`} class="gap-1">
      <View class="flex-row items-center gap-2">
        <Text class={cx(captionTextClass(), "font-medium text-foreground flex-1")}>{props.name}</Text>
        <Badge size="sm" variant={props.state === "in_worker" ? "success" : props.state === "in_custody" ? "primary" : "neutral"} label={t(`watch.secret.${props.state}`)} />
      </View>
      <If when={props.state === "missing"}>
        <View class="flex-row gap-2 items-center">
          <View class="flex-1">
            <Input testID={`watches-secret-input-${props.name}`} size="sm" variant="masked" value={typed()} disabled={busy()}
              accessibilityLabel={props.name} placeholder={props.name} onChange={(e) => typed.set(e.value)}
              onSubmit={() => saveCredential(`source:${props.name}`, typed, () => typed.set(""))} />
          </View>
          <Button testID={`watches-secret-save-${props.name}`} variant="secondary" size="sm" loading={busy()}
            onPress={() => saveCredential(`source:${props.name}`, typed, () => typed.set(""))}>
            {t("watch.saveKey")}
          </Button>
        </View>
      </If>
      <If when={props.state === "in_custody"}>
        <Button testID={`watches-secret-put-${props.name}`} variant="secondary" size="sm" loading={busy()} disabled={!props.editorVerified}
          onPress={() => void run(() => bridge.call("watch.putSecret", { name: props.name }))}>
          {t("watch.secret.put")}
        </Button>
      </If>
    </View>
  );
}

const percent = (share: number) => formatNumber(share, { style: "percent", maximumFractionDigits: 1 });

/** D10: the estimate from the configs and calendars, and the Worker's own count for today; neither is a measurement of cost. */
function UsageCard(props: { view: WatchView }) {
  const usage = () => props.view.usage;
  return (
    <Surface testID="watches-usage" class="px-3 py-2.5 gap-1">
      <Text class="text-sm font-medium text-foreground">{t("watch.usage.title")}</Text>
      <Text testID="watches-usage-projected" class={cx(captionTextClass(), "text-muted-foreground")}>
        {t("watch.usage.projected", {
          checks: formatNumber(usage().projected.checksPerDay), writes: formatNumber(usage().projected.rowWritesPerDay),
          share: percent(Math.max(usage().projected.rowWritesShare, usage().projected.requestsShare)),
        })}
      </Text>
      <If when={usage().today}>
        {(today) => (
          <Text testID="watches-usage-today" class={cx(captionTextClass(), "text-muted-foreground")}>
            {t("watch.usage.today", {
              checks: formatNumber(today().checks), writes: formatNumber(today().rowWrites),
              share: percent(today().rowWrites / usage().freeTier.rowWritesPerDay),
            })}
          </Text>
        )}
      </If>
      <If when={usage().projected.warn}>
        <Notice tone="warning" title={t("watch.usage.warn")} testID="watches-usage-warn" />
      </If>
    </Surface>
  );
}

function WatchList(props: { view: WatchView }) {
  return (
    <View testID="watches-list" class="gap-2">
      <Text role="header" accessibilityLevel={3} class={cx(captionTextClass(), "px-1 font-semibold text-muted-foreground")}>
        {t("watch.heading")}
      </Text>
      <If when={props.view.watches.some((watch) => watch.restoring)}>
        <Notice tone="warning" title={t("watch.restoring")} testID="watches-restoring" />
        <Button testID="watches-restore" variant="secondary" size="sm" loading={busy()} onPress={() => void run(() => bridge.call("watch.restoreWatches", undefined))}>
          {t("watch.restore")}
        </Button>
      </If>
      <If when={props.view.watches.length > 0} else={<Text class={cx(captionTextClass(), "px-1 text-muted-foreground")}>{t("watch.empty")}</Text>}>
        <Each of={props.view.watches} key={(watch) => watch.id}>
          {(watch) => <WatchRow watch={watch()} />}
        </Each>
      </If>
    </View>
  );
}

function WatchRow(props: { watch: WatchRowView }) {
  const confirmingRemove = signal(false);
  const watch = () => props.watch;
  const set = (state: "active" | "paused" | "removed") => void run(() => bridge.call("watch.setState", { watchId: watch().id, state }));
  const health = () => (watch().restoring ? t("watch.state.restoring") : watch().state === "paused" ? t("watch.state.paused") : watch().health === null ? t("watch.health.unknown") : t(`watch.health.${watch().health}`));
  return (
    <Surface testID={`watch-${watch().id}`} class="px-3 py-2.5 gap-1">
      <View class="flex-row items-center gap-2">
        <Text class="text-sm font-medium text-foreground flex-1">{watch().title}</Text>
        <Badge size="sm" variant={!watch().restoring && watch().state === "active" && (watch().health ?? "ok") === "ok" ? "success" : "warning"} label={health()} />
      </View>
      <Text testID={`watch-${watch().id}-checked`} class={cx(captionTextClass(), "text-muted-foreground")}>
        {watch().lastCheckedAt === null
          ? t("watch.neverChecked")
          : t("watch.lastCheck", {
            time: formatDate(watch().lastCheckedAt!),
            value: watch().lastValue === null ? "–" : `${formatNumber(watch().lastValue!)}${watch().unit ? ` ${watch().unit}` : ""}`,
          })}
      </Text>
      <If when={watch().nextCheckAt}>
        {(next) => <Text class={cx(captionTextClass(), "text-muted-foreground")}>{t("watch.nextCheck", { time: formatDate(next()) })}</Text>}
      </If>
      <Text testID={`watch-${watch().id}-bot`} class={cx(captionTextClass(), "text-muted-foreground")}>
        {t("connectors.watchBot", { bot: botName(watch().botId) ?? t("connectors.archivedBot") })}
      </Text>
      <Text testID={`watch-${watch().id}-hits`} class={cx(captionTextClass(), "text-muted-foreground")}>{tCount("watch.hits", watch().hitTurns)}</Text>
      <View class="flex-row gap-2">
        <If
          when={watch().state === "active"}
          else={<Button testID={`watch-${watch().id}-resume`} variant="ghost" size="sm" loading={busy()} onPress={() => set("active")}>{t("watch.resume")}</Button>}
        >
          <Button testID={`watch-${watch().id}-pause`} variant="ghost" size="sm" loading={busy()} onPress={() => set("paused")}>{t("watch.pause")}</Button>
        </If>
        <If
          when={confirmingRemove()}
          else={<Button testID={`watch-${watch().id}-remove`} variant="dangerGhost" size="sm" onPress={() => confirmingRemove.set(true)}>{t("watch.remove")}</Button>}
        >
          <Button testID={`watch-${watch().id}-remove-confirm`} variant="danger" size="sm" loading={busy()} onPress={() => set("removed")}>
            {t("watch.removeConfirm")}
          </Button>
        </If>
      </View>
    </Surface>
  );
}
