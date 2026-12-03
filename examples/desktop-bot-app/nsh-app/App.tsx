import { formatNumber, loadLanguagePreference, loadPriceConventionPreference, t } from "./src/i18n.ts";
import { cleanup, effect, mount, platform, resource, Scroll, signal, Text, View, type ScrollRef } from "nsh";
import { ToastManager } from "nsh/base";
import { currentWindow, isAvailable } from "nsh/desktop";
import brand from "../brand.config.ts";
import { fitFirstWindow, installDesktopShell, syncDesktopChrome } from "./src/desktop.ts";
import { ActivityScreen } from "./src/features/activity/ActivityScreen.tsx";
import { ConversationScreen } from "./src/features/conversation/ConversationScreen.tsx";
import { GalleryScreen, loadGalleryTranslations } from "./src/features/gallery/GalleryScreen.tsx";
import { KeysScreen } from "./src/features/keys/KeysScreen.tsx";
import { OnboardingScreen } from "./src/features/onboarding/OnboardingScreen.tsx";
import { SettingsScreen } from "./src/features/settings/SettingsScreen.tsx";
import { RecoveryPanel } from "./src/features/shell/RecoveryPanel.tsx";
import { ShellSidebar } from "./src/features/shell/ShellSidebar.tsx";
import {
  activeSection,
  appearance,
  connectShell,
  consumeSectionScrollResetSuppression,
  hostState,
  isQuitting,
  isRecoveryBusy,
  onboardingPending,
  powerError,
  requestQuit,
  restartHost,
  setActiveSection,
  setAppearance,
  shellStart,
  showMainWindow,
  showOnboarding,
  startShell,
  stateHintCount,
  type WorkspaceSection,
} from "./src/store.ts";
import { Card, Spinner, ToastRegion, type ToastNotice } from "./src/ui/index.ts";

function sectionTitle(section: WorkspaceSection): string {
  if (section === "gallery") return process.env.NODE_ENV !== "production" ? t("gallery.title") : "";
  return t("section." + section);
}

const windowTitle = () => t("app.title", { product: brand.productName, section: sectionTitle(activeSection()) });

const TOAST_TIMEOUT_MS = 5000;
const TOAST_TICK_MS = 50;
const MAX_VISIBLE_TOASTS = 4;

