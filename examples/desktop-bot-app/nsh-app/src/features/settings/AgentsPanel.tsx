import brand from "../../../../brand.config.ts";
import { t } from "../../i18n.ts";
import { effect, signal, Text, View } from "nsh";
import { AGENT_SIGN_IN_ORIGINS, type SignInView } from "../../../../src/bridge/domains/agents.ts";
import type { RuntimeView } from "../../../../src/host/settings/types.ts";
import { openAllowedExternalUrl } from "../../links.ts";
import { agentsView, openSettings, signInAgent } from "../../store.ts";
import {
  runtimeDisplayName,
  runtimeOutcomeText,
  runtimeStatus,
  runtimeStatusNeedsAttention,
  type RuntimeStatusMeta,
} from "./runtimeStatus.ts";
import { Row, SettingsGroup, TechnicalDetails, type DetailFact } from "./SettingsLayout.tsx";
import { Avatar, Badge, Button, Empty, EmptyDescription, EmptyHeader, EmptyTitle, Icon, Input, QrCode } from "../../ui/index.ts";

export interface AgentsPanelProps {
  /** The last device read's runtimes; undefined before the first read, so only the API keys row shows. */
  runtimes: readonly RuntimeView[] | undefined;
  /** Runs the `checkAuth` read, as the page's own Check again does; also once a sign-in ends. */
  onCheckAgain: () => void;
  checking: boolean;
  checkDisabled: boolean;
}

const ACTIVE: ReadonlySet<SignInView["phase"]> = new Set(["starting", "waiting", "verifying"]);

/** The sign-in the Host runs or last ran for `runtime` (account `null`, the AI's own); null without the agents domain. */
function signInOf(runtime: string): SignInView | null {
  return agentsView()?.runtimes.find((entry) => entry.runtime === runtime)?.accounts[0]?.signIn ?? null;
}

/** Whether the app can sign in to `runtime` by itself: the Host lists it. */
function canSignIn(runtime: string): boolean {
  return agentsView()?.runtimes.some((entry) => entry.runtime === runtime) === true;
}

/** The row's one line: what the person can do with this AI now, in plain words (owner 2026-12-07). */
function statusLine(runtime: RuntimeView, status: RuntimeStatusMeta, signIn: SignInView | null): string {
  const agent = runtimeDisplayName(runtime.id);
  if (signIn !== null && ACTIVE.has(signIn.phase)) {
    return signIn.phase === "verifying" ? t("agents.row.verifying") : t("agents.row.signingIn");
  }
  if (signIn?.phase === "failed") return t(`agents.row.failed.${signIn.error ?? "exited"}`);
  if (runtime.outcome === "not-found") return t("agents.row.notInstalled");
  if (runtime.outcome === "timeout") return t("agents.signIn.timedOut");
  if (runtimeStatusNeedsAttention(status)) {
    switch (status.key) {
      case "signed-out":
        return t("agents.row.signedOut");
      case "needs-update":
        return t("agents.row.needsUpdate");
      case "version-blocked":
        return t("agents.notice.blockedDetail", { agent });
      default:
        return runtimeOutcomeText(runtime);
    }
  }
  if (runtime.authPresent === true) return t("agents.row.ready");
  return t("agents.signIn.notChecked", { agent });
}

function technicalFacts(runtimes: readonly RuntimeView[]): readonly DetailFact[] {
  return runtimes.flatMap((runtime) => {
    const name = runtimeDisplayName(runtime.id);
    const fact = (label: string, value: string, mono = false): DetailFact => ({ label: `${name} · ${label}`, value, mono });
    const facts: DetailFact[] = [fact(t("runtime.version"), runtime.version ?? "—")];
    if (runtime.executablePath !== undefined) facts.push(fact(t("runtime.executable"), runtime.executablePath, true));
    facts.push(fact(t("agents.fact.check"), runtimeOutcomeText(runtime)));
    if (runtime.minimumVersion !== undefined) facts.push(fact(t("agents.fact.minimum"), runtime.minimumVersion));
    return facts;
  });
}

/**
 * A sign-in in progress (P-Accounts board): the AI's own login program opened the browser; for when it did not, the
 * link as a QR code for a phone, the one-time code, the link itself, and where the program asks for it, a field for the
 * code the browser shows.
 */
