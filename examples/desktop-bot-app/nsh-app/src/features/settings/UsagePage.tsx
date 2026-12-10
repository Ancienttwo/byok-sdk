import { formatAgo, formatDate, formatNumber, t } from "../../i18n.ts";
import { signal, Text, View } from "nsh";
import { toBridgeCallError } from "../../bridge.ts";
import { openAllowedExternalUrl } from "../../links.ts";
import { bridgeErrorText } from "../../statusCopy.ts";
import { hostReady, openSettings, refreshUsage, reloadUsageView, usageView } from "../../store.ts";
import type { ProductMeterRow, ProductMeterView, RuntimeQuotaView } from "../../../../src/bridge/domains/usage.ts";
import { Badge, Button, Icon, Progress, Spinner } from "../../ui/index.ts";
import { shortReset } from "../shell/UsageButton.tsx";
import { PageIntro, Row, Section } from "./SettingsLayout.tsx";

type RuntimeUsage = RuntimeQuotaView["usage"];
type UsageWindow = Extract<RuntimeUsage, { kind: "available" }>["windows"][number];

const percent = (ratio: number) => formatNumber(Math.min(1, Math.max(0, ratio)), { style: "percent", maximumFractionDigits: 0 });

/** "Resets in 1d 21h" for a future instant, else its date. */
function resetText(at: string | undefined | null): string | null {
  if (at === undefined || at === null) return null;
  const left = shortReset(at);
  if (left !== null) return t("usage.resetsIn", { time: left });
  const time = Date.parse(at);
  return Number.isFinite(time) ? t("usage.resetAt", { time: formatDate(time) }) : null;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Window lengths of the ids Claude Code reports without one, so every window can be named in the app's language. */
const WINDOW_LENGTH: Record<string, number> = { five_hour: 5 * HOUR, seven_day: 7 * DAY, seven_day_opus: 7 * DAY, seven_day_sonnet: 7 * DAY };

/** "5-hour limit", "Weekly limit": a window named by its length; the AI's own label only when the length is unknown. */
function windowName(window: UsageWindow): string {
  const length = window.durationMs ?? (window.id === undefined ? undefined : WINDOW_LENGTH[window.id]);
  if (length === undefined) return window.label;
  if (length === 7 * DAY) return t("usage.window.week");
  if (length % DAY === 0) return t("usage.window.days", { days: formatNumber(length / DAY) });
  if (length % HOUR === 0) return t("usage.window.hours", { hours: formatNumber(length / HOUR) });
  return window.label;
}

/**
 * Settings › Usage (ADR-065 D3): each agent's own subscription quota as its CLI reports it (read on this computer, never
 * sent anywhere), the product's meter when the build has one, and its billing page in the browser. Nothing here is a
 * price: the app does no billing arithmetic.
 */
export function UsagePage() {
  const refreshing = signal(false);
  const refreshError = signal<string | null>(null);
  const refresh = async () => {
    if (refreshing()) return;
    refreshing.set(true);
    refreshError.set(null);
    try {
      await refreshUsage();
    } catch (error) {
      refreshError.set(toBridgeCallError(error).message);
    } finally {
      refreshing.set(false);
    }
  };
  const failure = () => {
    const error = usageView.error();
    return error === undefined ? null : bridgeErrorText(error);
  };
  return (
    <View testID="usage-page" class="gap-6">
      <PageIntro text={hostReady() ? t("usage.intro") : t("settings.wait")}>
        <Button testID="usage-refresh" variant="outline" size="sm" loading={refreshing()} disabled={!hostReady()} onPress={() => void refresh()}>
          {t("common.refresh")}
        </Button>
      </PageIntro>
      <If when={failure() ?? refreshError()}>
        {(message) => (
          <View role="alert" testID="usage-error" class="flex-row items-center gap-3">
            <Text class="flex-1 text-xs text-destructive">{t("usage.unavailable", { error: message() })}</Text>
            <Button testID="usage-retry" variant="outline" size="sm" loading={usageView.loading()} onPress={reloadUsageView}>
              {t("common.retry")}
            </Button>
          </View>
        )}
      </If>
      <If when={hostReady() && failure() === null && usageView() === undefined}>
        <Spinner label={t("usage.loading")} />
      </If>
      <If when={usageView()}>
        {(view) => (
          <>
            <If when={view().productMeter}>
              {(meter) => <ProductMeterSection meter={meter()} billingUrl={view().billingUrl} />}
            </If>
            <If when={view().productMeter === null ? view().billingUrl : null}>
              {(url) => (
                <Section title={t("usage.plan")}>
                  <BillingRow url={url()} />
                </Section>
              )}
            </If>
            <Section
              testID="usage-runtimes"
              title={t("usage.runtimes")}
              help={[t("usage.runtimesHelp")]}
              trailing={
                <If when={checkedAt(view().runtimes)}>
                  {(at) => <Text class="text-xs text-muted-foreground">{checkedText(at())}</Text>}
                </If>
              }
            >
              <If when={view().runtimes.length === 0}>
                <Row>
                  <Text class="flex-1 text-xs text-muted-foreground">{t("usage.noRuntimes")}</Text>
                </Row>
              </If>
              <Each of={view().runtimes} key={(runtime) => runtime.runtimeId}>
                {(runtime) => <RuntimeRow runtime={runtime()} />}
              </Each>
            </Section>
          </>
        )}
      </If>
    </View>
  );
}

function RuntimeRow(props: { runtime: RuntimeQuotaView }) {
  const usage = () => props.runtime.usage;
  const id = () => `usage-runtime-${props.runtime.runtimeId}`;
  return (
    <Row testID={id()} start>
      <View class="flex-1 min-w-0 gap-3">
        <View class="flex-row flex-wrap items-center gap-2">
          <Text class="flex-1 min-w-32 text-sm font-medium text-foreground">{props.runtime.label}</Text>
          <RuntimeBadge usage={usage()} />
        </View>
        <If when={usage().kind === "available" ? (usage() as Extract<RuntimeUsage, { kind: "available" }>) : null}>
          {(available) => (
            <View class="gap-3">
              <If when={available().windows.length === 0}>
                <Text class="text-xs text-muted-foreground">{t("usage.noWindows")}</Text>
              </If>
              <Each of={available().windows} key={(window) => window.id ?? window.label}>
                {(window) => <WindowBar runtimeId={props.runtime.runtimeId} window={window()} />}
              </Each>
              <If when={available().credits?.balance}>
                {(balance) => <Text class="text-xs text-muted-foreground">{t("usage.credits", { balance: balance() })}</Text>}
              </If>
            </View>
          )}
        </If>
        <If when={usage().kind === "reauth_required" || usage().kind === "unavailable"}>
          <View class="flex-row flex-wrap items-center gap-2">
            <Text class="flex-1 min-w-40 text-xs text-muted-foreground">{t("usage.signInDetail", { agent: props.runtime.label })}</Text>
            <Button
              testID={`${id()}-sign-in`}
              variant="outline"
              size="sm"
              onPress={() => openSettings("agents")}
            >
              {t("usage.signIn")}
            </Button>
          </View>
        </If>
        <If when={usage().kind === "unsupported" ? (usage() as Extract<RuntimeUsage, { kind: "unsupported" }>) : null}>
          {(unsupported) => <Text class="text-xs text-muted-foreground">{unsupportedText(unsupported())}</Text>}
        </If>
      </View>
    </Row>
  );
}

/** The oldest read among the AIs, so the one line never claims a fresher read than any row has. */
function checkedAt(runtimes: readonly RuntimeQuotaView[]): number | null {
  const times = runtimes.map((runtime) => Date.parse(runtime.fetchedAt)).filter(Number.isFinite);
  return times.length === 0 ? null : Math.min(...times);
}

const checkedText = (at: number) =>
  Date.now() - at < 60_000 ? t("usage.checkedNow") : t("usage.checked", { time: formatAgo(at) });

function RuntimeBadge(props: { usage: RuntimeUsage }) {
  const shown = (): { variant: "success" | "warning" | "destructive" | "outline" | "secondary"; text: string } | null => {
    const usage = props.usage;
    if (usage.kind === "available") {
      if (usage.rateLimited) return { variant: "warning", text: t("usage.rateLimited") };
      return usage.plan === undefined ? null : { variant: "secondary", text: usage.plan };
    }
    if (usage.kind === "reauth_required" || usage.kind === "unavailable") return { variant: "warning", text: t("usage.signedOut") };
    return { variant: "outline", text: t("usage.noQuota") };
  };
  return (
    <If when={shown()}>
      {(badge) => <Badge variant={badge().variant} accessibilityLabel={badge().text}>{badge().text}</Badge>}
    </If>
  );
}

function unsupportedText(usage: Extract<RuntimeUsage, { kind: "unsupported" }>): string {
  if (usage.reason === "version_unsupported" && usage.requiredVersion !== undefined) {
    return t("usage.unsupported.version", { minimum: usage.requiredVersion });
  }
  if (usage.reason === "unsupported_auth_mode" || usage.reason === "unsupported_auth_storage") return t("usage.unsupported.ownKeys");
  return t("usage.unsupported.other");
}

function WindowBar(props: { runtimeId: string; window: UsageWindow }) {
  const label = () => {
    const scope = props.window.scope;
    const name = windowName(props.window);
    return scope !== undefined && scope.kind !== "account" ? t("usage.windowFor", { window: name, model: scope.name }) : name;
  };
  const value = () => {
    const reset = resetText(props.window.resetsAt);
    const used = t("usage.used", { percent: percent(props.window.usedRatio) });
    return reset === null ? used : t("usage.usedAndReset", { used, reset });
  };
  return (
    <Progress
      testID={`usage-window-${props.runtimeId}-${props.window.id ?? props.window.label}`}
      value={Math.round(Math.min(1, Math.max(0, props.window.usedRatio)) * 100)}
      label={label()}
      valueText={value()}
    />
  );
}

function ProductMeterSection(props: { meter: ProductMeterView; billingUrl: string | null }) {
  const title = () => (props.meter.status === "available" && props.meter.title ? props.meter.title : t("usage.plan"));
  return (
    <Section
      testID="usage-product"
      title={title()}
      trailing={
        props.meter.status === "available" && props.meter.planLabel ? (
          <Badge variant="secondary" accessibilityLabel={props.meter.planLabel}>{props.meter.planLabel}</Badge>
        ) : undefined
      }
    >
      <If when={props.meter.status === "disconnected"}>
        <Row label={t("usage.meter.disconnected")} description={t("usage.meter.disconnectedDetail")}>
          <Button testID="usage-product-connect" variant="outline" size="sm" onPress={() => openSettings("connectors")}>
            {t("usage.meter.connect")}
          </Button>
        </Row>
      </If>
      <If when={props.meter.status === "unavailable" ? props.meter : null}>
        {(unavailable) => (
          <Row testID="usage-product-unavailable">
            <Text role="alert" class="flex-1 text-xs text-destructive">{t("usage.meter.unavailable", { error: unavailable().message })}</Text>
          </Row>
        )}
      </If>
      <If when={props.meter.status === "available" ? props.meter : null}>
        {(available) => (
          <>
            <If when={available().rows.length === 0}>
              <Row>
                <Text class="flex-1 text-xs text-muted-foreground">{t("usage.meter.empty")}</Text>
              </Row>
            </If>
            <Each of={available().rows} key="index">
              {(row) => <MeterRow row={row()} />}
            </Each>
          </>
        )}
      </If>
      <If when={props.billingUrl}>
        {(url) => <BillingRow url={url()} />}
      </If>
    </Section>
  );
}

function MeterRow(props: { row: ProductMeterRow }) {
  const amount = (value: number) => t("usage.meter.amount", { value: formatNumber(value), unit: props.row.unit });
  const value = () => {
    const parts = [props.row.limit === null
      ? amount(props.row.used)
      : t("usage.meter.ofLimit", { used: formatNumber(props.row.used), limit: amount(props.row.limit) })];
    if (props.row.pending > 0) parts.push(t("usage.meter.pending", { amount: amount(props.row.pending) }));
    const reset = resetText(props.row.reset);
    if (reset !== null) parts.push(reset);
    return parts.join(" · ");
  };
  return (
    <Row testID={`usage-meter-${props.row.label}`}>
      <If
        when={props.row.limit}
        else={
          <View class="flex-1 min-w-0 flex-row flex-wrap items-center gap-2">
            <Text class="flex-1 min-w-32 text-sm text-foreground">{props.row.label}</Text>
            <Text class="text-xs tabular-nums text-muted-foreground">{value()}</Text>
          </View>
        }
      >
        {(limit) => (
          <Progress
            class="flex-1 min-w-0"
            value={Math.round(Math.min(1, props.row.used / limit()) * 100)}
            label={props.row.label}
            valueText={value()}
          />
        )}
      </If>
    </Row>
  );
}

/** ADR-065 D3c: the plan page opens in the browser, only an https link on the brand's own origins. */
function BillingRow(props: { url: string }) {
  const failed = signal(false);
  return (
    <Row label={t("usage.billing")} description={failed() ? t("usage.billingFailed") : t("usage.billingDetail")}>
      <Button
        testID="usage-billing"
        variant="outline"
        size="sm"
        onPress={() => void openAllowedExternalUrl(props.url).then((opened) => failed.set(!opened))}
      >
        <Icon name="external-link" />
        {t("usage.billingOpen")}
      </Button>
    </Row>
  );
}
