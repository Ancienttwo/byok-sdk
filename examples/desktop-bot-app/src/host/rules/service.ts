import { PROPOSE_RULE_ACTION, type CardStart, type ProposeRuleDraft } from '@byok-sdk/bot-collaboration/host-kit';
import type { Json } from '@byok-sdk/server/execution-core';
import type { AddStandingRuleParams, RemoveStandingRuleParams } from '../../bridge/domains/rules.ts';
import { BridgeError } from '../../bridge/protocol.ts';
import type { CardPort } from '../k8/conversation.ts';
import { StoreConflictError, type HostStore } from '../store/store.ts';
import type { StandingRule } from '../store/types.ts';

const ACTION_MAX_LENGTH = 128;

function plainRecord(params: unknown, method: string): Record<string, unknown> {
  if (typeof params !== 'object' || params === null || Array.isArray(params)) {
    throw new BridgeError('invalid_params', `${method} needs an object`);
  }
  return params as Record<string, unknown>;
}

/** Validates a standing-rule action name; `propose_rule` itself can never be auto-confirmed. */
function checkAction(action: string): string {
  if (action.length === 0 || action.length > ACTION_MAX_LENGTH || /\s/.test(action)) {
    throw new BridgeError('invalid_params', 'action must be a non-empty identifier without whitespace');
  }
  if (action === PROPOSE_RULE_ACTION) {
    throw new BridgeError('invalid_params', 'Cannot create a standing rule for propose_rule');
  }
  return action;
}

export function addRuleParams(raw: unknown): AddStandingRuleParams {
  const value = plainRecord(raw, 'rules.add');
  if (Object.keys(value).length !== 2 || !Object.hasOwn(value, 'botId') || !Object.hasOwn(value, 'action')) {
    throw new BridgeError('invalid_params', 'rules.add takes { botId, action }');
  }
  if ((value.botId !== null && typeof value.botId !== 'string') || typeof value.action !== 'string') {
    throw new BridgeError('invalid_params', 'rules.add takes { botId: string | null, action: string }');
  }
  return { botId: value.botId, action: value.action };
}

export function removeRuleParams(raw: unknown): RemoveStandingRuleParams {
  const value = plainRecord(raw, 'rules.remove');
  const keys = Object.keys(value);
  if (keys.length !== 1 || typeof value.id !== 'string' || value.id === '') {
    throw new BridgeError('invalid_params', 'rules.remove takes { id }');
  }
  return { id: value.id };
}

/**
 * Single owner-side service for standing auto-confirm rules (ADR-0084).
 * Backed directly by `HostStore`'s `standing_rules` table (schema 17); never exposed to Bots as a tool.
 */
export class StandingRulesService {
  readonly #store: HostStore;
  readonly #changed: () => void;

  constructor(store: HostStore, changed: () => void) {
    this.#store = store;
    this.#changed = changed;
  }

  list(): StandingRule[] {
    return this.#store.standingRules();
  }

  add(input: AddStandingRuleParams): StandingRule {
    const action = checkAction(input.action);
    if (input.botId !== null && input.botId.trim() === '') {
      throw new BridgeError('invalid_params', 'botId must be null or a non-empty string');
    }
    let rule: StandingRule;
    try {
      rule = this.#store.addStandingRule({ botId: input.botId, action });
    } catch (error) {
      if (error instanceof StoreConflictError) throw new BridgeError('invalid_params', error.message);
      throw error;
    }
    this.#changed();
    return rule;
  }

  remove(id: string): boolean {
    const removed = this.#store.removeStandingRule(id);
    if (removed) this.#changed();
    return removed;
  }

  /** Synchronous lookup called by K8 when staging a `confirmable_action` card. */
  match(botId: string, action: string): string | undefined {
    return this.#store.matchingStandingRule(botId, action)?.id;
  }
}

export interface StandingRuleConnectorDeps {
  readonly rules: StandingRulesService;
  readonly changed: () => void;
  readonly closed: () => boolean;
}

/**
 * Card connector for owner-confirmed `propose_rule` cards (ADR-0084).
 * Runs only after K8's owner-only `decide(cardId, 'confirmed')`, binds the rule to K8's authoritative card owner
 * `botId` (never a wildcard), and settles with `{ rule }`.
 */
export function standingRuleConnector(
  deps: StandingRuleConnectorDeps,
  port: CardPort,
): (card: CardStart, signal: AbortSignal) => boolean {
  return (card, signal) => {
    if (card.action !== PROPOSE_RULE_ACTION) return false;
    const run = async (): Promise<{ result: Json } | { error: string }> => {
      if (deps.closed() || signal.aborted) return { error: 'cancelled: Card was cancelled before rule creation' };
      const owner = port.owner(card.id);
      if (!owner) return { error: 'bot_archived: Cannot add standing rule for an archived or unknown Bot' };
      const draft = card.draft as unknown as ProposeRuleDraft;
      const rule = deps.rules.add({ botId: owner.botId, action: draft.action });
      return { result: { rule } as unknown as Json };
    };
    void run()
      .catch((error: unknown): { error: string } => ({
        error: (error instanceof Error ? error.message : String(error)).slice(0, 500),
      }))
      .then(async outcome => {
        if (deps.closed() || signal.aborted) return;
        await port.settle(card.id, outcome);
        deps.changed();
      })
      .catch((error: unknown) => {
        console.error(`Standing rule proposal card ${card.id} could not settle:`, error);
      });
    return true;
  };
}
