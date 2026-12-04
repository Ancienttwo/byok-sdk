/**
 * The thread bridge domain (#2711, ADR-057 D7): owner commands on one thread of a Bot. Methods are named
 * `thread.<verb>`, a report of a thread's transcript included; the Host handlers live in `src/host/k8/domain.ts`. Every input names its thread; none is implied.
 * In phase 1 only a Bot's `main` takes owner input and clears.
 */
import type { TurnCancelResult } from '@byok-sdk/bot-collaboration/host-kit';
import type { JsonValue as Json } from '@byok-sdk/core';
import type { ReportRead } from '../../host/store/types.ts';
import type { BridgeDomain } from '../domain.ts';

export interface ThreadMethods {
  /** One send keyed by the renderer's action id, reused on retry. */
  'thread.send': { params: { actionId: string; botId: string; threadId: string; text: string }; result: { turnId: string } };
  'thread.clear': { params: { actionId: string; botId: string; threadId: string }; result: null };
  'thread.cancel': { params: { turnId: string }; result: TurnCancelResult };
  /**
   * The owner cancels a confirmed card (ADR-058 D4): a running card's run is aborted and the card ends with an unknown
   * outcome, and a card whose connector has not started fails with nothing run. Any other card is refused.
   */
  'thread.cancelCard': { params: { cardId: string }; result: null };
  /** Answers a question or submits a widget action; the item names its thread. */
  'thread.act': {
    params: { botId: string; itemKey: string; action: string; actionKey: string; values: Json };
    result: { turnId: string } | null;
  };
  /**
   * One report (ADR-056 D7): its L1 payload and the copies that its ready attempts pin, each under its attempt's
   * `snapshot.ref`. `itemKey` is the `r<n>` key of its transcript item. An unknown report is `invalid_params`.
   */
  'thread.report': { params: { botId: string; itemKey: string }; result: ReportRead };
  /**
   * Retries one failed or unavailable block (ADR-056 D4). Answers the report's rev, the current one for a block that is
   * ready already. `invalid_params`: an unknown report or block, or a block whose binding cannot run again;
   * `method_failed`: a block with no attempts left.
   */
  'thread.retryReportBlock': { params: { botId: string; itemKey: string; blockId: string }; result: { rev: number } };
}

export const THREAD_DOMAIN = {
  renderer: ['thread.send', 'thread.clear', 'thread.cancel', 'thread.cancelCard', 'thread.act', 'thread.report', 'thread.retryReportBlock'],
  main: [],
  shellToHost: [],
} as const satisfies BridgeDomain<ThreadMethods>;
