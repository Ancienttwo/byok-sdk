/**
 * The activity card view model (#1499 s1.8): the Host folds a task's activity tail and approval timeline with
 * ui-runtime and sends the result to the renderer, which renders it and folds nothing itself.
 */
import type { ByokServer } from '@byok-sdk/server';
import { replayApprovalTimeline, replayTimeline, type TaskApprovalSnapshot, type TaskTimelineSnapshot } from '@byok-sdk/ui-runtime';
import type { InlineApproval, TaskOwner } from '../task-links.ts';

type ActivityTail = NonNullable<Awaited<ReturnType<ByokServer['tasks']['activity']>>>;
type ApprovalTail = NonNullable<Awaited<ReturnType<ByokServer['tasks']['approvalTimeline']>>>;
type TaskRecord = NonNullable<Awaited<ReturnType<ByokServer['tasks']['get']>>>;

/** The collapsed card line. */
export interface ActivitySummary {
  readonly tools: number;
  /** The latest tool still waiting for its result. */
  readonly activeTool?: string;
  /** Failed tool results and error items. */
  readonly failures: number;
  readonly pendingApprovals: number;
}

export interface ActivityCard {
  readonly taskId: string;
  /**
   * The Bot the task runs for, when K8 runs it (#2698 D2). `board.view` counts a Bot's `pendingApprovals` as the sum of
   * `summary.pendingApprovals` over exactly these cards.
   */
  readonly botId?: string;
  /** The K8 Turn the task runs, when it runs one. A Turn keeps its id; a new execution generation gets a new task id. */
  readonly turnId?: string;
  /** When the server created the task, epoch ms; absent when the server no longer holds it (#2704). */
  readonly startedAt?: number;
  /** When the task reached its result, epoch ms; absent while it runs (#2704). */
  readonly endedAt?: number;
  /** `null` when the server retains no activity for the task. */
  readonly timeline: TaskTimelineSnapshot | null;
  /** `null` when the server retains no approval timeline for the task. */
  readonly approvals: TaskApprovalSnapshot | null;
  readonly summary: ActivitySummary;
}

/** The pending approvals of a folded timeline: the one rule the card summary and the per-Bot count share. */
export function pendingApprovals(approvals: TaskApprovalSnapshot | null): TaskApprovalSnapshot['items'] {
  return approvals?.items.filter(item => item.status === 'pending') ?? [];
}

/** The pending approvals one can decide by id, for an inline approval card. */
export function inlineApprovals(approvals: TaskApprovalSnapshot | null): InlineApproval[] {
  return pendingApprovals(approvals).flatMap(item => item.approvalId === undefined ? []
    : [{ approvalId: item.approvalId, ...(item.summary === undefined ? {} : { summary: item.summary }) }]);
}

export const foldApprovals = (approvalTail: ApprovalTail | undefined): TaskApprovalSnapshot | null =>
  approvalTail ? replayApprovalTimeline(approvalTail) : null;

/** The task's start and end times from its server record: the end is the record's last update once it has a result. */
export function taskTimes(task: Pick<TaskRecord, 'createdAt' | 'updatedAt' | 'result'> | undefined): Pick<ActivityCard, 'startedAt' | 'endedAt'> {
  if (!task) return {};
  return { startedAt: Date.parse(task.createdAt), ...(task.result === undefined ? {} : { endedAt: Date.parse(task.updatedAt) }) };
}

export function activityCard(taskId: string, activity: ActivityTail | undefined, approvalTail: ApprovalTail | undefined, owner?: TaskOwner,
  times: Pick<ActivityCard, 'startedAt' | 'endedAt'> = {}): ActivityCard {
  const timeline = activity ? replayTimeline(activity) : null;
  const approvals = foldApprovals(approvalTail);
  let tools = 0;
  let failures = 0;
  let activeTool: string | undefined;
  for (const item of timeline?.items ?? []) {
    if (item.kind === 'error') failures += 1;
    if (item.kind !== 'tool') continue;
    tools += 1;
    if (item.state === 'output-error') failures += 1;
    if (item.state === 'input-available') activeTool = item.tool;
  }
  return {
    taskId, ...(owner === undefined ? {} : { botId: owner.botId, ...(owner.turnId === undefined ? {} : { turnId: owner.turnId }) }),
    ...times, timeline, approvals,
    summary: { tools, ...(activeTool === undefined ? {} : { activeTool }), failures, pendingApprovals: pendingApprovals(approvals).length },
  };
}
