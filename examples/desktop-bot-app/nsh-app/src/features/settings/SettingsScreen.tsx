import { t } from "../../i18n.ts";
import { computed, resource, signal, Text, View } from "nsh";
import brand from "../../../../brand.config.ts";
import { bridgeErrorText } from "../../statusCopy.ts";
import {
  appearance,
  dreamingSaveSettled,
  dreamingSaving,
  hostReady,
  hostState,
  isQuitting,
  k8View,
  openSettings,
  readDevice,
  readHostSettings,
  saveDreaming,
  setAppearance,
  type SettingsPage,
} from "../../store.ts";
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Spinner, Tab, Tabs } from "../../ui/index.ts";
import { KeysScreen, type KeysScreenProps } from "../keys/KeysScreen.tsx";
import { LoginItemControl } from "../shell/LoginItemControl.tsx";
import { DiagnosticsExportButton, RecoveryPanel } from "../shell/RecoveryPanel.tsx";
import { AgentsPanel } from "./AgentsPanel.tsx";
import { DevicePanel } from "./DevicePanel.tsx";
import { DreamingForm } from "./DreamingForm.tsx";
import { LanguageSetting } from "./LanguageSetting.tsx";
import { McpPanel } from "./McpPanel.tsx";
import { PriceConventionSetting } from "./PriceConventionSetting.tsx";
import { loadSkillsTranslations } from "./skillsLabels.ts";
import { SkillsSettings } from "./SkillsSettings.tsx";
import { UpdateSettings } from "./UpdateSettings.tsx";

loadSkillsTranslations();

const failureText = (error: unknown) => (error === undefined ? null : bridgeErrorText(error));

export interface SettingsScreenProps {
  page: SettingsPage;
  languageLoadFailed?: boolean;
  priceConventionLoadFailed?: boolean;
  onNotify: KeysScreenProps["onNotify"];
}

/**
 * One Settings page (DESIGN.md §16) holding the existing cards unchanged. The page reads `settings.device` (Device,
 * Agents) and `settings.get` (General) when it shows and on Refresh, never on a Host hint; the resources keep only the
 * latest read and drop it when the page unmounts. The dreaming models come from the store's shared `k8View`.
 */
