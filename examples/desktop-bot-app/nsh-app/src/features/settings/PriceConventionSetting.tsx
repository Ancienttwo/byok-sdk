import { signal, Text, View } from "nsh";
import { priceConventionOptions, priceConventionPreference, savePriceConventionPreference, t } from "../../i18n.ts";
import { captionTextClass, cx, Select } from "../../ui/index.ts";
import { Row } from "./SettingsLayout.tsx";

/**
 * The up and down colors of finance widgets: the app language's, or one the user picks (ADR-053 D1). Always shown: the
 * Host serves the full widget catalog in every build (#2694 D14).
 */
export function PriceConventionSetting(props: { loadFailed: boolean }) {
  const saving = signal(false);
  const saveFailed = signal(false);

  const change = async (value: string | null) => {
    if (saving()) return;
    saving.set(true);
    saveFailed.set(false);
    try {
      await savePriceConventionPreference(value);
    } catch {
      saveFailed.set(true);
    } finally {
      saving.set(false);
    }
  };

  return (
    <View>
      <Row label={t("priceConvention.label")}>
        <Select
          testID="settings-price-convention"
          accessibilityLabel={t("priceConvention.label")}
          items={priceConventionOptions()}
          value={priceConventionPreference() ?? "system"}
          disabled={saving() || (priceConventionPreference() === undefined && !props.loadFailed)}
          onChange={(value) => void change(value)}
        />
      </Row>
      <If when={props.loadFailed && priceConventionPreference() === undefined}>
        <Text role="alert" class={cx(captionTextClass(), "px-4 pb-2 text-destructive")}>{t("priceConvention.loadError")}</Text>
      </If>
      <If when={saveFailed()}>
        <Text role="alert" class={cx(captionTextClass(), "px-4 pb-2 text-destructive")}>{t("priceConvention.saveError")}</Text>
      </If>
    </View>
  );
}
