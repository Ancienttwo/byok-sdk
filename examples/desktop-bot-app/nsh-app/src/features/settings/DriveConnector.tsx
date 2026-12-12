import { t } from "../../i18n.ts";
import { bridge } from "../../bridge.ts";
import { clearGoogleAuth, driveView, googleAuth, reloadGoogleView } from "../../store.ts";
import { DRIVE_LINK_ORIGINS } from "../../../../src/bridge/domains/drive.ts";
import type { GoogleService } from "../../../../src/bridge/domains/google.ts";
import { createOAuthConnector } from "./OAuthConnector.tsx";

/**
 * Settings › Connections › Google Drive (ADR-0075), on the shared Google sign-in. Connected, the row shows the account,
 * and its ⋯ menu opens the app's Drive folder.
 */
export const DriveConnector = createOAuthConnector<GoogleService>({
  testID: "drive",
  mark: "google_drive",
  title: () => t("connectors.google_driveTitle"),
  origins: DRIVE_LINK_ORIGINS,
  services: ["drive"],
  connected: (view) => view.state === "connected" && view.services.drive,
  detail: (view) => view.email,
  folder: () => {
    const url = driveView()?.folderUrl;
    return url ? { url, label: t("drive.openFolder") } : null;
  },
  auth: googleAuth,
  clearAuth: clearGoogleAuth,
  reload: reloadGoogleView,
  connect: (mode, services) => bridge.call("google.connect", { mode, services }),
  cancel: () => bridge.call("google.cancel", undefined),
  disconnect: () => bridge.call("google.disconnect", undefined),
});
