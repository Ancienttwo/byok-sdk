import type { Card } from './turn.js';

/** Reserved card action name for a Bot's `propose_rule` proposal; never auto-confirmed by any standing rule. */
export const PROPOSE_RULE_ACTION = 'propose_rule';
/** Run deadline of a confirmed `propose_rule` card (one local Host store write). */
export const PROPOSE_RULE_RUN_DEADLINE_MS = 15_000;

/** Who confirmed a card: the owner directly, or a Host standing rule matching `(botId, action)`. */
export type CardConfirmer = 'owner' | 'rule';

/**
 * Synchronous Host lookup for standing auto-confirm rules (ADR-0084).
 * Returns the matching rule id when `(botId, action)` is covered by an owner-defined standing rule, or `undefined`.
 * Never called for `propose_rule` cards.
 */
export type MatchStandingRule = (botId: string, action: string) => string | undefined;

/** Draft stored on a `propose_rule` card so the Host connector can add the rule after owner confirmation. */
export interface ProposeRuleDraft {
  readonly botId: string;
  readonly action: string;
  readonly reason: string;
}

/**
 * Applies a standing rule to a newly staged `confirmable_action` card if `match` returns a rule id.
 * Returns `true` when the card was auto-confirmed. Never applies to `PROPOSE_RULE_ACTION`.
 */
export function applyStandingRule(card: Card, botId: string, match: MatchStandingRule | undefined): boolean {
  if (!match || card.state !== 'pending' || card.action.action === PROPOSE_RULE_ACTION) return false;
  const ruleId = match(botId, card.action.action);
  if (ruleId === undefined) return false;
  card.state = 'confirmed';
  card.confirmedBy = 'rule';
  card.confirmedRuleId = ruleId;
  return true;
}
