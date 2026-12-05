import { formatNumber, t, tCount } from "../../i18n.ts";
import { effect, List, Text, View, type InputRef, type JSX } from "nsh";
import type { MenuItem as DesktopMenuItem } from "nsh/desktop";
import type { BotState, BotView } from "../../../../src/host/conversation/view.ts";
import { appMenuSections, shortcutLabel, showsInWindowAppMenu } from "../../desktop.ts";
import {
  botPreviewText,
  botPreviewTime,
  botQuery,
  boardShown,
  boardView,
  botSearchRequests,
  chooseBot,
  consumeBotSearchRequest,
  filteredBots,
  hostState,
  openBoard,
  openBotSheet,
  openBots,
  openSettings,
  previewHostState,
  route,
  selectedBotId,
  setBotQuery,
  SETTINGS_PAGES,
  type SettingsPage,
} from "../../store.ts";
import { RoomList } from "../rooms/RoomList.tsx";
import { Avatar, Badge, captionTextClass, cx, HostStateBadge, Icon, IconButton, Input, ListItem, Menu, MenuItem, MenuSeparator } from "../../ui/index.ts";
import { ColumnHeader } from "./ColumnHeader.tsx";

type RowGlyph = { symbol: string; tone: string; label: string };

/**
 * Each Bot state's glyph (StatusGlyphs board): only the states that need the reader are coloured, and the label is
 * always read out, so the state never relies on color alone. Idle shows none.
 */
const STATE_GLYPHS: Readonly<Record<BotState, { symbol: string; tone: string } | null>> = {
  idle: null,
  working: { symbol: "◐", tone: "text-muted-foreground" },
  waiting: { symbol: "!", tone: "text-warning" },
  profile_updating: { symbol: "↻", tone: "text-muted-foreground" },
  runtime_unavailable: { symbol: "▲", tone: "text-destructive" },
  archived: { symbol: "■", tone: "text-muted-foreground" },
};

/**
 * The glyph before a Bot row's preview (DESIGN.md §17): pending approvals show `!` in `warning` over any state but an
 * archived Bot or an unavailable runtime, which keep theirs.
 */
function rowGlyph(bot: BotView): RowGlyph | null {
  if (bot.pendingApprovals > 0 && bot.state !== "archived" && bot.state !== "runtime_unavailable") {
    return { symbol: "!", tone: "text-warning", label: tCount("shell.approvals", bot.pendingApprovals) };
  }
  const glyph = STATE_GLYPHS[bot.state];
  return glyph === null ? null : { ...glyph, label: t(`conversation.state.${bot.state}`) };
}

/** A Bot row's accessible label: name, role and state, then its pending approvals in words while it has any. */
function rowLabel(bot: BotView): string {
  const label = t("conversation.botLabel", { name: bot.name, role: bot.role, status: t(`conversation.state.${bot.state}`) });
  return bot.pendingApprovals > 0
    ? t("shell.botLabelWithApprovals", { label, approvals: tCount("shell.approvals", bot.pendingApprovals) })
    : label;
}

/**
 * The sidebar of the window (DESIGN.md §16, §23): All, the Bot list and the Rooms (#2713) in Bots mode, the settings
 * pages in Settings mode.
 */
export function ShellSidebar(props: { appMenu: () => readonly DesktopMenuItem[] }) {
  return (
    <View class="flex-1 bg-sidebar border-r border-sidebar-border">
      <If when={route().mode === "settings"} else={<BotList appMenu={props.appMenu} />}>
        <SettingsNav />
      </If>
    </View>
  );
}

/** The live status pill shared by both sidebars. The Gallery's preview drives it in development builds only. */
function StatusFooter(props: { children?: JSX.Element }) {
  const badgeState = () =>
    process.env.NODE_ENV !== "production" && route().mode === "gallery" ? (previewHostState() ?? hostState()) : hostState();
  return (
    <View class="h-13 shrink-0 flex-row items-center justify-between gap-2 px-3 border-t border-sidebar-border">
      <HostStateBadge testID="host-state-badge" state={badgeState()} />
      {props.children}
    </View>
  );
}

