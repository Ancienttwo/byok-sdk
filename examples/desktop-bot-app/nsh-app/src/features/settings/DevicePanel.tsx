import { formatDate, formatNumber, t } from "../../i18n.ts";
import { Text, View } from "nsh";
import type { DeviceView, RuntimeView } from "../../../../src/host/settings/types.ts";
import { boardView, openAgentSettings, openSettings } from "../../store.ts";
import {
  runtimeDisplayName,
  runtimeStatus,
  runtimeStatusMeta,
  runtimeStatusNeedsAttention,
  type RuntimeStatusKey,
} from "./runtimeStatus.ts";
import { Row, Section, TechnicalDetails } from "./SettingsLayout.tsx";
import { Alert, AlertDescription, AlertTitle, type AlertVariant, Badge, type BadgeVariant, Button } from "../../ui/index.ts";

type DoctorStatus = DeviceView["doctor"]["worst"];
type DoctorCheck = DeviceView["doctor"]["checks"][number];

const CHECK_TONE: Readonly<Record<DoctorStatus, { readonly variant: BadgeVariant; readonly symbol: string }>> = {
  pass: { variant: "ghost", symbol: "✓" },
  warn: { variant: "warning", symbol: "!" },
  fail: { variant: "destructive", symbol: "✕" },
};

function lifecycleText(lifecycle: DeviceView["lifecycle"]): string {
  switch (lifecycle.phase) {
    case "running":
      return lifecycle.connection === "open" ? t("device.connected") : t("device.connecting");
    case "halted":
      return t("device.halted", { reason: t("device.halt." + lifecycle.reason), at: formatDate(lifecycle.at) });
    case "crashed":
      return t("device.crashed", { at: formatDate(lifecycle.at) });
    case "awaiting-enrollment":
      return t("device.awaitingEnrollment");
    case "stopped":
      return t("device.stopped");
  }
}

function clockSkewText(skew: DeviceView["clockSkew"]): string {
  return skew.status === "measured"
    ? t("device.skew", { offset: formatNumber(skew.deviceAheadMs), uncertainty: formatNumber(skew.uncertaintyMs), at: formatDate(skew.observedAt) })
    : t("device.skew." + skew.reason);
}

/** One thing on this device that waits on the user: an agent whose status needs them, or a failed health check. */
type Attention =
  | { readonly kind: "runtime"; readonly id: string; readonly status: RuntimeStatusKey }
  | { readonly kind: "check"; readonly id: string };

function attentionItems(device: DeviceView): readonly Attention[] {
  const runtimes = device.runtimes.flatMap((runtime): Attention[] => {
    const status = runtimeStatus(runtime);
    return runtimeStatusNeedsAttention(status) ? [{ kind: "runtime", id: runtime.id, status: status.key }] : [];
  });
  const checks = device.doctor.checks.flatMap((check): Attention[] => (check.status === "fail" ? [{ kind: "check", id: check.id }] : []));
  return [...runtimes, ...checks];
}

/**
 * One attention item as an `Alert`: a warning for an agent waiting on the user, a danger for one that cannot be used
 * or a failed check (StatusGlyphs); an agent adds Open Agents under it.
 */
function AttentionItem(props: { item: Attention }) {
  const agent = () => runtimeDisplayName(props.item.id);
  const variant = (): AlertVariant =>
    props.item.kind === "check" || runtimeStatusMeta(props.item.status).variant === "destructive" ? "destructive" : "warning";
  const title = () =>
    props.item.kind === "runtime"
      ? t(`device.attention.${props.item.status}`, { agent: agent() })
      : t("device.attention.check", { check: t("device.doctorCheck." + props.item.id) });
  const body = () =>
    props.item.kind === "runtime"
      ? t(`device.attentionDetail.${props.item.status}`, { agent: agent() })
      : t("device.attention.checkDetail");
  return (
    <View testID={`settings-attention-${props.item.id}`} class="gap-2">
      <Alert variant={variant()}>
        <AlertTitle>{title()}</AlertTitle>
        <If when={body()}>
          <AlertDescription>{body()}</AlertDescription>
        </If>
      </Alert>
      <If when={props.item.kind === "runtime"}>
        <View class="flex-row justify-end">
          <Button
            testID={`settings-attention-${props.item.id}-open`}
            variant="outline"
            size="sm"
            accessibilityLabel={t("device.openAgentNamed", { agent: agent() })}
            onPress={() => openAgentSettings(props.item.id)}
          >
            {t("device.openAgents")}
          </Button>
        </View>
      </If>
    </View>
  );
}

