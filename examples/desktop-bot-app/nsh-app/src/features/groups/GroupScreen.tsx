import { formatListTime, formatNames, t, tCount } from "../../i18n.ts";
import { cleanup, Scroll, signal, Text, View } from "nsh";
import { shortcutLabel } from "../../desktop.ts";
import { bridgeErrorText } from "../../statusCopy.ts";
import {
  archiveGroup,
  archiveTopic,
  boardView,
  botById,
  botName,
  closeTopic,
  groupRead,
  hostReady,
  openGroupSheet,
  openThread,
  openTopic,
  pinTopic,
  postToGroup,
  reloadGroups,
  selectedGroupId,
  selectedGroupView,
  selectedTopicId,
  selectedTopicView,
  topicRead,
} from "../../store.ts";
import type { GroupView, TopicItem, TopicSummary, TopicView, TopicWorker } from "../../../../src/host/groups/view.ts";
import { createCommand } from "../conversation/command.ts";
import { statusText } from "../threads/copy.ts";
import { StatusGlyph } from "../threads/StatusGlyph.tsx";
import { topicMentions, withMention } from "./mentions.ts";
import { ColumnHeader } from "../shell/ColumnHeader.tsx";
import { InspectorShowButton } from "../shell/InspectorToggle.tsx";
import {
  Badge, Button, Collapsible, CollapsibleTrigger, DropdownMenu, DropdownMenuItem, Icon, InputGroup, InputGroupAddon,
  InputGroupTextarea, Spinner, showAlertDialog,
} from "../../ui/index.ts";
import { BotAvatar, Bubble, MarkdownView } from "../../components/index.ts";
import { cn } from "../../ui/utils.tsx";

const nameOf = (id: string) => botName(id) ?? id;
/** The Bots a post can call: every Bot the rail lists that is not archived. */
const callableBots = () => (boardView()?.bots ?? []).filter((bot) => !bot.archived).map((bot) => ({ id: bot.id, name: bot.name }));

/**
 * One group in the centre (ADR-0073): a board of topics. The group list shows while no topic is open; a topic opens in
 * its place under ‹ Back. The right panel lists every Bot's threads, so a topic's thread opens there and the topic stays.
 */
export function GroupScreen() {
  return (
    <If when={selectedTopicId()} else={<GroupTopics />}>
      {(topicId) => (
        // Keyed by topic: each topic gets a fresh composer, so a draft never carries over.
        <Each of={[topicId()]} key={(id) => id}>
          {() => <TopicScreen />}
        </Each>
      )}
    </If>
  );
}

/** A read's failure as one line with Retry, or a spinner while the first read runs. */
function ReadState(props: { error: unknown; testID: string }) {
  return (
    <If
      when={props.error === undefined ? null : bridgeErrorText(props.error)}
      else={
        <View class="flex-row items-center gap-2" accessibilityState={{ busy: true }}>
          <Spinner />
          <Text class="text-sm text-muted-foreground">{hostReady() ? t("groups.loading") : t("conversation.offline")}</Text>
        </View>
      }
    >
      {(failure) => (
        <View role="alert" testID={`${props.testID}-error`} class="flex-row items-center gap-3">
          <Text class="text-sm text-destructive flex-1">{t("groups.unavailable", { error: failure() })}</Text>
          <Button testID={`${props.testID}-retry`} variant="outline" size="sm" onPress={reloadGroups}>
            {t("common.retry")}
          </Button>
        </View>
      )}
    </If>
  );
}

// The group's topic list.

function GroupTopics() {
  const tag = signal<string | null>(null);
  return (
    <View testID="group-section" class="flex-1">
      <If when={selectedGroupView()}>{(view) => <GroupHeader view={view()} />}</If>
      <Scroll testID="group-scroll" class="flex-1" contentClass="p-6 gap-5 max-w-4xl w-full self-center">
        <If when={selectedGroupView()} else={<ReadState error={groupRead.error()} testID="group-view" />}>
          {(view) => (
            <Each of={[view().group.id]} key={(id) => id}>
              {() => (
                <View class="gap-5">
                  <If when={view().group.announcement}>
                    {(text) => (
                      <View testID="group-announcement" class="flex-row gap-2.5 rounded-xl bg-muted px-4 py-3">
                        <Icon name="info" class="size-4 text-muted-foreground" />
                        <Text class="flex-1 text-sm text-foreground">{t("groups.announcement", { text: text() })}</Text>
                      </View>
                    )}
                  </If>
                  <PostComposer target={{ groupId: view().group.id }} defaults={view().mainBotId === null ? [] : [view().mainBotId!]} main={view().mainBotId} />
                  <TopicList view={view()} tag={tag()} onTag={(next) => tag.set(next)} />
                </View>
              )}
            </Each>
          )}
        </If>
      </Scroll>
    </View>
  );
}

