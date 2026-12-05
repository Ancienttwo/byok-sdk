import { formatNumber, t, tCount } from "../../i18n.ts";
import { Text, View } from "nsh";
import type { ActivityCard } from "../../../../src/host/activity/cards.ts";
import { cardExpanded, setCardExpanded } from "../../store.ts";
import { approvalDecisionControl } from "./decision.ts";
import { taskMeta, taskStatus, taskTitle, type BotTask } from "./tasks.ts";
import { Badge, type BadgeVariant, Button, Card, Collapsible, CollapsibleTrigger, cn, showAlertDialog, type AlertDialogOptions } from "../../ui/index.ts";

type Timeline = NonNullable<ActivityCard["timeline"]>;
type TimelineItem = Timeline["items"][number];
type ApprovalItem = NonNullable<ActivityCard["approvals"]>["items"][number];

const APPROVAL_STATUS: Readonly<Record<ApprovalItem["status"], { variant: BadgeVariant; symbol: string }>> = {
  pending: { variant: "warning", symbol: "◐" },
  approved: { variant: "success", symbol: "✓" },
  rejected: { variant: "destructive", symbol: "✕" },
};

function itemText(item: TimelineItem): string {
  switch (item.kind) {
    case "text-activity":
      return item.fragments.map((fragment) => fragment.text).join("");
    case "tool":
      return t("activity.tool", { tool: item.tool, status: t(`activity.tool.${item.state}`) });
    case "artifact":
      return t("activity.artifact", { name: item.name, type: item.contentType });
    case "usage":
      return t("activity.usage", { count: item.totalTokens === undefined ? "?" : formatNumber(item.totalTokens) });
    case "error":
      return t("activity.error");
    case "boundary":
      return "—";
    case "unknown":
      return t("activity.unknownEvent", { type: item.eventType });
  }
}

const itemKey = (item: TimelineItem) => `${item.orderKey.revision}:${item.orderKey.offset}`;

const lostEvents = (timeline: Timeline) => timeline.dropped + timeline.gaps.reduce((sum, gap) => sum + gap.missing, 0);

/**
 * The confirmation of one decision. No action has the `"default"` role: an OS alert focuses its default action first
 * (Windows presses the focused button on each repeated key-down), so Cancel, listed first, takes the initial focus and
 * a held Enter or Space cannot confirm an irreversible decision.
 */
export function approvalConfirmOptions(
  kind: "approve" | "reject",
  title: string,
  taskId: string,
): AlertDialogOptions {
  const label = kind === "approve" ? t("activity.approve") : t("activity.reject");
  return {
    title: t(kind === "approve" ? "activity.confirmApprove" : "activity.confirmReject"),
    description: t("activity.confirmDetail", { title, task: taskId }),
    actions: [
      { label: t("common.cancel"), role: "cancel", id: "cancel" },
      { label, role: "destructive", id: kind },
    ],
    closeOnEscape: true,
  };
}

/**
 * One approval. Only a pending request that names its approval id can be answered: the decision targets exactly it,
 * after the native alert confirms it (`approvalDecisionControl`, shared with the conversation's approval card).
 */
function ApprovalRow(props: { taskId: string; item: () => ApprovalItem }) {
  const testID = () => `activity-approval-${props.taskId}-${props.item().firstRevision}`;
  const title = () => props.item().summary ?? t("activity.approvalRequest");
  const status = () => APPROVAL_STATUS[props.item().status];
  const decision = approvalDecisionControl(
    () => {
      const approvalId = props.item().approvalId;
      return approvalId === undefined ? undefined : { taskId: props.taskId, approvalId };
    },
    async (kind) => (await showAlertDialog(approvalConfirmOptions(kind, title(), props.taskId))).action === kind,
  );
  const running = decision.running;
  const decide = decision.decide;
  return (
    <View testID={testID()} class="gap-1.5">
      <View class="flex-row flex-wrap items-center gap-2">
        <Text class="text-sm text-foreground">{title()}</Text>
        <Badge testID={`${testID()}-status`} variant={status().variant} accessibilityLabel={t(`activity.status.${props.item().status}`)}>{status().symbol}{t(`activity.status.${props.item().status}`)}</Badge>
        <If when={props.item().resolvedBy}>
          {(by) => <Text class={cn("text-xs", "text-muted-foreground")}>{t("activity.resolvedBy", { name: by() })}</Text>}
        </If>
      </View>
      <If when={props.item().status === "pending"}>
        <If
          when={props.item().approvalId !== undefined}
          else={
            <View testID={`${testID()}-no-id`} role="alert">
              <Text class={cn("text-xs", "text-destructive")}>
                {t("activity.noApprovalId")}
              </Text>
            </View>
          }
        >
          <View class="flex-row items-center gap-2">
            <Button
              testID={`${testID()}-approve`}
              size="sm"
              accessibilityHint={t("activity.approveHint")}
              loading={running() === "approve"}
              disabled={running() !== null}
              onPress={() => void decide("approve")}
            >
              {t("activity.approve")}
            </Button>
            <Button
              testID={`${testID()}-reject`}
              variant="outline"
              size="sm"
              accessibilityHint={t("activity.rejectHint")}
              loading={running() === "reject"}
              disabled={running() !== null}
              onPress={() => void decide("reject")}
            >
              {t("activity.reject")}
            </Button>
          </View>
        </If>
      </If>
      <If when={decision.error()}>
        {(error) => (
          <View testID={`${testID()}-error`} role="alert">
            <Text class={cn("text-xs", "text-destructive")}>{error()}</Text>
          </View>
        )}
      </If>
    </View>
  );
}

