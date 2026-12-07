import { t } from "../../i18n.ts";
import { cleanup, effect, Scroll, signal, Text, untracked, View, type ViewRef } from "nsh";
import { shortcutLabel } from "../../desktop.ts";
import { bridgeErrorText, errorText } from "../../statusCopy.ts";
import {
  archiveBot,
  archiveConfirm,
  botSheet,
  botModelLabel,
  clearSelectedContext,
  closeArchiveConfirm,
  closeBotSheet,
  editSelectedBot,
  headerCommand,
  hostReady,
  inspector,
  boardView,
  closeThread,
  effectsView,
  markThreadViewed,
  openThread,
  renameThread,
  reopenThread,
  reloadBoardView,
  requestArchiveSelectedBot,
  requestNewThread,
  selectedBot,
  selectedBotActionable,
  selectedBotEditable,
  selectedBotThreads,
  selectedThread,
  selectedThreadId,
  showEffectsPreview,
  toggleInspector,
} from "../../store.ts";
import type { BotView, ThreadView } from "../../../../src/host/conversation/view.ts";
import { ProgressCount, StatusGlyph } from "../threads/StatusGlyph.tsx";
import {
  progressLabel, progressText, statusLine, statusText, threadBotName, threadErrorText, threadFacts, threadName,
} from "../threads/copy.ts";
import type { MentionTarget } from "../threads/mention.ts";
import { createCommand } from "./command.ts";
import { Composer } from "./Composer.tsx";
import { ArchiveBotDialog } from "./ArchiveBotDialog.tsx";
import { ProfileEditor } from "./ProfileEditor.tsx";
import { Transcript } from "./Transcript.tsx";
import { ColumnHeader } from "../shell/ColumnHeader.tsx";
import { NewThreadDialog } from "../threads/NewThread.tsx";
import { InspectorShowButton } from "../shell/InspectorToggle.tsx";
import {
  Badge, Button, DropdownMenu, DropdownMenuItem, DropdownMenuSeparator, Icon, Input, Spinner, cn, focusRing, motion, SERIF,
} from "../../ui/index.ts";

/**
 * The centre pane (DESIGN.md §16, §23): the selected Bot's header (name, agent, activity pill, More, inspector toggle),
 * a thread row while a thread other than `main` shows, then that thread's conversation and composer, with the Bot sheet
 * (DESIGN.md §14) over them. The owner writes into any open thread; a delegation thread names the Bot that delegated
 * it, and a closed thread offers Reopen in place of the composer. Showing a thread that is ready for review marks it
 * viewed (ADR-057 D6).
 */
