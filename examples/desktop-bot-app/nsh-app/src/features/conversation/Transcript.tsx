import { formatDate, formatNumber, priceConventionOverride, t } from "../../i18n.ts";
import { errorText, failureText } from "../../statusCopy.ts";
import { cleanup, effect, List, signal, Text, untracked, View } from "nsh";
import type { ConversationItem, ForwardTarget, PromptItem, TurnEnd } from "../../../../src/host/conversation/view.ts";
import {
  actOnItem, forwardItem, hostReady, historyUnfolded, itemActionDraft, selectedBotId, setHistoryUnfolded, setItemActionValues, setWidgetConfirmation,
  widgetConfirmation,
} from "../../store.ts";
import { dropWidgetDetail, openWidgetDetail, widgetDetail, type DetailItem } from "../../store.ts";
import { Bubble, Button, captionTextClass, Card, cx, IconButton, Input, MarkdownView, Menu, MenuItem, Separator } from "../../ui/index.ts";
import type { HostItem } from "../../../../src/widgets/types.ts";
import { actionItem, WidgetConfirmation } from "./widgets/ActionCard.tsx";
import { isLocked, type ConfirmationRequest, type SubmissionStatus, type WidgetDraft, type WidgetSubmission } from "./widgets/actions.ts";
import { loadWidgetTranslations, type PanelTab } from "./widgets/catalog.ts";
import { ReportCard } from "./reports/ReportCard.tsx";
import { WidgetCard, WidgetDetailSheet } from "./widgets/WidgetCard.tsx";
import { WorkingRow } from "./WorkCard.tsx";
import { ThreadCard } from "../threads/ThreadCard.tsx";
import { ConfirmCard } from "../effects/ConfirmCard.tsx";
import { refusalText, threadBotName, threadErrorText, threadName } from "../threads/copy.ts";
import { createCommand, type Command } from "./command.ts";
import { ReactionButton, ReactionContextMenu, ReactionPills, type Reacting } from "./Reactions.tsx";
import type { RestoreFocus } from "./widgets/WidgetShell.tsx";

type Item<K extends ConversationItem["kind"]> = Extract<ConversationItem, { kind: K }>;

loadWidgetTranslations();

const CONCLUSION_LABELS: Readonly<Record<string, string>> = {
  failed: "conversation.end.failed",
  cancelled: "conversation.end.cancelled",
  expired: "conversation.end.expired",
  declined: "conversation.end.declined",
  superseded: "conversation.end.superseded",
  no_reply: "conversation.end.no_reply",
};

/** A row the latest clear folds away; `clear`, `working` and `question` rows never fold. */
const isFolded = (item: ConversationItem) => "folded" in item && item.folded;

function endLabel(end: TurnEnd): string {
  if (end.backgroundUnavailable) {
    return t("conversation.backgroundUnavailable");
  }
  return t(Object.hasOwn(CONCLUSION_LABELS, end.conclusion) ? CONCLUSION_LABELS[end.conclusion]! : "conversation.end.other");
}

/** Where a message of this thread can go (`thread.forward`): the thread's forward targets and the command that sends it. */
interface Forwarding {
  readonly botId: string;
  readonly threadId: string;
  readonly targets: readonly ForwardTarget[];
  readonly command: Command;
}

/** The Forward menu of an input or a reply: one item per target thread, the Bot's name first for another Bot's `main`. */
function ForwardMenu(props: { itemKey: string; forwarding: Forwarding }) {
  const label = (target: ForwardTarget) =>
    target.botId === props.forwarding.botId ? threadName(target) : `${threadBotName(target.botId)} · ${threadName(target)}`;
  const forward = (target: ForwardTarget) =>
    void props.forwarding.command.run(() =>
      forwardItem({
        botId: props.forwarding.botId,
        threadId: props.forwarding.threadId,
        itemKey: props.itemKey,
        toBotId: target.botId,
        toThreadId: target.threadId,
      }),
    );
  return (
    <If when={props.forwarding.targets.length > 0}>
      <Menu
        testID={`conv-forward-${props.itemKey}`}
        trigger={
          <IconButton
            testID={`conv-forward-${props.itemKey}-open`}
            icon="external"
            size="sm"
            accessibilityLabel={t("conversation.forward")}
            disabled={props.forwarding.command.busy() || !hostReady()}
          />
        }
      >
        <Each of={props.forwarding.targets} key={(target) => target.threadId}>
          {(target) => (
            <MenuItem
              testID={`conv-forward-${props.itemKey}-${target().threadId}`}
              label={t("conversation.forwardTo", { thread: label(target()) })}
              onSelect={() => forward(target())}
            />
          )}
        </Each>
      </Menu>
    </If>
  );
}

