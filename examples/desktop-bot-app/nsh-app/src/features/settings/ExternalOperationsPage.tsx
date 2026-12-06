import { signal, Text, untracked, View, type Signal } from "nsh";
import { t } from "../../i18n.ts";
import type { EffectsSettings, EffectsSettingsField, EffectsView } from "../../../../src/host/effects/types.ts";
import { bridgeErrorText } from "../../statusCopy.ts";
import { closeEffectsSession, effectsView, hostReady, pickFile, reloadEffectsView, saveEffectsSettings, boardView } from "../../store.ts";
import { SessionRow } from "../effects/EffectPreview.tsx";
import { pathRefusalText } from "../effects/copy.ts";
import { PageIntro, Section } from "./SettingsLayout.tsx";
import { Button, Field, FieldLabel, Input, Spinner } from "../../ui/index.ts";

type Backend = "browser" | "desktop";

/**
 * Settings › External operations (DESIGN.md §26, ADR-058 D6, D9): the registered paths of agent-browser, Chrome for
 * Testing and agent-desktop, and the open sessions. The app ships none of these programs; Settings › MCP refuses them
 * and points here. A save replaces the whole document, so each section saves the other one as it is, and one save
 * runs at a time: a second section's save built beside the first's would drop it.
 */
export function ExternalOperationsPage() {
  const saving = signal<Backend | null>(null);
  const failure = () => {
    const error = effectsView.error();
    return error === undefined ? null : bridgeErrorText(error);
  };
  return (
    <View testID="settings-effects" class="gap-6">
      <PageIntro text={hostReady() ? t("effects.settings.intro") : t("settings.wait")}>
        <Button testID="settings-effects-refresh" variant="outline" size="sm" loading={effectsView.loading()} disabled={!hostReady()} onPress={reloadEffectsView}>
          {t("common.refresh")}
        </Button>
      </PageIntro>
      <If when={failure()}>
        {(message) => (
          <View testID="settings-effects-error" role="alert">
            <Text class="text-xs text-destructive">{t("effects.settings.loadError", { error: message() })}</Text>
          </View>
        )}
      </If>
      <If when={effectsView()} else={<If when={hostReady() && failure() === null}><Spinner label={t("effects.settings.loading")} /></If>}>
        {(view) => (
          <View class="gap-6">
            <BackendSection backend="browser" view={view()} saving={saving} />
            <BackendSection backend="desktop" view={view()} saving={saving} />
            <Sessions view={view()} />
          </View>
        )}
      </If>
    </View>
  );
}

const FIELDS: Readonly<Record<Backend, readonly EffectsSettingsField[]>> = {
  browser: ["browser.agentBrowser", "browser.chrome"],
  desktop: ["desktop.agentDesktop"],
};

function savedPaths(settings: EffectsSettings, backend: Backend): Record<string, string> {
  if (backend === "browser") {
    return settings.browser ? { "browser.agentBrowser": settings.browser.agentBrowser, "browser.chrome": settings.browser.chrome } : {};
  }
  return settings.desktop ? { "desktop.agentDesktop": settings.desktop.agentDesktop } : {};
}

/** The document a section's save sends: its own paths, or none, beside the other section as saved. */
function nextSettings(saved: EffectsSettings, backend: Backend, paths: Record<string, string> | null): EffectsSettings {
  const { browser, desktop } = saved;
  if (backend === "browser") {
    const next = paths === null ? undefined : { agentBrowser: paths["browser.agentBrowser"]!, chrome: paths["browser.chrome"]! };
    return { ...(next ? { browser: next } : {}), ...(desktop ? { desktop } : {}) };
  }
  const next = paths === null ? undefined : { agentDesktop: paths["desktop.agentDesktop"]! };
  return { ...(browser ? { browser } : {}), ...(next ? { desktop: next } : {}) };
}

