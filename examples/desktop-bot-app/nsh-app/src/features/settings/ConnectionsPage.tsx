import { signal, Text, View } from "nsh";
import { t } from "../../i18n.ts";
import { bridgeErrorText } from "../../statusCopy.ts";
import {
  connectView,
  hostReady,
  reloadConnectView,
  selectSettingsConnection,
  settingsConnection,
  watchView,
  type ConnectionId,
} from "../../store.ts";
import { Button, cn, Empty, EmptyHeader, EmptyTitle, Icon, type IconName, Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle, Select } from "../../ui/index.ts";
import { ConnectAppsPage } from "./ConnectAppsPage.tsx";
import { ConnectorsPage } from "./ConnectorsPage.tsx";
import { PageIntro } from "./SettingsLayout.tsx";

type Health = "connected" | "attention" | "error" | "off" | "checking";

interface Connection {
  readonly id: ConnectionId;
  readonly title: string;
  readonly icon: IconName;
  readonly health: Health;
}

/** The dot beside a connector: green connected, amber needs the owner, red failed, grey not set up or not read yet. */
const DOT: Readonly<Record<Health, string>> = {
  connected: "bg-success",
  attention: "bg-warning",
  error: "bg-destructive",
  off: "bg-muted-foreground/40",
  checking: "bg-muted-foreground/40",
};

/** Below this width the list turns into a select above the detail (#2993). */
const LIST_BREAKPOINT = 640;

function cloudflareHealth(): Health {
  if (watchView.error() !== undefined) return "error";
  const view = watchView();
  if (view === undefined || view === null) return "checking";
  if (view.lastError !== null) return "error";
  const state = view.connection.state;
  if (state === "interrupted" || state === "upgrade_needed" || view.auth.status === "cli_missing") return "attention";
  if (state === "connected") return view.auth.status === "signed_in" || view.auth.status === "unknown" ? "connected" : "attention";
  return "off";
}

function accountHealth(): Health {
  if (connectView.error() !== undefined) return "error";
  const status = connectView()?.account?.status;
  if (status === undefined) return "checking";
  if (status.state === "reauth_required") return "attention";
  if (status.state === "connected") return status.relayState === "connected" && status.lastError === undefined ? "connected" : "attention";
  if (status.state === "disconnected" && status.lastError !== undefined) return "error";
  return "off";
}

/**
 * The connectors this build has, in a fixed order: Cloudflare (when the build has watches) and its product account (when
 * the build has one, ADR-065 D2). The MCP server for other apps lives in Advanced › Use from other apps.
 */
function connections(): Connection[] {
  const list: Connection[] = [];
  if (watchView() !== null) list.push({ id: "cloudflare", title: "Cloudflare", icon: "globe", health: cloudflareHealth() });
  const connect = connectView();
  if (connect?.account != null) {
    list.push({ id: "account", title: t("connect.account.title", { product: connect.account.label }), icon: "user-round", health: accountHealth() });
  }
  return list;
}

function firstReadFailure(): string | null {
  const error = connectView.error();
  return connectView() === undefined && error !== undefined ? bridgeErrorText(error) : null;
}

const healthLabel = (health: Health) => t(`connections.health.${health}`);

/**
 * Settings › Connections (#2993, owner 2026-12-09): the installed connectors in a list on the left, each with its status
 * dot, and the chosen one's sign-in, account, settings, errors, keys and recent calls on the right; so one connector's
 * error stays in its own pane and every other connector is one click away. A narrow window shows the list as a select
 * above the pane. Another screen opens a connector directly with `openConnection` (`settings/connections/<id>`).
 */
export function ConnectionsPage() {
  const width = signal(0);
  const list = () => connections();
  const selected = () => list().find(({ id }) => id === settingsConnection()) ?? list()[0];
  const narrow = () => width() > 0 && width() < LIST_BREAKPOINT;
  return (
    <View testID="connections-page" class="gap-6" onLayout={(event) => width.set(event.bounds.size.width)}>
      <PageIntro text={hostReady() ? t("connectors.intro") : t("settings.wait")} />
      {/* A first read that failed lists no account, so its error and Retry show here; a later one shows in the pane. */}
      <If when={firstReadFailure()}>
        {(message) => (
          <View role="alert" testID="connect-error" class="flex-row items-center gap-3">
            <Text class="flex-1 text-xs text-destructive">{t("connect.unavailable", { error: message() })}</Text>
            <Button testID="connect-retry" variant="outline" size="sm" loading={connectView.loading()} onPress={reloadConnectView}>
              {t("common.retry")}
            </Button>
          </View>
        )}
      </If>
      <If when={hostReady() && list().length === 0 && watchView() === null && connectView() !== undefined}>
        <Empty testID="connectors-none">
          <EmptyHeader>
            <EmptyTitle>{t("connectors.none")}</EmptyTitle>
          </EmptyHeader>
        </Empty>
      </If>
      <If when={selected()}>
        {(current) => (
          <View class={narrow() ? "gap-4" : "flex-row items-start gap-6"}>
            <If
              when={narrow()}
              else={
                <View role="list" accessibilityLabel={t("settings.page.connectors")} testID="connections-list" class="w-60 shrink-0 gap-0.5">
                  <Each of={list()} key={(entry) => entry.id}>
                    {(entry) => (
                      <Item
                        size="sm"
                        testID={`connections-${entry().id}`}
                        selected={current().id === entry().id}
                        accessibilityLabel={t("connections.row", { name: entry().title, status: healthLabel(entry().health) })}
                        onPress={() => selectSettingsConnection(entry().id)}
                        class="px-3 py-2"
                      >
                        <ItemMedia variant="icon">
                          <Icon name={entry().icon} />
                        </ItemMedia>
                        <ItemContent class="gap-0.5">
                          <ItemTitle>{entry().title}</ItemTitle>
                          <ItemDescription>{healthLabel(entry().health)}</ItemDescription>
                        </ItemContent>
                        <ItemActions>
                          <View testID={`connections-${entry().id}-dot`} accessibilityElementsHidden class={cn("size-2 rounded-full", DOT[entry().health])} />
                        </ItemActions>
                      </Item>
                    )}
                  </Each>
                </View>
              }
            >
              <Select
                testID="connections-select"
                accessibilityLabel={t("settings.page.connectors")}
                items={list().map((entry) => ({ value: entry.id, title: `${entry.title} · ${healthLabel(entry.health)}` }))}
                value={current().id}
                onValueChange={(value) => value !== null && selectSettingsConnection(value as ConnectionId)}
              />
            </If>
            <View testID={`connections-detail-${current().id}`} class="min-w-0 flex-1">
              {/* One pane per connector: keyed so its local state (a sign-in, a dialog) starts fresh. */}
              <Each of={[current().id]} key={(id) => id}>
                {(id) =>
                  id() === "cloudflare" ? <ConnectorsPage /> : <ConnectAppsPage part="account" />
                }
              </Each>
            </View>
          </View>
        )}
      </If>
    </View>
  );
}