export function ConversationScreen() {
  markShownThreadViewed();
  const snapshot = () => boardView();
  const failure = () => {
    const error = boardView.error();
    return error === undefined ? null : bridgeErrorText(error);
  };
  // Keyed by the sheet's Bot id, fresh for each New Bot: each sheet starts from fresh drafts.
  const sheetEntries = () => {
    const entry = botSheet();
    return entry === null ? [] : [entry];
  };
  // The shared resource keeps the last snapshot while the next read runs: `selectedThread` is only the chosen thread's.
  // A chosen thread the Bot's settled read does not list is gone (its delegation and records were removed).
  const missing = () =>
    selectedThreadId() !== null && selectedBotThreads() !== undefined && selectedThread() === undefined && !boardView.loading();
  // The pane a shown thread takes: its transcript fills the column and the composer stays at its bottom.
  const shownThread = () => {
    const bot = selectedBot();
    const current = selectedThread();
    return snapshot() !== undefined && bot !== null && bot !== undefined && current !== undefined && current !== null
      ? { bot, current }
      : null;
  };
  return (
    <View testID="conversation-section" class="flex-1">
      <If when={selectedBot()}>
        <ConversationHeader />
      </If>
      <If when={failure()}>
        <View role="alert" testID="conv-view-error" class="flex-row items-center gap-3 px-6 pt-4 max-w-4xl w-full self-center">
          <Text class="text-sm text-destructive flex-1">{t("conversation.unavailable", { error: failure() ?? "" })}</Text>
          <Button testID="conv-view-retry" variant="outline" size="sm" onPress={reloadBoardView}>
            {t("common.retry")}
          </Button>
        </View>
      </If>
      <If when={snapshot()}>
        {(loaded) => (
          <Each of={sheetEntries()} key={(entry) => entry.profile.id}>
            {(entry) => (
              <ProfileEditor
                initial={entry().profile}
                creating={entry().creating}
                roles={loaded().roles}
                models={loaded().models}
                onDone={(saved) => closeBotSheet(entry(), saved)}
              />
            )}
          </Each>
        )}
      </If>
      <If
        when={shownThread()}
        else={
          <Scroll testID="conversation-scroll" class="flex-1" contentClass="p-6 gap-4 max-w-4xl w-full self-center">
            <If
              when={snapshot()}
              else={
                <If when={failure() === null}>
                  <View class="flex-row items-center gap-2" accessibilityState={{ busy: true }}>
                    <Spinner />
                    <Text class="text-sm text-muted-foreground">
                      {hostReady() ? t("conversation.loading") : t("conversation.offline")}
                    </Text>
                  </View>
                </If>
              }
            >
              {(loaded) => (
                <If
                  when={selectedBot()}
                  else={
                    <Text class="text-sm text-muted-foreground">
                      {loaded().bots.length === 0 ? t("conversation.empty") : t("conversation.select")}
                    </Text>
                  }
                >
                  {(selected) => (
                    <View class="gap-3">
                      <If when={selected().archived}>
                        <Text class="text-xs text-muted-foreground">{t("conversation.archivedHint")}</Text>
                      </If>
                      <If
                        when={missing()}
                        else={
                          <View class="flex-row items-center gap-2" accessibilityState={{ busy: true }}>
                            <Spinner />
                            <Text class="text-sm text-muted-foreground">{t("conversation.loadingBot")}</Text>
                          </View>
                        }
                      >
                        <View testID="conv-thread-missing" class="gap-2 items-start">
                          <Text class="text-sm text-muted-foreground">{t("threads.missing")}</Text>
                          <Button
                            testID="conv-thread-missing-back"
                            variant="outline"
                            size="sm"
                            onPress={() => openThread(selected().id, null)}
                          >
                            {t("threads.back")}
                          </Button>
                        </View>
                      </If>
                    </View>
                  )}
                </If>
              )}
            </If>
          </Scroll>
        }
      >
        {(shown) => (
          // Keyed by thread: each thread gets a fresh composer, so a draft or pending send never carries over.
          <Each of={[shown().current.threadId]} key={(id) => id}>
            {() => {
              const current = () => shown().current;
              const selected = () => shown().bot;
              return (
                <View testID="conversation-thread" class="flex-1 min-h-0 px-6 pt-4 pb-4 gap-3 max-w-4xl w-full self-center">
                  <If when={selected().archived}>
                    <Text class="text-xs text-muted-foreground">{t("conversation.archivedHint")}</Text>
                  </If>
                  <Transcript
                    botId={current().botId}
                    threadId={current().threadId}
                    items={current().items}
                    forwardTargets={current().forwardTargets}
                  />
                  <View class="shrink-0 gap-3">
                    <If when={current().thread.origin === "delegation"}>
                      <Text testID="conv-thread-from" class="text-xs px-4 text-muted-foreground">
                        {current().thread.from === undefined
                          ? t("threads.composer.fromUnknown")
                          : t("threads.composer.from", { bot: threadBotName(current().thread.from!) })}
                      </Text>
                    </If>
                    <If
                      when={current().thread.state === "open"}
                      else={<ClosedThread thread={current()} archived={selected().archived} />}
                    >
                      <Composer
                        botId={current().botId}
                        threadId={current().threadId}
                        mentionTargets={mentionTargets(current())}
                        cancellable={current().cancellable}
                        archived={selected().archived}
                        hostRunning={hostReady()}
                      />
                    </If>
                  </View>
                </View>
              );
            }}
          </Each>
        )}
      </If>
    </View>
  );
}

/** What the composer's `@` completes: the Bot's other open threads among the thread's forward targets (DESIGN.md §25). */
function mentionTargets(current: ThreadView): MentionTarget[] {
  return current.forwardTargets
    .filter((target) => target.botId === current.botId)
    .map((target) => ({ threadId: target.threadId, name: threadName(target) }));
}

