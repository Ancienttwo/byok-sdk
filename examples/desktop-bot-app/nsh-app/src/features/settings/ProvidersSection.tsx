import { signal, Text, View } from "nsh";
import { toBridgeCallError } from "../../bridge.ts";
import { formatDate, formatNumber, t } from "../../i18n.ts";
import { bridgeErrorText } from "../../statusCopy.ts";
import { clearProviderExhaustion, providersView, reloadProvidersView, saveProviders } from "../../store.ts";
import type {
  ModelProfileOverlay,
  ProviderConfiguration,
  ProviderModelView,
  ProvidersView,
} from "../../../../src/bridge/domains/settings.ts";
import { Button, Icon, Input, Select, Switch } from "../../ui/index.ts";
import { groupByAgent, modelName } from "./modelGroups.ts";
import { Row, Section } from "./SettingsLayout.tsx";

type Tier = "fast" | "deep";

/** The coordinator option that sets none: each Bot then talks on its own AI (K8's `coordinatorKey`, #2995). */
const EACH_BOT = "";

/** The configuration with `coordinator` set to `id`, or without one for `EACH_BOT`. */
export function withCoordinator(configuration: ProviderConfiguration, id: string): ProviderConfiguration {
  const { coordinator: _previous, ...rest } = configuration;
  return id === EACH_BOT ? rest : { ...rest, coordinator: id };
}

/** The order the Bot tries its AIs in: the owner's rank first (lower first), then the name. */
export function orderedWorkers(view: ProvidersView): ProviderModelView[] {
  const rank = (model: ProviderModelView) => model.effective.priority ?? Number.MAX_SAFE_INTEGER;
  return view.models
    .filter((model) => model.executor)
    .slice()
    .sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label));
}

/** The configuration with `id` moved `by` places in the work order; every listed AI gets its rank 1..n. */
export function moveWorker(view: ProvidersView, id: string, by: -1 | 1): ProviderConfiguration {
  const order = orderedWorkers(view).map((model) => model.id);
  const from = order.indexOf(id);
  const to = from + by;
  if (from < 0 || to < 0 || to >= order.length) return view.configuration;
  [order[from], order[to]] = [order[to]!, order[from]!];
  const overlays = { ...view.configuration.overlays };
  order.forEach((key, index) => {
    overlays[key] = { ...overlays[key], priority: index + 1 };
  });
  return { ...view.configuration, overlays };
}

/** The configuration with `patch` laid over `id`'s own preferences (an emptied note is dropped). */
export function withOverlay(view: ProvidersView, id: string, patch: ModelProfileOverlay): ProviderConfiguration {
  const next: Record<string, unknown> = { ...view.configuration.overlays?.[id], ...patch };
  if (typeof next.note === "string" && next.note.trim() === "") delete next.note;
  return { ...view.configuration, overlays: { ...view.configuration.overlays, [id]: next as ModelProfileOverlay } };
}

function tierOf(model: ProviderModelView): Tier | undefined {
  return model.effective.status === "classified" ? model.effective.tier.value : undefined;
}

/** One plain line: what the AI is for, and how much of its allowance is left. */
function workerLine(model: ProviderModelView): string {
  const parts: string[] = [];
  const tier = tierOf(model);
  parts.push(tier === undefined ? t("providers.tier.unset") : t(`providers.tier.${tier}`));
  if (model.exhausted) {
    parts.push(t("providers.outUntil", { at: formatDate(model.exhausted.until) }));
  } else if (model.effective.unavailable) {
    parts.push(t("providers.unavailable"));
  } else {
    const used = Math.max(0, ...(model.quota?.windows ?? []).map((window) => window.usedRatio));
    if (model.quota?.kind === "available" && (model.quota.windows?.length ?? 0) > 0) {
      parts.push(t("providers.used", { share: formatNumber(Math.min(1, used), { style: "percent", maximumFractionDigits: 0 }) }));
    } else if (model.quota?.kind === "reauth_required") {
      parts.push(t("providers.signInAgain"));
    }
  }
  if (model.effective.note) parts.push(model.effective.note.value);
  return parts.join(" · ");
}

/**
 * AI accounts › "Who does the work" (ADR-064 D3–D6): the AI that talks with the owner and hands out the work, then the
 * AIs that do it, in the order the Bot tries them. The owner moves an AI up or down, turns it off, says whether it suits
 * quick or careful work, leaves it a note the Bot reads, and lets one that ran out of quota take work again early. All
 * of it saves at once (`settings.setProviders`); nothing here is a model id or a runtime name.
 */
