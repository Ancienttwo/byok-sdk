import { signal, Text, View } from "nsh";
import { appLocale, t } from "../../i18n.ts";
import { bridge, toBridgeCallError } from "../../bridge.ts";
import { openAllowedExternalUrl } from "../../links.ts";
import { clearNotionAuth, hostReady, notionAuth, reloadNotionView } from "../../store.ts";
import { NOTION_ORIGINS, type NotionView } from "../../../../src/bridge/domains/notion.ts";
import { Badge, Button, DropdownMenu, DropdownMenuItem, Icon, Spinner } from "../../ui/index.ts";
import { ConnectorMark } from "./ConnectorMark.tsx";
import { ErrorText } from "./SettingsLayout.tsx";

const busy = signal(false);
const failure = signal<string | null>(null);

async function run(work: () => Promise<unknown>): Promise<void> {
  if (busy()) return;
  busy.set(true);
  failure.set(null);
  try {
    await work();
  } catch (error) {
    failure.set(toBridgeCallError(error).message);
  } finally {
    busy.set(false);
    reloadNotionView();
  }
}

const connect = () => {
  clearNotionAuth();
  void run(() => bridge.call("notion.connect", { locale: appLocale() === "en" ? "en" : "zh" }));
};

/**
 * Settings › Connections › Notion (ADR-0076): Connect opens Notion's own sign-in page in the default browser, where the
 * owner picks the workspace; the row fills itself in once done. Notion's sign-in returns to this computer, so there is
 * no phone sign-in. Connected, Disconnect is in the ⋯ menu.
 */
export function NotionConnector(props: { view: NotionView }) {
  const state = () => props.view.state;
  const signInFailed = () => {
    const push = notionAuth();
    return push?.state === "failed" ? push.message : null;
  };
  const authorizationUrl = () => {
    const push = notionAuth();
    return push?.state === "challenge" ? push.authorizationUrl : null;
  };
  return (
    <View testID="notion-section" class="gap-1">
      <View testID="notion-row" class="flex-row items-center gap-3 py-3">
        <ConnectorMark connector="notion" size="default" />
        <Text class="flex-1 min-w-0 text-sm font-medium text-foreground">{t("connectors.notionTitle")}</Text>
        <If when={state() === "none" || state() === "expired"}>
          <Button testID="notion-connect" size="sm" loading={busy()} disabled={!hostReady()} onPress={connect}>
            {state() === "expired" ? t("drive.reconnect") : t("watch.row.connect")}
          </Button>
        </If>
        <If when={state() === "connected"}>
          <View class="flex-row items-center gap-2">
            <Badge testID="notion-state" variant="success">
              <Icon name="check" />
              {t("watch.connection.connected")}
            </Badge>
            <DropdownMenu
              testID="notion-menu"
              align="end"
              trigger={
                <Button variant="ghost" testID="notion-more" size="icon-sm" loading={busy()} accessibilityLabel={t("watch.more")}>
                  <Icon name="ellipsis" />
                </Button>
              }
            >
              <DropdownMenuItem testID="notion-disconnect" icon="power" variant="destructive" disabled={busy()} onSelect={() => void run(() => bridge.call("notion.disconnect", undefined))}>
                {t("drive.disconnect")}
              </DropdownMenuItem>
            </DropdownMenu>
          </View>
        </If>
      </View>
      <If when={state() === "signing_in"}>
        <View testID="notion-signin-browser" class="ml-14 flex-row items-center gap-3 rounded-lg border border-border bg-card px-4 py-3">
          <Spinner />
          <Text class="flex-1 text-sm text-foreground">{t("drive.signIn.browser")}</Text>
          <If when={authorizationUrl()}>
            {(url) => (
              <Button testID="notion-signin-open" variant="outline" size="sm" onPress={() => void openAllowedExternalUrl(url(), NOTION_ORIGINS)}>
                <Icon name="external-link" />
                {t("watch.signIn.openAgain")}
              </Button>
            )}
          </If>
          <Button testID="notion-signin-cancel" variant="ghost" size="sm" onPress={() => void run(() => bridge.call("notion.cancel", undefined))}>
            {t("common.cancel")}
          </Button>
        </View>
      </If>
      <If when={failure() ?? signInFailed()}>
        {(message) => <ErrorText testID="notion-error" class="pl-14 pt-1" message={message()} />}
      </If>
    </View>
  );
}
