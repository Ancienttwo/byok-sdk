import { describe, expect, it } from 'vitest';
import { turnForIntent, turnIntentKey } from './turn.js';

describe('derived Turn intent keys', () => {
  it('derives one key per resubmission and resolves each back to its Turn', () => {
    const turns = {
      t1: { id: 't1' },
      t2: { id: 't2', sessionReset: 'resume_failed' as const },
      t3: { id: 't3', accountRetries: 2 },
      t4: { id: 't4', sessionReset: 'resume_failed' as const, accountRetries: 1 },
    };
    expect(Object.values(turns).map(turnIntentKey)).toEqual(['t1', 't2:fresh', 't3:account-2', 't4:fresh:account-1']);
    for (const turn of Object.values(turns)) expect(turnForIntent(turns, turnIntentKey(turn))).toBe(turn);
    // A key the Turn was resubmitted from stays the Turn's; a key it never had names no Turn.
    expect(turnForIntent(turns, 't3:account-1')).toBe(turns.t3);
    expect(turnForIntent(turns, 't4:fresh')).toBe(turns.t4);
    expect(turnForIntent(turns, 't3:account-3')).toBeUndefined();
    expect(turnForIntent(turns, 't1:fresh')).toBeUndefined();
    expect(turnForIntent(turns, 't1:account-1')).toBeUndefined();
    expect(turnForIntent(turns, 'missing:fresh')).toBeUndefined();
  });
});
