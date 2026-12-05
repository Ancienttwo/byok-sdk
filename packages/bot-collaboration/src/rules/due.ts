import type { Card } from './turn.js';
import { cardRunning } from './cards.js';
import type { CoalesceState } from './coalesce.js';
import type { Seat } from './rooms.js';
import { delegationDue, type DelegationState, type DelegationTimers } from './delegation.js';

/**
 * The times when a Host sync has collaboration work to do (#793 S4): each open input batch's seal, each pending card's
 * expiry, each running card's run deadline (ADR-058 D4), each unreleased seat's deadline, and the delegation times (`delegationDue`: reply checks, the cancel grace and
 * the uncertain timer). L arms its timer with them; H stores their minimum as its scope's due time. Routine slots are K4's.
 */
export function collaborationDue(state: Pick<DelegationState, 'delegations'> & CoalesceState & {
  readonly cards: Readonly<Record<string, Card>>; readonly team: { readonly seats: Readonly<Record<string, Seat>> } }, timers?: DelegationTimers): number[] {
  return [
    ...Object.values(state.inputBatches ?? {}).filter(batch => batch.state === 'open').map(batch => batch.sealAt),
    ...Object.values(state.cards).filter(card => card.state === 'pending').map(card => card.expiresAt),
    ...Object.values(state.cards).filter(cardRunning).map(card => card.run!.deadlineAt),
    ...Object.values(state.team.seats).filter(seat => !seat.released && seat.deadline !== undefined).map(seat => seat.deadline!),
    ...delegationDue(state, timers),
  ];
}