function RuntimeRow(props: { runtime: RuntimeView }) {
  const status = () => runtimeStatus(props.runtime);
  const name = () =>
    props.runtime.version === undefined
      ? runtimeDisplayName(props.runtime.id)
      : t("device.agentVersion", { agent: runtimeDisplayName(props.runtime.id), version: props.runtime.version });
  return (
    <Row testID={`settings-runtime-${props.runtime.id}`}>
      <Text class="flex-1 min-w-0 text-sm text-foreground">{name()}</Text>
      <View class="shrink-0">
        <Badge
          testID={`settings-runtime-${props.runtime.id}-status`}
          variant={status().variant}
          accessibilityLabel={status().label}
        >
          {status().symbol}
          {status().label}
        </Badge>
      </View>
    </Row>
  );
}

function CheckRow(props: { check: DoctorCheck }) {
  const tone = () => CHECK_TONE[props.check.status];
  return (
    <Row testID={`settings-check-${props.check.id}`}>
      <Text class="flex-1 min-w-0 text-sm text-foreground">{t("device.doctorCheck." + props.check.id)}</Text>
      <View class="shrink-0">
        <Badge
          testID={`settings-check-${props.check.id}-status`}
          variant={tone().variant}
          accessibilityLabel={t("device.doctor." + props.check.status)}
        >
          {tone().symbol}
          {t("device.doctor." + props.check.status)}
        </Badge>
      </View>
    </Row>
  );
}

/**
 * Settings › Device as the Host projected it (`host/settings/device.ts`): what needs the user first, then this device,
 * its agents and its health checks. Ids, the background service's state and the clock skew sit in Technical details.
 */
export function DevicePanel(props: { device: DeviceView }) {
  const attention = () => attentionItems(props.device);
  const checks = () => props.device.doctor.checks;
  const passed = () => checks().filter((check) => check.status === "pass").length;
  const unpassed = () => checks().filter((check) => check.status !== "pass");
  const summaryTone = () => CHECK_TONE[props.device.doctor.worst];

  return (
    <View testID="settings-device" class="flex-row flex-wrap items-start gap-6">
      <View class="flex-1 min-w-72 gap-6">
        <If when={attention().length > 0}>
          <Section testID="settings-attention" kind="bare" title={t("device.attentionTitle")}>
            <Each of={attention()} key={(item) => `${item.kind}:${item.id}`}>
              {(item) => <AttentionItem item={item()} />}
            </Each>
          </Section>
        </If>
        <View class="gap-1.5">
          <Section title={t("device.thisDevice")}>
            <If when={boardView()?.deviceName}>
              {(name) => (
                <Row label={t("device.name")}>
                  <Text testID="settings-device-name" class="text-sm text-foreground">{name()}</Text>
                </Row>
              )}
            </If>
            <Row label={t("device.status")}>
              <View testID="settings-device-status">
                <Text class="text-sm text-muted-foreground">{lifecycleText(props.device.lifecycle)}</Text>
              </View>
            </Row>
            <Row label={t("device.active")}>
              <Text class="text-sm text-foreground">{formatNumber(props.device.activeTaskCount)}</Text>
            </Row>
          </Section>
          <TechnicalDetails
            id="device"
            testID="settings-device-details"
            facts={[
              { label: t("device.deviceId"), value: props.device.deviceId ?? t("device.noDeviceId"), mono: true },
              { label: t("device.paired"), value: props.device.paired ? t("common.yes") : t("common.no") },
              { label: t("device.service"), value: lifecycleText(props.device.lifecycle) },
              { label: t("device.pending"), value: formatNumber(props.device.pendingTerminalCommits) },
              { label: t("device.clockSkew"), value: clockSkewText(props.device.clockSkew) },
            ]}
          />
        </View>
      </View>

      <View class="flex-1 min-w-72 gap-6">
        <Section
          title={t("device.runtimes")}
          trailing={
            <Button testID="settings-device-manage-agents" variant="ghost" size="sm" onPress={() => openSettings("agents")}>
              {t("device.manageAgents")}
            </Button>
          }
        >
          <Each of={props.device.runtimes} key={(runtime) => runtime.id}>
            {(runtime) => <RuntimeRow runtime={runtime()} />}
          </Each>
        </Section>
        <Section
          testID="settings-checks"
          title={t("device.doctorTitle")}
          trailing={<Text class="text-xs text-muted-foreground">{t("device.checked", { at: formatDate(props.device.doctor.generatedAt) })}</Text>}
        >
          <Row testID="settings-doctor-summary">
            <Text class="w-4 text-sm text-muted-foreground" accessibilityElementsHidden>{summaryTone().symbol}</Text>
            <Text class="flex-1 min-w-0 text-sm text-foreground">
              {t("device.checksPassed", { passed: formatNumber(passed()), total: formatNumber(checks().length) })}
            </Text>
          </Row>
          <Each of={unpassed()} key={(check) => check.id}>
            {(check) => <CheckRow check={check()} />}
          </Each>
        </Section>
      </View>
    </View>
  );
}
