import { View } from "nsh";
import { t } from "../../i18n.ts";
import { connectView, googleView, hostReady, watchView } from "../../store.ts";
import { Empty, EmptyHeader, EmptyTitle } from "../../ui/index.ts";
import { ConnectAppsPage } from "./ConnectAppsPage.tsx";
import { ConnectorsPage } from "./ConnectorsPage.tsx";
import { DriveConnector } from "./DriveConnector.tsx";
import { PageIntro } from "./SettingsLayout.tsx";

/**
 * Settings › Connections (#2993; settings review 2026-12-10): the connectors this build has, one under the other, each a
 * flat row with its status and the one action that fits now, its rarer actions in a ⋯ menu: Cloudflare (when the build
 * has watches), Google Drive (when the build ships a Google client, ADR-0075), then its product account (when the build
 * has one, ADR-065 D2). Each reads and reports its own errors.
 * The MCP server for other apps lives in Advanced › Use from other apps.
 */
export function ConnectionsPage() {
  const google = () => {
    const view = googleView();
    return view === undefined || view.state === "unavailable" ? null : view;
  };
  const none = () =>
    hostReady() && watchView() === null && googleView()?.state === "unavailable" && connectView() !== undefined && connectView()?.account == null;
  return (
    <View testID="connections-page" class="gap-6">
      <PageIntro text={hostReady() ? undefined : t("settings.wait")} />
      <If when={none()}>
        <Empty testID="connectors-none">
          <EmptyHeader>
            <EmptyTitle>{t("connectors.none")}</EmptyTitle>
          </EmptyHeader>
        </Empty>
      </If>
      <If when={watchView() !== null}>
        <ConnectorsPage />
      </If>
      <If when={google()}>
        {(view) => <DriveConnector view={view()} />}
      </If>
      <ConnectAppsPage part="account" />
    </View>
  );
}
