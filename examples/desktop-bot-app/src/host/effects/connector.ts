/**
 * K8 card settlement port retained for Watch/Cloudflare confirmable cards (`src/host/watch/service.ts`,
 * `src/host/k8/conversation.ts`). Browser and desktop effects no longer execute through K8 cards (ADR-058 D1).
 */
import type { Json } from '@byok-sdk/server/execution-core';

/** K8's side of a card connector, bound after K8 exists. */
export interface CardPort {
  /** The Bot and Turn of a card, or undefined when K8 has no such card or its Bot is archived. */
  owner(cardId: string): { readonly botId: string; readonly turnId: string } | undefined;
  /** K8 `settleCard`. A refusal (`card_not_running`: cancelled, past its deadline) needs nothing more. */
  settle(cardId: string, outcome: { result: Json } | { error: string }): Promise<unknown>;
}