function InputRow(props: { item: () => Item<"input">; forwarding: Forwarding; reacting: Reacting }) {
  return (
    <View class="items-end gap-1">
      <View class="flex-row items-start gap-1 max-w-xl">
        <If when={props.item().reactable}>
          <ReactionButton item={props.item} reacting={props.reacting} />
        </If>
        <If when={props.item().forwardable}>
          <ForwardMenu itemKey={props.item().key} forwarding={props.forwarding} />
        </If>
        <ReactionContextMenu item={props.item} reacting={props.reacting}>
          <Bubble testID={`conv-row-${props.item().key}`} class="max-w-xl">
            {props.item().text}
          </Bubble>
        </ReactionContextMenu>
      </View>
      <ReactionPills item={props.item} reacting={props.reacting} align="end" />
      <If when={props.item().refused}>
        {(code) => (
          <Text testID={`conv-row-${props.item().key}-refused`} class={cx(captionTextClass(), "text-destructive")}>
            {t("conversation.inputRefused", { reason: refusalText(code()) })}
          </Text>
        )}
      </If>
    </View>
  );
}

function ReplyRow(props: { item: () => Item<"reply">; forwarding: Forwarding; reacting: Reacting }) {
  return (
    <View class="gap-1">
      <ReactionContextMenu item={props.item} reacting={props.reacting}>
        <MarkdownView testID={`conv-row-${props.item().key}`} markdown={props.item().text} selectable />
      </ReactionContextMenu>
      <ReactionPills item={props.item} reacting={props.reacting} align="start" />
      <If when={props.item().forwardable || props.item().reactable}>
        <View class="flex-row">
          <If when={props.item().reactable}>
            <ReactionButton item={props.item} reacting={props.reacting} />
          </If>
          <If when={props.item().forwardable}>
            <ForwardMenu itemKey={props.item().key} forwarding={props.forwarding} />
          </If>
        </View>
      </If>
    </View>
  );
}

/** Who a prompt came from, in words: a forward names its author and thread, the others their origin. */
function promptLabel(item: PromptItem): string {
  const forward = item.forward;
  if (item.origin !== "forward" || forward === undefined) return t(`conversation.prompt.${item.origin}`);
  const author = forward.author === "owner" ? t("conversation.prompt.you") : threadBotName(forward.from?.botId ?? "");
  return forward.from === undefined
    ? t("conversation.prompt.forwardFrom", { author })
    : t("conversation.prompt.forwardFromThread", { author, thread: threadName(forward.from) });
}

/**
 * The request of a Turn no owner input of this thread wrote (ADR-057): a Bot's opening request, a forwarded message with
 * its note, another Bot's request, or a routine run. It is quoted, never shown as the owner's own bubble.
 */
function PromptRow(props: { item: () => PromptItem }) {
  return (
    <View testID={`conv-row-${props.item().key}`} class="gap-1 border-l-2 border-border pl-3">
      <Text class={cx(captionTextClass(), "text-muted-foreground")}>{promptLabel(props.item())}</Text>
      <MarkdownView markdown={props.item().text} selectable />
      <If when={props.item().forward?.note}>
        {(note) => <Text class={cx(captionTextClass(), "text-muted-foreground")}>{t("conversation.prompt.note", { note: note() })}</Text>}
      </If>
    </View>
  );
}

/** A clear: a separator line with when it happened; folded rows above it no longer reach the Bot. */
function ClearRow(props: { item: () => Item<"clear"> }) {
  const at = () => formatDate(props.item().at);
  return (
    <View
      testID={`conv-row-${props.item().key}`}
      accessible
      accessibilityLabel={t("conversation.clearedLabel", { at: at() })}
      class="flex-row items-center gap-3 py-1"
    >
      <View class="flex-1">
        <Separator />
      </View>
      <Text class={cx(captionTextClass(), "text-muted-foreground")}>{t("conversation.cleared", { at: at() })}</Text>
      <View class="flex-1">
        <Separator />
      </View>
    </View>
  );
}