/** One backend: its paths, each with Choose…, then Save and Remove; a refusal names its field. */
function BackendSection(props: { backend: Backend; view: EffectsView; saving: Signal<Backend | null> }) {
  const testID = `settings-effects-${props.backend}`;
  const saved = () => savedPaths(props.view.settings, props.backend);
  const edits = signal<Record<string, string>>({});
  const busy = signal<"save" | "remove" | "pick" | null>(null);
  const error = signal<string | null>(null);
  const value = (field: EffectsSettingsField) => edits()[field] ?? saved()[field] ?? "";
  const complete = () => FIELDS[props.backend].every((field) => value(field) !== "");
  const changed = () => FIELDS[props.backend].some((field) => value(field) !== (saved()[field] ?? ""));
  const registered = () => Object.keys(saved()).length > 0;

  const save = async (paths: Record<string, string> | null, which: "save" | "remove") => {
    if (untracked(props.saving) !== null) return;
    props.saving.set(props.backend);
    busy.set(which);
    error.set(null);
    try {
      const latest = untracked(effectsView)?.settings ?? props.view.settings;
      const result = await saveEffectsSettings(nextSettings(latest, props.backend, paths));
      if (result.ok) edits.set({});
      else error.set(pathRefusalText(result));
    } catch (cause) {
      error.set(bridgeErrorText(cause));
    } finally {
      busy.set(null);
      props.saving.set(null);
    }
  };
  const choose = async (field: EffectsSettingsField) => {
    busy.set("pick");
    error.set(null);
    try {
      const picked = await pickFile();
      if (picked !== null) edits.update((current) => ({ ...current, [field]: picked.path }));
    } catch (cause) {
      error.set(bridgeErrorText(cause));
    } finally {
      busy.set(null);
    }
  };

  return (
    <Section
      testID={testID}
      title={t(`effects.settings.${props.backend}`)}
      kind="card"
      help={props.backend === "browser"
        ? [t("effects.settings.notShipped"), t("effects.settings.windowsExe"), t("effects.settings.browserHelp")]
        : [t("effects.settings.notShipped"), t("effects.settings.windowsExe"), t("effects.settings.desktopHelp")]}
    >
      <View class="p-4 gap-3">
        <Each of={FIELDS[props.backend]} key={(field) => field}>
          {(field) => (
            <Field>
              <FieldLabel>{t(`effects.settings.field.${field()}`)}</FieldLabel>
              <Input testID={`${testID}-${field()}`} value={value(field())} readonly accessibilityLabel={t(`effects.settings.field.${field()}`)} />
              <View class="flex-row">
                <Button
                  testID={`${testID}-${field()}-pick`}
                  variant="outline"
                  size="sm"
                  disabled={busy() !== null || !hostReady()}
                  onPress={() => void choose(field())}
                >
                  {t("effects.settings.choose")}
                </Button>
              </View>
            </Field>
          )}
        </Each>
        <If when={error()}>
          {(message) => (
            <View testID={`${testID}-error`} role="alert">
              <Text class="text-xs text-destructive">{message()}</Text>
            </View>
          )}
        </If>
        <View class="flex-row flex-wrap items-center justify-end gap-2">
          <If when={registered()}>
            <Button
              testID={`${testID}-remove`}
              variant="ghost"
              size="sm"
              loading={busy() === "remove"}
              disabled={busy() !== null || props.saving() !== null || !hostReady()}
              onPress={() => void save(null, "remove")}
            >
              {t("effects.settings.remove")}
            </Button>
          </If>
          <Button
            testID={`${testID}-save`}
            size="sm"
            loading={busy() === "save"}
            disabled={busy() !== null || props.saving() !== null || !hostReady() || !complete() || !changed()}
            onPress={() => void save(Object.fromEntries(FIELDS[props.backend].map((field) => [field, value(field)])), "save")}
          >
            {t("effects.settings.save")}
          </Button>
        </View>
      </View>
    </Section>
  );
}

/** The open sessions: each Bot's browser and the desktop, with Close. */
function Sessions(props: { view: EffectsView }) {
  const name = (botId: string) => boardView()?.bots.find((bot) => bot.id === botId)?.name ?? botId;
  const browsers = () => Object.entries(props.view.browserSessions);
  return (
    <Section testID="settings-effects-sessions" title={t("effects.settings.sessions")} kind="card">
      <View class="p-4 gap-3">
        <If when={browsers().length === 0 && props.view.desktopSession === null}>
          <Text class="text-xs text-muted-foreground">{t("effects.settings.noSessions")}</Text>
        </If>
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
  );
}
