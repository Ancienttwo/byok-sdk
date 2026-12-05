import { Text, View } from "nsh";
import type { BotConnectorsView, BotConnectorView } from "../../../../src/bridge/domains/bot.ts";
import { t, tCount } from "../../i18n.ts";
import { Button, captionTextClass, cx, Spinner, Surface, Switch } from "../../ui/index.ts";
import { SheetSection } from "./SheetSection.tsx";

/**
 * The Connectors section of the Bot sheet's Tools tab (ADR-059 D14). A connector is connected once for the device in
 * Settings › Connectors; here the owner only turns each connected one on or off for this Bot, and Save applies it. A
 * connector that is not connected links to Settings instead of a switch.
 */
export function BotConnectorsPanel(props: {
  view: BotConnectorsView | undefined;
  /** Each switch as the sheet will save it. */
  enabled: (id: BotConnectorView["id"]) => boolean;
  error: string | null;
  loading: boolean;
  disabled: boolean;
  onToggle: (id: BotConnectorView["id"], enabled: boolean) => void;
  onRetry: () => void;
  onManage: () => void;
}) {
  return (
    <SheetSection
      testID="conv-profile-connectors"
      title={t("connectors.title")}
      action={
        <Button size="sm" variant="link" testID="conv-connectors-settings" onPress={props.onManage} disabled={props.disabled}>
          {t("connectors.manage")}
        </Button>
      }
    >
      <View class="gap-1.5">
        <If when={props.loading && props.view === undefined}><Spinner label={t("connectors.loading")} /></If>
        <If when={props.error}>
          {(error) => (
            <View role="alert" testID="conv-connectors-error" class="flex-row items-center gap-3">
              <Text class={cx(captionTextClass(), "flex-1 text-destructive")}>{t("connectors.unavailable", { error: error() })}</Text>
              <Button size="sm" variant="outline" testID="conv-connectors-retry" onPress={props.onRetry} disabled={props.disabled || props.loading}>
                {t("common.retry")}
              </Button>
            </View>
          )}
        </If>
        <If when={props.view?.connectors.length === 0}>
          <Text testID="conv-connectors-none" class="px-1 text-sm text-muted-foreground">{t("connectors.none")}</Text>
        </If>
        <If when={(props.view?.connectors.length ?? 0) > 0}>
          <Surface class="py-1">
            <Each of={props.view?.connectors ?? []} key={(connector) => connector.id}>
              {(connector) => (
                <ConnectorRow
                  connector={connector()}
                  enabled={props.enabled(connector().id)}
                  disabled={props.disabled || props.loading}
                  onToggle={(enabled) => props.onToggle(connector().id, enabled)}
                  onConnect={props.onManage}
                />
              )}
            </Each>
          </Surface>
        </If>
      </View>
    </SheetSection>
  );
}

function ConnectorRow(props: {
  connector: BotConnectorView;
  enabled: boolean;
  disabled: boolean;
  onToggle: (enabled: boolean) => void;
  onConnect: () => void;
}) {
  const id = () => props.connector.id;
  const connected = () => props.connector.connection === "connected" || props.connector.connection === "upgrade_needed";
  return (
    <View testID={`conv-connector-${id()}`} class="min-h-11 px-3 py-1.5 gap-0.5">
      <If
        when={connected()}
        else={
          <View class="flex-row items-center gap-3">
            <View class="flex-1 min-w-0 gap-0.5">
              <Text class="text-sm text-foreground">{t(`connectors.${id()}`)}</Text>
              <Text class={cx(captionTextClass(), "text-muted-foreground")}>{t("connectors.notConnected")}</Text>
            </View>
            <Button testID={`conv-connector-${id()}-connect`} variant="outline" size="sm" disabled={props.disabled} onPress={props.onConnect}>
              {t("connectors.connect")}
            </Button>
          </View>
        }
      >
        <Switch
          testID={`conv-connector-${id()}-switch`}
          label={t(`connectors.${id()}`)}
          checked={props.enabled}
          disabled={props.disabled}
          onChange={props.onToggle}
        />
        <Text class={cx(captionTextClass(), "text-muted-foreground")}>
          {t(props.enabled ? `connectors.${id()}On` : `connectors.${id()}Off`)}
        </Text>
        <If when={!props.enabled && props.connector.watches > 0}>
          <Text testID={`conv-connector-${id()}-watches`} class={cx(captionTextClass(), "text-muted-foreground")}>
            {tCount("connectors.keepsWatches", props.connector.watches)}
          </Text>
        </If>
      </If>
    </View>
  );
}
