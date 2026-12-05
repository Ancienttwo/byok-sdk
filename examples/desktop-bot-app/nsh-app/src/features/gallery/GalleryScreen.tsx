import { t } from "../../i18n.ts";
import { cleanup, signal, Text, View, type ViewRef } from "nsh";
import { addTranslations } from "nsh/i18n";
import translations from "./translations.json";
import brand from "../../../../brand.config.ts";
import { BridgeCallError, submitSecret } from "../../bridge.ts";
import { openAllowedExternalUrl } from "../../links.ts";
import { previewHostState, setPreviewHostState, type HostGate } from "../../store.ts";
import { HostStateScreen } from "../shell/HostStateScreen.tsx";
import type { RecoveryCalls } from "../shell/RecoveryPanel.tsx";
import {
  Avatar,
  Badge,
  Bubble,
  Button,
  captionTextClass,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Checkbox,
  cx,
  Dialog,
  Disclosure,
  Empty,
  Field,
  IconButton,
  Input,
  LinkText,
  ListItem,
  Menu,
  MenuItem,
  MenuSeparator,
  Notice,
  platformLook,
  Popover,
  Select,
  Separator,
  setPlatformLookPreview,
  SettingsGroup,
  SettingsRow,
  Sheet,
  Skeleton,
  Spinner,
  Surface,
  Switch,
  Tab,
  Tabs,
  Textarea,
  Tooltip,
  type ToastNotice,
} from "../../ui/index.ts";

const BLOCKED_EXTERNAL_URL = "https://evil.example/phish";

const RUNTIME_ITEMS = [
  { value: "pi", title: "Pi Runtime" },
  { value: "claude", title: "Claude Code" },
  { value: "codex", title: "Codex" },
];

export function loadGalleryTranslations(): void {
  addTranslations(translations);
}

export interface GalleryScreenProps {
  onNotify: (tone: ToastNotice["tone"], title: ToastNotice["title"], description?: ToastNotice["description"]) => void;
}

/**
 * Foundations Gallery: every src/ui component and Host-state token on one screen. Development builds
 * only; App.tsx mounts it behind the compile-time `process.env.NODE_ENV` check, so a release bundle
 * leaves this module out.
 */
