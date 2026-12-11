import { formatAgo, formatNumber, t, tCount } from "../../i18n.ts";
import { Text, View } from "nsh";
import type { ThreadGroup, ThreadSummary } from "../../../../src/host/threads/project.ts";
import { botById, groupOpen, openThread, setGroupOpen } from "../../store.ts";
import { detailText, statusText, threadBotName, threadFacts, threadLabel, threadName } from "./copy.ts";
import { ProgressCount, StatusGlyph } from "./StatusGlyph.tsx";
import { BotAvatar } from "../../components/index.ts";
import { Collapsible, CollapsibleTrigger, Icon, Item, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "../../ui/index.ts";

export interface ThreadListProps {
  /** The Host's groups, in its order; a group is present only with threads. */
  groups: readonly ThreadGroup[];
  /** Keeps each group's open state: `board`, or the Bot's id. */
  listKey: string;
  /** All names each row's Bot; a Bot's Threads tab does not. */
  withBot: boolean;
  /** The thread shown in the centre, whose row is selected. */
  selectedThreadId?: string | null;
  testID: string;
}

/**
 * Thread groups (DESIGN.md §23), as the Claude app's Projects list them: a heading with the count that opens and closes
 * the group (all open but Resolved; the store keeps the choice), then one row per thread, the most recent first. The Host
 * caps a group at its most recent threads; "and N more" says how many it left out.
 */
export function ThreadList(props: ThreadListProps) {
  return (
    <View testID={props.testID} class="gap-3">
      <Each of={props.groups} key={(group) => group.status}>
        {(group) => (
          <Collapsible
            open={groupOpen(props.listKey, group().status)}
            class="gap-1"
            trigger={
              <CollapsibleTrigger
                look="heading"
                testID={`${props.testID}-${group().status}`}
                open={groupOpen(props.listKey, group().status)}
                onOpenChange={(open) => setGroupOpen(props.listKey, group().status, open)}
              >
                {`${statusText(group().status)} · ${formatNumber(group().total)}`}
              </CollapsibleTrigger>
            }
          >
            <GroupRows group={group()} list={props} />
          </Collapsible>
        )}
      </Each>
    </View>
  );
}

function GroupRows(props: { group: ThreadGroup; list: ThreadListProps }) {
  const more = () => props.group.total - props.group.threads.length;
  return (
    <View role="list" accessibilityLabel={statusText(props.group.status)} class="gap-0.5">
      <Each of={props.group.threads} key={(thread) => thread.id}>
        {(thread) => <ThreadRow thread={thread()} list={props.list} />}
      </Each>
      <If when={more() > 0}>
        <Text class="text-xs px-3 py-1 text-muted-foreground">{t("threads.more", { count: formatNumber(more()) })}</Text>
      </If>
    </View>
  );
}

/** The row's second line, its latest status: "Bot · reason" on All, the reason or note (else the status) in a Bot's Threads tab. */
function rowDescription(thread: ThreadSummary, withBot: boolean): string {
  const reason = detailText(thread);
  if (!withBot) return reason ?? statusText(thread.status);
  return reason === undefined ? threadBotName(thread.botId) : `${threadBotName(thread.botId)} · ${reason}`;
}

/**
 * One thread: its status icon, the title with how long ago it last changed (and the blue unread dot while it is ready
 * for review or `main` has a reply not seen yet), the latest status under it, then what hangs off it (the Bot's todo
 * progress, pending approvals, which AI works on it, that it started over or changed the Bot's memory) on a branch line
 * below. The row's accessible label says all of it in words.
 */
function ThreadRow(props: { thread: ThreadSummary; list: ThreadListProps }) {
  const notes = () => threadFacts(props.thread);
  const facts = () => props.thread.progress !== undefined || props.thread.approvals.length > 0 || notes().length > 0;
  const unread = () => props.thread.status === "ready_for_review" || props.thread.unread === true;
  return (
    <Item
      size="sm"
      testID={`thread-row-${props.thread.id}`}
      selected={props.list.selectedThreadId === props.thread.id}
      accessibilityLabel={threadLabel(props.thread, props.list.withBot)}
      onPress={() => openThread(props.thread.botId, props.thread.id)}
      class="px-3 py-2"
    >
      <ItemMedia><StatusGlyph status={props.thread.status} testID={`thread-row-${props.thread.id}-working`} /></ItemMedia>
      <ItemContent class="gap-0.5">
        <View class="flex-row items-center gap-2">
          <View class="min-w-0 flex-1">
            <ItemTitle>{threadName(props.thread)}</ItemTitle>
          </View>
          <Text accessibilityElementsHidden class="shrink-0 text-xs text-muted-foreground">{formatAgo(props.thread.at)}</Text>
          <If when={unread()}>
            <View testID={`thread-row-${props.thread.id}-unread`} accessibilityElementsHidden class="size-2 rounded-full bg-status-unread" />
          </If>
        </View>
        <If
          when={props.list.withBot}
          else={
            <If when={rowDescription(props.thread, false)}>
              <ItemDescription class="line-clamp-1">{rowDescription(props.thread, false)}</ItemDescription>
            </If>
          }
        >
          <View class="flex-row items-center gap-1.5">
            <BotAvatar
              bot={botById(props.thread.botId) ?? { name: props.thread.botId }}
              testID={`thread-row-${props.thread.id}-avatar`}
              size="xs"
            />
            <View class="min-w-0 flex-1">
              <ItemDescription class="line-clamp-1">{rowDescription(props.thread, true)}</ItemDescription>
            </View>
          </View>
        </If>
        <If when={facts()}>
          <View accessibilityElementsHidden class="flex-row items-center gap-2 pt-1">
            <View class="ml-0.5 h-2.5 w-2.5 self-start rounded-bl-sm border-b border-l border-border" />
            <If when={props.thread.progress}>
              {(progress) => (
                <View class="flex-row items-center gap-1">
                  <Icon name="list-checks" class="size-3.5 text-muted-foreground" />
                  <ProgressCount progress={progress()} testID={`thread-row-${props.thread.id}-progress`} />
                </View>
              )}
            </If>
            <If when={props.thread.approvals.length > 0}>
              <View class="flex-row items-center gap-1">
                <Icon name="circle-alert" class="size-3.5 text-status-attention" />
                <Text class="text-xs text-muted-foreground">{tCount("threads.approvals", props.thread.approvals.length)}</Text>
              </View>
            </If>
            <If when={notes().length > 0}>
              <Text testID={`thread-row-${props.thread.id}-facts`} class="min-w-0 flex-1 text-xs text-muted-foreground truncate">
                {notes().join(" · ")}
              </Text>
            </If>
          </View>
        </If>
      </ItemContent>
    </Item>
  );
}
