/**
 * The standing-rules bridge domain (ADR-0084): owner-only management of standing auto-confirm rules for
 * `confirmable_action` cards. Methods are named `rules.<verb>`; Host handlers live in `src/host/rules/domain.ts`.
 * Per-tool allow rules stay in `permissions.*` (Settings › Permissions).
 */
import type { StandingRule } from '../../host/store/types.ts';
import type { BridgeDomain } from '../domain.ts';

export interface AddStandingRuleParams {
  /** Target Bot id, or `null` to apply to every Bot. */
  readonly botId: string | null;
  /** The `confirmable_action.action` name to auto-confirm. */
  readonly action: string;
}

export interface RemoveStandingRuleParams {
  readonly id: string;
}

export interface RulesMethods {
  /** Lists all owner-defined standing rules, oldest first. */
  'rules.list': { params: undefined; result: StandingRule[] };
  /** Adds a standing rule for `(botId, action)` (idempotent on duplicate `(botId, action)`). Owner-only. */
  'rules.add': { params: AddStandingRuleParams; result: StandingRule };
  /** Removes a standing rule by id; never alters already-confirmed cards. Owner-only. */
  'rules.remove': { params: RemoveStandingRuleParams; result: { readonly removed: boolean } };
}

export const RULES_DOMAIN = {
  renderer: ['rules.list', 'rules.add', 'rules.remove'],
  main: [],
  shellToHost: [],
} as const satisfies BridgeDomain<RulesMethods>;
