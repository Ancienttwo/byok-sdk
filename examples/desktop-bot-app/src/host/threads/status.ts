/**
 * Thread status (#2711, ADR-057 D6 phase 1): a pure Host function of a thread's facts. The status is never stored and
 * never derived anywhere else; the renderer only maps it to a glyph and words. Phase 2 moves the facts into K8
 * (`threadStatus` in `./rules`) and adds `lastViewedSeq`; the result shape stays.
 */

/** In the order the groups show (DESIGN.md §23). */
export const THREAD_STATUSES = ['needs_you', 'working', 'ready_for_review', 'waiting', 'idle', 'resolved'] as const;
export type ThreadStatus = (typeof THREAD_STATUSES)[number];

/** Why a thread has its status. A status without a structural reason has none. */
export type ThreadReason =
  /** An unanswered `ask_user` of one of the thread's Turns: the first one's question. */
  | { readonly kind: 'question'; readonly question: string }
  /** Pending approvals of the thread's running tasks. */
  | { readonly kind: 'approval'; readonly count: number }
  /** An open Turn that cannot run: K8's held, blocked or profile failure code. */
  | { readonly kind: 'blocked'; readonly code: string }
  /** The thread's Turns wait in the Bot's one writer queue behind another thread's. */
  | { readonly kind: 'queued'; readonly after: { readonly threadId: string; readonly title: string | null }; readonly ahead: number }
  /** The thread waits on a cross-Bot delegation it sent: the first open one's target thread. */
  | { readonly kind: 'delegation'; readonly botId: string; readonly threadId: string; readonly count: number }
  /** A resolved delegation thread: the delegation's verdict, when K8 still holds it. */
  | { readonly kind: 'verdict'; readonly verdict: string };

/** One open Turn of the thread. */
export interface OpenTurnFact {
  readonly turnId: string;
  /** K8's held, blocked or profile failure code: the Turn cannot run until the owner acts. */
  readonly blocked?: string;
}

/** Everything {@link threadStatus} reads. Each field is a fact the Host already holds; nothing here is a status. */
export interface ThreadFacts {
  /** Phase 1: a delegation thread whose delegation K8 resolved or no longer holds. Phase 2: `Thread.state === 'closed'`. */
  readonly closed: boolean;
  readonly verdict?: string;
  /** The thread's open Turns, in the Bot's queue order. */
  readonly open: readonly OpenTurnFact[];
  /** The questions of the thread's Turns that wait for an answer, oldest first. */
  readonly questions: readonly string[];
  /** Pending approvals of the thread's running tasks. */
  readonly approvals: number;
  /** Open cross-Bot delegations the thread sent, oldest first: each target's thread. */
  readonly delegations: readonly { readonly botId: string; readonly threadId: string }[];
  /** Another thread's open Turns ahead of this thread's first open Turn in the Bot's writer queue. */
  readonly ahead?: { readonly threadId: string; readonly title: string | null; readonly turns: number };
}

export interface ThreadState {
  readonly status: ThreadStatus;
  readonly reason?: ThreadReason;
}

/** The first that applies wins: resolved > needs you > working > waiting > ready for review > idle (ADR-057 D6). */
export function threadStatus(facts: ThreadFacts): ThreadState {
  if (facts.closed) return { status: 'resolved', ...(facts.verdict === undefined ? {} : { reason: { kind: 'verdict', verdict: facts.verdict } }) };
  const question = facts.questions[0];
  if (question !== undefined) return { status: 'needs_you', reason: { kind: 'question', question } };
  if (facts.approvals > 0) return { status: 'needs_you', reason: { kind: 'approval', count: facts.approvals } };
  const blocked = facts.open.find(turn => turn.blocked !== undefined);
  if (blocked) return { status: 'needs_you', reason: { kind: 'blocked', code: blocked.blocked! } };
  if (facts.open.length > 0) {
    if (facts.ahead === undefined) return { status: 'working' };
    const { threadId, title, turns } = facts.ahead;
    return { status: 'waiting', reason: { kind: 'queued', after: { threadId, title }, ahead: turns } };
  }
  const delegation = facts.delegations[0];
  if (delegation) return { status: 'waiting', reason: { kind: 'delegation', ...delegation, count: facts.delegations.length } };
  return { status: 'idle' };
}