function SignInPanel(props: { signIn: SignInView }) {
  const id = () => props.signIn.runtime;
  const opened = signal<boolean | null>(null);
  const code = signal("");
  const sending = signal(false);
  const open = async (url: string) => opened.set(await openAllowedExternalUrl(url, AGENT_SIGN_IN_ORIGINS[id()] ?? []));
  const submit = async () => {
    if (code().trim() === "" || sending()) return;
    sending.set(true);
    try {
      await signInAgent({ sessionId: props.signIn.sessionId, code: code() });
      code.set("");
    } finally {
      sending.set(false);
    }
  };
  return (
    <View testID={`settings-agent-${id()}-signin`} class="flex-row flex-wrap items-start gap-4 pb-3 pl-11">
      <If when={props.signIn.url}>
        {(url) => (
          <View class="items-center gap-1.5">
            <QrCode testID={`settings-agent-${id()}-signin-qr`} text={url()} moduleSize={3} accessibilityLabel={t("connect.auth.qr")} />
          </View>
        )}
      </If>
      <View class="flex-1 min-w-56 gap-2.5">
        <If when={props.signIn.url} else={<Text class="text-sm text-muted-foreground">{t("agents.signInPanel.starting")}</Text>}>
          {() => (
            <View class="gap-2.5">
              <Text class="text-sm text-foreground">{t(props.signIn.userCode === undefined ? "agents.signInPanel.hintNoCode" : "agents.signInPanel.hint")}</Text>
              <If when={props.signIn.userCode}>
                {(userCode) => (
                  <View selectable>
                    <Text testID={`settings-agent-${id()}-signin-code`} class="text-2xl font-mono font-semibold text-foreground">{userCode()}</Text>
                  </View>
                )}
              </If>
              <If when={opened() === false}>
                <Text role="alert" class="text-xs text-destructive">{t("connect.auth.openFailed")}</Text>
              </If>
            </View>
          )}
        </If>
        <View class="flex-row flex-wrap gap-2">
          <If when={props.signIn.url}>
            {(url) => (
              <Button testID={`settings-agent-${id()}-signin-open`} size="sm" onPress={() => void open(url())}>
                <Icon name="external-link" />
                {t("connect.auth.open")}
              </Button>
            )}
          </If>
          <Button
            testID={`settings-agent-${id()}-signin-cancel`}
            variant="ghost"
            size="sm"
            onPress={() => void signInAgent({ cancel: props.signIn.sessionId })}
          >
            {t("common.cancel")}
          </Button>
        </View>
        <If when={props.signIn.needsCode === true && props.signIn.phase === "waiting"}>
          <View class="gap-1.5">
            <Text class="text-xs text-muted-foreground">{t("agents.signInPanel.pasteHint")}</Text>
            <View class="flex-row items-center gap-2">
              <View class="flex-1 min-w-40">
                <Input
                  testID={`settings-agent-${id()}-signin-input`}
                  size="sm"
                  placeholder={t("agents.signInPanel.pastePlaceholder")}
                  accessibilityLabel={t("agents.signInPanel.pastePlaceholder")}
                  value={code()}
                  onChange={(e) => code.set(e.value)}
                  onSubmit={() => void submit()}
                />
              </View>
              <Button
                testID={`settings-agent-${id()}-signin-submit`}
                size="sm"
                variant="outline"
                loading={sending()}
                disabled={code().trim() === ""}
                onPress={() => void submit()}
              >
                {t("agents.signInPanel.submit")}
              </Button>
            </View>
          </View>
        </If>
      </View>
    </View>
  );
}