/** The selected Bot's header: name, agent pill, the More menu (Clear context lives there) and the inspector toggle. */
function ConversationHeader() {
  let moreButton: ViewRef | undefined;
  const archiving = createCommand();
  // An Archive reply can land after the header went away: it then changes nothing.
  let mounted = true;
  cleanup(() => {
    mounted = false;
    moreButton = undefined;
  });
  const commandError = () => {
    const code = headerCommand().error;
    return code === null ? null : errorText(code);
  };
  const archive = async () => {
    const id = archiveConfirm();
    if (id === null) return;
    if ((await archiving.run(() => archiveBot(id))) && mounted) {
      closeArchiveConfirm();
      reloadBoardView();
    }
  };
  return (
    <View class="shrink-0 border-b border-border">
      <ColumnHeader testID="conv-header" column="page" class="h-13 flex-row items-center justify-between gap-3 pl-5 pr-2.5">
        <View class="flex-1 min-w-0 flex-row items-center gap-2">
          <Text role="header" accessibilityLevel={1} class={`${SERIF} text-base font-semibold text-foreground`}>
            {selectedBot()?.name ?? ""}
          </Text>
          <Badge variant="secondary" testID="conv-header-agent">{selectedBot() ? botModelLabel(selectedBot()!) : ""}</Badge>
          <View accessibilityLiveRegion="polite">
            <If when={selectedBot()?.activity}>{(activity) => <ActivityPill bot={selectedBot()!} activity={activity()} />}</If>
          </View>
        </View>
        <View class="flex-row items-center gap-1">
          <Button
            variant="ghost"
            testID="thread-new-start"
            size="icon-sm"
            accessibilityLabel={t("threads.new")}
            disabled={!selectedBotActionable() || !hostReady()}
            onPress={requestNewThread}
          >
            <Icon name="square-pen" />
          </Button>
          <If when={selectedBot()}>{(bot) => <NewThreadDialog botId={bot().id} />}</If>
          <DropdownMenu
            testID="conv-more-menu"
            trigger={
              <Button
                variant="ghost"
                testID="conv-more"
                size="icon-sm"
                accessibilityLabel={t("shell.moreActions")}
                ref={(node) => {
                  moreButton = node;
                }}
              >
                <Icon name="ellipsis" />
              </Button>
            }
          >
            <DropdownMenuItem
              testID="conv-edit-profile"
              icon="pencil"
              shortcut={shortcutLabel("mod+e")}
              disabled={!selectedBotEditable()}
              onSelect={editSelectedBot}
            >{t("menu.editBot")}</DropdownMenuItem>
            <DropdownMenuItem
              testID="conv-more-clear"
              icon="refresh-cw"
              shortcut={shortcutLabel("mod+shift+k")}
              disabled={!selectedBotActionable() || headerCommand().running !== null}
              onSelect={() => void clearSelectedContext()}
            >{t("menu.clearContext")}</DropdownMenuItem>
            <DropdownMenuItem
              testID="conv-more-inspector"
              icon="panel-right"
              shortcut={shortcutLabel("mod+alt+i")}
              onSelect={toggleInspector}
            >{t(inspector() === null ? "menu.showInspector" : "menu.hideInspector")}</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              testID="conv-more-archive"
              icon="archive"
              disabled={!selectedBotActionable()}
              onSelect={requestArchiveSelectedBot}
              variant="destructive"
            >{t("menu.archiveBot")}</DropdownMenuItem>
          </DropdownMenu>
          <InspectorShowButton />
        </View>
      </ColumnHeader>
      <If when={selectedThreadId() !== null ? selectedThread() : undefined}>
        {(current) => <ThreadRow current={current()} />}
      </If>
      <If when={commandError()}>
        {(message) => (
          <View testID="conv-header-error" role="alert" class="px-5 pb-2">
            <Text class="text-xs text-destructive">{message()}</Text>
          </View>
        )}
      </If>
      <ArchiveBotDialog
        idPrefix="bot-archive"
        open={archiveConfirm() !== null}
        busy={archiving.busy()}
        error={archiving.error()}
        onKeep={closeArchiveConfirm}
        onConfirm={() => void archive()}
        returnFocus={() => moreButton}
      />
    </View>
  );
}

/**
 * The activity pill (DESIGN.md §23): what the Bot is doing now, from the Host's `activity` (the working thread, else the
 * first that needs the owner, else the first that waits). Pressing it opens that thread; its live region (the header's)
 * reads a change out politely.
 */
