import { signal, Text, View } from "nsh";
import { priceConventionOptions, priceConventionPreference, savePriceConventionPreference, t } from "../../i18n.ts";
import { Card, CardContent, CardHeader, CardTitle, Select } from "../../ui/index.ts";

/** The up and down colors of finance widgets: the app language's, or one the user picks (ADR-053 D1). */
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
    <Card>
      <CardHeader>
        <CardTitle>{t("priceConvention.title")}</CardTitle>
      </CardHeader>
      <CardContent>
        <View class="flex-row flex-wrap items-center justify-between gap-3">
          <Text class="text-sm text-foreground">{t("priceConvention.label")}</Text>
          <Select
            testID="settings-price-convention"
            accessibilityLabel={t("priceConvention.label")}
            items={priceConventionOptions()}
            value={priceConventionPreference() ?? "system"}
            disabled={saving() || (priceConventionPreference() === undefined && !props.loadFailed)}
            onChange={(value) => void change(value)}
          />
        </View>
        <If when={props.loadFailed && priceConventionPreference() === undefined}>
          <Text role="alert" class="text-xs text-destructive">{t("priceConvention.loadError")}</Text>
        </If>
        <If when={saveFailed()}>
          <Text role="alert" class="text-xs text-destructive">{t("priceConvention.saveError")}</Text>
        </If>
      </CardContent>
    </Card>
  );
}
