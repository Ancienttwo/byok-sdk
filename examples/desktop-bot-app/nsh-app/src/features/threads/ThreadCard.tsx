import { Text, View } from "nsh";
import { t, tCount } from "../../i18n.ts";
import type { ThreadStatus, ThreadSummary } from "../../../../src/host/threads/project.ts";
import { botById, openThread } from "../../store.ts";
import { statusLine, threadBotName, threadFacts, threadLabel, threadName } from "./copy.ts";
import { ProgressCount, StatusGlyph } from "./StatusGlyph.tsx";
import { EvidenceMark } from "./Evidence.tsx";
import { BotAvatar } from "../../components/index.ts";
import { Button, Card, Icon, cn, focusRing, motion } from "../../ui/index.ts";

/**
 * The threads one Turn started, as one dispatch receipt (DESIGN.md §23, §30, owner 2026-12-11, borrowed from Mira's
 * "who got the work" line): a head that counts them and says how many wait on the owner or are done, then one row per
 * thread with its status glyph (moving while it works), the Bot and title, its status and reason, its todo progress and
 * the one thing to do next: answer, look at the result, or open it. A status change swaps the row's words in place.
 */
export function ThreadReceipt(props: { threads: readonly ThreadSummary[]; testID: string }) {
  const count = (status: ThreadStatus) => props.threads.filter((thread) => thread.status === status).length;
  const done = () => count("ready_for_review") + count("resolved");
  const head = () => [
    tCount("threads.receipt.title", props.threads.length),
    count("needs_you") > 0 ? tCount("threads.receipt.needsYou", count("needs_you")) : null,
    done() > 0 ? tCount("threads.receipt.done", done()) : null,
  ].filter((part): part is string => part !== null);
  return (
    <Card testID={props.testID} size="sm" class="max-w-xl gap-0 p-0">
      <View testID={`${props.testID}-head`} class="flex-row items-center gap-2 border-b border-border px-3.5 py-2.5">
        <Icon name="list-checks" class="size-3.5 text-muted-foreground" />
        <Text class="text-sm font-semibold text-foreground">{head()[0]}</Text>
        <Text class="min-w-0 flex-1 text-sm text-muted-foreground truncate">{head().slice(1).map((part) => ` · ${part}`).join("")}</Text>
      </View>
      <Each of={props.threads} key={(thread) => thread.id}>
        {(thread, index) => (
          <ReceiptRow thread={thread()} testID={`${props.testID}-${index()}`} last={index() === props.threads.length - 1} />
        )}
      </Each>
    </Card>
  );
}

function ReceiptRow(props: { thread: ThreadSummary; testID: string; last: boolean }) {
  const open = () => openThread(props.thread.botId, props.thread.id);
  const status = () => props.thread.status;
  return (
    <View
      testID={props.testID}
      accessible
      role="button"
      focusable
      accessibilityLabel={threadLabel(props.thread, true)}
      onPress={open}
      class={cn(
        "flex-row items-center gap-2.5 px-3.5 h-12 hover:bg-accent active:opacity-80",
        !props.last && "border-b border-border",
        props.last && "rounded-b-xl",
        motion.color,
        focusRing,
      )}
    >
      <StatusGlyph status={status()} testID={`${props.testID}-working`} />
      <BotAvatar bot={botById(props.thread.botId) ?? { name: props.thread.botId }} testID={`${props.testID}-avatar`} size="xs" />
      <Text class="w-40 shrink-0 text-sm font-medium text-foreground truncate">{`${threadBotName(props.thread.botId)} · ${threadName(props.thread)}`}</Text>
      <Text class={cn("min-w-0 flex-1 text-xs truncate", status() === "needs_you" ? "text-status-attention" : "text-muted-foreground")}>
        {[statusLine(props.thread), ...threadFacts(props.thread)].join(" · ")}
      </Text>
      <ProgressCount progress={props.thread.progress} testID={`${props.testID}-progress`} />
      <If when={props.thread.evidence?.length}>
        {(count) => <EvidenceMark count={count()} testID={`${props.testID}-evidence`} />}
      </If>
      <If
        when={status() === "needs_you" || status() === "ready_for_review"}
        else={<Icon name="chevron-right" class="size-3.5 text-muted-foreground" />}
      >
        <Button
          testID={`${props.testID}-act`}
          size="xs"
          variant={status() === "needs_you" ? "default" : "outline"}
          accessibilityLabel={`${t(status() === "needs_you" ? (props.thread.reason?.kind === "question" ? "overview.answer" : "overview.look") : "inbox.open")}: ${threadName(props.thread)}`}
          onPress={open}
        >
          {t(status() === "needs_you" ? (props.thread.reason?.kind === "question" ? "overview.answer" : "overview.look") : "inbox.open")}
        </Button>
      </If>
    </View>
  );
}
