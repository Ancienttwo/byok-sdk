import { errorText } from "../../statusCopy.ts";
import { approvalDecision, decideApproval } from "../../store.ts";

export type DecisionKind = "approve" | "reject";

/** The approval a decision targets: exactly this task's request. Undefined while it cannot be answered (no id). */
export interface DecisionTarget {
  readonly taskId: string;
  readonly approvalId: string;
}

export interface ApprovalDecisionControl {
  /** The decision running now, or null. */
  running: () => DecisionKind | null;
  /** The Host's refusal of the last attempt, as display text, or null. */
  error: () => string | null;
  /** Decides once `confirm` agrees; a decision already running, or a target without an id, does nothing. `always` on an approve also allows the tool from now on. */
  decide: (kind: DecisionKind, always?: boolean) => Promise<void>;
}

/**
 * The one decision flow of an approval, shared by the inspector's Activity card and the conversation's approval card:
 * its running and refused state lives in the store by task and approval id (so a recycled List cell neither drops nor
 * repeats it), and the call goes to `activity.approve` / `activity.reject`. `target` is read at the press, so a card
 * always answers the task id of the latest view. `confirm` asks first where the card is not the question itself.
 */
export function approvalDecisionControl(
  target: () => DecisionTarget | undefined,
  confirm: (kind: DecisionKind) => Promise<boolean> = async () => true,
): ApprovalDecisionControl {
  const state = () => {
    const current = target();
    return current === undefined ? undefined : approvalDecision(current.taskId, current.approvalId);
  };
  const running = () => state()?.running ?? null;
  return {
    running,
    error: () => {
      const code = state()?.error;
      return code == null ? null : errorText(code);
    },
    decide: async (kind, always = false) => {
      if (target() === undefined || running() !== null) return;
      if (!(await confirm(kind))) return;
      // Read again after the confirmation: a re-run gives the Turn a new task id meanwhile.
      const current = target();
      if (current !== undefined) await decideApproval(current.taskId, current.approvalId, kind, always);
    },
  };
}
