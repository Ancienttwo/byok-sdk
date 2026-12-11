import { Text, View } from "nsh";
import type { BotConnectorsView, BotConnectorView } from "../../../../src/bridge/domains/bot.ts";
import { t, tCount } from "../../i18n.ts";
import { Button, Spinner, Switch } from "../../ui/index.ts";
import { SheetSection } from "./SheetSection.tsx";
import { ConnectorMark } from "../settings/ConnectorMark.tsx";

/**
 * The Connectors section of the Bot sheet's Tools tab (ADR-059 D14). A connector is connected once for the device in
 * Settings › Connectors; here the owner only turns each connected one on or off for this Bot: on, the Bot uses it by
 * itself; off, the owner does it by hand. Each row is the connector's mark, its name and the switch, with no description
 * (DESIGN.md §0). A connector that is not connected links to Settings instead of a switch.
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
              <Text class="flex-1 text-xs text-destructive">{t("connectors.unavailable", { error: error() })}</Text>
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
          <View>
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
          </View>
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
    <View testID={`conv-connector-${id()}`} class="min-h-11 py-1.5 flex-row items-center gap-3">
      <ConnectorMark connector={id()} />
      <View class="flex-1 min-w-0 gap-0.5">
        <Text class="text-sm font-medium text-foreground">{t(`connectors.${id()}Title`)}</Text>
        <If when={connected() && !props.enabled && props.connector.watches > 0}>
          <Text testID={`conv-connector-${id()}-watches`} class="text-xs text-muted-foreground">
            {tCount("connectors.keepsWatches", props.connector.watches)}
          </Text>
        </If>
      </View>
      <If
        when={connected()}
        else={
          <Button testID={`conv-connector-${id()}-connect`} variant="outline" size="sm" disabled={props.disabled} onPress={props.onConnect}>
            {t("connectors.connect")}
          </Button>
        }
      >
        <Switch
          testID={`conv-connector-${id()}-switch`}
          accessibilityLabel={t(`connectors.${id()}Title`)}
          checked={props.enabled}
          disabled={props.disabled}
          onChange={props.onToggle}
        />
      </If>
    </View>
  );
}