export function App() {
  if (process.env.NODE_ENV !== "production") loadGalleryTranslations();
  const language = resource(() => true, loadLanguagePreference);
  const prices = resource(() => true, loadPriceConventionPreference);
  const win = isAvailable ? currentWindow() : null;
  if (win) {
    fitFirstWindow(win);
  }

  effect(() => {
    if (win) {
      win.set({
        title: windowTitle(),
      });
    }
  });

  effect(() => {
    const disconnect = connectShell();
    cleanup(disconnect);
    void startShell();
  });

  effect(() => {
    const stopDesktop = installDesktopShell(win);
    cleanup(stopDesktop);
  });

  effect(() => {
    syncDesktopChrome({
      host: hostState(),
      start: shellStart(),
      quitting: isQuitting(),
      recoveryBusy: isRecoveryBusy(),
      activeSection: activeSection(),
      appearance: appearance(),
      onShow: showMainWindow,
      onRestartHost: () => void restartHost(),
      onQuit: requestQuit,
      onSelectSection: setActiveSection,
      onSelectAppearance: setAppearance,
    });
  });

  const notices = signal<ToastNotice[]>([]);
  const toastsExpanded = signal(false);
  const toastManager = new ToastManager();
  const noticeMap = new Map<string, ToastNotice>();
  const activeToastIds: string[] = [];
  let nextToastSeq = 0;
  let toastTimer: number | undefined;
  let contentScroll: ScrollRef | undefined;
  let previousScreen: string | undefined;

  const stopToastTimer = () => {
    if (toastTimer !== undefined) {
      clearInterval(toastTimer);
      toastTimer = undefined;
    }
  };

  const removeActiveToastId = (id: string) => {
    const idx = activeToastIds.indexOf(id);
    if (idx !== -1) activeToastIds.splice(idx, 1);
  };

  const resetIfEmpty = () => {
    if (!toastManager.isEmpty()) return;
    noticeMap.clear();
    activeToastIds.length = 0;
    toastsExpanded.set(false);
    stopToastTimer();
  };

  const syncToasts = () => {
    const visible: ToastNotice[] = [];
    for (const entry of toastManager.visible(MAX_VISIBLE_TOASTS)) {
      const notice = noticeMap.get(entry.id);
      if (notice) visible.push({ ...notice, status: entry.status });
    }
    notices.set(visible);
  };

  const startToastTimer = () => {
    if (toastTimer !== undefined || toastManager.isEmpty()) return;
    toastTimer = setInterval(() => {
      const result = toastManager.advance(toastsExpanded());
      for (const id of result.ending) {
        removeActiveToastId(id);
      }
      for (const entry of result.removed) {
        removeActiveToastId(entry.id);
        noticeMap.delete(entry.id);
      }
      if (result.changed) {
        syncToasts();
      }
      resetIfEmpty();
    }, TOAST_TICK_MS);
  };

  const pushToast = (tone: ToastNotice["tone"], title: ToastNotice["title"], description?: ToastNotice["description"]) => {
    const id = `${Date.now()}-${nextToastSeq++}`;
    noticeMap.set(id, { id, tone, title, description });
    activeToastIds.push(id);
    toastManager.push(id, null, { timeout: TOAST_TIMEOUT_MS });
    while (activeToastIds.length > MAX_VISIBLE_TOASTS) {
      const evictedId = activeToastIds.shift();
      if (evictedId !== undefined) toastManager.dismiss(evictedId);
    }
    syncToasts();
    startToastTimer();
  };

  const dismissToast = (id: string) => {
    removeActiveToastId(id);
    toastManager.dismiss(id);
    syncToasts();
    resetIfEmpty();
  };

  const clearToasts = () => {
    activeToastIds.length = 0;
    toastManager.dismissAll();
    syncToasts();
    resetIfEmpty();
  };

  const displayedScreen = () => (onboardingPending() ? "pending" : showOnboarding() ? "onboarding" : activeSection());

  effect(() => {
    const screen = displayedScreen();
    if (screen === previousScreen) return;
    const hadPrevious = previousScreen !== undefined;
    previousScreen = screen;
    if (hadPrevious && !consumeSectionScrollResetSuppression()) {
      contentScroll?.scrollTo({ y: 0, animated: false });
    }
  });

  cleanup(() => {
    stopToastTimer();
    noticeMap.clear();
    activeToastIds.length = 0;
    toastsExpanded.set(false);
    toastManager.dispose();
    contentScroll = undefined;
  });

  return (
    <View class="flex-1 bg-background">
      <View class="flex-row flex-1">
        <ShellSidebar />
        <Scroll
          ref={(node) => { contentScroll = node; }}
          testID="main-content-scroll"
          class="flex-1"
          contentClass="p-6 gap-6 max-w-5xl w-full self-center"
        >
          {/* Header Bar */}
          <Card>
            <View class="gap-1">
              <Text role="header" accessibilityLevel={1} class="text-lg font-semibold text-foreground">
                {windowTitle()}
              </Text>
              <Text class="text-xs text-muted-foreground">
                {t("app.info", { platform: platform.os, hints: formatNumber(stateHintCount()), quitting: t(isQuitting() ? "common.yes" : "common.no") })}
              </Text>
            </View>
            <If when={Boolean(powerError())}>
              <Text class="text-xs text-warning">{t("host.powerNotice")}</Text>
            </If>
          </Card>

          <RecoveryPanel />

          <If when={onboardingPending()}>
            <View testID="onboarding-pending" class="py-8 items-center justify-center">
              <Spinner label={t("common.loading")} />
            </View>
          </If>

          <If when={showOnboarding()}>
            <OnboardingScreen />
          </If>

          <If when={!onboardingPending() && !showOnboarding() && activeSection() === "keys"}>
            <KeysScreen onNotify={pushToast} />
          </If>

          <If when={!onboardingPending() && !showOnboarding() && activeSection() === "settings"}>
            <SettingsScreen
              languageLoadFailed={language.error() !== undefined}
              priceConventionLoadFailed={prices.error() !== undefined}
            />
          </If>

          <If when={!onboardingPending() && !showOnboarding() && activeSection() === "conversation"}>
            <ConversationScreen />
          </If>

          <If when={!onboardingPending() && !showOnboarding() && activeSection() === "activity"}>
            <ActivityScreen />
          </If>

          {process.env.NODE_ENV !== "production" ? (
            <If when={!onboardingPending() && !showOnboarding() && activeSection() === "gallery"}>
              <GalleryScreen onNotify={pushToast} />
            </If>
          ) : null}
        </Scroll>
      </View>

      <ToastRegion
        notices={notices()}
        onDismiss={dismissToast}
        onClearAll={clearToasts}
        onExpandedChange={(expanded) => toastsExpanded.set(expanded)}
      />
    </View>
  );
}

mount(() => <App />);