function AgentRow(props: { runtime: RuntimeView } & Pick<AgentsPanelProps, "onCheckAgain" | "checking" | "checkDisabled">) {
  const id = () => props.runtime.id;
  const agent = () => runtimeDisplayName(id());
  const status = () => runtimeStatus(props.runtime);
  const signIn = () => signInOf(id());
  const active = () => {
    const current = signIn();
    return current !== null && ACTIVE.has(current.phase) ? current : null;
  };
  const starting = signal(false);
  const start = async () => {
    starting.set(true);
    try {
      await signInAgent({ start: id() });
    } finally {
      starting.set(false);
    }
  };
  // A sign-in that ends signed in reads the runtimes again, so the row turns ready by itself.
  let lastPhase: SignInView["phase"] | null = null;
  effect(() => {
    const phase = signIn()?.phase ?? null;
    if (phase === "signedIn" && lastPhase !== null && lastPhase !== "signedIn") props.onCheckAgain();
    lastPhase = phase;
  });
  // The one action the row offers: sign in (or switch account) where the app can, else check again.
  const action = () => {
    if (active() !== null) return null;
    if (props.runtime.outcome === "available" && canSignIn(id())) {
      return props.runtime.authPresent === true ? "switch" : "signIn";
    }
    return "check";
  };
  return (
    <View testID={`settings-agent-${id()}`} class="border-t border-border first:border-t-0">
      <Row>
        <View class="flex-1 min-w-48 flex-row items-center gap-3">
          <Avatar name={agent()} />
          <View class="flex-1 min-w-0 gap-0.5">
            <Text class="text-sm font-medium text-foreground">{agent()}</Text>
            <View testID={`settings-agent-${id()}-line`}>
              <Text class="text-xs text-muted-foreground">{statusLine(props.runtime, status(), signIn())}</Text>
            </View>
          </View>
        </View>
        <View class="flex-row items-center gap-2">
          <Badge testID={`settings-agent-${id()}-status`} variant={status().variant} accessibilityLabel={status().label}>
            {status().symbol}
            {status().label}
          </Badge>
          <If when={action() === "signIn"}>
            <Button testID={`settings-agent-${id()}-sign-in`} size="sm" loading={starting()} onPress={() => void start()}>
              {t("agents.signInButton")}
            </Button>
          </If>
          <If when={action() === "switch"}>
            <Button testID={`settings-agent-${id()}-sign-in`} size="sm" variant="outline" loading={starting()} onPress={() => void start()}>
              {t("agents.switchAccount")}
            </Button>
          </If>
          <If when={action() === "check"}>
            <Button
              testID={`settings-agent-${id()}-check-again`}
              size="sm"
              variant="outline"
              loading={props.checking}
              disabled={props.checkDisabled}
              onPress={props.onCheckAgain}
            >
              {t("common.checkAgain")}
            </Button>
          </If>
        </View>
      </Row>
      <If when={active()}>{(current) => <SignInPanel signIn={current()} />}</If>
    </View>
  );
}

/**
 * Settings › AI accounts (P-Accounts board): one row per AI with what the person can do now and one button; the app
 * runs the AI's own sign-in, so nobody types a command (owner 2026-12-07). API keys (Pi) sit on their own row. Version,
 * program path and checks stay in Technical details.
 */
export function AgentsPanel(props: AgentsPanelProps) {
  const clis = () => (props.runtimes ?? []).filter((runtime) => runtime.id !== "pi");
  return (
    <View testID="settings-agents" class="gap-6">
      <If when={clis().length > 0} else={
        <If when={props.runtimes !== undefined}>
          <Empty>
            <EmptyHeader>
              <EmptyTitle>{t("runtime.empty")}</EmptyTitle>
              <EmptyDescription>{t("runtime.emptyDetail")}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        </If>
      }>
        <SettingsGroup testID="settings-agents-list">
          <Each of={clis()} key={(runtime) => runtime.id}>
            {(runtime) => (
              <AgentRow
                runtime={runtime()}
                onCheckAgain={props.onCheckAgain}
                checking={props.checking}
                checkDisabled={props.checkDisabled}
              />
            )}
          </Each>
        </SettingsGroup>
      </If>
      <SettingsGroup>
        <Row label={t("agents.keysRow")} description={t("agents.piDescription")} testID="settings-agents-pi-row">
          <Button testID="settings-agents-pi" variant="outline" size="sm" onPress={() => openSettings("agents/pi")}>
            {t("agents.keysOpen")}
            <Icon name="chevron-right" />
          </Button>
        </Row>
      </SettingsGroup>
      <If when={clis().length > 0}>
        <TechnicalDetails id="agents" testID="settings-agents-details" facts={technicalFacts(clis())} />
      </If>
      <Text class="text-xs text-muted-foreground">{t("agents.neverReads", { product: brand.productName })}</Text>
    </View>
  );
}