function ActivityPill(props: { bot: BotView; activity: NonNullable<BotView["activity"]> }) {
  const progress = () => props.activity.progress;
  const label = () => [`${statusText(props.activity.status)} · ${threadName(props.activity)}`,
    ...(progress() === undefined ? [] : [progressText(progress()!)])].join(" · ");
  const spoken = () => [`${statusText(props.activity.status)} · ${threadName(props.activity)}`,
    ...(progress() === undefined ? [] : [progressLabel(progress()!)])].join(", ");
  return (
    <View
      testID="conv-activity-pill"
      accessible
      role="button"
      focusable
      accessibilityLabel={spoken()}
      accessibilityHint={t("threads.open")}
      onPress={() => openThread(props.bot.id, props.activity.threadId)}
      class={cn("min-w-0 shrink active:opacity-80", motion.color, focusRing)}
    >
      <Badge
        variant={props.activity.status === "needs_you" ? "warning" : "secondary"}
        accessibilityLabel={spoken()}
      >
        <StatusGlyph status={props.activity.status} testID="conv-activity-working" />
        {label()}
      </Badge>
    </View>
  );
}

/**
 * Marks the thread shown viewed while it is ready for review (ADR-057 D6), once for each Turn end that made it so. The
 * key is that end's position (`reviewSeq`), not the transcript time: a Turn can end without writing a row.
 */
function markShownThreadViewed(): void {
  const marked = new Set<string>();
  effect(() => {
    const current = selectedThread();
    if (current === undefined || current.thread.status !== "ready_for_review" || !hostReady()) return;
    const id = current.threadId;
    const key = `${id}:${current.thread.reviewSeq ?? ""}`;
    if (marked.has(key)) return;
    marked.add(key);
    // A failed mark leaves the thread ready for review; the next view of it marks again.
    untracked(() => void markThreadViewed(id).catch(() => marked.delete(key)));
  });
}

/** K8's limit of a thread title, in code points (ADR-057, `THREAD_TITLE_MAX_LENGTH`). */
const TITLE_MAX = 80;

/**
 * The thread row under the header for a thread other than `main` (DESIGN.md §23): back to Main, the title (Rename edits
 * it in place), the status line, and Close or Reopen. Under it, the facts beside the status: which AI works on it and
 * why the Bot chose it, that it started over, that it changed the Bot's memory, and a link to its browser and computer
 * steps in Preview. A thread a Bot opened names the thread it was opened from, which pressing opens.
 */
