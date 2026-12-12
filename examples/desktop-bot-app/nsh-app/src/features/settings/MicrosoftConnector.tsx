import { t } from "../../i18n.ts";
import { bridge } from "../../bridge.ts";
import { clearMicrosoftAuth, microsoftAuth, onedriveView, reloadMicrosoftView } from "../../store.ts";
import { MICROSOFT_LINK_ORIGINS, type MicrosoftService } from "../../../../src/bridge/domains/microsoft.ts";
import { DropdownMenuItem } from "../../ui/index.ts";
import { createOAuthConnector } from "./OAuthConnector.tsx";

/**
 * Settings › Connections › Microsoft 365 (ADR-0078): one Microsoft sign-in for OneDrive and Outlook. Connect asks for
 * OneDrive; Add Outlook in the ⋯ menu asks Microsoft once more for mail drafts and the calendar. Connected, the row shows
 * the account and the services it holds, and its ⋯ menu opens the app's OneDrive folder.
 */
export const MicrosoftConnector = createOAuthConnector<MicrosoftService>({
  testID: "microsoft",
  mark: "microsoft",
  title: () => t("connectors.microsoftTitle"),
  origins: MICROSOFT_LINK_ORIGINS,
  services: ["onedrive"],
  connected: (view) => view.state === "connected",
  detail: (view) => [
    view.email,
    ...(["onedrive", "outlook"] as const).filter((service) => view.services[service]).map((service) => t(`connectors.${service}Title`)),
  ].filter((part) => part !== null).join(" · "),
  folder: () => {
    const url = onedriveView()?.folderUrl;
    return url ? { url, label: t("microsoft.openFolder") } : null;
  },
  auth: microsoftAuth,
  clearAuth: clearMicrosoftAuth,
  reload: reloadMicrosoftView,
  connect: (mode, services) => bridge.call("microsoft.connect", { mode, services }),
  cancel: () => bridge.call("microsoft.cancel", undefined),
  disconnect: () => bridge.call("microsoft.disconnect", undefined),
  menu: (view, run, busy) => (
    <If when={!view.services.outlook}>
      <DropdownMenuItem
        testID="microsoft-add-outlook"
        icon="mail"
        disabled={busy}
        onSelect={() => run(() => {
          clearMicrosoftAuth();
          return bridge.call("microsoft.connect", { mode: "browser", services: ["onedrive", "outlook"] });
        })}
      >
        {t("microsoft.addOutlook")}
      </DropdownMenuItem>
    </If>
  ),
});
