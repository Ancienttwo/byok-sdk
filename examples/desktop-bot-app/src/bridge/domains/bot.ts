/**
 * The bot bridge domain (#2711, ADR-057): a Bot's profile, archive and memory. Methods are named `bot.<verb>`; the
 * Host handlers live in `src/host/k8/domain.ts`.
 */
import type { BotAutonomyView } from '../../host/autonomy/view.ts';
import type { BotMemory } from '../../host/conversation/types.ts';
import type { SkillRefusal, SkillsSelectionRefusal } from '../../host/settings/types.ts';
import type { BotProfile } from '../../host/store/types.ts';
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

export interface BotMethods {
  /** Creates (under a renderer-made id, reused on retry) or edits a Bot. */
  'bot.save': { params: SaveBotParams; result: null | BotToolsetRefusal | BotSkillRefusal };
  /** Archives a Bot for good. */
  'bot.archive': { params: { id: string }; result: null };
  /** One Bot's memory: `MEMORY.md` against its limit, its notes and its last dream. Read-only; an unknown Bot is refused. */
  'bot.memory': { params: { botId: string }; result: BotMemory };
  /**
   * #1229, #2713: the Bot's autonomy and what it would have done while observing (Profile › Activity › Suggested). An
   * unknown Bot is refused.
   */
  'bot.autonomy': { params: { botId: string }; result: BotAutonomyView };
  /**
   * Lets the Bot act on its own (`auto`) or only suggest (`observe`): its routines, cross-Bot delegations, room calls
   * and new threads. It applies to the Bot's next outcomes; a suggestion already recorded is not applied.
   */
  'bot.setAutonomy': { params: { botId: string; autonomy: 'observe' | 'auto' }; result: null };
}

export const BOT_DOMAIN = {
  renderer: ['bot.save', 'bot.archive', 'bot.memory', 'bot.autonomy', 'bot.setAutonomy'],
  main: [],
  shellToHost: [],
} as const satisfies BridgeDomain<BotMethods>;
