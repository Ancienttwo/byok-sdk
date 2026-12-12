import { expect, it } from 'vitest';
import { collaborationDue } from './due';

type DueState = Parameters<typeof collaborationDue>[0];
const card = (id: string, state: 'pending' | 'confirmed' | 'rejected' | 'expired', expiresAt: number) =>
  ({ id, turnId: 't1', action: { action: 'send_message', summary: 'Send', draft: { text: 'hi' } }, state, expiresAt });

it('lists the open batches\' seals and the pending cards\' expiries (#793 S4)', () => {
  const state = {
    inputBatches: { open: { state: 'open', sealAt: 10 }, sealed: { state: 'sealed', sealAt: 1 } },
    cards: { c1: card('c1', 'pending', 20), c2: card('c2', 'confirmed', 2), c3: card('c3', 'expired', 3) },
  } as unknown as DueState;
  expect(collaborationDue(state)).toEqual([10, 20]);
  expect(collaborationDue({ cards: {} } as unknown as DueState)).toEqual([]);
});
