import { signal, View } from "nsh";
import { t } from "../../i18n.ts";
import { ImportCard } from "../browser/ImportCard.tsx";
import { clearBrowserData } from "../browser/state.ts";
import { Button } from "../../ui/index.ts";
import { Row } from "./SettingsLayout.tsx";

/**
 * Settings › What Bots can do › Going online, while the browser is on (ADR-0073 D6): import sign-ins from the browser
 * the person uses every day, and clear what the in-app browser keeps (sign-ins, site data, cache). Clearing asks once.
 */
export function BrowserDataRows() {
  const importing = signal(false);
  const confirming = signal(false);
  const clearing = signal(false);
  const cleared = signal(false);
  const clear = async () => {
    clearing.set(true);
    const done = await clearBrowserData();
    clearing.set(false);
    confirming.set(false);
    cleared.set(done);
  };
  return (
    <View class="gap-2">
      <Row testID="settings-browser-import" label={t("browser.settings.import")} description={t("browser.settings.importHint")}>
        <Button variant="outline" size="sm" testID="settings-browser-import-open" onPress={() => importing.set(!importing())}>
          {importing() ? t("browser.settings.importHide") : t("browser.settings.importOpen")}
        </Button>
      </Row>
      <If when={importing()}>
        <ImportCard onDone={() => importing.set(false)} />
      </If>
      <Row
        testID="settings-browser-clear"
        label={t("browser.settings.clear")}
        description={cleared() ? t("browser.settings.cleared") : confirming() ? t("browser.settings.clearConfirmHint") : t("browser.settings.clearHint")}
      >
        <If
          when={confirming()}
          else={
            <Button variant="outline" size="sm" testID="settings-browser-clear-start" onPress={() => confirming.set(true)}>
              {t("browser.settings.clearOpen")}
            </Button>
          }
        >
          <View class="flex-row gap-2">
            <Button variant="ghost" size="sm" onPress={() => confirming.set(false)}>{t("common.cancel")}</Button>
            <Button variant="destructive" size="sm" testID="settings-browser-clear-confirm" loading={clearing()} onPress={() => void clear()}>
              {t("browser.settings.clearConfirm")}
            </Button>
          </View>
        </If>
      </Row>
    </View>
  );
}