/** A Turn that ended without a reply: one quiet line (nothing here waits on the user). */
function EndedRow(props: { item: () => Item<"ended"> }) {
  const detail = () => failureText(props.item().end.reason);
  const glyph = () => (props.item().end.conclusion === "failed" ? "✕" : "○");
  return (
    <View
      testID={`conv-row-${props.item().key}`}
      accessible
      accessibilityLiveRegion="polite"
      accessibilityLabel={detail() === undefined ? endLabel(props.item().end) : `${endLabel(props.item().end)}. ${detail()}`}
      class="gap-0.5"
    >
      <Text class={cx(captionTextClass(), "text-muted-foreground")}>{`${glyph()} ${endLabel(props.item().end)}`}</Text>
      <If when={detail()}>
        <Text class={cx(captionTextClass(), "text-muted-foreground")}>{detail()}</Text>
      </If>
    </View>
  );
}

function QuestionRow(props: { item: () => Item<"question"> }) {
  const botId = selectedBotId()!;
  const itemKey = () => props.item().key;
  const draft = () => itemActionDraft(itemKey());
  const busy = () => draft()?.running === true;
  const error = () => {
    const code = draft()?.error;
    return code == null ? null : errorText(code);
  };
  const answer = () => {
    const value = draft()?.values.answer;
    return typeof value === "string" ? value : "";
  };
  const question = () => props.item().question;
  const options = () => {
    const current = question();
    return current.answerKind === "single_choice" ? current.options : [];
  };
  const submit = (value: string) => void actOnItem({ botId, itemKey: itemKey(), action: "answer", values: { answer: value } });
  return (
    <Card>
      <Text class="text-sm text-foreground">{question().question}</Text>
      <If
        when={props.item().answer === undefined && props.item().closed !== true}
        else={
          <Text class={cx(captionTextClass(), "text-muted-foreground")}>
            {props.item().answer === undefined
              ? t("conversation.questionClosed")
              : t("conversation.answered", { answer: props.item().answer ?? "" })}
          </Text>
        }
      >
        <If
          when={question().answerKind === "single_choice"}
          else={
            <View class="flex-row items-center gap-2">
              <View class="flex-1">
                <Input
                  testID={`conv-answer-${props.item().id}`}
                  accessibilityLabel={t("conversation.answerLabel", { question: question().question })}
                  value={answer()}
                  disabled={busy()}
                  onChange={(e) => setItemActionValues(itemKey(), { answer: e.value })}
                  onSubmit={() => {
                    if (answer() !== "" && !busy()) {
                      submit(answer());
                    }
                  }}
                />
              </View>
              <Button
                testID={`conv-answer-${props.item().id}-submit`}
                loading={busy()}
                disabled={answer() === ""}
                onPress={() => submit(answer())}
              >
                {t("conversation.answer")}
              </Button>
            </View>
          }
        >
          <View class="flex-row flex-wrap items-center gap-2">
            <Each of={options()} key={(option) => option.id}>
              {(option) => (
                <Button
                  testID={`conv-answer-${props.item().id}-${option().id}`}
                  variant="outline"
                  disabled={busy()}
                  onPress={() => submit(option().id)}
                >
                  {option().label}
                </Button>
              )}
            </Each>
          </View>
        </If>
      </If>
      <If when={error()}>
        <View role="alert" testID={`conv-answer-${props.item().id}-error`}>
          <Text class={cx(captionTextClass(), "text-destructive")}>{error()}</Text>
        </View>
      </If>
    </Card>
  );
}

const NO_DRAFT: WidgetDraft = {};
const IDLE: SubmissionStatus = { state: "idle" };

/**
 * A widget's draft lives in the store under its item key, which is its id: a recycled List cell loses its signals. An
 * accepted card shows its spec defaults, also over a draft that a lost reply kept (DESIGN.md §12). With an idle
 * status, only acceptance locks a card.
 */
function widgetDraft(item: HostItem): WidgetDraft {
  const action = actionItem(item);
  if (action !== null && isLocked(action, IDLE)) return NO_DRAFT;
  return itemActionDraft(item.id)?.values ?? NO_DRAFT;
}

function widgetStatus(itemKey: string): SubmissionStatus {
  const draft = itemActionDraft(itemKey);
  if (draft === undefined) return IDLE;
  if (draft.running) return { state: "running" };
  return draft.error === null ? IDLE : { state: "failed", message: errorText(draft.error) };
}

