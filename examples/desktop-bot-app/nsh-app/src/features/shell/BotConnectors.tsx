import { t, tCount } from "../../i18n.ts";
import { Text, View } from "nsh";
import { botConnectors, hostReady, openSettings, reloadBotConnectors, selectedBotConnectors, setBotConnector } from "../../store.ts";
import type { BotConnectorView } from "../../../../src/bridge/domains/bot.ts";
import { Button, captionTextClass, cx, Surface, Switch } from "../../ui/index.ts";
import { bridgeErrorText, errorText } from "../../statusCopy.ts";
import { createCommand } from "../conversation/command.ts";

/**
 * Profile › Workspace › Connectors (ADR-059 D14). A connector is connected once for the device in Settings › Connectors;
 * here the owner only turns each connected one on or off for this Bot. A connector that is not connected links to its
 * Settings page instead of a switch. The switch applies from the Bot's next Turn.
 */
export function BotConnectorsSection(props: { botId: string; archived: boolean }) {
  const failure = () => {
    const error = botConnectors.error();
    return error === undefined ? null : bridgeErrorText(error);
  };
  return (
    <View testID="inspector-connectors" class="gap-1.5">
      <View class="flex-row items-center gap-2">
        <Text class={cx(captionTextClass(), "flex-1 text-muted-foreground")}>{t("connectors.title")}</Text>
        <Button testID="inspector-connectors-manage" variant="link" size="sm" onPress={() => openSettings("connectors")}>
          {t("connectors.manage")}
        </Button>
      </View>
      <If
        when={failure()}
        else={
          <If when={selectedBotConnectors()}>
            {(view) => (
              <If
                when={view().connectors.length > 0}
                else={<Text testID="inspector-connectors-none" class="text-sm text-foreground">{t("connectors.none")}</Text>}
              >
                <View role="list" accessibilityLabel={t("connectors.title")} class="gap-1.5">
                  <Each of={view().connectors} key={(connector) => connector.id}>
                    {(connector) => <ConnectorRow botId={props.botId} connector={connector()} archived={props.archived} />}
                  </Each>
                </View>
              </If>
            )}
          </If>
        }
      >
        {(message) => (
          <View role="alert" testID="inspector-connectors-error" class="flex-row items-center gap-3">
            <Text class={cx(captionTextClass(), "flex-1 text-destructive")}>{t("connectors.unavailable", { error: message() })}</Text>
            <Button testID="inspector-connectors-retry" variant="outline" size="sm" loading={botConnectors.loading()} onPress={reloadBotConnectors}>
              {t("common.retry")}
            </Button>
          </View>
        )}
      </If>
    </View>
  );
}

function ConnectorRow(props: { botId: string; connector: BotConnectorView; archived: boolean }) {
  // The Host refuses a switch on while the device is not connected (another window disconnected meanwhile).
  const command = createCommand((error) =>
    error.message.startsWith("connector_not_connected") ? t("connectors.notConnectedError") : errorText(error.code));
  const connected = () => props.connector.connection === "connected" || props.connector.connection === "upgrade_needed";
  const id = () => props.connector.id;
  return (
    <Surface testID={`inspector-connector-${id()}`} class="px-3 py-2.5 gap-1">
      <If
        when={connected()}
        else={
          <View class="gap-1.5">
            <View class="flex-row items-center gap-2">
              <Text class="text-sm text-foreground flex-1">{t(`connectors.${id()}`)}</Text>
              <Text class={cx(captionTextClass(), "text-muted-foreground")}>{t("connectors.notConnected")}</Text>
            </View>
            <View class="items-start">
              <Button testID={`inspector-connector-${id()}-connect`} variant="outline" size="sm" onPress={() => openSettings("connectors")}>
                {t("connectors.connect")}
              </Button>
            </View>
          </View>
        }
      >
        <Switch
          testID={`inspector-connector-${id()}-switch`}
          label={t(`connectors.${id()}`)}
          checked={props.connector.enabled}
          disabled={props.archived || !hostReady() || command.busy()}
          onChange={(checked) => void command.run(() => setBotConnector(props.botId, id(), checked))}
        />
        <Text class={cx(captionTextClass(), "text-muted-foreground")}>
          {t(props.connector.enabled ? `connectors.${id()}On` : `connectors.${id()}Off`)}
        </Text>
        <If when={!props.connector.enabled && props.connector.watches > 0}>
          <Text testID={`inspector-connector-${id()}-watches`} class={cx(captionTextClass(), "text-muted-foreground")}>
            {tCount("connectors.keepsWatches", props.connector.watches)}
          </Text>
        </If>
      </If>
      <If when={command.error()}>
        <View role="alert" testID={`inspector-connector-${id()}-error`}>
          <Text class={cx(captionTextClass(), "text-destructive")}>{command.error()}</Text>
        </View>
      </If>
    </Surface>
  );
}
