import { json, type CollaborationState } from './model.js';
import type { Json } from './rules/turn.js';
import { inboundDispositions, type InboundDisposition } from './rules/inbound.js';

/** The Host UI read (#1229): every recorded inbound human message and its current destination, oldest first. */
export function inboundDispositionsOf(state: CollaborationState): InboundDisposition[] {
  return inboundDispositions(state);
}
/**
 * One projection id per destination transition. The id names the destination, so a projection value never changes and
 * the K4 outbox can hold every transition without an identity conflict.
 */
export function inboundProjection(disposition: InboundDisposition): { id: string; value: Json } {
  const id = disposition.disposition === 'filtered'
    ? `inbound:${disposition.id}:filtered:${disposition.code}`
    : `inbound:${disposition.id}:${disposition.disposition}:${disposition.turnId}`;
  return { id, value: json(disposition) };
}
/** Publishes the current destination of each message. `project` is idempotent for an unchanged destination. */
export function projectInboundDispositions(state: CollaborationState, emit: (id: string, value: Json) => void): void {
  for (const disposition of inboundDispositionsOf(state)) {
    const projection = inboundProjection(disposition);
    emit(projection.id, projection.value);
  }
}
