import { signal, Text, View } from "nsh";
import { languageOptions, languagePreference, saveLanguagePreference, t } from "../../i18n.ts";
import { captionTextClass, cx, Select } from "../../ui/index.ts";
import { Row } from "./SettingsLayout.tsx";

export function LanguageSetting(props: { loadFailed: boolean }) {
  const saving = signal(false);
  const saveFailed = signal(false);

  const change = async (value: string | null) => {
    if (saving()) return;
    saving.set(true);
    saveFailed.set(false);
    try {
      await saveLanguagePreference(value);
    } catch {
      saveFailed.set(true);
    } finally {
      saving.set(false);
    }
  };

  return (
    <View>
      <Row label={t("language.label")} description={t("language.description")}>
        <Select
          testID="settings-language"
          accessibilityLabel={t("language.label")}
          items={languageOptions()}
          value={languagePreference() ?? "system"}
          disabled={saving() || (languagePreference() === undefined && !props.loadFailed)}
          onChange={(value) => void change(value)}
        />
      </Row>
      <If when={props.loadFailed && languagePreference() === undefined}>
        <Text role="alert" class={cx(captionTextClass(), "px-4 pb-2 text-destructive")}>{t("language.loadError")}</Text>
      </If>
      <If when={saveFailed()}>
        <Text role="alert" class={cx(captionTextClass(), "px-4 pb-2 text-destructive")}>{t("language.saveError")}</Text>
      </If>
    </View>
  );
}
