import brand, { firstRunRoleIds, rolePreset } from "../../../../brand.config.ts";
import { appLocale, t } from "../../i18n.ts";
import { batch, cleanup, computed, resource, signal, Text, View } from "nsh";
import type { ModelChoice } from "../../../../src/host/conversation/catalog.ts";
import type { RuntimeView } from "../../../../src/host/settings/types.ts";
import type { BotProfile } from "../../../../src/host/store/types.ts";
import { bridgeErrorText } from "../../statusCopy.ts";
import {
  boardView,
  connectView,
  dismissOnboarding,
  hostReady,
  openBots,
  openSettings,
  readConnectView,
  readDevice,
  reloadBoardView,
  saveBot,
  selectBot,
  setOnboardingHeld,
} from "../../store.ts";
import { choiceAvailability } from "../conversation/availability.ts";
import { createCommand } from "../conversation/command.ts";
import { AccountSection } from "../settings/AccountSection.tsx";
import { runtimeDisplayName, runtimeOutcomeText, runtimeStatus, type RuntimeStatusMeta } from "../settings/runtimeStatus.ts";
import { Badge, Button, RadioGroup, RadioGroupItem, Spinner, SERIF } from "../../ui/index.ts";

export interface OnboardingCliEntry {
  readonly choice: ModelChoice;
  readonly runtime: RuntimeView;
  readonly status: RuntimeStatusMeta;
  readonly selectable: boolean;
}

/**
 * Projects detected non-Pi CLI models in `#2546` catalog order for first-run onboarding:
 * - omits Pi (offered as its own "Pi with your own key" row) and key-profile entries
 * - omits not-installed and unreported runtimes
 * - disables signed-out, version-blocked, check-timed-out, and can't-run entries
 */
export function buildOnboardingCliEntries(
  models: readonly ModelChoice[],
  runtimes: readonly RuntimeView[],
): readonly OnboardingCliEntry[] {
  const entries: OnboardingCliEntry[] = [];
  for (const choice of models) {
    if (choice.keyProfile || choice.runtime === "pi") {
      continue;
    }
    const runtime = runtimes.find((view) => view.id === choice.runtime);
    if (runtime === undefined || runtime.outcome === "not-found") {
      continue;
    }
    const status = runtimeStatus(runtime);
    // Signed-out models are disabled here as in the Bot sheet (#2699); availability.ts no longer selects them either.
    const selectable = choiceAvailability(choice, runtimes).selectable && status.key !== "signed-out";
    entries.push({ choice, runtime, status, selectable });
  }
  return entries;
}

/** The names of the catalog's CLI agents this device reports as not installed, for the footer. */
function notInstalledNames(models: readonly ModelChoice[], runtimes: readonly RuntimeView[]): readonly string[] {
  const names = new Set<string>();
  for (const choice of models) {
    if (choice.keyProfile || choice.runtime === "pi") {
      continue;
    }
    if (runtimes.find((view) => view.id === choice.runtime)?.outcome === "not-found") {
      names.add(runtimeDisplayName(choice.runtime));
    }
  }
  return [...names];
}

/** A row's second line: why it cannot be chosen, else what choosing it means. */
function entryDetail(entry: OnboardingCliEntry): string | undefined {
  const { runtime, status } = entry;
  switch (status.key) {
    case "signed-out":
      return t("onboarding.signInFirst", { agent: entry.choice.label });
    case "version-blocked":
      return t("runtime.blocked");
    case "check-timed-out":
      return t("runtime.signInTimedOut");
    case "cant-run":
      return runtimeOutcomeText(runtime);
    case "needs-update":
      return runtime.minimumVersion !== undefined ? t("runtime.minimum", { version: runtime.minimumVersion }) : runtimeOutcomeText(runtime);
    case "not-checked":
      return t("onboarding.signInWhenNeeded");
    default:
      return runtime.version ? t("onboarding.version", { version: runtime.version }) : undefined;
  }
}

/** The Pi row's id in the selection: it creates no Bot here but opens Pi's provider keys. */
const PI_WITH_KEY = "pi-with-key";

/**
 * First run (FirstRun board, #2984): "Choose where your Bots run" over one radio list of the agents installed on this
 * device (from `settings.device`) and Pi with your own key. Signed-out and otherwise unusable agents stay listed but
 * disabled with their status; Check again re-reads with a sign-in probe. Continue seeds the presets named by
 * `brand.firstRun` in brand order (stable Bot ids per mount so retries never duplicate), or, for Pi, opens
 * Settings › Agents › Pi keys. When the build composes a product account, a skippable sign-in step follows the Bots.
 */