/** What the transcript keeps for its widget and report rows, by item key (a widget's key is its id). */
interface WidgetOwner {
  tab: (id: string) => number;
  setTab: (id: string, tab: number) => void;
  expand: (itemKey: string, restoreFocus: RestoreFocus, tab: PanelTab) => void;
  confirm: (request: ConfirmationRequest, restoreFocus?: RestoreFocus) => void;
  submit: (id: string, submission: WidgetSubmission) => void;
}

function WidgetRow(props: { item: () => Item<"widget">; owner: WidgetOwner }) {
  const id = () => props.item().id;
  return (
    <WidgetCard
      item={props.item()}
      tab={props.owner.tab(id())}
      onTabChange={(tab) => props.owner.setTab(id(), tab)}
      onExpand={(restoreFocus, tab) => props.owner.expand(id(), restoreFocus, tab)}
      priceConvention={priceConventionOverride()}
      draft={widgetDraft(props.item())}
      status={widgetStatus(id())}
      onDraftChange={(draft) => setItemActionValues(id(), draft)}
      onConfirm={props.owner.confirm}
      onSubmit={(submission) => props.owner.submit(id(), submission)}
    />
  );
}

/** One mounted row: its branch is chosen once, and it reads `item()` as the same key and kind update (a streaming draft). */
function RowFor(props: { item: () => ConversationItem; owner: WidgetOwner; forwarding: Forwarding; reacting: Reacting }) {
  switch (props.item().kind) {
    case "input":
      return <InputRow item={props.item as () => Item<"input">} forwarding={props.forwarding} reacting={props.reacting} />;
    case "reply":
      return <ReplyRow item={props.item as () => Item<"reply">} forwarding={props.forwarding} reacting={props.reacting} />;
    case "prompt":
      return <PromptRow item={props.item as () => PromptItem} />;
    case "clear":
      return <ClearRow item={props.item as () => Item<"clear">} />;
    case "working":
      return <WorkingRow item={props.item as () => Item<"working">} />;
    case "ended":
      return <EndedRow item={props.item as () => Item<"ended">} />;
    case "question":
      return <QuestionRow item={props.item as () => Item<"question">} />;
    case "widget":
      return <WidgetRow item={props.item as () => Item<"widget">} owner={props.owner} />;
    case "thread":
      return <ThreadCard testID={`conv-row-${props.item().key}`} thread={(props.item() as Item<"thread">).thread} />;
    case "report": {
      const item = props.item as () => Item<"report">;
      return <ReportCard item={item()} onOpen={(restoreFocus) => props.owner.expand(item().key, restoreFocus, "report")} />;
    }
    case "card":
      return <ConfirmCard item={props.item as () => Item<"card">} />;
  }
}

export interface TranscriptProps {
  botId: string;
  threadId: string;
  items: readonly ConversationItem[];
  /** Where an input or a reply of this thread can be forwarded (ADR-057 D4b). */
  forwardTargets: readonly ForwardTarget[];
}

/**
 * The conversation; rows above the latest clear fold behind one toggle (per Bot, in the store) and stay. An input K8
 * took and every reply offer Forward to the thread's forward targets; a forward opens the target thread.
 */
