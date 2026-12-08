import { cleanup, resource, signal, Text, View } from "nsh";
import type { CatalogInstallKind } from "../../../../src/bridge/domains/tools.ts";
import { formatNumber, t } from "../../i18n.ts";
import { bridgeErrorText } from "../../statusCopy.ts";
import { readCatalogInstalls, removeCatalogInstall } from "../../store.ts";
import { Button } from "../../ui/index.ts";
import { Row, Section } from "./SettingsLayout.tsx";

/** Space on disk in plain units: "1.2 GB", "380 MB". */
export function diskText(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return mb >= 1024
    ? t("tools.installed.gb", { value: formatNumber(mb / 1024, { maximumFractionDigits: 1 }) })
    : t("tools.installed.mb", { value: formatNumber(Math.max(1, Math.round(mb))) });
}

/**
 * Settings › 设备状态: what the Tools catalog installed for Bots (#2903), with the space each takes and one button to
 * remove it. Shown only when something is installed; a card that needs a removed item asks to install it again.
 */
export function BotComponentsSection() {
  const reread = signal(0);
  const installed = resource(() => ({ tick: reread() }), async () => await readCatalogInstalls());
  const removing = signal<CatalogInstallKind | null>(null);
  const error = signal<string | null>(null);
  let mounted = true;
  cleanup(() => {
    mounted = false;
  });
  const items = () => installed()?.items ?? [];

  const remove = async (kind: CatalogInstallKind) => {
    removing.set(kind);
    error.set(null);
    try {
      const result = await removeCatalogInstall(kind);
      if (!mounted) return;
      if (!result.ok) error.set(t(`tools.installed.refusal.${result.code}`));
      reread.update((n) => n + 1);
    } catch (failure) {
      if (mounted) error.set(bridgeErrorText(failure));
    } finally {
      if (mounted) removing.set(null);
    }
  };

  return (
    <If when={items().length > 0}>
      <Section testID="settings-bot-components" title={t("tools.installed.title")} help={[t("tools.installed.help")]}>
        <Each of={items()} key={(item) => item.kind}>
          {(item) => (
            <Row
              testID={`settings-bot-components-${item().kind}`}
              label={t(`tools.install.kind.${item().kind}`)}
              description={t("tools.installed.size", { size: diskText(item().bytes) })}
            >
              <Button
                testID={`settings-bot-components-${item().kind}-remove`}
                variant="outline"
                size="sm"
                loading={removing() === item().kind}
                disabled={removing() !== null}
                onPress={() => void remove(item().kind)}
              >
                {t("tools.installed.remove")}
              </Button>
            </Row>
          )}
        </Each>
        <If when={error()}>
          {(message) => <Text role="alert" class="text-xs text-destructive">{message()}</Text>}
        </If>
      </Section>
    </If>
  );
}
