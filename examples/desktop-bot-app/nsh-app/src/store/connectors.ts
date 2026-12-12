import { batch, resource, signal } from "nsh";
import type { ConnectView } from "../../../src/bridge/domains/connect.ts";
import type { DriveSaved, DriveSaveTarget, DriveView } from "../../../src/bridge/domains/drive.ts";
import type { GoogleLoginEvent, GoogleView } from "../../../src/bridge/domains/google.ts";
import type { CloudflareLoginEvent, WatchView } from "../../../src/bridge/domains/watch.ts";
import { bridge } from "../bridge.ts";
import { showOnboarding } from "./board.ts";
import { hostReady, onHostEvent, stateHintCount } from "./host.ts";
import { route, selectedBotId } from "./navigation.ts";

const watchReloadSignal = signal(0);
/** The latest `watch.auth` push of the Host's `cf auth login` (ADR-058 D5); null before one arrived. */
const watchAuthSignal = signal<CloudflareLoginEvent | null>(null);
const googleReloadSignal = signal(0);
const driveSavedReloadSignal = signal(0);
/** The latest `google.auth` push of the Google sign-in (ADR-0075); null before one arrived. */
const googleAuthSignal = signal<GoogleLoginEvent | null>(null);
const connectReloadSignal = signal(0);

onHostEvent((event) => {
  const push = event as { readonly event?: unknown; readonly auth?: unknown } | null;
  if (push?.auth === undefined) return;
  if (push.event === "watch.auth") {
    batch(() => {
      watchAuthSignal.set(push.auth as CloudflareLoginEvent);
      watchReloadSignal.update((n) => n + 1);
    });
  } else if (push.event === "google.auth") {
    batch(() => {
      googleAuthSignal.set(push.auth as GoogleLoginEvent);
      googleReloadSignal.update((n) => n + 1);
    });
  }
});

const onConnectorsPage = () => {
  const current = route();
  return current.mode === "settings" && current.page === "connectors";
};

/**
 * Settings › Connectors › Cloudflare (ADR-059 D9, D10, D14): the one `watch.view` load while that page shows, and again on
 * each Host state hint, so a hit, a status read or a custody result shows without a reload. Null: this build ships no
 * watch Worker template.
 */
export const watchView = resource(
  () => {
    const current = route();
    return hostReady() && current.mode === "settings" && current.page === "connectors"
      ? { tick: stateHintCount() + watchReloadSignal() }
      : false;
  },
  async (): Promise<WatchView | null> => await bridge.call("watch.view", undefined),
);

/** The latest `watch.auth` push (Settings › Connections › Cloudflare shows a failed sign-in's reason from it). */
export const watchAuth = () => watchAuthSignal();

/** Clears the last sign-in push when a new sign-in starts. */
export function clearWatchAuth(): void {
  watchAuthSignal.set(null);
}

/** Reads `watch.view` again (Retry, and after a credential was saved through keys custody). */
export function reloadWatchView(): void {
  watchReloadSignal.update((n) => n + 1);
}

/**
 * The device's Google connection (ADR-0075), read once the Host runs, after each sign-in push or change, and on each
 * Host state hint while Settings › Connections shows. Settings shows the Google rows from it; a report offers 存到
 * Google Drive only while Drive is granted. `unavailable`: this build ships no Google client, so nothing Google shows.
 */
export const googleView = resource(
  () => (hostReady() ? { tick: googleReloadSignal() + (onConnectorsPage() ? stateHintCount() : 0) } : false),
  async (): Promise<GoogleView> => await bridge.call("google.view", undefined),
);

/** Whether 存到 Google Drive is offered now. */
export const driveConnected = () => {
  const view = googleView();
  return view?.state === "connected" && view.services.drive;
};

/** Settings › Connections › Google Drive's detail: the app folder, how many files are saved and when last. */
export const driveView = resource(
  () => (driveConnected() && onConnectorsPage() ? { tick: googleReloadSignal() + driveSavedReloadSignal() } : false),
  async (): Promise<DriveView> => await bridge.call("drive.view", undefined),
);

/** The selected Bot's artifacts already in Drive (`drive.saved`), for the saved marks on report cards and the Library. */
export const driveSaved = resource(
  () => {
    const botId = selectedBotId();
    return botId !== null && driveConnected() ? { botId, tick: driveSavedReloadSignal() } : false;
  },
  async (source) => ({ botId: source.botId, saved: await bridge.call("drive.saved", { botId: source.botId }) }),
);

/** The Drive copy of one of the selected Bot's artifacts in one form (a report's PDF or its tables), if it was saved. */
export function driveSavedFor(botId: string, key: string, kind?: DriveSaved["kind"]): DriveSaved | undefined {
  const value = driveSaved();
  return value?.botId === botId ? value.saved.find((saved) => saved.key === key && (kind === undefined || saved.kind === kind)) : undefined;
}

/** Saves one artifact to the owner's Drive (the same artifact again updates its Drive file) and refreshes the marks. */
export async function saveToDrive(botId: string, target: DriveSaveTarget): Promise<DriveSaved> {
  const saved = await bridge.call("drive.save", { botId, target });
  driveSavedReloadSignal.update((n) => n + 1);
  return saved;
}

/** Reads `google.view` again (Retry, and after connect, cancel or disconnect). */
export function reloadGoogleView(): void {
  googleReloadSignal.update((n) => n + 1);
}

/** The latest `google.auth` push (the sign-in's device code, or why it failed). */
export const googleAuth = () => googleAuthSignal();

/** Clears the last Google sign-in push when a new sign-in starts. */
export function clearGoogleAuth(): void {
  googleAuthSignal.set(null);
}

/**
 * Settings › Connect apps (ADR-065 D2) and first run (#2984): the one `connect.view` load while any Settings page or
 * first run shows, and again on each Host state hint, so a device approval, a relay change or a new inbound call shows
 * without a reload.
 */
export const connectView = resource(
  () =>
    hostReady() && (route().mode === "settings" || showOnboarding())
      ? { tick: stateHintCount() + connectReloadSignal() }
      : false,
  async (): Promise<ConnectView> => await bridge.call("connect.view", undefined),
);

/** Reads `connect.view` once and updates `connectView`, for first run when deciding whether to show the account step. */
export async function readConnectView(): Promise<ConnectView> {
  const view = await bridge.call("connect.view", undefined);
  connectView.mutate(view);
  return view;
}

/** Reads `connect.view` again (Retry, and after a Connect mutation). */
export function reloadConnectView(): void {
  connectReloadSignal.update((n) => n + 1);
}
