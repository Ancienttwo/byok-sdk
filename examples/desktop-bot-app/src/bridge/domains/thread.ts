/**
 * The thread bridge domain (#2711, ADR-057 D7): owner commands on one thread of a Bot. Methods are named
 * `thread.<verb>`; the Host handlers live in `src/host/k8/domain.ts`. Every input names its thread; none is implied.
 * In phase 1 only a Bot's `main` takes owner input and clears.
 */
import type { TurnCancelResult } from '@byok-sdk/bot-collaboration/host-kit';
import type { JsonValue as Json } from '@byok-sdk/core';
import type { BridgeDomain } from '../domain.ts';

export interface ThreadMethods {
  /** One send keyed by the renderer's action id, reused on retry. */
  'thread.send': { params: { actionId: string; botId: string; threadId: string; text: string }; result: { turnId: string } };
  'thread.clear': { params: { actionId: string; botId: string; threadId: string }; result: null };
  'thread.cancel': { params: { turnId: string }; result: TurnCancelResult };
  /** Answers a question or submits a widget action; the item names its thread. */
  'thread.act': {
    params: { botId: string; itemKey: string; action: string; actionKey: string; values: Json };
    result: { turnId: string } | null;
  };
}

export const THREAD_DOMAIN = {
  renderer: ['thread.send', 'thread.clear', 'thread.cancel', 'thread.act'],
  main: [],
  shellToHost: [],
} as const satisfies BridgeDomain<ThreadMethods>;