export function ProvidersSection() {
  const saving = signal(false);
  const error = signal<string | null>(null);
  const editing = signal<string | null>(null);
  const draft = signal("");

  const run = async (work: () => Promise<void>) => {
    if (saving()) return;
    saving.set(true);
    error.set(null);
    try {
      await work();
    } catch (failure) {
      error.set(toBridgeCallError(failure).message);
    } finally {
      saving.set(false);
    }
  };
  const save = (next: (view: ProvidersView) => ProviderConfiguration) => {
    const view = providersView();
    if (view) void run(() => saveProviders(next(view)));
  };
  const readFailure = () => {
    const failure = providersView.error();
    return failure === undefined ? null : bridgeErrorText(failure);
  };
  // "Each Bot's own AI" first, then every AI that can talk, under its agent (#2992).
  const coordinators = () => [
    { value: EACH_BOT, title: t("providers.coordinatorEachBot") },
    ...groupByAgent((providersView()?.models ?? []).filter((model) => model.coordinator !== undefined)).flatMap((group) =>
      group.models.map((model) => ({ value: model.id, title: modelName(model), group: group.agent })),
    ),
  ];
  const workers = () => {
    const view = providersView();
    return view ? orderedWorkers(view) : [];
  };

  return (
    <View testID="providers-section" class="gap-6">
      <If when={readFailure()}>
        {(message) => (
          <View role="alert" testID="providers-error" class="flex-row items-center gap-3">
            <Text class="flex-1 text-xs text-destructive">{t("providers.readFailed", { error: message() })}</Text>
            <Button testID="providers-retry" variant="outline" size="sm" loading={providersView.loading()} onPress={reloadProvidersView}>
              {t("common.retry")}
            </Button>
          </View>
        )}
      </If>
      <If when={providersView()}>
        {(view) => (
          <View class="gap-6">
            <Section title={t("providers.coordinatorTitle")} testID="providers-coordinator">
              <Row
                label={t("providers.coordinatorLabel")}
                description={view().configuration.coordinator === undefined ? t("providers.coordinatorUnset") : t("providers.coordinatorHint")}
              >
                <Select
                  testID="providers-coordinator-select"
                  items={coordinators()}
                  value={view().configuration.coordinator ?? EACH_BOT}
                  disabled={saving()}
                  onValueChange={(value) => {
                    if (value !== null) save((current) => withCoordinator(current.configuration, value));
                  }}
                />
              </Row>
            </Section>
            <Section
              title={t("providers.workersTitle")}
              testID="providers-workers"
              help={[t("providers.workersHelp")]}
            >
              <If when={workers().length > 0} else={<Row testID="providers-none" description={t("providers.none")} label={t("providers.noneTitle")} />}>
                <Each of={workers()} key={(model) => model.id}>
                  {(model, index) => (
                    <Row
                      testID={`provider-${model().id}`}
                      label={t("providers.rank", { rank: String(index() + 1), name: model().label })}
                      description={workerLine(model())}
                    >
                      <View class="flex-row flex-wrap items-center gap-2">
                        <If when={model().exhausted}>
                          <Button
                            testID={`provider-${model().id}-resume`}
                            variant="outline"
                            size="sm"
                            disabled={saving()}
                            onPress={() => void run(() => clearProviderExhaustion(view().deviceId, model().id))}
                          >
                            {t("providers.resumeNow")}
                          </Button>
                        </If>
                        <Select
                          testID={`provider-${model().id}-tier`}
                          items={[
                            { value: "fast", title: t("providers.tier.fast") },
                            { value: "deep", title: t("providers.tier.deep") },
                          ]}
                          value={tierOf(model())}
                          placeholder={t("providers.tier.choose")}
                          disabled={saving()}
                          onValueChange={(value) =>
                            value !== null &&
                            save((current) =>
                              withOverlay(
                                current,
                                model().id,
                                model().effective.status === "classified"
                                  ? { tier: value as Tier }
                                  : { classification: { tier: value as Tier, capabilities: [] } },
                              ),
                            )
                          }
                        />
                        <Button
                          testID={`provider-${model().id}-note`}
                          variant="ghost"
                          size="icon-sm"
                          accessibilityLabel={t("providers.noteLabel", { name: model().label })}
                          disabled={saving()}
                          onPress={() => {
                            draft.set(model().effective.note?.value ?? "");
                            editing.set(model().id);
                          }}
                        >
                          <Icon name="pencil" />
                        </Button>
                        <Button
                          testID={`provider-${model().id}-up`}
                          variant="ghost"
                          size="icon-sm"
                          accessibilityLabel={t("providers.moveUp", { name: model().label })}
                          disabled={saving() || index() === 0}
                          onPress={() => save((current) => moveWorker(current, model().id, -1))}
                        >
                          <Icon name="arrow-up" />
                        </Button>
                        <Button
                          testID={`provider-${model().id}-down`}
                          variant="ghost"
                          size="icon-sm"
                          accessibilityLabel={t("providers.moveDown", { name: model().label })}
                          disabled={saving() || index() === workers().length - 1}
                          onPress={() => save((current) => moveWorker(current, model().id, 1))}
                        >
                          <Icon name="arrow-down" />
                        </Button>
                        <Switch
                          testID={`provider-${model().id}-enabled`}
                          checked={model().effective.enabled}
                          disabled={saving()}
                          accessibilityLabel={t("providers.useLabel", { name: model().label })}
                          onChange={(on) => save((current) => withOverlay(current, model().id, { enabled: on }))}
                        />
                      </View>
                      <If when={editing() === model().id}>
                        <View class="w-full flex-row items-center gap-2">
                          <Input
                            testID={`provider-${model().id}-note-input`}
                            class="flex-1"
                            value={draft()}
                            maxLength={200}
                            placeholder={t("providers.notePlaceholder")}
                            accessibilityLabel={t("providers.noteLabel", { name: model().label })}
                            onChange={(e) => draft.set(e.value)}
                          />
                          <Button
                            testID={`provider-${model().id}-note-save`}
                            size="sm"
                            disabled={saving()}
                            onPress={() => {
                              const note = draft();
                              editing.set(null);
                              save((current) => withOverlay(current, model().id, { note }));
                            }}
                          >
                            {t("common.save")}
                          </Button>
                          <Button testID={`provider-${model().id}-note-cancel`} variant="ghost" size="sm" onPress={() => editing.set(null)}>
                            {t("common.cancel")}
                          </Button>
                        </View>
                      </If>
                    </Row>
                  )}
                </Each>
              </If>
            </Section>
          </View>
        )}
      </If>
      <If when={error()}>
        {(message) => <Text role="alert" testID="providers-save-error" class="text-xs text-destructive">{t("providers.saveFailed", { error: message() })}</Text>}
      </If>
    </View>
  );
}