/** The pending requests of one card, each with Approve and Reject: the inspector's Needs you (DESIGN.md §17). */
export function NeedsYouCard(props: { task: () => BotTask }) {
  const card = () => props.task().card;
  const taskId = () => card().taskId;
  const pending = () => (card().approvals?.items ?? []).filter((item) => item.status === "pending");
  return (
    <Card size="sm">
      <View testID={`activity-needs-${taskId()}`} class="gap-3">
        <View class="flex-row items-center gap-2">
          <Text class="text-sm font-semibold text-warning">!</Text>
          <Text role="header" accessibilityLevel={3} class="text-sm font-medium text-foreground flex-1">
            {tCount("activity.needs.pending", card().summary.pendingApprovals)}
          </Text>
          <Text class={cn("text-xs", "text-muted-foreground")}>{taskTitle(props.task())}</Text>
        </View>
        <Each of={pending()} key={(item) => String(item.firstRevision)}>
          {(item) => <ApprovalRow taskId={taskId()} item={item} />}
        </Each>
      </View>
    </Card>
  );
}

/**
 * One task of the inspector's Tasks list: `Turn n`, its tools and running time, and its status, over its steps in a
 * fold and its decided approvals (pending ones show under Needs you). Mount it once per `taskId`: it reads `task()` as
 * that task updates.
 */
export function TaskCard(props: { task: () => BotTask }) {
  const card = () => props.task().card;
  const taskId = () => card().taskId;
  const status = () => taskStatus(props.task());
  const decided = () => (card().approvals?.items ?? []).filter((item) => item.status !== "pending");
  return (
    <Card size="sm">
      <View testID={`activity-card-${taskId()}`} class="gap-2">
        <View class="flex-row items-start justify-between gap-2">
          <View class="gap-0.5 flex-1">
            <Text role="header" accessibilityLevel={3} class="text-sm font-medium text-foreground">
              {taskTitle(props.task())}
            </Text>
            <Text testID={`activity-card-${taskId()}-meta`} class={cn("text-xs", "text-muted-foreground tabular-nums")}>
              {taskMeta(props.task())}
            </Text>
          </View>
          <View
            testID={`activity-card-${taskId()}-status`}
            accessible
            accessibilityLabel={status().label}
            class="flex-row items-center gap-1"
          >
            <Text class={`${"text-xs"} font-semibold ${status().tone}`}>{status().symbol}</Text>
            <Text class={cn("text-xs", "text-muted-foreground")}>{status().label}</Text>
          </View>
        </View>
        <Card size="xs">
          <Collapsible
            open={cardExpanded(taskId())}
            trigger={<CollapsibleTrigger testID={`activity-card-${taskId()}-toggle`} open={cardExpanded(taskId())} onOpenChange={(open) => setCardExpanded(taskId(), open)}>{t("activity.steps")}</CollapsibleTrigger>}
          >
            <View class="gap-2 border-t border-border pt-2">
            <If
              when={card().timeline}
              else={<Text class={cn("text-xs", "text-muted-foreground")}>{t("activity.noTimeline")}</Text>}
            >
              {(timeline) => (
                <View class="gap-1.5">
                  <View
                    role="list"
                    accessibilityLabel={t("activity.timeline", { task: taskTitle(props.task()) })}
                    class="gap-1"
                    selectable
                  >
                    <Each of={timeline().items} key={itemKey}>
                      {(item) => (
                        <Text testID={`activity-item-${taskId()}-${item().kind}`} class={cn("text-xs", "text-foreground")}>
                          {itemText(item())}
                        </Text>
                      )}
                    </Each>
                  </View>
                  <If when={lostEvents(timeline()) > 0}>
                    <Text class={cn("text-xs", "text-muted-foreground")}>
                      {t("activity.lostEvents", { count: formatNumber(lostEvents(timeline())) })}
                    </Text>
                  </If>
                </View>
              )}
            </If>
            </View>
          </Collapsible>
        </Card>
        <If when={decided().length > 0}>
          <View class="gap-2">
            <Each of={decided()} key={(item) => String(item.firstRevision)}>
              {(item) => <ApprovalRow taskId={taskId()} item={item} />}
            </Each>
          </View>
        </If>
      </View>
    </Card>
  );
}
