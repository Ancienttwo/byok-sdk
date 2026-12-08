import { t } from "../../i18n.ts";
import { computed, resource, signal, Text, View } from "nsh";
import brand from "../../../../brand.config.ts";
import { bridgeErrorText } from "../../statusCopy.ts";
import {
  appearance,
  dreamingSaveSettled,
  dreamingSaving,
  hostReady,
  isQuitting,
  boardView,
  connectAppsAvailable,
  openSettings,
  readDevice,
  readHostSettings,
  saveDreaming,
  setAppearance,
  type AppearanceMode,
  type SettingsPage,
} from "../../store.ts";
import { KeysScreen, type KeysScreenProps } from "../keys/KeysScreen.tsx";
import { LoginItemControl } from "../shell/LoginItemControl.tsx";
import { DiagnosticsExportButton } from "../shell/RecoveryPanel.tsx";
import { AgentsPanel } from "./AgentsPanel.tsx";
import { ConnectAppsPage } from "./ConnectAppsPage.tsx";
import { ConnectorsPage } from "./ConnectorsPage.tsx";
import { BotComponentsSection } from "./BotComponentsSection.tsx";
import { DevicePanel } from "./DevicePanel.tsx";
import { DreamingForm } from "./DreamingForm.tsx";
import { ExternalOperationsPage } from "./ExternalOperationsPage.tsx";
import { LanguageSetting } from "./LanguageSetting.tsx";
import { McpPanel } from "./McpPanel.tsx";
import { PriceConventionSetting } from "./PriceConventionSetting.tsx";
import { RecoveryPage } from "./RecoveryPage.tsx";
import { ProvidersSection } from "./ProvidersSection.tsx";
import { PageIntro, Row, Section } from "./SettingsLayout.tsx";
import { PermissionsPage } from "./PermissionsPage.tsx";
import { loadSkillsTranslations } from "./skillsLabels.ts";
import { SkillsSettings } from "./SkillsSettings.tsx";
import { UpdateSettings } from "./UpdateSettings.tsx";
import { UsagePage } from "./UsagePage.tsx";
import { Button, Spinner, Tabs, TabsList, TabsTrigger } from "../../ui/index.ts";

loadSkillsTranslations();

const failureText = (error: unknown) => (error === undefined ? null : bridgeErrorText(error));

export interface SettingsScreenProps {
  page: SettingsPage;
  languageLoadFailed?: boolean;
  priceConventionLoadFailed?: boolean;
  onNotify: KeysScreenProps["onNotify"];
}

function Alert(props: { testID: string; text: string }) {
  return (
    <View testID={props.testID} role="alert">
      <Text class="text-xs text-destructive">{props.text}</Text>
    </View>
  );
}

/**
 * One Settings page, laid out per its board (DESIGN.md §17). The page reads `settings.device` (Device, Agents) and
 * `settings.get` (General) when it shows and on Check again / Refresh, never on a Host hint; the resources keep only
 * the latest read and drop it when the page unmounts. The dreaming models come from the store's shared `boardView`.
 */