function BotList(props: { appMenu: () => readonly DesktopMenuItem[] }) {
  let search: InputRef | undefined;
  const bots = () => filteredBots();
  const needsYou = () => boardView()?.needsYou ?? 0;
  const emptyText = () => {
    const query = botQuery().trim();
    return query === "" ? t("conversation.empty") : t("shell.noMatch", { query });
  };
  const view = (
    <View role="navigation" accessibilityLabel={t("shell.bots")} class="flex-1">
      <ColumnHeader testID="sidebar-header" class="h-13 flex-row items-center justify-between gap-2 px-3">
        <If when={showsInWindowAppMenu()} else={<View />}>
          <AppMenuButton items={props.appMenu} />
        </If>
        <IconButton
          testID="conv-new-bot"
          icon="plus"
          size="sm"
          accessibilityLabel={t("shell.newBot")}
          accessibilityHint={shortcutLabel("mod+n")}
          onPress={() => openBotSheet({ mode: "new" })}
        />
      </ColumnHeader>
      <View class="px-3 pb-2 flex-row items-center gap-2">
        <View class="flex-1">
          <Input
            ref={(node) => {
              search = node;
            }}
            testID="bot-search"
            size="sm"
            placeholder={t("shell.search")}
            accessibilityLabel={t("shell.searchBots")}
            value={botQuery()}
            onChange={(e) => setBotQuery(e.value)}
          />
        </View>
        <Text class={cx(captionTextClass(), "font-mono text-muted-foreground")}>{shortcutLabel("mod+f")}</Text>
      </View>
      <View class="px-2">
        <ListItem
          testID="shell-all"
          title={t("shell.all")}
          leading={<Icon name="board" size="md" class="text-muted-foreground" />}
          selected={boardShown()}
          accessibilityLabel={needsYou() > 0 ? `${t("shell.all")}, ${tCount("shell.needYou", needsYou())}` : t("shell.all")}
          trailing={
            <If when={needsYou() > 0}>
              <Badge
                testID="shell-all-need-you"
                variant="warning"
                symbol="!"
                label={formatNumber(needsYou())}
                accessibilityLabel={tCount("shell.needYou", needsYou())}
              />
            </If>
          }
          onPress={openBoard}
        />
      </View>
      <Text role="header" accessibilityLevel={2} class={cx(captionTextClass(), "px-4 pt-2 pb-1 font-semibold text-muted-foreground")}>
        {t("shell.bots")}
      </Text>
      <List
        testID="bot-list"
        role="list"
        accessibilityLabel={t("shell.bots")}
        class="flex-1"
        contentClass="px-2 gap-0.5"
        each={bots()}
        keyExtractor={(bot) => bot.id}
        estimatedItemSize={52}
        empty={<Text class={cx(captionTextClass(), "px-2 py-2 text-muted-foreground")}>{emptyText()}</Text>}
      >
        {(bot) => (
          <ListItem
            testID={`conv-bot-${bot().id}`}
            title={bot().name}
            description={botPreviewText(bot())}
            descriptionLeading={
              <If when={rowGlyph(bot())}>
                {(glyph) => (
                  <View testID={`conv-bot-${bot().id}-state`} accessible accessibilityLabel={glyph().label}>
                    <Text class={`${captionTextClass()} font-semibold ${glyph().tone}`}>{glyph().symbol}</Text>
                  </View>
                )}
              </If>
            }
            selected={bot().id === selectedBotId()}
            leading={<Avatar name={bot().name} size="md" accessibilityLabel="" />}
            accessibilityLabel={rowLabel(bot())}
            trailing={
              <View class="items-end gap-0.5">
                <If when={botPreviewTime(bot())}>
                  {(time) => (
                    <Text testID={`conv-bot-${bot().id}-time`} class={cx(captionTextClass(), "text-muted-foreground")}>
                      {time()}
                    </Text>
                  )}
                </If>
                <If when={bot().pendingApprovals > 0}>
                  <Badge
                    testID={`conv-bot-${bot().id}-approvals`}
                    variant="warning"
                    symbol="!"
                    label={formatNumber(bot().pendingApprovals)}
                    accessibilityLabel={tCount("shell.approvals", bot().pendingApprovals)}
                  />
                </If>
              </View>
            }
            onPress={() => chooseBot(bot().id)}
          />
        )}
      </List>
      <RoomList />
      <StatusFooter>
        <IconButton
          testID="open-settings"
          icon="settings"
          size="sm"
          accessibilityLabel={t("shell.settings")}
          accessibilityHint={shortcutLabel("mod+,")}
          onPress={() => openSettings()}
        />
      </StatusFooter>
    </View>
  );
  // Find Bot (`mod+f`) focuses the field, also when it switched to Bots mode and so mounted this list.
  effect(() => {
    if (consumeBotSearchRequest(botSearchRequests())) search?.focus();
  });
  return view;
}