function GroupHeader(props: { view: GroupView }) {
  const archiving = createCommand();
  const archive = async () => {
    const answer = await showAlertDialog({
      title: t("groups.confirmArchive"),
      description: t("groups.confirmArchiveDetail", { name: props.view.group.name }),
      actions: [
        { label: t("common.cancel"), role: "cancel", id: "cancel" },
        { label: t("groups.archive"), role: "destructive", id: "archive" },
      ],
      closeOnEscape: true,
    });
    if (answer.action === "archive") await archiving.run(() => archiveGroup(props.view.group.id));
  };
  return (
    <View class="shrink-0">
      <ColumnHeader testID="group-header" column="page" class="h-13 flex-row items-center justify-between gap-3 pl-5 pr-2.5">
        <View class="flex-1 min-w-0 flex-row items-center gap-2">
          <Icon name="hash" class="size-4 text-muted-foreground" />
          <Text role="header" accessibilityLevel={1} class="min-w-0 shrink line-clamp-1 text-sm font-medium text-foreground">
            {props.view.group.name}
          </Text>
          <Text class="min-w-0 shrink line-clamp-1 text-xs text-muted-foreground">{t("groups.rule")}</Text>
        </View>
        <DropdownMenu
          testID="group-more-menu"
          trigger={<Button variant="ghost" testID="group-more" size="icon-sm" accessibilityLabel={t("shell.moreActions")}><Icon name="ellipsis" /></Button>}
        >
          <DropdownMenuItem testID="group-edit" icon="pencil" onSelect={() => openGroupSheet({ mode: "edit", groupId: props.view.group.id })}>{t("groups.edit")}</DropdownMenuItem>
          <DropdownMenuItem testID="group-archive" icon="archive" disabled={archiving.busy()} onSelect={() => void archive()} variant="destructive">{t("groups.archive")}</DropdownMenuItem>
        </DropdownMenu>
        <InspectorShowButton />
      </ColumnHeader>
      <If when={archiving.error()}>
        <View role="alert" testID="group-archive-error" class="px-5 pb-2">
          <Text class="text-xs text-destructive">{archiving.error()}</Text>
        </View>
      </If>
    </View>
  );
}

/** The group's topics: what needs the owner first, then pinned, then the latest; archived ones fold away. `#tag` filters. */
function TopicList(props: { view: GroupView; tag: string | null; onTag: (tag: string | null) => void }) {
  const archivedOpen = signal(false);
  const tags = () => [...new Set(props.view.topics.flatMap((topic) => topic.tags))];
  const shown = (archived: boolean) =>
    props.view.topics.filter((topic) => topic.archived === archived && (props.tag === null || topic.tags.includes(props.tag)));
  return (
    <View class="gap-2">
      <View class="flex-row flex-wrap items-center gap-1.5">
        <Text role="header" accessibilityLevel={2} class="mr-2 text-sm font-medium text-foreground">{t("groups.topicsTitle")}</Text>
        <If when={tags().length > 0}>
          <View testID="group-tags" role="group" accessibilityLabel={t("groups.tagFilter")} class="flex-row flex-wrap gap-1.5">
            <TagChip testID="group-tag-all" label={t("groups.allTags")} selected={props.tag === null} onPress={() => props.onTag(null)} />
            <Each of={tags()} key={(tag) => tag}>
              {(tag) => (
                <TagChip testID={`group-tag-${tag()}`} label={`#${tag()}`} selected={props.tag === tag()} onPress={() => props.onTag(props.tag === tag() ? null : tag())} />
              )}
            </Each>
          </View>
        </If>
      </View>
      <If when={shown(false).length > 0} else={<Text class="py-2 text-sm text-muted-foreground">{t("groups.noTopics")}</Text>}>
        <View role="list" accessibilityLabel={t("groups.topicsTitle")} class="gap-0">
          <Each of={shown(false)} key={(topic) => topic.id}>
            {(topic) => <TopicRow topic={topic()} main={props.view.mainBotId} />}
          </Each>
        </View>
      </If>
      <If when={shown(true).length > 0}>
        <Collapsible
          testID="group-archived"
          open={archivedOpen()}
          trigger={
            <CollapsibleTrigger look="heading" testID="group-archived-toggle" open={archivedOpen()} onOpenChange={(open) => archivedOpen.set(open)}>
              {tCount("groups.archivedTopics", shown(true).length)}
            </CollapsibleTrigger>
          }
        >
          <View role="list" accessibilityLabel={t("groups.archivedTitle")} class="gap-0">
            <Each of={shown(true)} key={(topic) => topic.id}>
              {(topic) => <TopicRow topic={topic()} main={props.view.mainBotId} />}
            </Each>
          </View>
        </Collapsible>
      </If>
    </View>
  );
}