export function Transcript(props: TranscriptProps) {
  const forwarding: Forwarding = {
    get botId() { return props.botId; },
    get threadId() { return props.threadId; },
    get targets() { return props.forwardTargets; },
    command: createCommand(threadErrorText),
  };
  const reacting: Reacting = {
    get botId() { return props.botId; },
    get threadId() { return props.threadId; },
    command: createCommand(threadErrorText),
  };
  const folded = () => props.items.filter(isFolded).length;
  const unfolded = () => historyUnfolded(props.botId);
  const visible = () => (unfolded() ? props.items : props.items.filter((item) => !isFolded(item)));
  const widget = (id: string) =>
    visible().find((item): item is Item<"widget"> => item.kind === "widget" && item.id === id) ?? null;
  const detailItem = (itemKey: string) =>
    visible().find((item): item is DetailItem => (item.kind === "widget" || item.kind === "report") && item.key === itemKey) ?? null;

  const tabs = signal<ReadonlyMap<string, number>>(new Map());
  // One confirmation for the whole conversation, kept in the store. Its item is derived from the request, so the two
  // never disagree.
  const askedItem = () => {
    const request = widgetConfirmation();
    return request === null ? null : widget(request.widgetId);
  };
  // The store keeps the one detail panel (#2702 D11). It leaves with its widget or report, and with this transcript.
  const expandedItem = () => {
    const detail = widgetDetail();
    return detail === null || detail.botId !== props.botId ? null : detailItem(detail.itemKey);
  };
  // The confirmation closes when its request clears, and returns focus to its Submit button if still mounted.
  let restoreConfirmationFocus: RestoreFocus | undefined;
  const closeConfirmation = () => {
    setWidgetConfirmation(null);
    const restore = restoreConfirmationFocus;
    restoreConfirmationFocus = undefined;
    restore?.();
  };
  // An item that a clear folds or the Host drops unmounts its overlay; its state goes too, so it does not reopen.
  effect(() => {
    if (widgetConfirmation() !== null && askedItem() === null) untracked(closeConfirmation);
  });
  effect(() => {
    if (widgetDetail() !== null && expandedItem() === null) untracked(dropWidgetDetail);
  });
  cleanup(() => {
    restoreConfirmationFocus = undefined;
    setWidgetConfirmation(null);
    dropWidgetDetail();
  });

  const submit = (id: string, submission: WidgetSubmission) =>
    void actOnItem({ botId: props.botId, itemKey: id, action: submission.action, values: submission.values });
  const owner: WidgetOwner = {
    tab: (id) => tabs().get(id) ?? 0,
    setTab: (id, tab) => tabs.update((current) => new Map(current).set(id, tab)),
    expand: (itemKey, restoreFocus, tab) => openWidgetDetail(props.botId, itemKey, tab, restoreFocus),
    confirm: (request, restoreFocus) => {
      restoreConfirmationFocus = restoreFocus;
      setWidgetConfirmation(request);
    },
    submit,
  };
  return (
    <View class="flex-1 min-h-0 gap-2">
      <If when={folded() > 0}>
        <Button
          testID="conv-fold-toggle"
          variant="ghost"
          size="sm"
          accessibilityHint={unfolded() ? t("conversation.hideEarlierHint") : t("conversation.showEarlierHint")}
          onPress={() => setHistoryUnfolded(props.botId, !unfolded())}
        >
          {t(unfolded() ? "conversation.hideEarlier" : "conversation.showEarlier", { count: formatNumber(folded()) })}
        </Button>
      </If>
      <If when={forwarding.command.error()}>
        {(message) => (
          <View testID="conv-forward-error" role="alert">
            <Text class={cx(captionTextClass(), "text-destructive")}>{message()}</Text>
          </View>
        )}
      </If>
      <If when={reacting.command.error()}>
        {(message) => (
          <View testID="conv-react-error" role="alert">
            <Text class={cx(captionTextClass(), "text-destructive")}>{message()}</Text>
          </View>
        )}
      </If>
      <List
        testID="conv-transcript"
        role="list"
        accessibilityLabel={t("section.conversation")}
        class="flex-1 min-h-0"
        contentClass="gap-3 p-1"
        each={visible()}
        keyExtractor={(item) => item.key}
        estimatedItemSize={64}
        alignment="bottom"
        initialScrollAtEnd
        maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 48 }}
        empty={<Text class="text-sm text-muted-foreground">{t("conversation.noMessages")}</Text>}
      >
        {(item) => (
          // A List cell outlives its item: scrolling recycles it for another key, and the Host keeps `t<turnId>` when a
          // working Turn ends. Mounting per key and kind gives each row its own renderer and local state.
          <Each of={[item()]} key={(current) => `${current.key}:${current.kind}`}>
            {(current) => <RowFor item={current} owner={owner} forwarding={forwarding} reacting={reacting} />}
          </Each>
        )}
      </List>
      {/* Keyed by widget id: Confirm closes first, which unmounts this, and then submits for the id it was mounted for. */}
      <Each of={askedItem() === null ? [] : [askedItem()!]} key={(item) => item.id}>
        {(item) => {
          const id = item().id;
          return (
            <WidgetConfirmation
              item={item()}
              request={widgetConfirmation()}
              draft={widgetDraft(item())}
              status={widgetStatus(id)}
              onClose={closeConfirmation}
              onSubmit={(submission) => submit(id, submission)}
            />
          );
        }}
      </Each>
      <If when={expandedItem()}>{(item) => <WidgetDetailSheet item={item()} />}</If>
    </View>
  );
}