function ThreadRow(props: { current: ThreadView }) {
  const command = createCommand(threadErrorText);
  const thread = () => props.current.thread;
  const closed = () => thread().state === "closed";
  const toggle = () => void command.run(() => (closed() ? reopenThread(thread().id) : closeThread(thread().id)));
  const editing = signal<string | null>(null);
  const saveTitle = () => {
    const title = editing()?.trim() ?? "";
    if (title === "" || command.busy()) return;
    if (title === thread().title) {
      editing.set(null);
      return;
    }
    void command.run(() => renameThread(thread().id, title)).then(() => {
      if (command.error() === null) editing.set(null);
    });
  };
  const facts = () => threadFacts(thread());
  const steps = () => (effectsView()?.threadPreviews[thread().id] ?? []).length;
  return (
    <View class="border-t border-border">
      <View testID="conv-thread-row" class="h-10 flex-row items-center gap-2 pl-2.5 pr-2.5">
        <Button
          testID="conv-thread-back"
          variant="ghost"
          size="sm"
          accessibilityLabel={t("threads.back")}
          onPress={() => openThread(props.current.botId, null)}
        >
          <Icon name="chevron-left" class="text-primary" />
          <Text class="text-xs font-medium text-foreground">{t("threads.main")}</Text>
        </Button>
        <If
          when={editing() !== null}
          else={
            <View class="min-w-0 flex-1 flex-row items-center gap-1">
              <Text role="header" accessibilityLevel={2} class="min-w-0 shrink text-sm font-medium text-foreground truncate">
                {threadName(thread())}
              </Text>
              <Button
                testID="conv-thread-rename"
                variant="ghost"
                size="icon-sm"
                accessibilityLabel={t("threads.rename")}
                disabled={!hostReady() || closed()}
                onPress={() => editing.set(thread().title ?? "")}
              >
                <Icon name="pencil" />
              </Button>
            </View>
          }
        >
          <View class="min-w-0 flex-1 flex-row items-center gap-1">
            <View class="min-w-0 flex-1">
              <Input
                testID="conv-thread-title-input"
                size="sm"
                autoFocus
                value={editing() ?? ""}
                maxLength={TITLE_MAX}
                accessibilityLabel={t("threads.renameLabel")}
                onChange={(e) => editing.set(e.value)}
                onSubmit={saveTitle}
              />
            </View>
            <Button testID="conv-thread-rename-save" variant="ghost" size="icon-sm" accessibilityLabel={t("common.save")} loading={command.busy()} onPress={saveTitle}>
              <Icon name="check" />
            </Button>
            <Button testID="conv-thread-rename-cancel" variant="ghost" size="icon-sm" accessibilityLabel={t("common.cancel")} onPress={() => editing.set(null)}>
              <Icon name="x" />
            </Button>
          </View>
        </If>
        <StatusGlyph status={thread().status} testID="conv-thread-working" />
        <Text
          testID="conv-thread-status"
          accessibilityLabel={[statusLine(thread()), ...(thread().progress === undefined ? [] : [progressLabel(thread().progress!)])].join(", ")}
          class="text-xs min-w-0 shrink text-muted-foreground truncate"
        >
          {statusLine(thread())}
        </Text>
        <ProgressCount progress={thread().progress} testID="conv-thread-progress" />
        <Button
          testID={closed() ? "conv-thread-reopen" : "conv-thread-close"}
          variant="ghost"
          size="sm"
          loading={command.busy() && editing() === null}
          disabled={!hostReady()}
          onPress={toggle}
        >
          {t(closed() ? "threads.reopen" : "threads.close")}
        </Button>
      </View>
      <If when={facts().length > 0 || steps() > 0 || thread().providerReason !== undefined}>
        <View testID="conv-thread-facts" class="flex-row flex-wrap items-center gap-x-3 gap-y-1 pl-5 pr-5 pb-2">
          <If when={facts().length > 0}>
            <Text testID="conv-thread-facts-text" class="text-xs text-muted-foreground">{facts().join(" · ")}</Text>
          </If>
          <If when={thread().providerReason}>
            {(why) => (
              <Text testID="conv-thread-provider-reason" class="text-xs text-muted-foreground">
                {t("threads.fact.providerReason", { reason: why() })}
              </Text>
            )}
          </If>
          <If when={steps() > 0}>
            <Button testID="conv-thread-preview" variant="link" size="sm" onPress={showEffectsPreview}>
              {t("threads.showSteps")}
            </Button>
          </If>
        </View>
      </If>
      <If when={thread().parent}>
        {(parent) => (
          <View class="flex-row items-center gap-1 pl-5 pr-5 pb-2">
            <Text class="text-xs text-muted-foreground">{t("threads.openedFrom")}</Text>
            <Button
              testID="conv-thread-parent"
              variant="link"
              size="sm"
              onPress={() => openThread(props.current.botId, parent().threadId)}
            >
              {threadName(parent())}
            </Button>
          </View>
        )}
      </If>
      <If when={command.error()}>
        {(message) => (
          <View testID="conv-thread-error" role="alert" class="px-5 pb-2">
            <Text class="text-xs text-destructive">{message()}</Text>
          </View>
        )}
      </If>
    </View>
  );
}

/** A closed thread's place for the composer: it takes no input until Reopen (ADR-057 D4a). */
function ClosedThread(props: { thread: ThreadView; archived: boolean }) {
  const command = createCommand(threadErrorText);
  return (
    <View testID="conv-thread-closed" class="gap-2 items-start px-4">
      <Text class="text-sm text-muted-foreground">{t("threads.closedNotice")}</Text>
      <Button
        testID="conv-thread-closed-reopen"
        variant="outline"
        size="sm"
        loading={command.busy()}
        disabled={props.archived || !hostReady()}
        onPress={() => void command.run(() => reopenThread(props.thread.threadId))}
      >
        {t("threads.reopen")}
      </Button>
      <If when={command.error()}>
        {(message) => (
          <View role="alert">
            <Text class="text-xs text-destructive">{message()}</Text>
          </View>
        )}
      </If>
    </View>
  );
}
