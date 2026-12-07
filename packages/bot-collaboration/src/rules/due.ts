import type { Card } from './turn.js';
import { cardRunning } from './cards.js';
import type { CoalesceState } from './coalesce.js';
import type { Seat } from './rooms.js';
import { delegationDue, type DelegationState, type DelegationTimers } from './delegation.js';
import { mailboxDue, type MailboxState } from './mailbox.js';
import type { StateThreadFactsSlice, Thread, ThreadStatus } from './threads.js';
import { autoCloseDue } from './thread-actions.js';

/**
 * The times when a Host sync has collaboration work to do (#793 S4, ADR-057 D6/D9): each open input batch's seal, each
 * pending card's expiry, each running card's run deadline (ADR-058 D4), each unreleased seat's deadline, delegation timers
 * (`delegationDue`), mailbox report debounce flushes (`mailboxDue`), and 7-day idle thread auto-close (`autoCloseDue`).
 * L arms its timer with them; H stores their minimum as its scope's due time. Routine slots are K4's.
 */
export function collaborationDue(
  state: Pick<DelegationState, 'delegations'> & CoalesceState & {
    readonly cards: Readonly<Record<string, Card>>;
    readonly team: { readonly seats: Readonly<Record<string, Seat>> };
    readonly mailbox?: MailboxState;
    readonly threads?: StateThreadFactsSlice['threads'];
    readonly threadViews?: StateThreadFactsSlice['threadViews'];
    readonly turns?: StateThreadFactsSlice['turns'];
    readonly questions?: StateThreadFactsSlice['questions'];
  },
  timers?: DelegationTimers,
  statusOf?: (thread: Thread) => ThreadStatus,
  canDispatch?: (botId: string) => boolean,
): number[] {
  return [
    ...Object.values(state.inputBatches ?? {}).filter(batch => batch.state === 'open').map(batch => batch.sealAt),
    ...Object.values(state.cards).filter(card => card.state === 'pending').map(card => card.expiresAt),
    ...Object.values(state.cards).filter(cardRunning).map(card => card.run!.deadlineAt),
    ...Object.values(state.team.seats).filter(seat => !seat.released && seat.deadline !== undefined).map(seat => seat.deadline!),
    ...delegationDue(state, timers),
    ...mailboxDue(state, canDispatch),
    ...(state.threads && state.threadViews && state.turns
      ? autoCloseDue({
        threads: state.threads,
        threadViews: state.threadViews,
        turns: state.turns,
        cards: state.cards,
        delegations: state.delegations,
        ...(state.questions ? { questions: state.questions } : {}),
        ...(state.inputBatches ? { inputBatches: state.inputBatches } : {}),
      }, statusOf)
      : []),
  ];
}