function TagChip(props: { testID: string; label: string; selected: boolean; onPress: () => void }) {
  return (
    <Button
      testID={props.testID}
      size="xs"
      variant={props.selected ? "default" : "secondary"}
      selected={props.selected}
      onPress={props.onPress}
      class={cn("rounded-full px-3", props.selected && "selected:bg-primary")}
    >
      {props.label}
    </Button>
  );
}

/** The first sentence of a reply, the topic's current conclusion in one line. */
function firstSentence(text: string): string {
  const line = text.replace(/[*_`#>]/g, "").split("\n").map((part) => part.trim()).find((part) => part !== "") ?? "";
  const end = line.search(/[。！？!?]|\.(\s|$)/u);
  return end === -1 ? line : line.slice(0, end + 1);
}

function TopicRow(props: { topic: TopicSummary; main: string | null }) {
  const id = () => `topic-row-${props.topic.id}`;
  const latest = () =>
    props.topic.latest.text.trim() === ""
      ? ""
      : props.topic.latest.from === "user"
      ? props.topic.latest.text.split("\n")[0]!
      : t("groups.latestReply", { bot: nameOf(props.topic.latest.from), text: firstSentence(props.topic.latest.text) });
  return (
    <View
      testID={id()}
      accessible
      role="button"
      focusable
      accessibilityLabel={t("groups.topicLabel", {
        title: props.topic.title,
        status: props.topic.archived ? t("groups.archived") : statusText(props.topic.status),
        replies: tCount("groups.replies", props.topic.replies),
        unread: props.topic.unread ? t("groups.unread") : "",
      })}
      onPress={() => openTopic(props.topic.id)}
      class="gap-1.5 rounded-md border-b border-border px-1 py-3.5 hover:bg-accent/50 active:bg-accent"
    >
      <View class="flex-row items-start gap-3">
        <If when={props.topic.pinned}>
          <Badge variant="secondary">{t("groups.pinned")}</Badge>
        </If>
        <Text class={cn("flex-1 min-w-0 line-clamp-1 text-sm text-foreground", props.topic.unread ? "font-semibold" : "font-medium")}>
          {props.topic.title}
        </Text>
        <Text class="text-xs text-muted-foreground">{formatListTime(props.topic.at)}</Text>
        <If when={props.topic.unread}>
          <View testID={`${id()}-unread`} accessibilityElementsHidden class="mt-1 size-2 rounded-full bg-status-unread" />
        </If>
      </View>
      <If when={latest()}>
        {(text) => <Text testID={`${id()}-latest`} class="line-clamp-1 text-sm text-muted-foreground">{text()}</Text>}
      </If>
      <View class="flex-row flex-wrap items-center gap-2.5">
        <View class="flex-row gap-1">
          <Each of={props.topic.bots} key={(bot) => bot}>
            {(bot) => <BotAvatar size="xs" bot={botById(bot()) ?? { name: bot() }} />}
          </Each>
        </View>
        <View testID={`${id()}-status`} class="flex-row items-center gap-1">
          <StatusGlyph status={props.topic.status} />
          <Text class="text-xs text-muted-foreground">{props.topic.archived ? t("groups.archived") : statusText(props.topic.status)}</Text>
        </View>
        <View class="flex-row items-center gap-1">
          <Icon name="message-square" class="size-3.5 text-muted-foreground" />
          <Text class="text-xs text-muted-foreground">{tCount("groups.replies", props.topic.replies)}</Text>
        </View>
        <If when={props.topic.toMain && props.main !== null}>
          <Badge variant="secondary">{t("groups.toMain", { bot: nameOf(props.main!) })}</Badge>
        </If>
        <Each of={props.topic.tags} key={(tag) => tag}>
          {(tag) => <Text class="text-xs text-muted-foreground">{`#${tag()}`}</Text>}
        </Each>
      </View>
    </View>
  );
}

// One topic.

function TopicScreen() {
  return (
    <View testID="topic-section" class="flex-1">
      <If when={selectedTopicView()}>{(view) => <TopicHeader view={view()} />}</If>
      <Scroll testID="topic-scroll" class="flex-1" contentClass="p-6 gap-5 max-w-4xl w-full self-center">
        <If when={selectedTopicView()} else={<ReadState error={topicRead.error()} testID="topic-view" />}>
          {(view) => (
            <View class="gap-5">
              <Workers view={view()} />
              <View role="list" accessibilityLabel={t("groups.items")} class="gap-4">
                <Each of={view().items} key={(item) => item.id}>
                  {(item) => <TopicEntry item={item()} main={view().mainBotId} />}
                </Each>
              </View>
            </View>
          )}
        </If>
      </Scroll>
      <If when={selectedTopicView()}>
        {(view) => (
          <View class="shrink-0 px-6 pb-5 pt-2 max-w-4xl w-full self-center">
            <If
              when={!view().topic.archived}
              else={<Text testID="topic-archived" class="px-1 text-sm text-muted-foreground">{t("groups.topicArchived")}</Text>}
            >
              <PostComposer
                target={{ topicId: view().topic.id }}
                defaults={defaultTargets(view())}
                main={view().mainBotId}
              />
            </If>
          </View>
        )}
      </If>
    </View>
  );
}

/** Who a follow-up that calls nobody goes to: the Bots working the topic, or else the Main Bot. */
function defaultTargets(view: TopicView): string[] {
  const live = new Set(callableBots().map((bot) => bot.id));
  const working = view.workers.map((worker) => worker.botId).filter((id) => live.has(id));
  return working.length > 0 ? working : view.mainBotId === null ? [] : [view.mainBotId];
}

function TopicHeader(props: { view: TopicView }) {
  const command = createCommand();
  const archive = async () => {
    const answer = await showAlertDialog({
      title: t("groups.confirmArchiveTopic"),
      description: t("groups.confirmArchiveTopicDetail", { title: props.view.topic.title }),
      actions: [
        { label: t("common.cancel"), role: "cancel", id: "cancel" },
        { label: t("groups.archiveTopic"), role: "destructive", id: "archive" },
      ],
      closeOnEscape: true,
    });
    if (answer.action === "archive") await command.run(() => archiveTopic(props.view.topic.id));
  };
  return (
    <View class="shrink-0">
      <ColumnHeader testID="topic-header" column="page" class="h-13 flex-row items-center justify-between gap-2 pl-2.5 pr-2.5">
        <Button variant="ghost" testID="topic-back" size="icon-sm" accessibilityLabel={t("groups.back", { name: props.view.topic.groupName })} onPress={closeTopic}>
          <Icon name="chevron-left" />
        </Button>
        <View class="flex-1 min-w-0 flex-row items-center gap-2">
          <Text role="header" accessibilityLevel={1} class="min-w-0 shrink line-clamp-1 text-sm font-medium text-foreground">
            {props.view.topic.title}
          </Text>
          <Text class="min-w-0 shrink line-clamp-1 text-xs text-muted-foreground">{`# ${props.view.topic.groupName}`}</Text>
          <If when={props.view.topic.pinned}>
            <Badge variant="secondary" testID="topic-pinned">{t("groups.pinned")}</Badge>
          </If>
        </View>
        <If when={!props.view.topic.archived}>
          <DropdownMenu
            testID="topic-more-menu"
            trigger={<Button variant="ghost" testID="topic-more" size="icon-sm" accessibilityLabel={t("shell.moreActions")}><Icon name="ellipsis" /></Button>}
          >
            <DropdownMenuItem
              testID="topic-pin"
              icon="square-pen"
              disabled={command.busy()}
              onSelect={() => void command.run(() => pinTopic(props.view.topic.id, !props.view.topic.pinned))}
            >
              {props.view.topic.pinned ? t("groups.unpin") : t("groups.pin")}
            </DropdownMenuItem>
            <DropdownMenuItem testID="topic-archive" icon="archive" disabled={command.busy()} onSelect={() => void archive()} variant="destructive">
              {t("groups.archiveTopic")}
            </DropdownMenuItem>
          </DropdownMenu>
        </If>
        <InspectorShowButton />
      </ColumnHeader>
      <If when={command.error()}>
        <View role="alert" testID="topic-command-error" class="px-5 pb-2">
          <Text class="text-xs text-destructive">{command.error()}</Text>
        </View>
      </If>
    </View>
  );
}

/** The Bots working the topic, each with its status and the threads it opened; a thread opens in the right panel. */
function Workers(props: { view: TopicView }) {
  return (
    <If when={props.view.workers.length > 0}>
      <View testID="topic-workers" role="list" accessibilityLabel={t("groups.workers")} class="gap-2 rounded-xl border border-border px-4 py-3">
        <Text class="text-xs font-medium text-muted-foreground">{t("groups.workers")}</Text>
        <Each of={props.view.workers} key={(worker) => worker.botId}>
          {(worker) => <WorkerRow worker={worker()} main={props.view.mainBotId} />}
        </Each>
      </View>
    </If>
  );
}

function WorkerRow(props: { worker: TopicWorker; main: string | null }) {
  const calledBy = () =>
    props.worker.calledBy === "user"
      ? props.worker.botId === props.main ? t("groups.calledAsMain") : t("groups.calledByYou")
      : t("groups.calledBy", { bot: nameOf(props.worker.calledBy) });
  return (
    <View testID={`topic-worker-${props.worker.botId}`} class="gap-1.5">
      <View class="flex-row items-center gap-2">
        <BotAvatar size="xs" bot={botById(props.worker.botId) ?? { name: props.worker.botId }} />
        <Text class="text-sm font-medium text-foreground">{nameOf(props.worker.botId)}</Text>
        <Text class="text-xs text-muted-foreground">{calledBy()}</Text>
        <View class="flex-1" />
        <StatusGlyph status={props.worker.status} />
        <Text testID={`topic-worker-${props.worker.botId}-status`} class="text-xs text-muted-foreground">{statusText(props.worker.status)}</Text>
      </View>
      <If when={props.worker.threads.length > 0}>
        <View class="flex-row flex-wrap gap-1.5 pl-7">
          <Each of={props.worker.threads} key={(thread) => thread.threadId}>
            {(thread) => (
              <Button
                testID={`topic-thread-${thread().threadId}`}
                size="xs"
                variant="outline"
                accessibilityLabel={t("groups.openThread", { title: thread().title, status: statusText(thread().status) })}
                onPress={() => openThread(props.worker.botId, thread().threadId)}
                class="rounded-full"
              >
                <StatusGlyph status={thread().status} />
                <Text class="text-xs text-foreground line-clamp-1">{thread().title}</Text>
              </Button>
            )}
          </Each>
        </View>
      </If>
    </View>
  );
}

function TopicEntry(props: { item: TopicItem; main: string | null }) {
  const testID = () => `topic-item-${props.item.id}`;
  const item = props.item;
  if (item.kind === "call") {
    return (
      <View testID={testID()} class="flex-row items-center gap-2 pl-10">
        <Icon name="reply" class="size-3.5 text-muted-foreground" />
        <Text class="text-xs text-muted-foreground">
          {t("groups.call", { bot: nameOf(item.botId), targets: formatNames(item.targets.map(nameOf)) })}
        </Text>
      </View>
    );
  }
  if (item.kind === "post") {
    const to = () =>
      item.mentioned
        ? t("groups.postTo", { bots: formatNames(item.targets.map(nameOf)) })
        : item.targets.length === 1 && item.targets[0] === props.main
          ? t("groups.postToMain", { bot: nameOf(item.targets[0]!) })
          : t("groups.postToWorking", { bots: formatNames(item.targets.map(nameOf)) });
    return (
      <View testID={testID()} class="items-end gap-1">
        <Bubble class="max-w-xl">{item.text}</Bubble>
        <Text class="text-xs text-muted-foreground">{`${formatListTime(item.at)} · ${to()}`}</Text>
      </View>
    );
  }
  return (
    <View testID={testID()} class="flex-row gap-2.5">
      <BotAvatar bot={botById(item.botId) ?? { name: item.botId }} testID={`${testID()}-avatar`} />
      <View class="flex-1 min-w-0 gap-0.5">
        <View class="flex-row items-center gap-2">
          <Text class="text-sm font-semibold text-foreground">{nameOf(item.botId)}</Text>
          <If when={item.botId === props.main}>
            <Text class="text-xs text-muted-foreground">{t("groups.mainBot")}</Text>
          </If>
          <Text class="text-xs text-muted-foreground">{formatListTime(item.at)}</Text>
        </View>
        <MarkdownView markdown={item.text} selectable />
      </View>
    </View>
  );
}

// The composer, for a new topic and for a follow-up.

/**
 * A post's field: the `@` menu adds `@name`, Return sends, Shift-Return adds a line. The chip says who gets it: the Bots
 * it names, or else `defaults` (the Bots on the topic, or the Main Bot). The send keeps its action id until it succeeds
 * (`postToGroup`), so a retry of the same text adds no second post.
 */
function PostComposer(props: { target: { groupId: string } | { topicId: string }; defaults: readonly string[]; main: string | null }) {
  const text = signal("");
  const command = createCommand();
  let mounted = true;
  cleanup(() => {
    mounted = false;
  });
  const fresh = "groupId" in props.target;
  const mentions = () => topicMentions(text(), callableBots());
  const disabled = () => !hostReady() || selectedGroupId() === null || props.defaults.length === 0 && mentions().length === 0;
  const send = async () => {
    const sent = text();
    if (sent.trim() === "" || command.busy() || disabled()) return;
    if ((await command.run(() => postToGroup(props.target, sent, mentions()))) && mounted && text() === sent) text.set("");
  };
  const to = () => {
    const named = mentions();
    if (named.length > 0) return t("groups.sendTo", { bots: formatNames(named.map(nameOf)) });
    if (props.defaults.length === 1 && props.defaults[0] === props.main) return t("groups.sendToMain", { bot: nameOf(props.main!) });
    return t("groups.sendToWorking", { bots: formatNames(props.defaults.map(nameOf)) });
  };
  const keys = () => ({ send: shortcutLabel("enter"), newline: shortcutLabel("shift+enter") });
  const placeholder = () => (!hostReady() ? t("conversation.hostOffline") : fresh ? t("groups.newTopic") : t("groups.reply"));
  return (
    <View class="gap-1.5">
      <InputGroup class="rounded-2xl" disabled={!hostReady()}>
        <InputGroupTextarea
          testID="group-composer-input"
          accessibilityLabel={fresh ? t("groups.newTopic") : t("groups.reply")}
          placeholder={placeholder()}
          value={text()}
          disabled={!hostReady()}
          submitBehavior="submit"
          onChange={(e) => text.set(e.value)}
          onSubmit={() => void send()}
        />
        <InputGroupAddon>
          <View class="min-w-0 flex-1 flex-row flex-wrap items-center gap-1.5">
            <Badge variant="secondary" testID="group-composer-to">{to()}</Badge>
            <DropdownMenu
              testID="group-mention-menu"
              trigger={
                <Button testID="group-mention" variant="ghost" size="xs" disabled={!hostReady()} class="rounded-full">
                  {t("groups.mention")}
                </Button>
              }
            >
              <Each of={callableBots()} key={(bot) => bot.id}>
                {(bot) => (
                  <DropdownMenuItem testID={`group-mention-${bot().id}`} onSelect={() => text.set(withMention(text(), bot().name))}>
                    {bot().id === props.main ? t("groups.mentionMain", { bot: bot().name }) : bot().name}
                  </DropdownMenuItem>
                )}
              </Each>
            </DropdownMenu>
          </View>
          <Button
            testID="group-send"
            size="sm"
            accessibilityHint={keys().send}
            loading={command.busy()}
            disabled={disabled() || text().trim() === ""}
            onPress={() => void send()}
            class="rounded-full"
          >
            <Icon name="arrow-up" />
            {fresh ? t("groups.post") : t("groups.replyButton")}
          </Button>
        </InputGroupAddon>
      </InputGroup>
      <Text testID="group-composer-hint" class="px-4 text-xs text-muted-foreground">{t("groups.composerHint", keys())}</Text>
      <If when={command.error()}>
        <View role="alert" testID="group-composer-error" class="px-4">
          <Text class="text-xs text-destructive">{command.error()}</Text>
        </View>
      </If>
    </View>
  );
}

