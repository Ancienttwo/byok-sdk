/**
 * The k8 bridge domain: Bots, their conversations and the clear divider. Owned by A2b #1806; methods by A3 #1807.
 * Methods are named `k8.<verb>`; the Host handlers live in `src/host/k8/domain.ts`.
 */
import type { TurnCancelResult } from '@byok-sdk/bot-collaboration/host-kit';
import type { JsonValue as Json } from '@byok-sdk/core';
import type { BotMemory, ConversationSnapshot } from '../../host/conversation/types.ts';
import type { SkillRefusal, SkillsSelectionRefusal } from '../../host/settings/types.ts';
import type { BotProfile, ReportRead } from '../../host/store/types.ts';
import type { BridgeDomain } from '../domain.ts';

export interface SaveBotParams extends Omit<BotProfile, 'dreaming'> {
  /** Absent leaves the saved value, `false` opts the Bot out of dreaming and `true` clears the opt-out. */
  readonly dreaming?: boolean;
  /** Required when submitting a toolset selection, including an explicit empty selection. */
  readonly toolsetsRevision?: string;
  /** Required when submitting a skill selection, including an explicit empty selection. */
  readonly skillsRevision?: string;
}

export type BotToolsetRefusal = {
  readonly ok: false;
  readonly code: 'mcp_toolset_server_name_collision' | 'mcp_toolset_revision_conflict' | 'mcp_toolset_model_unsupported';
  readonly message: string;
};

export type BotSkillRefusal = SkillsSelectionRefusal | SkillRefusal<'skill_model_unsupported'>;

export interface K8Methods {
  /** The rail, the brand's roles, the model choices with each one's runtime, and the selected Bot's conversation. */
  'k8.view': { params: { botId: string | null }; result: ConversationSnapshot };
  /** Creates (under a renderer-made id, reused on retry) or edits a Bot. */
  'k8.saveBot': { params: SaveBotParams; result: null | BotToolsetRefusal | BotSkillRefusal };
  /** Archives a Bot for good. */
  'k8.archiveBot': { params: { id: string }; result: null };
  /** One send keyed by the renderer's action id, reused on retry. */
  'k8.send': { params: { actionId: string; botId: string; text: string }; result: { turnId: string } };
  'k8.clear': { params: { actionId: string; botId: string }; result: null };
  'k8.cancel': { params: { turnId: string }; result: TurnCancelResult };
  /**
   * The owner cancels a confirmed card (ADR-058 D4): a running card's run is aborted and the card ends with an unknown
   * outcome, and a card whose connector has not started fails with nothing run. Any other card is refused.
   */
  'k8.cancelCard': { params: { cardId: string }; result: null };
  'k8.act': {
    params: { botId: string; itemKey: string; action: string; actionKey: string; values: Json };
    result: { turnId: string } | null;
  };
  /** One Bot's memory: `MEMORY.md` against its limit, its notes and its last dream. Read-only; an unknown Bot is refused. */
  'k8.memory': { params: { botId: string }; result: BotMemory };
  /**
   * One report (ADR-056 D7): its L1 payload and the copies that its ready attempts pin, each under its attempt's
   * `snapshot.ref`. `itemKey` is the `r<n>` key of its transcript item. An unknown report is `invalid_params`.
   */
  'k8.report': { params: { botId: string; itemKey: string }; result: ReportRead };
  /**
   * Retries one failed or unavailable block (ADR-056 D4). Answers the report's rev, the current one for a block that is
   * ready already. `invalid_params`: an unknown report or block, or a block whose binding cannot run again;
   * `method_failed`: a block with no attempts left.
   */
  'k8.retryReportBlock': { params: { botId: string; itemKey: string; blockId: string }; result: { rev: number } };
}

export const K8_DOMAIN = {
  renderer: ['k8.view', 'k8.saveBot', 'k8.archiveBot', 'k8.send', 'k8.clear', 'k8.cancel', 'k8.cancelCard', 'k8.act', 'k8.memory', 'k8.report', 'k8.retryReportBlock'],
  main: [],
  shellToHost: [],
} as const satisfies BridgeDomain<K8Methods>;