/**
 * Windows and Linux show no global menu bar (Shortcuts board): the same application menu items open from this button,
 * so each stays reachable with the keyboard alone. Their shortcuts work either way.
 */
function AppMenuButton(props: { items: () => readonly DesktopMenuItem[] }) {
  const sections = () => appMenuSections(props.items());
  return (
    <Menu
      testID="app-menu"
      trigger={<IconButton testID="app-menu-btn" icon="more" size="sm" accessibilityLabel={t("shell.appMenu")} />}
    >
      <Each of={sections()} key={(section) => section[0]?.label ?? ""}>
        {(section, index) => (
          <View>
            <If when={index() > 0}>
              <MenuSeparator />
            </If>
            <Each of={section()} key={(entry) => entry.label}>
              {(entry) => (
                <MenuItem
                  label={entry().label}
                  checked={entry().checked ?? null}
                  disabled={entry().disabled}
                  shortcut={entry().shortcut === undefined ? undefined : shortcutLabel(entry().shortcut!)}
                  onSelect={entry().onSelect}
                />
              )}
            </Each>
          </View>
        )}
      </Each>
    </Menu>
  );
}

const PAGE_TEST_IDS: Readonly<Record<SettingsPage, string>> = {
  general: "settings-nav-general",
  device: "settings-nav-device",
  agents: "settings-nav-agents",
  "agents/pi": "settings-nav-agents",
  skills: "settings-nav-skills",
  mcp: "settings-nav-mcp",
  connectors: "settings-nav-connectors",
  effects: "settings-nav-effects",
  updates: "settings-nav-updates",
  recovery: "settings-nav-recovery",
};

function SettingsNav() {
  const current = () => {
    const now = route();
    return now.mode === "settings" ? (now.page === "agents/pi" ? "agents" : now.page) : null;
  };
  return (
    <View role="navigation" accessibilityLabel={t("shell.settingsPages")} class="flex-1">
      <ColumnHeader testID="settings-nav-header" class="h-13 flex-row items-center px-2">
        <ListItem testID="settings-back" title={t("shell.backToBots")} leading={<Icon name="chevronLeft" size="sm" class="text-primary" />} onPress={openBots} />
      </ColumnHeader>
      <View class="flex-1 px-2 gap-0.5">
        <Each of={SETTINGS_PAGES} key={(page) => page}>
          {(page) => (
            <ListItem
              testID={PAGE_TEST_IDS[page()]}
              title={t(`settings.page.${page()}`)}
              selected={current() === page()}
              onPress={() => openSettings(page())}
            />
          )}
        </Each>
      </View>
      <StatusFooter />
    </View>
  );
}
