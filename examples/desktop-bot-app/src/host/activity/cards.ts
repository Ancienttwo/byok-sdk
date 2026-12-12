/**
 * The activity card view model (#1499 s1.8): the Host reads a task's folded timeline and approval snapshots from the
 * embedded server and sends the result to the renderer, which renders it and folds nothing itself.
 */
import type { ByokServer, TaskApprovalSnapshot, TaskTimelineSnapshot } from '@byok-sdk/server';
import type { ProductToolsetPolicy } from '../permissions/product-toolsets.ts';
import { approvalToolTarget } from '../permissions/tool-rules.ts';
import type { InlineApproval, TaskOwner } from '../task-links.ts';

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
  /** The K8 ledger's absolute ordinal for a threaded Turn. */
  readonly turnOrdinal?: number;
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
export function pendingApprovals(approvals: TaskApprovalSnapshot | null | undefined): TaskApprovalSnapshot['items'] {
  return approvals?.items.filter(item => item.status === 'pending') ?? [];
}

/** The pending approvals one can decide by id, for an inline approval card. */
export function inlineApprovals(
  approvals: TaskApprovalSnapshot | null | undefined,
  productToolsets?: Pick<ProductToolsetPolicy, 'rows' | 'mcpToolRules'>,
): InlineApproval[] {
  return pendingApprovals(approvals).flatMap(item => {
    if (item.approvalId === undefined) return [];
    const tool = productToolsets && item.summary !== undefined ? approvalToolTarget(item.summary, productToolsets) : undefined;
    return [{
      approvalId: item.approvalId,
      undoability: 'unknown',
      ...(item.summary === undefined ? {} : { summary: item.summary }),
      ...(tool === undefined ? {} : { tool }),
    }];
  });
}

/** The task's start and end times from its server record: the offer time and the write-once terminal time. */
export function taskTimes(task: Pick<TaskRecord, 'createdAt' | 'terminalAt'> | undefined): Pick<ActivityCard, 'startedAt' | 'endedAt'> {
  if (!task) return {};
  return { startedAt: Date.parse(task.createdAt), ...(task.terminalAt === undefined ? {} : { endedAt: Date.parse(task.terminalAt) }) };
}

export function activityCard(taskId: string, timelineSnapshot: TaskTimelineSnapshot | undefined, approvalsSnapshot: TaskApprovalSnapshot | undefined, owner?: TaskOwner,
  times: Pick<ActivityCard, 'startedAt' | 'endedAt'> = {}): ActivityCard {
  const timeline = timelineSnapshot ?? null;
  const approvals = approvalsSnapshot ?? null;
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
    taskId, ...owner,
    ...times, timeline, approvals,
    summary: { tools, ...(activeTool === undefined ? {} : { activeTool }), failures, pendingApprovals: pendingApprovals(approvals).length },
  };
}
