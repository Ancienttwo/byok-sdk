import { describe, expect, it } from 'vitest';
import type { Card } from '@byok-sdk/bot-collaboration/host-kit';
import { CARD_CANCELLED_BEFORE_START, CONNECTOR_OUTCOME_UNKNOWN } from '@byok-sdk/bot-collaboration/rules';
import type { WatchConfig } from '@byok-sdk/protocol/watch';
import { cardActivity, cardItem, cardPhase, cardSubject } from './cards.ts';

const card = (action: string, draft: unknown, fields: Partial<Card> = {}): Card =>
  ({ id: 'c1', turnId: 't1', action: { action, summary: 'Do it', draft }, state: 'pending', expiresAt: 9, ...fields }) as Card;
const browser = { basedOn: 'fresh', origins: ['https://shop.example.com'], steps: [{ op: 'open', url: 'https://shop.example.com/' }] };
const config: WatchConfig = {
  title: 'EUR above 1.2', source: { id: 'fx-rate', params: { base: 'EUR', quote: 'USD' } }, condition: { op: 'gt', value: 1.2 },
  every: 'release', window: 'source', sustain: 1, cooldown: '1d',
};

describe('confirmation cards (DESIGN.md §26)', () => {
  it('reads each phase from K8 and the session queue', () => {
    const none = new Set<string>();
    expect(cardPhase(card('browser_run', browser), none)).toBe('pending');
    expect(cardPhase(card('browser_run', browser, { state: 'rejected' }), none)).toBe('rejected');
    expect(cardPhase(card('browser_run', browser, { state: 'expired' }), none)).toBe('expired');
    expect(cardPhase(card('browser_run', browser, { state: 'confirmed' }), none)).toBe('starting');
    expect(cardPhase(card('browser_run', browser, { state: 'confirmed', run: { deadlineAt: 5 } }), none)).toBe('running');
    expect(cardPhase(card('browser_run', browser, { state: 'confirmed', run: { deadlineAt: 5 } }), new Set(['c1']))).toBe('queued');
    expect(cardPhase(card('browser_run', browser, { state: 'confirmed', run: { deadlineAt: 5 }, result: {}, conclusion: 'succeeded' }), none)).toBe('succeeded');
    expect(cardPhase(card('browser_run', browser, { state: 'confirmed', error: 'Nothing ran', conclusion: 'failed' }), none)).toBe('failed');
    expect(cardPhase(card('browser_run', browser, { state: 'confirmed', error: CARD_CANCELLED_BEFORE_START, conclusion: 'failed' }), none)).toBe('cancelled');
    expect(cardPhase(card('browser_run', browser, {
      state: 'confirmed', run: { deadlineAt: 5 }, error: CONNECTOR_OUTCOME_UNKNOWN, conclusion: 'failed', runEnd: 'cancelled',
    }), none)).toBe('unknown');
  });

  it('parses each action the Host offers into its subject, and leaves another action as it is', () => {
    expect(cardSubject(card('browser_run', browser))).toEqual({ kind: 'browser', draft: browser });
    const desktop = { basedOn: 'fresh', app: 'Notes', steps: [{ op: 'focus' }] };
    expect(cardSubject(card('desktop_run', desktop))).toEqual({ kind: 'desktop', draft: desktop });
    expect(cardSubject(card('cloudflare_put_secret', { name: 'FX_KEY' }))).toEqual({ kind: 'secret', name: 'FX_KEY' });
    const preview = { value: 1.21, asOf: 1, checkedAt: 2, satisfied: true, nextCheckAt: 3, usage: {} as never };
    expect(cardSubject(card('watch_create', {}, { watch: { watchId: 'w1', version: 1, config, state: 'active', threadId: 'th', preview } }))).toEqual({
      kind: 'watch', action: 'watch_create', watchId: 'w1', config, source: { label: expect.any(String), unit: '' }, preview,
    });
    expect(cardSubject(card('send_message', { text: 'hi' }))).toEqual({ kind: 'other', action: 'send_message', draft: { text: 'hi' } });
  });

  it('gives a settled run its steps and screenshots, never its observations', () => {
    const result = JSON.parse(JSON.stringify({
      action: 'browser_run', outcome: 'ref_unknown', failedStep: { index: 1, op: 'click', code: 'ref_unknown' },
      steps: [{ index: 0, op: 'open', ok: true, shot: 's1', observationId: 'obs-1' }, { index: 1, op: 'click', ok: false, code: 'ref_unknown', message: 'No element' }],
      latestObservation: 'obs-1', nextBasedOn: ['obs-1', 'fresh'], observations: { untrusted: true, items: [{ step: 0, text: 'secret page text' }] },
    })) as Card['result'];
    const item = cardItem(card('browser_run', browser, { state: 'confirmed', run: { deadlineAt: 5 }, result, conclusion: 'succeeded' }), new Set());
    expect(item).toMatchObject({ key: 'kc1', phase: 'succeeded', deadlineAt: 5, run: {
      outcome: 'ref_unknown', previewUnavailable: false,
      steps: [{ index: 0, op: 'open', ok: true, shot: 's1' }, { index: 1, op: 'click', ok: false, code: 'ref_unknown' }],
    } });
    expect(JSON.stringify(item)).not.toContain('secret page text');
  });

  it('names what a running card does for its thread status (ADR-058 D3)', () => {
    expect(cardActivity(card('browser_run', browser), new Set())).toEqual({ subject: 'browser', target: 'shop.example.com', queued: false });
    expect(cardActivity(card('desktop_run', { basedOn: 'fresh', app: 'Notes', steps: [] }), new Set(['c1']))).toEqual({ subject: 'desktop', target: 'Notes', queued: true });
  });
});
