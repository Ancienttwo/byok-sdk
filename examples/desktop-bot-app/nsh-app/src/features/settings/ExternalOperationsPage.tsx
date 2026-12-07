import { cleanup, signal, Text, View } from "nsh";
import { t } from "../../i18n.ts";
import type { ComputerAccess } from "../../../../src/bridge/domains/shell.ts";
import type { EffectsBackend, EffectsView, ToolState } from "../../../../src/host/effects/types.ts";
import { bridgeErrorText } from "../../statusCopy.ts";
import {
  boardView, closeEffectsSession, computerAccess, effectsView, holdComputerAccessPoll, hostReady, readComputerAccess, requestComputerAccess,
  retryEffectsInstall, setEffectsEnabled,
} from "../../store.ts";
import { SessionRow } from "../effects/EffectPreview.tsx";
import { PageIntro, Row, Section } from "./SettingsLayout.tsx";
import { Badge, Button, Icon, Spinner, Switch } from "../../ui/index.ts";

/**
 * Settings › Browser and computer (DESIGN.md §26, ADR-058 D7): one switch for browser use and one for computer use,
 * both on by default. The Host sets up the programs itself, so the page shows only whether each is ready, with Try
 * again after a failed download. On macOS the computer row lists the two privacy permissions; Open Settings opens the
 * pane with this app already listed, and the list follows what the owner flips there.
 */
export function ExternalOperationsPage() {
  cleanup(holdComputerAccessPoll());
  const failure = () => {
    const error = effectsView.error();
    return error === undefined ? null : bridgeErrorText(error);
  };
  return (
    <View testID="settings-effects" class="gap-6">
      <PageIntro text={hostReady() ? t("effects.settings.intro") : t("settings.wait")} />
      <If when={failure()}>
        {(message) => (
          <View testID="settings-effects-error" role="alert" class="flex-row flex-wrap items-center gap-2">
            <Text class="text-xs flex-1 min-w-48 text-destructive">{t("effects.settings.loadError", { error: message() })}</Text>
            <Button testID="settings-effects-reload" variant="outline" size="sm" onPress={() => effectsView.refetch()}>
              {t("effects.settings.retry")}
            </Button>
          </View>
        )}
      </If>
      <If when={effectsView()} else={<If when={hostReady() && failure() === null}><Spinner label={t("effects.settings.loading")} /></If>}>
        {(view) => (
          <View class="gap-6">
            <Section testID="settings-effects-switches" title={t("settings.page.effects")}>
              <KindRow kind="browser" view={view()} />
              <KindRow kind="desktop" view={view()} />
            </Section>
            <Sessions view={view()} />
          </View>
        )}
      </If>
    </View>
  );
}

/** One kind: its title and one plain line, its programs' state, and its switch; the computer row adds the macOS list. */
function KindRow(props: { kind: EffectsBackend; view: EffectsView }) {
  const testID = `settings-effects-${props.kind}`;
  const busy = signal<"switch" | "retry" | null>(null);
  const error = signal<string | null>(null);
  const on = () => props.view.settings[props.kind];
  const access = () => (props.kind === "desktop" ? computerAccess() ?? null : null);

  const act = async (which: "switch" | "retry", work: () => Promise<void>) => {
    busy.set(which);
    error.set(null);
    try {
      await work();
    } catch (cause) {
      error.set(t("effects.settings.changeError", { error: bridgeErrorText(cause) }));
    } finally {
      busy.set(null);
    }
  };
  const toggle = (enabled: boolean) =>
    void act("switch", async () => {
      await setEffectsEnabled(props.kind, enabled);
      // Turning computer use on takes the owner straight to the permission it still needs (macOS only).
      if (!enabled || props.kind !== "desktop") return;
      const current = await readComputerAccess();
      if (current !== null && !current.accessibility) await requestComputerAccess("accessibility");
    });

  return (
    <Row testID={testID} start>
      <View class="flex-1 min-w-48 gap-1">
        <Text class="text-sm font-semibold text-foreground">{t(`effects.settings.${props.kind}.title`)}</Text>
        <Text class="text-xs text-muted-foreground">{t(`effects.settings.${props.kind}.description`)}</Text>
        <If when={on()}>
          <ToolStatus
            testID={`${testID}-status`}
            state={props.view.tools[props.kind]}
            needsAccess={access() !== null && !access()!.accessibility}
            retrying={busy() === "retry"}
            retry={() => void act("retry", () => retryEffectsInstall(props.kind))}
          />
        </If>
        <If when={on() ? access() : null}>{(granted) => <AccessList access={granted()} />}</If>
        <If when={error()}>
          {(message) => (
            <View testID={`${testID}-error`} role="alert">
              <Text class="text-xs text-destructive">{message()}</Text>
            </View>
          )}
        </If>
      </View>
      <Switch
        testID={`${testID}-switch`}
        checked={on()}
        disabled={busy() !== null || !hostReady()}
        accessibilityLabel={t(`effects.settings.${props.kind}.title`)}
        onChange={toggle}
      />
    </Row>
  );
}

