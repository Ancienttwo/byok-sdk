import { t } from "../../i18n.ts";
import { cleanup, effect, Text, untracked, View, type ViewRef } from "nsh";
import type { InlineApproval } from "../../../../src/host/conversation/view.ts";
import type { Undoability } from "../../../../src/host/task-links.ts";
import { claimApprovalFocus, detailsShown, selectedBot, setDetailsShown, workingCard } from "../../store.ts";
import { approvalDecisionControl } from "./decision.ts";
import { stepKind } from "./steps.ts";
import { Button, Card, Collapsible, CollapsibleTrigger } from "../../ui/index.ts";

/** The scope line's key by the Host's undoability (#2847); `unknown` keeps the interim copy. */
const SCOPE_KEY: Record<Undoability, string> = {
  undoable: "conversation.approval.scope.undoable",
  "not-undoable": "conversation.approval.scope.notUndoable",
  unknown: "conversation.approval.scope.unknown",
};

export interface ApprovalCardProps {
  /** The working row's current task id: read at each press, it changes when K8 runs the Turn again. */
  taskId: () => string;
  deviceId: () => string | undefined;
  approval: () => InlineApproval;
}

/**
 * One pending approval of the running Turn, asked in the conversation (#2697 D3): a question, what will happen on which
 * computer, and that approving covers this request only. Reject comes first and takes the focus once, so a held
 * Return can only refuse. The request's own text and the ids sit in Technical details.
 */
export function ApprovalCard(props: ApprovalCardProps) {
  const approvalId = () => props.approval().approvalId;
  const testID = () => `conv-approval-${approvalId()}`;
  // The tool waiting for its result is the one asking; without a card yet the request reads as a generic step.
  const kind = () => {
    const tool = workingCard(props.taskId())?.summary.activeTool;
    return tool === undefined ? "other" : stepKind(tool);
  };
  const decision = approvalDecisionControl(() => ({ taskId: props.taskId(), approvalId: approvalId() }));
  const busy = () => decision.running() !== null;
  const detailsKey = () => `approval:${approvalId()}`;

  let rejectButton: ViewRef | undefined;
  cleanup(() => {
    rejectButton = undefined;
  });
  effect(() => {
    const id = approvalId();
    untracked(() => {
      if (claimApprovalFocus(id)) rejectButton?.focus();
    });
  });

  return (
    <Card size="sm" variant="warning" testID={testID()} class="gap-2">
      <View role="group" accessibilityLabel={t(`conversation.approval.title.${kind()}`)} class="gap-2">
        <View class="flex-row items-center gap-2">
          <View accessibilityElementsHidden>
            <Text class="text-sm font-bold text-warning">!</Text>
          </View>
          <Text testID={`${testID()}-title`} role="header" accessibilityLevel={2} class="text-sm font-semibold text-foreground flex-1">
            {t(`conversation.approval.title.${kind()}`)}
          </Text>
        </View>
        <Text class="text-sm text-foreground">
          {t(`conversation.approval.body.${kind()}`, { bot: selectedBot()?.name ?? "" })}
        </Text>
        <Text testID={`${testID()}-scope`} class="text-sm text-muted-foreground">{t(SCOPE_KEY[props.approval().undoability])}</Text>
        <Collapsible
          open={detailsShown(detailsKey())}
          class="gap-1"
          trigger={<CollapsibleTrigger testID={`${testID()}-details`} open={detailsShown(detailsKey())} onOpenChange={(open) => setDetailsShown(detailsKey(), open)}>{t("conversation.technicalDetails")}</CollapsibleTrigger>}
        >
          <View class="gap-1 pl-6">
          <View class="gap-0.5" selectable>
            <If when={props.approval().summary}>
              {(summary) => <Text class="text-xs font-mono text-foreground">{summary()}</Text>}
            </If>
            <If when={props.deviceId()}>
              {(device) => <Text class="text-xs text-muted-foreground">{t("conversation.approval.device", { id: device() })}</Text>}
            </If>
            <Text class="text-xs text-muted-foreground">{t("conversation.approval.task", { id: props.taskId() })}</Text>
          </View>
          </View>
        </Collapsible>
        <If when={decision.error()}>
          {(error) => (
            <View testID={`${testID()}-error`} role="alert">
              <Text class="text-xs text-destructive">{error()}</Text>
            </View>
          )}
        </If>
        <View class="flex-row flex-wrap items-center justify-end gap-2">
          <Button
            testID={`${testID()}-reject`}
            variant="secondary"
            loading={decision.running() === "reject"}
            disabled={busy()}
            ref={(node) => {
              rejectButton = node;
            }}
            onPress={() => void decision.decide("reject")}
          >
            {t(`conversation.approval.reject.${kind()}`)}
          </Button>
          <Button
            testID={`${testID()}-approve`}
            loading={decision.running() === "approve"}
            disabled={busy()}
            onPress={() => void decision.decide("approve")}
          >
            {t(`conversation.approval.approve.${kind()}`)}
          </Button>
        </View>
      </View>
    </Card>
  );
}