export function GalleryScreen(props: GalleryScreenProps) {
  // Derived inside the component so the module has no top-level reads that could keep it in a bundle.
  const allowedOrigin = brand.externalOrigins[0] ?? "https://example.org";
  const allowedUrl = `${allowedOrigin}/docs`;
  const allowlist = brand.externalOrigins.length > 0 ? brand.externalOrigins : [allowedOrigin];

  const standardInput = signal("");
  const notesInput = signal("");
  const secretValue = signal("");
  const secretStatus = signal<() => string>(() => t("gallery.secretPending"));
  const secretSubmitting = signal(false);

  const autosaveEnabled = signal(true);
  const termsAccepted = signal(false);
  const partialSelection = signal(true);
  const selectedRuntime = signal<string | null>("pi");
  const activeTab = signal<"overview" | "tokens" | "states">("overview");
  const disclosureOpen = signal(false);

  const dialogOpen = signal(false);
  let openDialogButton: ViewRef | undefined;
  let doneDialogButton: ViewRef | undefined;
  cleanup(() => {
    openDialogButton = undefined;
    doneDialogButton = undefined;
  });
  const sheetOpen = signal(false);
  const menuOpen = signal(false);
  const popoverOpen = signal(false);
  const menuSelection = signal("None");
  const linkStatus = signal<() => string>(() => t("gallery.linkReady"));
  const composerInput = signal("");
  const settingsRowOn = signal(true);
  // The platform-look preview is global UI-layer state: leaving the Gallery draws with the OS's set again.
  cleanup(() => setPlatformLookPreview(null));

  // The Host state screen preview answers the preview state: the screen shows for any state but running.
  const previewGate = (): HostGate | null => {
    const current = previewHostState();
    return current === null || current.state === "running" ? null : current.state;
  };
  const previewRecovery: RecoveryCalls = {
    readShellView: async () => ({
      host: previewHostState(),
      restore: { version: "0.1.0", at: "2026-12-01T09:30:00.000Z" },
      restoreError: null,
      aside: [],
    }),
    restartHost: async () => props.onNotify("info", () => t("gallery.hostScreenPressed")),
    restore: async () => props.onNotify("info", () => t("gallery.hostScreenPressed")),
    startFresh: async () => props.onNotify("info", () => t("gallery.hostScreenPressed")),
    exportDiagnostics: async () => ({ path: "~/Desktop/byok-diagnostics-preview.zip" }),
  };

  const handleSubmitSecret = async () => {
    if (!secretValue() || secretSubmitting()) {
      return;
    }
    secretSubmitting.set(true);
    try {
      await submitSecret({
        clearSecret: () => secretValue.set(""),
        buildPayload: () => ({
          op: "replace_secret",
          profileRef: "foundations-demo",
          secret: secretValue(),
        }),
      });
      secretStatus.set(() => t("gallery.secretSubmitted"));
      props.onNotify("success", () => t("gallery.credentialSubmitted"), () => t("gallery.credentialDescription"));
    } catch (error) {
      const code = error instanceof BridgeCallError ? error.code : "method_failed";
      secretStatus.set(() => t("gallery.secretFailed", { code }));
      props.onNotify("warning", () => t("gallery.bridgeUnavailable"), () => t("gallery.bridgeCode", { code }));
    } finally {
      secretSubmitting.set(false);
    }
  };

  const handleOpenAllowedLink = async (href: string) => {
    const opened = await openAllowedExternalUrl(href, allowlist);
    linkStatus.set(() => t(opened ? "gallery.linkOpened" : "gallery.linkBlocked", { href }));
  };

  const handleOpenBlockedLink = async (href: string) => {
    const opened = await openAllowedExternalUrl(href);
    linkStatus.set(() => t(opened ? "gallery.linkOpened" : "gallery.linkBlocked", { href }));
  };

  return (
    <View testID="gallery-section" class="gap-6">
      {/* Actions & Semantic Status */}
      <Card>
        <CardHeader>
          <CardTitle>{t("gallery.actions")}</CardTitle>
          <CardDescription>
            {t("gallery.actionsDescription")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <View class="flex-row flex-wrap items-center gap-2">
            <Button variant="primary" size="md" onPress={() => props.onNotify("info", () => t("gallery.primaryAction"))}>
              {t("gallery.primary")}
            </Button>
            <Button variant="secondary" size="md">{t("gallery.secondary")}</Button>
            <Button variant="outline" size="md">{t("gallery.outline")}</Button>
            <Button variant="ghost" size="md">{t("gallery.ghost")}</Button>
            <Button variant="danger" size="md">{t("gallery.danger")}</Button>
            <Button variant="primary" size="sm" loading>
              {t("gallery.loading")}
            </Button>
            <Button variant="outline" size="sm" disabled>
              {t("gallery.disabled")}
            </Button>
            <IconButton
              icon="refresh"
              variant="outline"
              size="md"
              accessibilityLabel={t("gallery.refresh")}
              onPress={() => props.onNotify("info", () => t("gallery.refreshed"))}
            />
          </View>
          <Separator />
          <View class="flex-row flex-wrap items-center gap-2">
            <Badge variant="neutral" label={t("gallery.neutral")} />
            <Badge variant="primary" label={t("gallery.primary")} />
            <Badge variant="success" symbol="✓" label={t("gallery.success")} />
            <Badge variant="warning" symbol="!" label={t("gallery.warning")} />
            <Badge variant="danger" symbol="×" label={t("gallery.danger")} />
          </View>
          <View class="flex-row flex-wrap items-center gap-2">
            <Text class={cx(captionTextClass(), "font-medium text-muted-foreground")}>{t("gallery.hostPreview")}</Text>
            <Button
              testID="host-preview-starting"
              size="sm"
              variant="ghost"
              onPress={() => setPreviewHostState({ state: "starting", pid: 4100 })}
            >
              {t("host.starting")}
            </Button>
            <Button
              testID="host-preview-running"
              size="sm"
              variant="ghost"
              onPress={() => setPreviewHostState({ state: "running", pid: 4100, activeWork: 2 })}
            >
              {t("host.running")}
            </Button>
            <Button
              testID="host-preview-restarting"
              size="sm"
              variant="ghost"
              onPress={() => setPreviewHostState({ state: "restarting", inMs: 2500, reason: "crash" })}
            >
              {t("host.restarting")}
            </Button>
            <Button
              testID="host-preview-stopped"
              size="sm"
              variant="ghost"
              onPress={() =>
                setPreviewHostState({
                  state: "stopped",
                  pid: 4100,
                  reason: "clean",
                  storeRefused: false,
                })
              }
            >
              {t("host.stopped")}
            </Button>
            <Button
              testID="host-preview-refused"
              size="sm"
              variant="ghost"
              onPress={() =>
                setPreviewHostState({
                  state: "stopped",
                  pid: 4100,
                  reason: "store refused",
                  storeRefused: true,
                })
              }
            >
              {t("gallery.hostRefused")}
            </Button>
            <Button
              testID="host-preview-failed"
              size="sm"
              variant="ghost"
              onPress={() => setPreviewHostState({ state: "failed", reason: "exit 1" })}
            >
              {t("host.failed")}
            </Button>
          </View>
        </CardContent>
      </Card>

      {/* The whole-window Host state screen (#2701) for the preview state above, with stand-in recovery calls. */}
      <Card testID="gallery-host-screen">
        <CardHeader>
          <CardTitle>{t("gallery.hostScreen")}</CardTitle>
          <CardDescription>{t("gallery.hostScreenDescription")}</CardDescription>
        </CardHeader>
        <CardContent>
          <If
            when={previewGate()}
            else={<Empty title={t("gallery.hostScreenRunning")} description={t("gallery.hostScreenPick")} />}
          >
            {(gate) => (
              <Surface testID="gallery-host-screen-frame" class="h-150 overflow-hidden">
                <HostStateScreen gate={gate()} host={previewHostState()} recovery={previewRecovery} />
              </Surface>
            )}
          </If>
        </CardContent>
      </Card>

      {/* Inputs & Option A Secret Boundary */}
      <Card>
        <CardHeader>
          <CardTitle>{t("gallery.inputs")}</CardTitle>
          <CardDescription>
            {t("gallery.inputsDescription")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Field
            label={t("gallery.workspaceLabel")}
            description={t("gallery.workspaceFont")}
          >
            <Input
              testID="text-input"
              value={standardInput()}
              placeholder={t("gallery.workspacePlaceholder")}
              accessibilityLabel={t("gallery.workspaceName")}
              onChange={(e) => standardInput.set(e.value)}
            />
          </Field>
          <Field label={t("gallery.validation")} error={t("gallery.validationError")}>
            <Input value="bad/path" invalid accessibilityLabel={t("gallery.invalidExample")} />
          </Field>
          <Field label={t("gallery.notesLabel")}>
            <Textarea
              testID="text-area"
              value={notesInput()}
              placeholder={t("gallery.notesPlaceholder")}
              accessibilityLabel={t("gallery.notesName")}
              onChange={(e) => notesInput.set(e.value)}
            />
          </Field>
          <Separator />
          <Field
            label={t("gallery.secretLabel")}
            required
            description={t("gallery.secretDescription")}
          >
            <View class="flex-row items-center gap-2">
              <View class="flex-1">
                <Input
                  testID="secret-input"
                  variant="masked"
                  value={secretValue()}
                  placeholder="sk-..."
                  accessibilityLabel={t("gallery.secretName")}
                  onChange={(e) => secretValue.set(e.value)}
                  onSubmit={handleSubmitSecret}
                />
              </View>
              <Button
                testID="secret-submit"
                variant="primary"
                loading={secretSubmitting()}
                disabled={!secretValue()}
                onPress={handleSubmitSecret}
              >
                {t("gallery.submitKey")}
              </Button>
            </View>
          </Field>
          <Text testID="secret-status" class={cx(captionTextClass(), "text-muted-foreground")}>
            {t("gallery.secretStatus", { status: secretStatus()() })}
          </Text>
        </CardContent>
      </Card>

      {/* Selection & Disclosure */}
      <Card>
        <CardHeader>
          <CardTitle>{t("gallery.controls")}</CardTitle>
          <CardDescription>
            {t("gallery.controlsDescription")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <View class="flex-row flex-wrap items-center gap-6">
            <Switch
              testID="toggle-autosave"
              checked={autosaveEnabled()}
              label={autosaveEnabled() ? t("gallery.autosaveOn") : t("gallery.autosaveOff")}
              onChange={(checked) => autosaveEnabled.set(checked)}
            />
            <Checkbox
              testID="check-terms"
              checked={termsAccepted()}
              label={termsAccepted() ? t("gallery.auditConfirmed") : t("gallery.auditConfirm")}
              onChange={(checked) => termsAccepted.set(checked)}
            />
            <Checkbox
              testID="check-partial"
              indeterminate={partialSelection()}
              checked={!partialSelection()}
              label={t("gallery.partialSelection")}
              onChange={() => partialSelection.update((value) => !value)}
            />
          </View>
          <View class="flex-row flex-wrap items-center gap-4">
            <View class="w-56">
              <Select
                testID="runtime-select"
                items={RUNTIME_ITEMS}
                value={selectedRuntime()}
                accessibilityLabel={t("gallery.runtime")}
                onChange={(value) => selectedRuntime.set(value)}
              />
            </View>
            <Tabs accessibilityLabel={t("gallery.sections")}>
              <Tab
                testID="tab-overview"
                selected={activeTab() === "overview"}
                onPress={() => activeTab.set("overview")}
              >
                {t("gallery.tab.overview")}
              </Tab>
              <Tab
                testID="tab-tokens"
                selected={activeTab() === "tokens"}
                onPress={() => activeTab.set("tokens")}
              >
                {t("gallery.tab.tokens")}
              </Tab>
              <Tab
                testID="tab-states"
                selected={activeTab() === "states"}
                onPress={() => activeTab.set("states")}
              >
                {t("gallery.tab.states")}
              </Tab>
            </Tabs>
          </View>
          <Text testID="tab-selection-label" class={cx(captionTextClass(), "text-muted-foreground")}>
            {t("gallery.selection", { tab: t(`gallery.tab.${activeTab()}`), runtime: selectedRuntime() ?? t("gallery.none") })}
          </Text>
          <Disclosure
            testID="disclosure-trigger"
            open={disclosureOpen()}
            title={t("gallery.invariants")}
            summary={disclosureOpen() ? t("gallery.expanded") : t("gallery.collapsed")}
            onToggle={(nextOpen) => disclosureOpen.set(nextOpen)}
          >
            <Text class={cx(captionTextClass(), "text-foreground")}>
              {t("gallery.invariantsDetail")}
            </Text>
          </Disclosure>
        </CardContent>
      </Card>

      {/* Surfaces, Lists & Feedback */}
      <Card>
        <CardHeader>
          <CardTitle>{t("gallery.surfaces")}</CardTitle>
        </CardHeader>
        <CardContent>
          <ListItem
            testID="list-item-demo"
            title="Writer Bot"
            description={t("gallery.readyOnPi")}
            leading={<Avatar name="Writer Bot" size="sm" />}
            trailing={<Badge variant="hostRunning" symbol="●" label={t("conversation.state.idle")} />}
            selected
            onPress={() => props.onNotify("info", () => t("gallery.selectedWriter"))}
          />
          <View class="flex-row flex-wrap items-center gap-4">
            <Spinner label={t("gallery.syncing")} />
            <View class="w-40 gap-1.5">
              <Skeleton class="w-full" />
              <Skeleton class="w-28" />
            </View>
          </View>
          <Empty
            title={t("gallery.empty")}
            description={t("gallery.emptyDescription")}
          />
        </CardContent>
      </Card>

      {/* Texture & Platform Look (ADR-054) */}
      <Card testID="gallery-texture">
        <CardHeader>
          <CardTitle>{t("gallery.texture")}</CardTitle>
          <CardDescription>{t("gallery.textureDescription")}</CardDescription>
        </CardHeader>
        <CardContent>
          <Tabs testID="platform-look" accessibilityLabel={t("gallery.platformLook")}>
            <Tab
              testID="platform-look-macos"
              selected={platformLook() === "macos"}
              onPress={() => setPlatformLookPreview("macos")}
            >
              {t("gallery.platformMacos")}
            </Tab>
            <Tab
              testID="platform-look-windows"
              selected={platformLook() === "windows"}
              onPress={() => setPlatformLookPreview("windows")}
            >
              {t("gallery.platformWindows")}
            </Tab>
          </Tabs>
          <View class="items-end">
            <Bubble testID="gallery-bubble" class="max-w-xl">{t("gallery.bubbleSample")}</Bubble>
          </View>
          <Textarea
            testID="gallery-composer"
            variant="composer"
            value={composerInput()}
            placeholder={t("gallery.composerPlaceholder")}
            accessibilityLabel={t("gallery.composerLabel")}
            onChange={(e) => composerInput.set(e.value)}
            action={
              <IconButton
                testID="gallery-composer-send"
                icon="send"
                variant="primary"
                size="lg"
                round
                accessibilityLabel={t("gallery.composerSend")}
                disabled={composerInput().trim() === ""}
                onPress={() => composerInput.set("")}
              />
            }
          />
          <SettingsGroup testID="gallery-settings-group" title={t("gallery.settingsGroup")}>
            <SettingsRow
              testID="gallery-settings-row"
              icon="monitor"
              title={t("gallery.settingsRowTitle")}
              description={t("gallery.settingsRowDescription")}
              control={
                <Switch
                  testID="gallery-settings-switch"
                  checked={settingsRowOn()}
                  accessibilityLabel={t("gallery.settingsRowTitle")}
                  onChange={(checked) => settingsRowOn.set(checked)}
                />
              }
            />
            <SettingsRow
              testID="gallery-settings-row-plain"
              icon="sun"
              title={t("gallery.settingsRowPlain")}
              description={t("gallery.settingsRowPlainDescription")}
            />
          </SettingsGroup>
          <View class="gap-3">
            <Notice
              testID="gallery-notice-success"
              tone="success"
              title={t("gallery.noticeSafeTitle")}
              description={t("gallery.noticeSafeDescription")}
            />
            <View class="flex-row">
              <Button testID="gallery-notice-action" variant="primary">{t("gallery.noticeAction")}</Button>
            </View>
            <Notice testID="gallery-notice-info" tone="info" title={t("gallery.noticeInfo")} />
            <Notice testID="gallery-notice-warning" tone="warning" title={t("gallery.noticeWarning")} />
            <Notice testID="gallery-notice-danger" tone="danger" title={t("gallery.noticeDanger")} />
          </View>
        </CardContent>
      </Card>

      {/* Overlays & External Link UI Allowlist */}
      <Card>
        <CardHeader>
          <CardTitle>{t("gallery.overlays")}</CardTitle>
          <CardDescription>
            {t("gallery.overlaysDescription")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <View class="flex-row flex-wrap items-center gap-2">
            <Button
              testID="open-dialog-btn"
              variant="outline"
              ref={(node) => {
                openDialogButton = node;
              }}
              onPress={() => dialogOpen.set(true)}
            >
              {t("gallery.openDialog")}
            </Button>
            <Button testID="open-sheet-btn" variant="outline" onPress={() => sheetOpen.set(true)}>
              {t("gallery.openSheet")}
            </Button>
            <Button
              testID="toast-trigger-btn"
              variant="secondary"
              onPress={() => props.onNotify("info", () => t("gallery.notice"), () => t("gallery.noticeDescription"))}
            >
              {t("gallery.showToast")}
            </Button>
            <Tooltip text={t("gallery.shortcuts")}>
              <Popover
                open={popoverOpen()}
                onOpenChange={(next) => popoverOpen.set(next)}
                trigger={
                  <Button testID="open-popover-btn" variant="ghost">
                    {t("gallery.popover")}
                  </Button>
                }
              >
                <View class="gap-1">
                  <Text class={cx(captionTextClass(), "font-medium text-popover-foreground")}>{t("gallery.inspector")}</Text>
                  <Text class={cx(captionTextClass(), "text-muted-foreground")}>{t("gallery.inspectorDescription")}</Text>
                </View>
              </Popover>
            </Tooltip>
            <Menu
              open={menuOpen()}
              onOpenChange={(next) => menuOpen.set(next)}
              trigger={
                <Button testID="open-menu-btn" variant="outline">
                  {t("gallery.commandMenu")}
                </Button>
              }
            >
              <MenuItem
                label={t("gallery.inspectLogs")}
                icon="info"
                checked={menuSelection() === "Logs"}
                onSelect={() => menuSelection.set("Logs")}
              />
              <MenuSeparator />
              <MenuItem
                label={t("gallery.reset")}
                icon="refresh"
                destructive
                onSelect={() => menuSelection.set("Reset")}
              />
            </Menu>
          </View>
          <Separator />
          <View class="flex-row flex-wrap items-center gap-4">
            <LinkText
              testID="link-allowed"
              label={t("gallery.allowedLink")}
              href={allowedUrl}
              onOpen={handleOpenAllowedLink}
            />
            <Button
              testID="link-blocked"
              variant="outline"
              size="sm"
              onPress={() => handleOpenBlockedLink(BLOCKED_EXTERNAL_URL)}
            >
              {t("gallery.blockedLink")}
            </Button>
            <Text testID="link-status" class={cx(captionTextClass(), "text-muted-foreground")}>
              {t("gallery.linkStatus", { status: linkStatus()() })}
            </Text>
          </View>
        </CardContent>
        <CardFooter>
          <Text class={cx(captionTextClass(), "text-muted-foreground")}>
            {t("gallery.capabilities", { item: t(`gallery.menu.${menuSelection()}`) })}
          </Text>
        </CardFooter>
      </Card>

      <Dialog
        testID="demo-dialog"
        open={dialogOpen()}
        title={t("gallery.dialog")}
        description={t("gallery.dialogDescription")}
        onOpenChange={(open) => dialogOpen.set(open)}
        initialFocusRef={() => doneDialogButton}
        onReturnFocus={() => openDialogButton?.focus()}
        footer={
          <Button
            testID="dialog-close-confirm"
            variant="primary"
            size="sm"
            ref={(node) => {
              doneDialogButton = node;
            }}
            onPress={() => dialogOpen.set(false)}
          >
            {t("gallery.done")}
          </Button>
        }
      >
        <Text class="text-sm text-foreground">
          {t("gallery.dialogDetail")}
        </Text>
      </Dialog>

      <Sheet
        testID="demo-sheet"
        open={sheetOpen()}
        title={t("gallery.sheet")}
        onOpenChange={(open) => sheetOpen.set(open)}
        footer={
          <Button variant="secondary" size="sm" onPress={() => sheetOpen.set(false)}>
            {t("common.close")}
          </Button>
        }
      >
        <Text class="text-sm text-foreground">
          {t("gallery.sheetDescription")}
        </Text>
      </Sheet>
    </View>
  );
}
