import { formatNumber, t } from "../../i18n.ts";
import { errorText } from "../../statusCopy.ts";
import { cleanup, signal, Text, untracked, View } from "nsh";
import type { ModelChoice } from "../../../../src/host/conversation/catalog.ts";
import type { DreamingSetting, HostSettings } from "../../../../src/host/settings/types.ts";
import { toBridgeCallError } from "../../bridge.ts";
import { groupByAgent, modelName } from "./modelGroups.ts";
import { Row } from "./SettingsLayout.tsx";
import { Button, Checkbox, Switch } from "../../ui/index.ts";

/**
 * The rows of Settings › General's Dreaming section: the global switch and the preferred models, in the order picked;
 * K8 reads them when the app next starts. The draft
 * starts from `saved` when the form mounts (each settings load mounts a new form); a save keeps it. Save waits while
 * `reading`: the read in flight mounts a new form from a value that may predate the save and drops its reply.
 */
export function DreamingForm(props: {
  saved: () => DreamingSetting;
  models: readonly ModelChoice[];
  reading: boolean;
  save: (setting: DreamingSetting) => Promise<HostSettings>;
  onSaved: (setting: DreamingSetting) => void;
}) {
  const draft = signal<DreamingSetting>(untracked(props.saved));
  const busy = signal(false);
  const saved = signal(false);
  const saveError = signal<string | null>(null);
  // A save can land after a Refresh replaced this form or the section unmounted: it then changes nothing.
  let mounted = true;
  cleanup(() => {
    mounted = false;
  });

  const known = () => new Set(props.models.map((model) => model.id));
  const departed = () => draft().models.filter((id) => !known().has(id));
  const rank = (id: string) => draft().models.indexOf(id) + 1;
  const toggle = (id: string) =>
    draft.update((current) => ({
      ...current,
      models: current.models.includes(id) ? current.models.filter((model) => model !== id) : [...current.models, id],
    }));

  const save = async () => {
    if (busy() || props.reading) {
      return;
    }
    busy.set(true);
    saved.set(false);
    saveError.set(null);
    try {
      const settings = await props.save(draft());
      if (mounted) {
        props.onSaved(settings.dreaming);
        saved.set(true);
      }
    } catch (error) {
      if (mounted) {
        saveError.set(toBridgeCallError(error).code);
      }
    } finally {
      if (mounted) {
        busy.set(false);
      }
    }
  };

  return (
    <View testID="settings-dreaming-form">
      <Row label={t("dreaming.enabled")}>
        <Switch
          testID="settings-dreaming-switch"
          accessibilityLabel={t("dreaming.enabled")}
          checked={draft().enabled}
          onChange={(enabled) => draft.update((current) => ({ ...current, enabled }))}
        />
      </Row>
      <Row start label={t("dreaming.models")} description={t("dreaming.preferredFirst")}>
      <View role="group" accessibilityLabel={t("dreaming.preferredModels")} class="flex-1 min-w-48 gap-1.5">
        {/* Pick the agent, then its model (#2992): each agent's models under its name, Pi's keys profiles under Pi. */}
        <Each of={groupByAgent(props.models)} key={(group) => group.runtime}>
          {(group) => (
            <View role="group" accessibilityLabel={group().agent} testID={`settings-dreaming-agent-${group().runtime}`} class="gap-1.5">
              <Text class="text-xs font-medium text-muted-foreground">{group().agent}</Text>
              <Each of={group().models} key={(model) => model.id}>
                {(model) => (
                  <Checkbox
                    testID={`settings-dreaming-model-${model().id}`}
                    label={rank(model().id) > 0 ? t("dreaming.rankedModel", { model: modelName(model()), rank: formatNumber(rank(model().id)) }) : modelName(model())}
                    checked={rank(model().id) > 0}
                    onChange={() => toggle(model().id)}
                  />
                )}
              </Each>
            </View>
          )}
        </Each>
        <Each of={departed()} key={(id) => id}>
          {(id) => (
            <Checkbox
              testID={`settings-dreaming-model-${id()}`}
              label={t("dreaming.departedModel", { model: id(), rank: formatNumber(rank(id())) })}
              checked
              onChange={() => toggle(id())}
            />
          )}
        </Each>
      </View>
      </Row>
      <Row>
        <View class="flex-1 min-w-40">
          <If when={saved()}>
            <View testID="settings-dreaming-result" role="region" accessibilityLiveRegion="polite">
              <Text class="text-xs text-muted-foreground">{t("dreaming.saved")}</Text>
            </View>
          </If>
          <If when={saveError()}>
            {(message) => (
              <View testID="settings-dreaming-error" role="alert">
                <Text class="text-xs text-destructive">{t("dreaming.saveError", { error: errorText(message()) })}</Text>
              </View>
            )}
          </If>
        </View>
        <Button
          testID="settings-dreaming-save"
          size="sm"
          loading={busy()}
          disabled={props.reading}
          onPress={() => void save()}
        >
          {t("dreaming.save")}
        </Button>
      </Row>
    </View>
  );
}