/** Whether the switched-on kind can be used: ready, getting ready, failed with Try again, or not on this computer. */
function ToolStatus(props: { testID: string; state: ToolState; needsAccess: boolean; retrying: boolean; retry: () => void }) {
  return (
    <View testID={props.testID} accessibilityLiveRegion="polite" class="mt-1 flex-row flex-wrap items-center gap-2">
      <If when={props.state === "ready" && !props.needsAccess}>
        <Icon name="check" class="size-3.5 text-success" />
        <Text class="text-xs text-success">{t("effects.settings.status.ready")}</Text>
      </If>
      <If when={props.state === "ready" && props.needsAccess}>
        <Icon name="triangle-alert" class="size-3.5 text-warning" />
        <Text class="text-xs text-warning">{t("effects.settings.status.needsAccess")}</Text>
      </If>
      <If when={props.state === "installing" || props.state === "missing"}>
        <Spinner label={t("effects.settings.status.installing")} />
      </If>
      <If when={props.state === "failed"}>
        <Icon name="circle-alert" class="size-3.5 text-destructive" />
        <Text class="text-xs flex-1 min-w-40 text-destructive">{t("effects.settings.status.failed")}</Text>
        <Button testID={`${props.testID}-retry`} variant="outline" size="sm" loading={props.retrying} disabled={props.retrying} onPress={props.retry}>
          {t("effects.settings.retry")}
        </Button>
      </If>
      <If when={props.state === "unsupported"}>
        <Text class="text-xs text-muted-foreground">{t("effects.settings.status.unsupported")}</Text>
      </If>
    </View>
  );
}

/**
 * The macOS permissions computer use needs (ADR-058 D7): Accessibility to read and click apps, required; Screen
 * Recording only for Preview's screenshots. Open Settings lists the app in the pane and opens it.
 */
function AccessList(props: { access: ComputerAccess }) {
  const opening = signal<"accessibility" | "screenRecording" | null>(null);
  const error = signal<string | null>(null);
  const open = async (kind: "accessibility" | "screenRecording") => {
    opening.set(kind);
    error.set(null);
    try {
      await requestComputerAccess(kind);
    } catch (cause) {
      error.set(t("effects.settings.changeError", { error: bridgeErrorText(cause) }));
    } finally {
      opening.set(null);
    }
  };
  const item = (kind: "accessibility" | "screenRecording", required: boolean) => (
    <View testID={`settings-effects-access-${kind}`} class="min-h-11 flex-row flex-wrap items-center gap-2 px-3 py-2 border-t border-border first:border-t-0">
      <View class="flex-1 min-w-40 gap-0.5">
        <View class="flex-row items-center gap-2">
          <Text class="text-sm text-foreground">{t(`effects.settings.access.${kind}`)}</Text>
          <If when={!required}>
            <Badge variant="secondary">{t("effects.settings.access.optional")}</Badge>
          </If>
        </View>
        <Text class="text-xs text-muted-foreground">{t(`effects.settings.access.${kind}Why`)}</Text>
      </View>
      <If
        when={props.access[kind]}
        else={
          <>
            <If when={required}>
              <Badge testID={`settings-effects-access-${kind}-needed`} variant="warning">{t("effects.settings.access.needed")}</Badge>
            </If>
            <Button
              testID={`settings-effects-access-${kind}-open`}
              variant={required ? "default" : "outline"}
              size="sm"
              loading={opening() === kind}
              disabled={opening() !== null}
              onPress={() => void open(kind)}
            >
              {t("effects.settings.access.open")}
            </Button>
          </>
        }
      >
        <Badge testID={`settings-effects-access-${kind}-allowed`} variant="success">{t("effects.settings.access.allowed")}</Badge>
      </If>
    </View>
  );
  return (
    <View testID="settings-effects-access" class="mt-2 gap-2">
      <View class="overflow-hidden rounded-lg border border-border">
        {item("accessibility", true)}
        {item("screenRecording", false)}
      </View>
      <If when={!props.access.accessibility || !props.access.screenRecording}>
        <Text class="text-xs text-muted-foreground">{t("effects.settings.access.hint")}</Text>
      </If>
      <If when={!props.access.screenRecording}>
        <Text class="text-xs text-muted-foreground">{t("effects.settings.access.relaunch")}</Text>
      </If>
      <If when={error()}>
        {(message) => (
          <View role="alert">
            <Text class="text-xs text-destructive">{message()}</Text>
          </View>
        )}
      </If>
    </View>
  );
}

/** What is in use now: each Bot's browser and the computer, with Close. Shown only while something is open. */
function Sessions(props: { view: EffectsView }) {
  const name = (botId: string) => boardView()?.bots.find((bot) => bot.id === botId)?.name ?? botId;
  const browsers = () => Object.entries(props.view.browserSessions);
  return (
    <If when={browsers().length > 0 || props.view.desktopSession !== null}>
      <Section testID="settings-effects-sessions" title={t("effects.settings.sessions")} kind="card">
        <View class="p-4 gap-3">
          <Each of={browsers()} key={(entry) => entry[0]}>
            {(entry) => (
              <SessionRow
                testID={`settings-effects-session-${entry()[0]}`}
                kind="browser"
                label={t("effects.session.browserOf", { bot: name(entry()[0]) })}
                session={entry()[1]}
                close={() => closeEffectsSession({ botId: entry()[0] })}
              />
            )}
          </Each>
          <If when={props.view.desktopSession}>
            {(session) => (
              <SessionRow testID="settings-effects-session-desktop" kind="desktop" label={t("effects.session.desktop")} session={session()} close={() => closeEffectsSession({ desktop: true })} />
            )}
          </If>
        </View>
      </Section>
    </If>
  );
}
