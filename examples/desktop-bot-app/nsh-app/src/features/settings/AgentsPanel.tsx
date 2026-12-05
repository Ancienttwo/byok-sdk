import brand from "../../../../brand.config.ts";
import { t } from "../../i18n.ts";
import { Text, View } from "nsh";
import type { RuntimeView } from "../../../../src/host/settings/types.ts";
import { openSettings, selectSettingsAgent, settingsAgent } from "../../store.ts";
import {
  runtimeDisplayName,
  runtimeOutcomeText,
  runtimeSignInGuidance,
  runtimeStatus,
  runtimeStatusNeedsAttention,
  type RuntimeStatusMeta,
} from "./runtimeStatus.ts";
import { Row, Section, SettingsGroup, TechnicalDetails, type DetailFact } from "./SettingsLayout.tsx";
import { Alert, AlertDescription, AlertTitle, Badge, Button, Card, Empty, EmptyDescription, EmptyHeader, EmptyTitle, Icon, Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "../../ui/index.ts";
import { CopyButton } from "../../components/index.ts";

export interface AgentsPanelProps {
  /** The last device read's runtimes; undefined before the first read, so only the Pi entry shows. */
  runtimes: readonly RuntimeView[] | undefined;
  /** Runs the `checkAuth` read, as the page's own Check again does. */
  onCheckAgain: () => void;
  checking: boolean;
  checkDisabled: boolean;
}

const statusLine = (runtime: RuntimeView, status: RuntimeStatusMeta) => t("common.fact", {
  label: runtimeDisplayName(runtime.id),
  value: status.label,
});

/** What the Sign-in row says: only what the Host measured, never a guess. */
function signInText(runtime: RuntimeView): string {
  const agent = runtimeDisplayName(runtime.id);
  if (runtime.outcome === "timeout") return t("agents.signIn.timedOut");
  if (runtime.outcome !== "available") return "—";
  if (runtime.authPresent === true) return t("agents.signIn.signedIn", { agent });
  if (runtime.authPresent === false) return t("agents.signIn.signedOut");
  return t("agents.signIn.notChecked", { agent });
}

/** The notice of a status that waits on the user; null for the others. */
function notice(runtime: RuntimeView, status: RuntimeStatusMeta): { readonly title: string; readonly body: string } | null {
  if (!runtimeStatusNeedsAttention(status)) return null;
  const agent = runtimeDisplayName(runtime.id);
  switch (status.key) {
    case "signed-out":
      return { title: t("agents.notice.signedOut"), body: t("agents.notice.signedOutDetail", { agent }) };
    case "untested-version":
      return runtime.qualifiedVersion === undefined
        ? { title: t("agents.notice.untested"), body: t("agents.notice.untestedDetail") }
        : { title: t("agents.notice.untestedQualified", { version: runtime.qualifiedVersion }), body: t("agents.notice.untestedDetail") };
    case "version-blocked":
      return { title: t("agents.notice.blocked"), body: t("agents.notice.blockedDetail", { agent }) };
    default:
      return { title: t("agents.notice.cantRun", { agent }), body: `${runtimeOutcomeText(runtime)} ${t("agents.notice.cantRunDetail")}` };
  }
}

function upgradeText(upgrade: NonNullable<RuntimeView["upgrade"]>): string {
  const key = upgrade.state === "required" ? "runtime.upgradeRequired" : "runtime.upgradeAvailable";
  return upgrade.minimumVersion === undefined
    ? t(key, { qualified: upgrade.qualifiedVersion })
    : t(key + "Minimum", { qualified: upgrade.qualifiedVersion, minimum: upgrade.minimumVersion });
}

function technicalFacts(runtime: RuntimeView): readonly DetailFact[] {
  const facts: DetailFact[] = [{ label: t("agents.fact.id"), value: runtime.id, mono: true }];
  if (runtime.executablePath !== undefined) {
    facts.push({
      label: runtime.executableSource === undefined
        ? t("runtime.executable")
        : t("runtime.executableSource", { source: t("runtime.source." + runtime.executableSource) }),
      value: runtime.executablePath,
      mono: true,
    });
  }
  facts.push({ label: t("agents.fact.check"), value: runtimeOutcomeText(runtime) });
  facts.push({ label: t("agents.fact.versionCheck"), value: t("device.verdict." + (runtime.verdict ?? "none")) });
  if (runtime.qualifiedVersion !== undefined) facts.push({ label: t("agents.fact.tested"), value: runtime.qualifiedVersion });
  if (runtime.upgrade !== undefined) facts.push({ label: t("agents.fact.upgrade"), value: runtime.upgrade.command, mono: true });
  return facts;
}

function AgentDetail(props: { runtime: RuntimeView } & Pick<AgentsPanelProps, "onCheckAgain" | "checking" | "checkDisabled">) {
  const id = () => props.runtime.id;
  const agent = () => runtimeDisplayName(id());
  const status = () => runtimeStatus(props.runtime);
  const guidance = () => runtimeSignInGuidance(id());
  // Only a CLI with a known login command shows it, and only while it runs: there is nothing to sign in to otherwise.
  const command = () => {
    const known = guidance();
    return known.kind === "command" && props.runtime.outcome === "available" ? known.command : null;
  };
  const otherGuidance = () => {
    if (props.runtime.outcome === "not-found") return t("agents.install", { agent: agent() });
    if (props.runtime.outcome === "timeout") return t("runtime.signInTimedOut");
    return t("agents.signInOwn", { agent: agent() });
  };
  return (
    <View testID="settings-agent-detail" class="gap-4">
      <View class="flex-row flex-wrap items-center gap-2.5">
        <Text role="header" accessibilityLevel={2} class="text-lg font-semibold text-foreground">{agent()}</Text>
        <Badge testID="settings-agent-detail-status" variant={status().variant} accessibilityLabel={status().label}>{status().symbol}{status().label}</Badge>
      </View>

      <If when={notice(props.runtime, status())}>
        {(shown) => (
          <Alert
            variant={status().variant === "destructive" ? "destructive" : "warning"}
            testID={`settings-agent-${id()}-notice`}
          >
            <AlertTitle>{shown().title}</AlertTitle>
            <If when={shown().body}>
              <AlertDescription>{shown().body}</AlertDescription>
            </If>
          </Alert>
        )}
      </If>

      <SettingsGroup>
        <Row label={t("runtime.version")} testID={`settings-agent-${id()}-version`}>
          <Text class="text-sm text-muted-foreground">{props.runtime.version ?? "—"}</Text>
        </Row>
        <Row label={t("runtime.signIn")} testID={`settings-agent-${id()}-auth`}>
          <Text class="flex-1 min-w-40 text-sm text-muted-foreground">{signInText(props.runtime)}</Text>
        </Row>
        <If when={props.runtime.upgrade}>
          {(upgrade) => (
            <Row label={t("agents.upgrade")} testID={`settings-agent-${id()}-upgrade`}>
              <Text class="flex-1 min-w-40 text-sm text-muted-foreground">{upgradeText(upgrade())}</Text>
            </Row>
          )}
        </If>
      </SettingsGroup>

      <TechnicalDetails id={`agent:${id()}`} testID={`settings-agent-${id()}-details`} facts={technicalFacts(props.runtime)} />

      <SettingsGroup testID={`settings-agent-${id()}-signin`}>
        <If
          when={command()}
          else={
            <Row>
              <View testID={`settings-agent-${id()}-signin-note`} class="flex-1 min-w-40">
                <Text class="text-sm text-foreground">{otherGuidance()}</Text>
              </View>
              <Button
                testID={`settings-agent-${id()}-check-again`}
                size="sm"
                loading={props.checking}
                disabled={props.checkDisabled}
                onPress={props.onCheckAgain}
              >
                {t("common.checkAgain")}
              </Button>
            </Row>
          }
        >
          {(known) => (
            <Row start>
              <View class="flex-1 min-w-40 gap-2">
                <View testID={`settings-agent-${id()}-signin-note`}>
                  <Text class="text-sm text-foreground">{t("agents.signInCommand")}</Text>
                </View>
                <View class="flex-row flex-wrap items-start gap-2">
                  <Card size="xs" variant="muted">
                    <View testID={`settings-agent-${id()}-signin-cmd`} selectable>
                      <Text class="text-xs font-mono text-foreground">{known()}</Text>
                    </View>
                  </Card>
                  <CopyButton
                    testID={`settings-agent-${id()}-signin-copy`}
                    text={known()}
                    accessibilityLabel={t("agents.copyCommand")}
                  />
                </View>
              </View>
            </Row>
          )}
        </If>
      </SettingsGroup>
      <Text class="text-xs text-muted-foreground">{t("agents.neverReads", { product: brand.productName })}</Text>
    </View>
  );
}

/**
 * Settings › Agents (master/detail): the CLIs that use the sign-in the user already has, and Pi, which uses the API
 * keys added in Pi API keys. Statuses come from `runtimeStatus` only, never guessed from unmeasured fields. The Pi
 * entry shows before the first device read too: its API keys page works while the app cannot reach its agents.
 */
export function AgentsPanel(props: AgentsPanelProps) {
  const clis = () => (props.runtimes ?? []).filter((runtime) => runtime.id !== "pi");
  const pi = () => props.runtimes?.find((runtime) => runtime.id === "pi");
  const selected = () => clis().find((runtime) => runtime.id === settingsAgent()) ?? clis()[0];
  const piStatus = () => {
    const current = pi();
    return current === undefined ? null : runtimeStatus(current);
  };

  return (
    <View testID="settings-agents" class="flex-row flex-wrap items-start gap-6">
      <View class="w-64 shrink-0 gap-4">
        <If when={clis().length > 0}>
          <Section kind="card" title={t("agents.usesSignIn")}>
            <View role="list" accessibilityLabel={t("agents.usesSignIn")} class="p-1 gap-0.5">
              <Each of={clis()} key={(runtime) => runtime.id}>
                {(runtime) => (
                  <Item
                    size="sm"
                    testID={`settings-agent-${runtime().id}`}
                    selected={selected()?.id === runtime().id}
                    accessibilityLabel={statusLine(runtime(), runtimeStatus(runtime()))}
                    onPress={() => selectSettingsAgent(runtime().id)}
                    class="px-3 py-2"
                  >
                    <ItemContent class="gap-0.5">
                      <ItemTitle>{runtimeDisplayName(runtime().id)}</ItemTitle>
                      <If when={runtime().version ?? runtimeOutcomeText(runtime())}>
                        <ItemDescription>{runtime().version ?? runtimeOutcomeText(runtime())}</ItemDescription>
                      </If>
                    </ItemContent>
                    <ItemActions>
                      <View class="shrink-0">
                        <Badge
                          testID={`settings-agent-${runtime().id}-status`}
                          variant={runtimeStatus(runtime()).variant}
                          accessibilityLabel={runtimeStatus(runtime()).label}
                        >
                          {runtimeStatus(runtime()).symbol}
                          {runtimeStatus(runtime()).label}
                        </Badge>
                      </View>
                    </ItemActions>
                  </Item>
                )}
              </Each>
            </View>
          </Section>
        </If>
        <Section kind="card" title={t("agents.usesKeys")}>
          <View class="p-1">
            <Item
              size="sm"
              testID="settings-agents-pi"
              accessibilityLabel={t("agents.piOpen")}
              onPress={() => openSettings("agents/pi")}
              class="px-3 py-2"
            >
              <ItemContent class="gap-0.5">
                <ItemTitle>{runtimeDisplayName("pi")}</ItemTitle>
                <If when={t("agents.piDescription")}>
                  <ItemDescription>{t("agents.piDescription")}</ItemDescription>
                </If>
              </ItemContent>
              <ItemActions>
                <View class="flex-row items-center gap-2">
                  <If when={piStatus()}>
                    {(status) => (
                      <Badge testID="settings-agent-pi-status" variant={status().variant} accessibilityLabel={status().label}>{status().symbol}{status().label}</Badge>
                    )}
                  </If>
                  <Icon name="chevron-right" class="text-muted-foreground" />
                </View>
              </ItemActions>
            </Item>
          </View>
        </Section>
      </View>
      <View class="flex-1 min-w-72">
        <If
          when={selected()}
          else={
            <If when={props.runtimes !== undefined}>
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>{t("runtime.empty")}</EmptyTitle>
                  <If when={t("runtime.emptyDetail")}>
                    <EmptyDescription>{t("runtime.emptyDetail")}</EmptyDescription>
                  </If>
                </EmptyHeader>
              </Empty>
            </If>
          }
        >
          {(runtime) => (
            <AgentDetail
              runtime={runtime()}
              onCheckAgain={props.onCheckAgain}
              checking={props.checking}
              checkDisabled={props.checkDisabled}
            />
          )}
        </If>
      </View>
    </View>
  );
}
