import { formatNumber, t } from "../../i18n.ts";
import { Text, View } from "nsh";
import type { ThreadGroup, ThreadSummary } from "../../../../src/host/threads/project.ts";
import { openThread, resolvedOpen, setResolvedOpen } from "../../store.ts";
import { detailText, statusText, threadBotName, threadLabel, threadName } from "./copy.ts";
import { ProgressCount, StatusGlyph } from "./StatusGlyph.tsx";
import { Collapsible, CollapsibleTrigger, Item, ItemActions, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "../../ui/index.ts";

export interface ThreadListProps {
  /** The Host's groups, in its order; a group is present only with threads. */
  groups: readonly ThreadGroup[];
  /** Keeps the Resolved group's open state: `board`, or the Bot's id. */
  listKey: string;
  /** All names each row's Bot; a Bot's Threads tab does not. */
  withBot: boolean;
  /** The thread shown in the centre, whose row is selected. */
  selectedThreadId?: string | null;
  testID: string;
}

/**
 * Thread groups (DESIGN.md §23): a level-2 header with the count, then one row per thread, the most recent first. The
 * Host caps a group at its most recent threads; "and N more" says how many it left out. Resolved is a closed
 * `Disclosure` whose open state the store keeps.
 */
export function ThreadList(props: ThreadListProps) {
  return (
    <View testID={props.testID} class="gap-4">
      <Each of={props.groups} key={(group) => group.status}>
        {(group) => (
          <If
            when={group().status === "resolved"}
            else={
              <View testID={`${props.testID}-${group().status}`} class="gap-1">
                <Text role="header" accessibilityLevel={2} class="text-xs px-3 font-semibold text-muted-foreground">
                  {`${statusText(group().status)} · ${formatNumber(group().total)}`}
                </Text>
                <GroupRows group={group()} list={props} />
              </View>
            }
          >
            <Collapsible
              open={resolvedOpen(props.listKey)}
              class="gap-1"
              trigger={<CollapsibleTrigger testID={`${props.testID}-resolved`} open={resolvedOpen(props.listKey)} onOpenChange={(open) => setResolvedOpen(props.listKey, open)}>{`${statusText("resolved")} · ${formatNumber(group().total)}`}</CollapsibleTrigger>}
            >
              <View class="gap-1 pl-6">
              <GroupRows group={group()} list={props} />
              </View>
            </Collapsible>
          </If>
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

/** The row's second line: "Bot · reason" on All, the reason or note (else the status) in a Bot's Threads tab. */
function rowDescription(thread: ThreadSummary, withBot: boolean): string {
  const reason = detailText(thread);
  if (!withBot) return reason ?? statusText(thread.status);
  return reason === undefined ? threadBotName(thread.botId) : `${threadBotName(thread.botId)} · ${reason}`;
}

function ThreadRow(props: { thread: ThreadSummary; list: ThreadListProps }) {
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
        <ItemTitle>{threadName(props.thread)}</ItemTitle>
        <If when={rowDescription(props.thread, props.list.withBot)}>
          <ItemDescription>{rowDescription(props.thread, props.list.withBot)}</ItemDescription>
        </If>
      </ItemContent>
      <If when={props.thread.progress}>
        {(progress) => (
          <ItemActions>
            <ProgressCount progress={progress()} testID={`thread-row-${props.thread.id}-progress`} />
          </ItemActions>
        )}
      </If>
    </Item>
  );
}