export function SettingsScreen(props: SettingsScreenProps) {
  const refreshes = signal(0);
  const deviceReads = signal(0);
  // Consumed once by the read triggered by t("common.checkAgain") on Agents, so a Host restart while mounted gets the
  // default read.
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
  const modelsFailure = () => failureText(boardView.error());
  const loadedSettings = () => (settingsFailure() === null ? settings() : undefined);
  const loadedDevice = () => (deviceFailure() === null ? device() : undefined);
  const deviceLoading = () => ready() && device() === undefined && deviceFailure() === null;
  const models = () => boardView()?.models;

  const rereadDevice = () => {
    if (!ready()) return;
    pendingCheckAuth = false;
    deviceReads.update((n) => n + 1);
  };
  const checkAgain = () => {
    if (!ready() || device.loading()) return;
    pendingCheckAuth = true;
    deviceReads.update((n) => n + 1);
  };

  return (
    <View testID="settings-section" class="gap-6">
      <If when={props.page === "general"}>
        <View testID="settings-page-general" class="gap-6">
          <Section title={t("settings.appearance")}>
            <LanguageSetting loadFailed={props.languageLoadFailed ?? false} />
            <Row label={t("settings.theme")}>
              <Tabs value={appearance()} onValueChange={(value) => setAppearance(value as AppearanceMode)}>
                <TabsList testID="appearance-tabs" accessibilityLabel={t("settings.theme")}>
                  <TabsTrigger testID="theme-light" value="light">
                    {t("app.light")}
                  </TabsTrigger>
                  <TabsTrigger testID="theme-dark" value="dark">
                    {t("app.dark")}
                  </TabsTrigger>
                  <TabsTrigger testID="theme-system" value="system">
                    {t("app.system")}
                  </TabsTrigger>
                </TabsList>
              </Tabs>
            </Row>
          </Section>

          <Section title={t("settings.startup")} help={[t("settings.startupHelp")]}>
            <LoginItemControl />
          </Section>

          <Section
            testID="settings-dreaming"
            title={t("settings.dreaming")}
            help={[t("settings.dreamingHelp", { product: brand.productName })]}
            trailing={
              <Button
                testID="settings-refresh"
                variant="ghost"
                size="sm"
                loading={settings.loading() || dreamingSaving()}
                disabled={!ready()}
                onPress={() => refreshes.update((n) => n + 1)}
              >
                {t("common.refresh")}
              </Button>
            }
          >
            <If when={settingsFailure() ?? modelsFailure()}>
              <View class="px-4 py-2 gap-1">
                <If when={settingsFailure()}>
                  {(message) => <Alert testID="settings-dreaming-load-error" text={t("settings.settingsError", { error: message() })} />}
                </If>
                <If when={modelsFailure()}>
                  {(message) => <Alert testID="settings-models-error" text={t("settings.modelsError", { error: message() })} />}
                </If>
              </View>
            </If>
            <If when={!ready()}>
              <Row>
                <Text class="text-xs flex-1 text-muted-foreground">{t("settings.wait")}</Text>
              </Row>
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
            <If when={ready() && loadedSettings() === undefined && settingsFailure() === null}>
              <Row>
                <Spinner label={t("settings.settingsLoading")} />
              </Row>
            </If>
          </Section>

          <Section title={t("priceConvention.title")} help={[t("priceConvention.help")]}>
            <PriceConventionSetting loadFailed={props.priceConventionLoadFailed ?? false} />
          </Section>
        </View>
      </If>

      <If when={props.page === "device"}>
        <View testID="settings-page-device" class="gap-6">
          <PageIntro text={ready() ? undefined : t("settings.wait")}>
            <Button
              testID="settings-refresh"
              variant="outline"
              size="sm"
              loading={device.loading()}
              disabled={!ready()}
              onPress={rereadDevice}
            >
              {t("common.checkAgain")}
            </Button>
          </PageIntro>
          <If when={deviceFailure()}>
            {(message) => <Alert testID="settings-device-error" text={t("settings.deviceError", { error: message() })} />}
          </If>
          <If when={loadedDevice()}>
            {(view) => <DevicePanel device={view()} />}
          </If>
          <If when={deviceLoading()}>
            <Spinner label={t("settings.deviceLoading")} />
          </If>
          <If when={ready()}>
            <BotComponentsSection />
          </If>
          <Section title={t("settings.diagnostics")}>
            <Row label={t("settings.diagnosticsDescription")}>
              <DiagnosticsExportButton testID="settings-diagnostics-btn" disabled={isQuitting() || !ready()} />
            </Row>
            <If when={!ready()}>
              <Row testID="settings-diagnostics-note">
                <Text class="text-xs flex-1 min-w-0 text-muted-foreground">{t("settings.diagnosticsOffline")}</Text>
              </Row>
            </If>
          </Section>
        </View>
      </If>

      <If when={props.page === "agents"}>
        <View testID="settings-page-agents" class="gap-6">
          <PageIntro text={ready() ? t("settings.agentsDescription") : t("settings.wait")}>
            <Button
              testID="settings-agents-check-again"
              variant="outline"
              size="sm"
              loading={checkingAuth()}
              disabled={!ready() || device.loading()}
              onPress={checkAgain}
            >
              {t("common.checkAgain")}
            </Button>
          </PageIntro>
          <If when={deviceFailure()}>
            {(message) => <Alert testID="settings-agents-error" text={t("settings.agentsError", { error: message() })} />}
          </If>
          <AgentsPanel
            runtimes={loadedDevice()?.runtimes}
            onCheckAgain={checkAgain}
            checking={checkingAuth()}
            checkDisabled={!ready() || device.loading()}
          />
          <If when={deviceLoading()}>
            <Spinner label={t("settings.agentsLoading")} />
          </If>
          <ProvidersSection />
        </View>
      </If>

      <If when={props.page === "agents/pi"}>
        <View testID="settings-page-agents-pi">
          <KeysScreen
            onNotify={props.onNotify}
            leading={
              <View role="navigation" accessibilityLabel={t("settings.breadcrumb")} class="flex-row items-center gap-1">
                <Button testID="settings-back-agents" variant="ghost" size="sm" onPress={() => openSettings("agents")}>
                  {t("settings.page.agents")}
                </Button>
                <Text class="text-sm text-muted-foreground" accessibilityElementsHidden>›</Text>
                <Text class="text-sm text-muted-foreground">{t("keys.crumbPi")}</Text>
                <Text class="text-sm text-muted-foreground" accessibilityElementsHidden>›</Text>
                <Text class="text-sm font-semibold text-foreground">{t("keys.crumbKeys")}</Text>
              </View>
            }
          />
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

      <If when={props.page === "connectors"}>
        <View testID="settings-page-connectors" class="gap-6">
          <ConnectorsPage />
          {/* Connect apps (ADR-065 D2) shares the Connections page, shown when this build has anything under it. */}
          <If when={connectAppsAvailable()}>
            <View testID="settings-page-connect" class="gap-6">
              <ConnectAppsPage />
            </View>
          </If>
        </View>
      </If>

      <If when={props.page === "usage"}>
        <View testID="settings-page-usage" class="gap-6">
          <UsagePage />
        </View>
      </If>

      <If when={props.page === "permissions"}>
        <View testID="settings-page-permissions" class="gap-6">
          <PermissionsPage />
        </View>
      </If>

      <If when={props.page === "effects"}>
        <View testID="settings-page-effects" class="gap-6">
          <ExternalOperationsPage />
        </View>
      </If>

      <If when={props.page === "updates"}>
        <View testID="settings-page-updates" class="gap-6">
          <UpdateSettings releasePageUrl={brand.releasePageUrl} allowedOrigins={brand.externalOrigins} />
        </View>
      </If>

      <If when={props.page === "recovery"}>
        <View testID="settings-page-recovery" class="gap-6">
          <RecoveryPage />
        </View>
      </If>
    </View>
  );
}
