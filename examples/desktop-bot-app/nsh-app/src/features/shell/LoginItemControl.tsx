import brand from "../../../../brand.config.ts";
import { t } from "../../i18n.ts";
import { errorText } from "../../statusCopy.ts";
import { resource, signal, Text, View } from "nsh";
import type { LoginItemView } from "../../../../src/bridge/domains/settings.ts";
import { toBridgeCallError } from "../../bridge.ts";
import { readLoginItem, updateLoginItem } from "../../store.ts";
import { captionTextClass, cx, Spinner, Switch } from "../../ui/index.ts";
import { Row } from "../settings/SettingsLayout.tsx";

/**
 * Settings › General's open-at-login row: the OS-authoritative login item, read when the page opens. Unsupported
 * platforms (Linux) show a notice in place of the switch.
 */
export function LoginItemControl() {
  const loaded = resource(() => 1, async () => await readLoginItem());
  const updated = signal<LoginItemView | null>(null);
  const pending = signal(false);
  const updateError = signal<string | null>(null);

  const view = () => updated() ?? loaded() ?? null;
  const loadError = () => {
    const err = loaded.error();
    if (!err) {
      return null;
    }
    return toBridgeCallError(err).code;
  };
  const supportedView = (): LoginItemView | null => {
    const current = view();
    return current && current.supported ? current : null;
  };
  const unsupported = () => {
    const current = view();
    return current !== null && !current.supported;
  };

  const toggle = async (enabled: boolean) => {
    if (pending()) {
      return;
    }
    pending.set(true);
    updateError.set(null);
    try {
      updated.set(await updateLoginItem(enabled));
    } catch (error) {
      updateError.set(toBridgeCallError(error).code);
    } finally {
      pending.set(false);
    }
  };

  const label = () => t("loginItem.open", { product: brand.productName });

  return (
    <View>
      <Row label={label()}>
        <If when={loaded.loading() && view() === null}>
          <Spinner label={t("loginItem.loading")} />
        </If>
        <If when={unsupported()}>
          <Text testID="login-item-unsupported" class={cx(captionTextClass(), "text-muted-foreground")}>
            {t("loginItem.unsupported")}
          </Text>
        </If>
        <If when={supportedView()}>
          {(item) => (
            <Switch
              testID="login-item-switch"
              accessibilityLabel={label()}
              checked={item().enabled}
              disabled={pending()}
              onChange={(checked) => void toggle(checked)}
            />
          )}
        </If>
      </Row>
      <If when={loadError() ?? updateError()}>
        {(msg) => (
          <View testID="login-item-error" role="alert" class="px-4 pb-2">
            <Text class={cx(captionTextClass(), "text-destructive")}>{t("loginItem.unavailable", { error: errorText(msg()) })}</Text>
          </View>
        )}
      </If>
    </View>
  );
}