export function SettingsScreen(props: SettingsScreenProps) {
  const refreshes = signal(0);
  const deviceReads = signal(0);
  // Consumed once by the read triggered by t("common.checkAgain"), so a Host restart while mounted gets the default read.
  let pendingCheckAuth = false;
  const activeCheckAuth = signal(false);
  const ready = computed(() => hostReady());
  const readsDevice = () => props.page === "device" || props.page === "agents";
  const readsSettings = () => props.page === "general";
  const device = resource(
    () => (ready() && readsDevice() ? deviceReads() : false),
    async () => {
      const checkAuth = pendingCheckAuth;
      pendingCheckAuth = false;
      activeCheckAuth.set(checkAuth);
      return await readDevice(checkAuth ? { checkAuth: true } : undefined);
    },
  );
  const checkingAuth = computed(() => device.loading() && activeCheckAuth());
  // `load` names the read: a new one mounts a new dreaming form from it, a save keeps the form (`mutate`, same load).
  // A read waits for a running save (also one started before a page switch remounted this screen), so it never
  // mounts the form on the value before the save; Refresh stays disabled meanwhile. A read whose page went away or
  // was superseded while it waited sends nothing.
  const settings = resource(
    () => (ready() && readsSettings() ? refreshes() : false),
    async (load, info) => {
      await dreamingSaveSettled();
      info.signal.throwIfAborted();
      return { load, dreaming: (await readHostSettings()).dreaming };
    },
  );
  const deviceFailure = () => failureText(device.error());
  const settingsFailure = () => failureText(settings.error());
  const modelsFailure = () => failureText(k8View.error());
  const loadedSettings = () => (settingsFailure() === null ? settings() : undefined);
  const models = () => k8View()?.models;

  // A component, so each page that shows it mounts its own row.
  const RefreshRow = () => (
    <View class="flex-row items-center gap-3">
      <Text class="flex-1 text-xs text-muted-foreground">
        {ready() ? t("settings.ready") : t("settings.wait")}
      </Text>
      <Button
        testID="settings-refresh"
        variant="outline"
        size="sm"
        loading={device.loading() || settings.loading() || dreamingSaving()}
        disabled={!ready()}
        onPress={() => {
          pendingCheckAuth = false;
          refreshes.update((n) => n + 1);
          deviceReads.update((n) => n + 1);
        }}
      >
        {t("common.refresh")}
      </Button>
    </View>
  );

  return (
    <View testID="settings-section" class="gap-6">
      <If when={props.page === "general"}>
        <View testID="settings-page-general" class="gap-6">
          <LanguageSetting loadFailed={props.languageLoadFailed ?? false} />
          <PriceConventionSetting loadFailed={props.priceConventionLoadFailed ?? false} />
          <Card>
            <CardHeader>
              <CardTitle>{t("settings.appearance")}</CardTitle>
              <CardDescription>{t("settings.appearanceDescription")}</CardDescription>
            </CardHeader>
            <CardContent>
              <Tabs testID="appearance-tabs" accessibilityLabel={t("app.appearance")}>
                <Tab testID="theme-light" selected={appearance() === "light"} onPress={() => setAppearance("light")}>
                  {t("app.light")}
                </Tab>
                <Tab testID="theme-dark" selected={appearance() === "dark"} onPress={() => setAppearance("dark")}>
                  {t("app.dark")}
                </Tab>
                <Tab testID="theme-system" selected={appearance() === "system"} onPress={() => setAppearance("system")}>
                  {t("app.system")}
                </Tab>
              </Tabs>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>{t("settings.startup")}</CardTitle>
              <CardDescription>{t("settings.startupDescription")}</CardDescription>
            </CardHeader>
            <CardContent>
              <LoginItemControl />
            </CardContent>
          </Card>
          <RefreshRow />
          <Card>
            <CardHeader>
              <CardTitle>{t("settings.dreaming")}</CardTitle>
              <CardDescription>{t("settings.dreamingDescription")}</CardDescription>
            </CardHeader>
            <CardContent>
              <If when={settingsFailure()}>
                {(message) => (
                  <View testID="settings-dreaming-load-error" role="alert">
                    <Text class="text-xs text-destructive">{t("settings.settingsError", { error: message() })}</Text>
                  </View>
                )}
              </If>
              <If when={modelsFailure()}>
                {(message) => (
                  <View testID="settings-models-error" role="alert">
                    <Text class="text-xs text-destructive">{t("settings.modelsError", { error: message() })}</Text>
                  </View>
                )}
              </If>
              <If when={models()}>
                {(choices) => (
                  <If when={loadedSettings()}>
                    {(loaded) => (
                      <Each of={[loaded()]} key={(entry) => entry.load}>
                        {(entry) => (
                          <DreamingForm
                            saved={() => entry().dreaming}
                            models={choices()}
                            reading={settings.loading()}
                            save={saveDreaming}
                            onSaved={(dreaming) => settings.mutate({ load: entry().load, dreaming })}
                          />
                        )}
                      </Each>
                    )}
                  </If>
                )}
              </If>
            </CardContent>
          </Card>
        </View>
      </If>

      <If when={props.page === "device"}>
        <View testID="settings-page-device" class="gap-6">
          <RefreshRow />
          <Card>
            <CardHeader>
              <CardTitle>{t("settings.device")}</CardTitle>
              <CardDescription>{t("settings.deviceDescription")}</CardDescription>
            </CardHeader>
            <CardContent>
              <If when={deviceFailure()}>
                {(message) => (
                  <View testID="settings-device-error" role="alert">
                    <Text class="text-xs text-destructive">{t("settings.deviceError", { error: message() })}</Text>
                  </View>
                )}
              </If>
              <If when={deviceFailure() === null ? device() : undefined}>
                {(view) => <DevicePanel device={view()} />}
              </If>
              <If when={ready() && device() === undefined && deviceFailure() === null}>
                <Spinner label={t("settings.deviceLoading")} />
              </If>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>{t("settings.diagnostics")}</CardTitle>
              <CardDescription>{t("settings.diagnosticsDescription")}</CardDescription>
            </CardHeader>
            <CardContent>
              <DiagnosticsExportButton testID="settings-diagnostics-btn" disabled={isQuitting() || !ready()} />
              <If when={!ready()}>
                <Text testID="settings-diagnostics-note" class="text-xs text-muted-foreground">
                  {t("settings.diagnosticsOffline")}
                </Text>
              </If>
            </CardContent>
          </Card>
        </View>
      </If>

      <If when={props.page === "agents"}>
        <View testID="settings-page-agents" class="gap-6">
          <RefreshRow />
          <Card testID="settings-agents-card">
            <CardHeader>
              <View class="flex-row items-center gap-3">
                <View class="flex-1 min-w-0 gap-1">
                  <CardTitle>{t("settings.agents")}</CardTitle>
                  <CardDescription>{t("settings.agentsDescription")}</CardDescription>
                </View>
                <Button
                  testID="settings-agents-check-again"
                  variant="outline"
                  size="sm"
                  loading={checkingAuth()}
                  disabled={!ready() || device.loading()}
                  onPress={() => {
                    if (!ready()) return;
                    pendingCheckAuth = true;
                    deviceReads.update((n) => n + 1);
                  }}
                >
                  {t("common.checkAgain")}
                </Button>
              </View>
            </CardHeader>
            <CardContent>
              <If when={deviceFailure()}>
                {(message) => (
                  <View testID="settings-agents-error" role="alert">
                    <Text class="text-xs text-destructive">{t("settings.agentsError", { error: message() })}</Text>
                  </View>
                )}
              </If>
              <If when={deviceFailure() === null ? device() : undefined}>
                {(view) => <AgentsPanel runtimes={view().runtimes} />}
              </If>
              <If when={ready() && device() === undefined && deviceFailure() === null}>
                <Spinner label={t("settings.agentsLoading")} />
              </If>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <View class="flex-row items-center gap-3">
                <View class="flex-1 min-w-0 gap-1">
                  <CardTitle>{t("settings.page.agents/pi")}</CardTitle>
                  <CardDescription>{t("settings.piKeysDescription")}</CardDescription>
                </View>
                <Button testID="settings-agents-pi" variant="outline" size="sm" onPress={() => openSettings("agents/pi")}>
                  {t("settings.piKeysOpen")}
                </Button>
              </View>
            </CardHeader>
          </Card>
        </View>
      </If>

      <If when={props.page === "agents/pi"}>
        <View testID="settings-page-agents-pi" class="gap-4">
          <View class="items-start">
            <Button testID="settings-back-agents" variant="ghost" size="sm" onPress={() => openSettings("agents")}>
              {t("settings.backToAgents")}
            </Button>
          </View>
          <KeysScreen onNotify={props.onNotify} />
        </View>
      </If>

      <If when={props.page === "skills"}>
        <View testID="settings-page-skills" class="gap-6">
          <If when={ready()} else={<Text class="text-xs text-muted-foreground">{t("settings.wait")}</Text>}>
            <SkillsSettings />
          </If>
        </View>
      </If>

      <If when={props.page === "mcp"}>
        <View testID="settings-page-mcp" class="gap-6">
          <McpPanel />
        </View>
      </If>

      <If when={props.page === "updates"}>
        <View testID="settings-page-updates" class="gap-6">
          <UpdateSettings releasePageUrl={brand.releasePageUrl} allowedOrigins={brand.externalOrigins} />
        </View>
      </If>

      <If when={props.page === "recovery"}>
        <View testID="settings-page-recovery" class="gap-6">
          <RecoveryPanel />
          <If when={hostState()?.state !== "stopped" && hostState()?.state !== "failed"}>
            <Text testID="settings-recovery-nothing" class="text-sm text-muted-foreground">
              {t("recovery.nothing")}
            </Text>
          </If>
        </View>
      </If>
    </View>
  );
}
