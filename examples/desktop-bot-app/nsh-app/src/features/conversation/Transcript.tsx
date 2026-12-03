import { formatNumber, priceConventionOverride, t } from "../../i18n.ts";
import { errorText, failureText } from "../../statusCopy.ts";
import { cleanup, effect, List, signal, Text, untracked, View } from "nsh";
import type { ConversationItem, TurnEnd } from "../../../../src/host/conversation/view.ts";
import {
  actOnItem, historyUnfolded, itemActionDraft, selectedBotId, setHistoryUnfolded, setItemActionValues, setWidgetConfirmation,
  widgetConfirmation,
} from "../../store.ts";
import { Button, Card, Input, MarkdownView, Separator, Surface } from "../../ui/index.ts";
import type { HostItem } from "../../../../src/widgets/types.ts";
import { actionItem, WidgetConfirmation } from "./widgets/ActionCard.tsx";
import { isLocked, type ConfirmationRequest, type SubmissionStatus, type WidgetDraft, type WidgetSubmission } from "./widgets/actions.ts";
import { loadWidgetTranslations, type PanelTab } from "./widgets/catalog.ts";
import { WidgetCard, WidgetPanel } from "./widgets/WidgetCard.tsx";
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

function InputRow(props: { item: () => Item<"input"> }) {
  return (
    <View class="items-end">
      <Surface tone="muted" class="px-3 py-2 max-w-xl">
        <View selectable>
          <Text class="text-sm text-foreground">{props.item().text}</Text>
        </View>
      </Surface>
    </View>
  );
}

function ReplyRow(props: { item: () => Item<"reply"> }) {
  return (
    <View class="items-start">
      <Surface class="px-3 py-2 max-w-xl">
        <MarkdownView testID={`conv-row-${props.item().key}`} markdown={props.item().text} selectable />
      </Surface>
    </View>
  );
}

function ClearRow() {
  return (
    <View class="gap-1 py-1">
      <Separator />
      <Text class="text-xs text-muted-foreground text-center">
        {t("conversation.cleared")}
      </Text>
    </View>
  );
}

function WorkingRow(props: { item: () => Item<"working"> }) {
  const draft = () => props.item().draft;
  const waitingText = () => {
    const reason = props.item().blocked;
    if (reason === undefined) return t("conversation.working");
    const detail = failureText(reason);
    return detail === undefined ? t("conversation.waiting") : t("conversation.waitingDetail", { reason: detail });
  };
  return (
    <View class="items-start gap-1" accessibilityState={{ busy: true }}>
      <Text class="text-xs text-muted-foreground">
        {waitingText()}
      </Text>
      <If when={draft()}>
        {(current) => (
          <Surface class="px-3 py-2 max-w-xl">
            <MarkdownView
              testID={`conv-draft-${props.item().turnId}`}
              markdown={current().text}
              streaming
              streamingCaret
            />
          </Surface>
        )}
      </If>
      <If when={draft()?.state === "gap"}>
        <Text class="text-xs text-muted-foreground">{t("conversation.draftGap")}</Text>
      </If>
      <If when={draft()?.state === "overflow"}>
        <Text class="text-xs text-muted-foreground">{t("conversation.draftOverflow")}</Text>
      </If>
      <If when={draft()?.state === "failed"}>
        <Text class="text-xs text-destructive">{t("conversation.draftFailed")}</Text>
      </If>
    </View>
  );
}

