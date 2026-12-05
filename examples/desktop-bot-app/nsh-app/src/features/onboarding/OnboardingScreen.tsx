import { rolePreset } from "../../../../brand.config.ts";
import { appLocale, t } from "../../i18n.ts";
import { batch, cleanup, computed, resource, signal, Text, View } from "nsh";
import type { ModelChoice } from "../../../../src/host/conversation/catalog.ts";
import type { RuntimeView } from "../../../../src/host/settings/types.ts";
import type { BotProfile } from "../../../../src/host/store/types.ts";
import { bridgeErrorText } from "../../statusCopy.ts";
import {
  dismissOnboarding,
  hostReady,
  boardView,
  readDevice,
  reloadBoardView,
  saveBot,
  selectBot,
  openBots,
  openSettings,
} from "../../store.ts";
import { Badge, Button, captionTextClass, cx, RadioGroup, RadioRow, Spinner } from "../../ui/index.ts";
import { choiceAvailability } from "../conversation/availability.ts";
import { createCommand } from "../conversation/command.ts";
import { runtimeDisplayName, runtimeOutcomeText, runtimeStatus, type RuntimeStatusMeta } from "../settings/runtimeStatus.ts";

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
 * First run (FirstRun board): "Choose where your Bots run" over one radio list of the agents installed on this
 * device (from `settings.device`) and Pi with your own key. Signed-out and otherwise unusable agents stay listed but
 * disabled with their status; Check again re-reads with a sign-in probe. The primary button names the choice and
 * creates the first Bot with it (`bot.save`), or, for Pi, opens Settings › Agents › Pi keys.
 */
export function OnboardingScreen() {
  // Stable across retries so a retried Continue after a transient refusal never creates a duplicate Bot.
  const botId = crypto.randomUUID();
  const preferredChoice = signal<string | null>(null);
  const saveCommand = createCommand();
  let mounted = true;
  cleanup(() => {
    mounted = false;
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

  const createFirstBot = async (entry: OnboardingCliEntry) => {
    const roleId = boardView()?.roles[0]?.id;
    const preset = roleId === undefined ? undefined : rolePreset(roleId, appLocale());
    const profile: BotProfile = {
      id: botId,
      name: preset?.label ?? entry.choice.label,
      role: preset?.role ?? t("onboarding.fallbackRole"),
      persona: preset?.persona ?? t("onboarding.fallbackPersona"),
      model: entry.choice.id,
    };
    if (await saveCommand.run(() => saveBot(profile))) {
      if (!mounted) {
        reloadBoardView();
        return;
      }
      batch(() => {
        selectBot(profile.id);
        reloadBoardView();
        dismissOnboarding();
        openBots();
      });
    }
  };

  const handleContinue = () => {
    if (saveCommand.busy()) {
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
      void createFirstBot(entry);
    }
  };

  const continueDisabled = () =>
    saveCommand.busy() || selected() === null || (selected() !== PI_WITH_KEY && (!hostReady() || device.loading()));

  return (
    <View testID="onboarding-screen" class="w-full max-w-lg gap-5">
      <View class="items-center gap-1.5">
        <Text role="header" accessibilityLevel={1} class="text-xl font-semibold text-foreground text-center">
          {t("onboarding.title")}
        </Text>
        <Text class="text-sm text-muted-foreground text-center">{t("onboarding.description")}</Text>
      </View>

      <If when={device() === undefined && deviceFailure() === null}>
        <View testID="onboarding-loading" class="items-center py-4">
          <Spinner label={t("onboarding.checking")} />
        </View>
      </If>

      <If when={deviceFailure()}>
        {(message) => (
          <View role="alert" testID="onboarding-device-error">
            <Text class={cx(captionTextClass(), "text-destructive")}>{t("onboarding.checkError", { error: message() })}</Text>
          </View>
        )}
      </If>

      <RadioGroup testID="onboarding-agents" accessibilityLabel={t("onboarding.agents")}>
        <Each of={cliEntries()} key={(entry) => entry.choice.id}>
          {(entry, index) => (
            <RadioRow
              testID={`onboarding-cli-${entry().choice.id}`}
              title={entry().choice.label}
              description={entryDetail(entry())}
              checked={selected() === entry().choice.id}
              disabled={!entry().selectable || saveCommand.busy()}
              separated={index() > 0}
              accessibilityLabel={`${entry().choice.label}, ${entry().status.label}`}
              trailing={
                <Badge
                  testID={`onboarding-cli-${entry().choice.id}-status`}
                  variant={entry().status.variant}
                  symbol={entry().status.symbol}
                  label={entry().status.label}
                />
              }
              onSelect={() => preferredChoice.set(entry().choice.id)}
            />
          )}
        </Each>
        <RadioRow
          testID="onboarding-pi-key"
          title={t("onboarding.piWithKey")}
          description={t("onboarding.piDescription")}
          checked={selected() === PI_WITH_KEY}
          disabled={saveCommand.busy()}
          separated={cliEntries().length > 0}
          trailing={<Badge testID="onboarding-pi-key-status" label={t("onboarding.piKeyStatus")} />}
          onSelect={() => preferredChoice.set(PI_WITH_KEY)}
        />
      </RadioGroup>

      <If when={device() !== undefined && cliEntries().every((entry) => !entry.selectable)}>
        <Text testID="onboarding-no-selectable" class={cx(captionTextClass(), "text-muted-foreground")}>
          {cliEntries().length === 0 ? t("onboarding.noneInstalled") : t("onboarding.noneReady")}
        </Text>
      </If>

      <View class="flex-row items-center gap-3">
        <Text class={cx(captionTextClass(), "flex-1 min-w-0 text-muted-foreground")}>{t("onboarding.checkAgainHint")}</Text>
        <Button
          testID="onboarding-check-again"
          variant="secondary"
          size="sm"
          loading={checkingAuth()}
          disabled={!hostReady() || device.loading() || saveCommand.busy()}
          onPress={checkAgain}
        >
          {t("common.checkAgain")}
        </Button>
      </View>

      <If when={saveCommand.error()}>
        {(message) => (
          <View role="alert" testID="onboarding-save-error">
            <Text class={cx(captionTextClass(), "text-destructive")}>{message()}</Text>
          </View>
        )}
      </If>

      <Button
        testID="onboarding-continue"
        size="lg"
        loading={saveCommand.busy()}
        disabled={continueDisabled()}
        onPress={handleContinue}
      >
        {continueLabel()}
      </Button>

      <View class="items-center gap-0.5">
        <Text class={cx(captionTextClass(), "text-muted-foreground text-center")}>{t("onboarding.laterHint")}</Text>
        <If when={missing().length > 0}>
          <Text testID="onboarding-not-installed" class={cx(captionTextClass(), "text-muted-foreground text-center")}>
            {t("onboarding.notInstalled", { agents: missing().join(t("onboarding.listSeparator")) })}
          </Text>
        </If>
      </View>
    </View>
  );
}
