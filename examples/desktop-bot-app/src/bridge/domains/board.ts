/**
 * The board bridge domain (#2711, ADR-057): the workspace view, Board > Bot > Thread. Methods are named
 * `board.<verb>`; the Host handlers live in `src/host/k8/domain.ts`, which answers the board, bot and thread domains.
 */
import type { BoardView } from '../../host/conversation/types.ts';
import type { BridgeDomain } from '../domain.ts';

export interface BoardMethods {
  /**
   * The rail, the brand's roles and model choices, All's thread groups, and with a Bot selected its thread groups and
   * one thread's conversation. `threadId` null opens the Bot's `main`; it must be null without a Bot.
   */
  'board.view': { params: { botId: string | null; threadId: string | null }; result: BoardView };
}

export const BOARD_DOMAIN = {
  renderer: ['board.view'],
  main: [],
  shellToHost: [],
} as const satisfies BridgeDomain<BoardMethods>;