function EndedRow(props: { item: () => Item<"ended"> }) {
  const detail = () => failureText(props.item().end.reason);
  return (
    <Surface tone="muted" class="px-3 py-2 gap-1">
      <View accessible accessibilityLiveRegion="polite" accessibilityLabel={endLabel(props.item().end)}>
        <View class="flex-row gap-2">
          <Text class="text-sm text-foreground">{props.item().end.conclusion === "failed" ? "✕" : "○"}</Text>
          <Text class="text-sm font-semibold text-foreground flex-1">{endLabel(props.item().end)}</Text>
        </View>
      </View>
      <If when={detail()}>
        <Text class="text-xs text-muted-foreground">{detail()}</Text>
      </If>
    </Surface>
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
        when={props.item().answer === undefined}
        else={<Text class="text-xs text-muted-foreground">{t("conversation.answered", { answer: props.item().answer ?? "" })}</Text>}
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
          <Text class="text-xs text-destructive">{error()}</Text>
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

/** The Expand panel of one widget, and the way back to its opener. */
interface Expansion {
  readonly id: string;
  readonly open: boolean;
  readonly restoreFocus: RestoreFocus;
}

/** What the transcript keeps for its widget rows, by widget id. */
interface WidgetOwner {
  tab: (id: string) => number;
  setTab: (id: string, tab: number) => void;
  expand: (id: string, restoreFocus: RestoreFocus, tab: PanelTab) => void;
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
function RowFor(props: { item: () => ConversationItem; owner: WidgetOwner }) {
  switch (props.item().kind) {
    case "input":
      return <InputRow item={props.item as () => Item<"input">} />;
    case "reply":
      return <ReplyRow item={props.item as () => Item<"reply">} />;
    case "clear":
      return <ClearRow />;
    case "working":
      return <WorkingRow item={props.item as () => Item<"working">} />;
    case "ended":
      return <EndedRow item={props.item as () => Item<"ended">} />;
    case "question":
      return <QuestionRow item={props.item as () => Item<"question">} />;
    case "widget":
      return <WidgetRow item={props.item as () => Item<"widget">} owner={props.owner} />;
  }
}

/** The conversation; rows above the latest clear fold behind one toggle (per Bot, in the store) and stay. */
export function Transcript(props: { botId: string; items: readonly ConversationItem[] }) {
  const folded = () => props.items.filter(isFolded).length;
  const unfolded = () => historyUnfolded(props.botId);
  const visible = () => (unfolded() ? props.items : props.items.filter((item) => !isFolded(item)));
  const widget = (id: string) =>
    visible().find((item): item is Item<"widget"> => item.kind === "widget" && item.id === id) ?? null;

  const tabs = signal<ReadonlyMap<string, number>>(new Map());
  // One confirmation for the whole conversation, kept in the store. Its item is derived from the request, so the two
  // never disagree.
  const askedItem = () => {
    const request = widgetConfirmation();
    return request === null ? null : widget(request.widgetId);
  };
  // The panel closes through `open`, with its opener still mounted, and leaves with its widget. The opener's focus
  // return lives as long as the expansion: it is kept with the widget id and goes when the widget leaves.
  const expansion = signal<Expansion | null>(null);
  const panelTab = signal<PanelTab>("data");
  const expandedItem = () => {
    const current = expansion();
    return current === null ? null : widget(current.id);
  };
  const closePanel = () => {
    const current = untracked(() => expansion());
    if (current === null || !current.open) return;
    expansion.set({ ...current, open: false });
    current.restoreFocus();
  };
  // The confirmation closes when its request clears, and returns focus to its Submit button if still mounted.
  let restoreConfirmationFocus: RestoreFocus | undefined;
  const closeConfirmation = () => {
    setWidgetConfirmation(null);
    const restore = restoreConfirmationFocus;
    restoreConfirmationFocus = undefined;
    restore?.();
  };
  // A widget that a clear folds or the Host drops unmounts its overlay; its state goes too, so it does not reopen.
  effect(() => {
    if (widgetConfirmation() !== null && askedItem() === null) untracked(closeConfirmation);
  });
  effect(() => {
    if (expansion() === null || expandedItem() !== null) return;
    untracked(() => {
      closePanel();
      expansion.set(null);
    });
  });
  cleanup(() => {
    restoreConfirmationFocus = undefined;
    setWidgetConfirmation(null);
  });

  const submit = (id: string, submission: WidgetSubmission) =>
    void actOnItem({ botId: props.botId, itemKey: id, action: submission.action, values: submission.values });
  const owner: WidgetOwner = {
    tab: (id) => tabs().get(id) ?? 0,
    setTab: (id, tab) => tabs.update((current) => new Map(current).set(id, tab)),
    expand: (id, restoreFocus, tab) => {
      panelTab.set(tab);
      expansion.set({ id, open: true, restoreFocus });
    },
    confirm: (request, restoreFocus) => {
      restoreConfirmationFocus = restoreFocus;
      setWidgetConfirmation(request);
    },
    submit,
  };
  return (
    <View class="gap-2">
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
      <List
        testID="conv-transcript"
        role="list"
        accessibilityLabel={t("section.conversation")}
        class="h-96"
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
            {(current) => <RowFor item={current} owner={owner} />}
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
      <If when={expandedItem()}>
        {(item) => (
          <WidgetPanel
            item={item()}
            open={expansion()?.open === true}
            tab={panelTab()}
            onTabChange={(tab) => panelTab.set(tab)}
            onOpenChange={(open) => {
              if (!open) closePanel();
            }}
            priceConvention={priceConventionOverride()}
          />
        )}
      </If>
    </View>
  );
}
