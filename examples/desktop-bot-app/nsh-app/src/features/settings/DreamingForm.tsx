import brand from "../../../../brand.config.ts";
import { t } from "../../i18n.ts";
import { errorText } from "../../statusCopy.ts";
import { cleanup, signal, Text, untracked, View } from "nsh";
import type { ModelChoice } from "../../../../src/host/conversation/catalog.ts";
import type { DreamingSetting, HostSettings } from "../../../../src/host/settings/types.ts";
import { toBridgeCallError } from "../../bridge.ts";
import { groupByAgent, modelName } from "./modelGroups.ts";
import { Row } from "./SettingsLayout.tsx";
import { Select, Switch } from "../../ui/index.ts";

/** The Select value for "each Bot's own AI": an empty `models` list, so a dream takes the Bot's own template. */
const EACH_BOT = "";

/**
 * The rows of Settings › General's overnight memory section (settings review 2026-12-10): the switch and which AI
 * tidies, each saved the moment it changes; K8 reads them when the app next starts, which the last row says. The
 * value starts from `saved` when the form mounts (each settings load mounts a new form); a save keeps it. While
 * `reading`, the controls wait: the read in flight mounts a new form from a value that may predate a save.
 */
export function DreamingForm(props: {
  saved: () => DreamingSetting;
  models: readonly ModelChoice[];
  reading: boolean;
  save: (setting: DreamingSetting) => Promise<HostSettings>;
  onSaved: (setting: DreamingSetting) => void;
}) {
  const value = signal<DreamingSetting>(untracked(props.saved));
  const busy = signal(false);
  const saved = signal(false);
  const saveError = signal<string | null>(null);
  // A save can land after a read replaced this form or the section unmounted: it then changes nothing.
  let mounted = true;
  cleanup(() => {
    mounted = false;
  });

  const save = async (next: DreamingSetting) => {
    if (busy() || props.reading) return;
    const prior = value();
    value.set(next);
    busy.set(true);
    saved.set(false);
    saveError.set(null);
    try {
      const settings = await props.save(next);
      if (mounted) {
        props.onSaved(settings.dreaming);
        saved.set(true);
      }
    } catch (error) {
      if (mounted) {
        value.set(prior);
        saveError.set(toBridgeCallError(error).code);
      }
    } finally {
      if (mounted) busy.set(false);
    }
  };

  // One AI, or each Bot's own: the first of a list saved before this form keeps its place, and one that left the
  // catalog stays listed until another is picked.
  const chosen = () => value().models[0] ?? EACH_BOT;
  const items = () => {
    const known = props.models.map((model) => model.id);
    const departed = chosen() !== EACH_BOT && !known.includes(chosen())
      ? [{ value: chosen(), title: t("dreaming.departedModel", { model: chosen() }) }]
      : [];
    return [
      { value: EACH_BOT, title: t("dreaming.eachBot") },
      ...groupByAgent(props.models).flatMap((group) =>
        group.models.map((model) => ({ value: model.id, title: modelName(model), group: group.agent })),
      ),
      ...departed,
    ];
  };
  const locked = () => busy() || props.reading;

  return (
    <View testID="settings-dreaming-form">
      <Row label={t("dreaming.enabled")} description={t("dreaming.enabledDescription")}>
        <Switch
          testID="settings-dreaming-switch"
          accessibilityLabel={t("dreaming.enabled")}
          checked={value().enabled}
          disabled={locked()}
          onChange={(enabled) => void save({ ...value(), enabled })}
        />
      </Row>
      <If when={value().enabled}>
        <Row label={t("dreaming.models")} description={t("dreaming.modelsDescription")}>
          <Select
            testID="settings-dreaming-model"
            accessibilityLabel={t("dreaming.models")}
            items={items()}
            value={chosen()}
            disabled={locked()}
            onValueChange={(model) => {
              if (model !== null && model !== chosen()) void save({ ...value(), models: model === EACH_BOT ? [] : [model] });
            }}
          />
        </Row>
      </If>
      <View testID="settings-dreaming-status" role="region" accessibilityLiveRegion="polite" class="py-3">
        <If
          when={saveError()}
          else={
            <Text testID={saved() ? "settings-dreaming-result" : undefined} class="text-xs text-muted-foreground">
              {busy()
                ? t("dreaming.saving")
                : saved()
                  ? t("dreaming.saved", { product: brand.productName })
                  : t("dreaming.appliesOnRestart", { product: brand.productName })}
            </Text>
          }
        >
          {(message) => (
            <View testID="settings-dreaming-error" role="alert">
              <Text class="text-xs text-destructive">{t("dreaming.saveError", { error: errorText(message()) })}</Text>
            </View>
          )}
        </If>
      </View>
    </View>
  );
}