export function OnboardingScreen() {
  // Stable per-preset ids drawn once per mount so a retried Continue after a refusal saves the same profiles and never duplicates.
  const botIdsByRole = new Map<string, string>();
  const fallbackBotId = crypto.randomUUID();
  const botIdForRole = (roleId: string): string => {
    let id = botIdsByRole.get(roleId);
    if (id === undefined) {
      id = crypto.randomUUID();
      botIdsByRole.set(roleId, id);
    }
    return id;
  };

  const preferredChoice = signal<string | null>(null);
  const step = signal<"agents" | "account">("agents");
  const createdFirstBotId = signal<string | null>(null);
  const checkingAccount = signal(false);
  const accountLookupError = signal<string | null>(null);
  const saveCommand = createCommand();
  const busy = () => saveCommand.busy() || checkingAccount();
  let mounted = true;
  cleanup(() => {
    mounted = false;
    setOnboardingHeld(false);
  });

  const deviceReads = signal(0);
  // Consumed once by the read that Check again triggers, so a Host restart while mounted gets the default read.
  let pendingCheckAuth = false;
  const activeCheckAuth = signal(false);
  const device = resource(
    () => (hostReady() ? deviceReads() : false),
    async () => {
      const checkAuth = pendingCheckAuth;
      pendingCheckAuth = false;
      activeCheckAuth.set(checkAuth);
      return await readDevice(checkAuth ? { checkAuth: true } : undefined);
    },
  );
  const checkingAuth = computed(() => device.loading() && activeCheckAuth());
  const deviceFailure = () => {
    const error = device.error();
    return error === undefined ? null : bridgeErrorText(error);
  };
  const checkAgain = () => {
    if (!hostReady() || device.loading()) {
      return;
    }
    pendingCheckAuth = true;
    deviceReads.update((n) => n + 1);
  };

  const cliEntries = computed<readonly OnboardingCliEntry[]>(() => {
    const currentDevice = device();
    const models = boardView()?.models;
    if (currentDevice === undefined || models === undefined) {
      return [];
    }
    return buildOnboardingCliEntries(models, currentDevice.runtimes);
  });
  const missing = computed<readonly string[]>(() => {
    const currentDevice = device();
    const models = boardView()?.models;
    return currentDevice === undefined || models === undefined ? [] : notInstalledNames(models, currentDevice.runtimes);
  });

  // The user's choice while it stays selectable; else the first selectable CLI, re-aligned after Check again.
  // Pi is chosen only by the user, so a device with no ready CLI starts with nothing chosen.
  const selected = computed<string | null>(() => {
    const preferred = preferredChoice();
    if (preferred === PI_WITH_KEY) {
      return PI_WITH_KEY;
    }
    const entries = cliEntries();
    const match = entries.find((entry) => entry.choice.id === preferred && entry.selectable)
      ?? entries.find((entry) => entry.selectable);
    return match?.choice.id ?? null;
  });
  const selectedEntry = () => cliEntries().find((entry) => entry.choice.id === selected());

  const continueLabel = () => {
    const choice = selected();
    if (choice === PI_WITH_KEY) return t("onboarding.continueWith", { agent: runtimeDisplayName("pi") });
    const entry = selectedEntry();
    return entry === undefined ? t("onboarding.continue") : t("onboarding.continueWith", { agent: entry.choice.label });
  };

  const finishOnboarding = (firstBotId: string | null) => {
    batch(() => {
      if (firstBotId !== null) selectBot(firstBotId);
      reloadBoardView();
      dismissOnboarding();
      openBots();
    });
  };

  const buildProfiles = (entry: OnboardingCliEntry): readonly BotProfile[] => {
    const roles = boardView()?.roles ?? [];
    if (roles.length === 0) {
      return [
        {
          id: fallbackBotId,
          name: entry.choice.label,
          role: t("onboarding.fallbackRole"),
          persona: t("onboarding.fallbackPersona"),
          model: entry.choice.id,
        },
      ];
    }
    const locale = appLocale();
    return firstRunRoleIds(roles, brand.firstRun).map((roleId) => {
      const preset = rolePreset(roleId, locale);
      return {
        id: botIdForRole(roleId),
        name: preset.label,
        role: preset.role,
        persona: preset.persona,
        model: entry.choice.id,
        preset: roleId,
      };
    });
  };

  const createFirstBots = async (entry: OnboardingCliEntry) => {
    // Hold first run mounted across the whole batch (and any retry on failure) so a Host hint after Bot #1 cannot unmount us.
    setOnboardingHeld(true);
    const profiles = buildProfiles(entry);
    const saved = await saveCommand.run(async () => {
      for (const profile of profiles) {
        await saveBot({ ...profile, autonomy: "auto" });
      }
    });
    if (!saved) return;
    if (!mounted) {
      reloadBoardView();
      return;
    }
    const firstBotId = profiles[0]?.id ?? null;
    const existing = connectView();
    if (existing !== undefined) {
      if (existing.account !== null) {
        batch(() => {
          createdFirstBotId.set(firstBotId);
          accountLookupError.set(null);
          step.set("account");
        });
        return;
      }
      finishOnboarding(firstBotId);
      return;
    }

    // Account discovery runs separately from Bot persistence so an account lookup error never blocks entering the app.
    checkingAccount.set(true);
    try {
      const connect = await readConnectView();
      if (!mounted) {
        reloadBoardView();
        return;
      }
      if (connect.account !== null) {
        batch(() => {
          createdFirstBotId.set(firstBotId);
          accountLookupError.set(null);
          step.set("account");
        });
        return;
      }
      finishOnboarding(firstBotId);
    } catch (error) {
      if (!mounted) {
        reloadBoardView();
        return;
      }
      batch(() => {
        createdFirstBotId.set(firstBotId);
        accountLookupError.set(bridgeErrorText(error));
        step.set("account");
      });
    } finally {
      checkingAccount.set(false);
    }
  };

  const retryAccountLookup = async () => {
    if (checkingAccount()) return;
    checkingAccount.set(true);
    accountLookupError.set(null);
    try {
      const connect = await readConnectView();
      if (!mounted) return;
      if (connect.account === null) {
        finishOnboarding(createdFirstBotId());
      }
    } catch (error) {
      if (!mounted) return;
      accountLookupError.set(bridgeErrorText(error));
    } finally {
      checkingAccount.set(false);
    }
  };

  const handleContinue = () => {
    if (busy()) {
      return;
    }
    if (selected() === PI_WITH_KEY) {
      batch(() => {
        dismissOnboarding();
        openSettings("agents/pi");
      });
      return;
    }
    const entry = selectedEntry();
    if (entry !== undefined && !device.loading()) {
      void createFirstBots(entry);
    }
  };

  const continueDisabled = () =>
    busy() || selected() === null || (selected() !== PI_WITH_KEY && (!hostReady() || device.loading()));

  const accountError = () => {
    if (connectView()?.account) return null;
    const explicit = accountLookupError();
    if (explicit !== null) return explicit;
    const error = connectView.error();
    return error === undefined ? null : bridgeErrorText(error);
  };

  return (
    <View testID="onboarding-screen" class="w-full max-w-lg gap-5">
      <If
        when={step() === "account"}
        else={
          <>
            <View class="items-center gap-1.5">
              <Text role="header" accessibilityLevel={1} class={`${SERIF} text-xl font-semibold text-foreground text-center`}>
                {t("onboarding.title")}
              </Text>
              <Text class="text-sm text-muted-foreground text-center text-pretty">{t("onboarding.description")}</Text>
            </View>

            <If when={device() === undefined && deviceFailure() === null}>
              <View testID="onboarding-loading" class="items-center py-4">
                <Spinner label={t("onboarding.checking")} />
              </View>
            </If>

            <If when={deviceFailure()}>
              {(message) => (
                <View role="alert" testID="onboarding-device-error">
                  <Text class="text-xs text-destructive">{t("onboarding.checkError", { error: message() })}</Text>
                </View>
              )}
            </If>

            <RadioGroup
              testID="onboarding-agents"
              accessibilityLabel={t("onboarding.agents")}
              value={selected()}
              onValueChange={(value) => preferredChoice.set(value)}
              class="rounded-lg border border-border p-1"
            >
              <Each of={cliEntries()} key={(entry) => entry.choice.id}>
                {(entry) => (
                  <RadioGroupItem
                    testID={`onboarding-cli-${entry().choice.id}`}
                    value={entry().choice.id}
                    label={entry().choice.label}
                    description={entryDetail(entry())}
                    disabled={!entry().selectable || busy()}
                    accessibilityLabel={`${entry().choice.label}, ${entry().status.label}`}
                  >
                    <Badge testID={`onboarding-cli-${entry().choice.id}-status`} variant={entry().status.variant} accessibilityLabel={entry().status.label}>
                      {entry().status.symbol}
                      {entry().status.label}
                    </Badge>
                  </RadioGroupItem>
                )}
              </Each>
              <RadioGroupItem
                testID="onboarding-pi-key"
                value={PI_WITH_KEY}
                label={t("onboarding.piWithKey")}
                description={t("onboarding.piDescription")}
                disabled={busy()}
              >
                <Badge variant="secondary" testID="onboarding-pi-key-status">
                  {t("onboarding.piKeyStatus")}
                </Badge>
              </RadioGroupItem>
            </RadioGroup>

            <If when={device() !== undefined && cliEntries().every((entry) => !entry.selectable)}>
              <Text testID="onboarding-no-selectable" class="text-xs text-muted-foreground">
                {cliEntries().length === 0 ? t("onboarding.noneInstalled") : t("onboarding.noneReady")}
              </Text>
            </If>

            <View class="flex-row items-center gap-3">
              <Text class="text-xs flex-1 min-w-0 text-muted-foreground">{t("onboarding.checkAgainHint")}</Text>
              <Button
                testID="onboarding-check-again"
                variant="secondary"
                size="sm"
                loading={checkingAuth()}
                disabled={!hostReady() || device.loading() || busy()}
                onPress={checkAgain}
              >
                {t("common.checkAgain")}
              </Button>
            </View>

            <If when={saveCommand.error()}>
              {(message) => (
                <View role="alert" testID="onboarding-save-error">
                  <Text class="text-xs text-destructive">{message()}</Text>
                </View>
              )}
            </If>

            <Button
              testID="onboarding-continue"
              size="lg"
              loading={busy()}
              disabled={continueDisabled()}
              onPress={handleContinue}
            >
              {continueLabel()}
            </Button>

            <View class="items-center gap-0.5">
              <Text class="text-xs text-muted-foreground text-center">{t("onboarding.laterHint")}</Text>
              <If when={missing().length > 0}>
                <Text testID="onboarding-not-installed" class="text-xs text-muted-foreground text-center">
                  {t("onboarding.notInstalled", { agents: missing().join(t("onboarding.listSeparator")) })}
                </Text>
              </If>
            </View>
          </>
        }
      >
        <View testID="onboarding-account-step" class="gap-5">
          <If when={connectView()?.account}>
            {(account) => (
              <>
                <View class="items-center gap-1.5">
                  <Text role="header" accessibilityLevel={1} class={`${SERIF} text-xl font-semibold text-foreground text-center`}>
                    {t("onboarding.account.title", { product: account().label })}
                  </Text>
                  <Text class="text-sm text-muted-foreground text-center text-pretty">
                    {t("onboarding.account.description", { product: account().label })}
                  </Text>
                </View>
                <AccountSection account={account()} />
              </>
            )}
          </If>
          <If when={accountError()}>
            {(message) => (
              <View role="alert" testID="onboarding-account-error" class="flex-row items-center gap-3">
                <Text class="flex-1 text-xs text-destructive">{t("connect.unavailable", { error: message() })}</Text>
                <Button
                  testID="onboarding-account-retry"
                  variant="outline"
                  size="sm"
                  loading={checkingAccount()}
                  onPress={() => void retryAccountLookup()}
                >
                  {t("common.retry")}
                </Button>
              </View>
            )}
          </If>
          <If
            when={connectView()?.account?.status.state === "connected"}
            else={
              <Button
                testID="onboarding-account-skip"
                variant="outline"
                size="lg"
                onPress={() => finishOnboarding(createdFirstBotId())}
              >
                {t("onboarding.account.skip")}
              </Button>
            }
          >
            <Button
              testID="onboarding-account-finish"
              size="lg"
              onPress={() => finishOnboarding(createdFirstBotId())}
            >
              {t("onboarding.continue")}
            </Button>
          </If>
        </View>
      </If>
    </View>
  );
}
