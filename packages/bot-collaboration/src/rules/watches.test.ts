import { expect, it } from 'vitest';
import type { WatchCatalog, WatchConfig } from '@byok-sdk/protocol/watch';
import { applyWatchWrite, recordWatchHits, watchesOf, watchRequest, watchThreadId, type Watch, type WatchStateRows } from './watches.js';
import { outcomeOffer, systemPrompt, SYSTEM_PROMPT, SYSTEM_PROMPT_MAX } from './schema.js';
import { addMainThread } from './threads.js';

const CATALOG: WatchCatalog = [{ id: 'fx', label: 'USD/HKD', unit: 'HKD', params: {}, cadence: '1m', secrets: [],
  calendar: { tz: 'UTC', days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], sessions: [{ from: '00:00', to: '24:00' }] } }];
const CONFIG: WatchConfig = { title: 'Peg', source: { id: 'fx', params: {} }, condition: { op: 'gt', value: 7.85 }, every: '1m', window: 'source', sustain: 1, cooldown: '15m' };

function rows(): WatchStateRows {
  const state: WatchStateRows = { turns: {}, budgets: {}, threads: {}, threadViews: {}, cards: {}, rejected: [], team: { bots: { b: { archived: false } } } };
  addMainThread(state, 'b', 0);
  return state;
}
const publish = (): void => {};

it('D1, D9: one rule writes the watch row; a stale version changes nothing and a remove closes through the caller', () => {
  const state = rows(), closed: string[] = [];
  applyWatchWrite(state, 'b', { watchId: 'w', version: 2, config: CONFIG, state: 'active' }, 5, publish, id => closed.push(id));
  expect(state.threads[watchThreadId('b', 'w')]).toMatchObject({ origin: 'watch', title: 'Peg', state: 'open', createdAt: 5 });
  applyWatchWrite(state, 'b', { watchId: 'w', version: 1, config: { ...CONFIG, title: 'Old' }, state: 'paused' }, 6, publish, id => closed.push(id));
  expect(watchesOf(state).rows.w).toMatchObject({ version: 2, state: 'active' });
  applyWatchWrite(state, 'b', { watchId: 'w', version: 3, config: { ...CONFIG, title: 'New peg' }, state: 'active' }, 7, publish, id => closed.push(id));
  expect(state.threads[watchThreadId('b', 'w')]!.title).toBe('New peg');
  applyWatchWrite(state, 'b', { watchId: 'w', version: 3, config: CONFIG, state: 'removed' }, 8, publish, id => closed.push(id));
  expect(closed).toEqual([watchThreadId('b', 'w')]);
  applyWatchWrite(state, 'b', { watchId: 'w', version: 4, config: CONFIG, state: 'active' }, 9, publish, id => closed.push(id));
  expect(watchesOf(state).rows.w).toMatchObject({ version: 3, state: 'removed' });
});

it('D6: a resend and an older generation are no-ops; a newer generation starts its own cursor', () => {
  const state = rows();
  applyWatchWrite(state, 'b', { watchId: 'w', version: 1, config: CONFIG, state: 'active' }, 0, publish, () => {});
  const facts = { hasIntent: () => false, catalog: CATALOG };
  const hit = (generation: number, seq: number) => ({ generation, seq, watchId: 'w', version: 1, checkedAt: 2, asOf: 1, value: 8, previous: null });
  expect(recordWatchHits(state, 'bind', [hit(1, 1), hit(1, 2)], facts, publish)).toBe(2);
  expect(recordWatchHits(state, 'bind', [hit(1, 2)], facts, publish)).toBe(0);
  expect(recordWatchHits(state, 'bind', [hit(2, 1)], facts, publish)).toBe(1);
  expect(watchesOf(state).cursors).toEqual({ 'bind:2': 1 });
  // One open watch Turn, which has no intent yet, so it took all three hits.
  expect(Object.values(state.turns).map(turn => turn.request.match(/^- /gm)?.length)).toEqual([3]);
});

it('D7: the hit request holds only confirmed config, catalog text and numbers, with the data time', () => {
  const watch: Watch = { id: 'w', botId: 'b', threadId: 't', version: 1, config: CONFIG, state: 'active', createdAt: 0 };
  const text = watchRequest(watch, CATALOG[0], [{ id: 'h', bindingId: 'x', generation: 1, seq: 1, watchId: 'w', version: 1, checkedAt: Date.UTC(2026, 11, 4, 3, 5),
    asOf: Date.UTC(2026, 11, 4, 3, 4), value: 7.86, previous: 7.84 }]);
  expect(text).toBe([
    'Watch hit: Peg',
    'Source: USD/HKD. Condition: above 7.85 HKD; sustain 1, cooldown 15m.',
    'Hits, oldest first:',
    '- 7.86 HKD (previous check 7.84), data as of 2026-12-04 03:04 UTC, checked 2026-12-04 03:05 UTC',
    'Data as of 2026-12-04 03:04 UTC. State this data time in your reply.',
    'This Turn can only reply and ask the owner. If something should be done about it, ask the owner with ask_user.',
  ].join('\n'));
});

it('D9: K8 owns the watch branch names and the watch guidance; the longest prompt bounds the instruction minimum', () => {
  expect(() => outcomeOffer({ confirmable: [{ action: 'watch_create', draft: { type: 'object' } }] })).toThrow("K8's own watch branch");
  expect(SYSTEM_PROMPT).not.toContain('watch');
  expect(systemPrompt(undefined, 'connected')).toContain('Propose watch_create');
  expect(systemPrompt(undefined, 'none')).toContain('With connection none');
  for (const connection of ['connected', 'none', 'upgrade_needed'] as const) {
    expect(Buffer.byteLength(SYSTEM_PROMPT_MAX)).toBeGreaterThanOrEqual(Buffer.byteLength(systemPrompt(undefined, connection)));
  }
});
