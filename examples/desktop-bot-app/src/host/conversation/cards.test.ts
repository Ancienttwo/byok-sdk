import { describe, expect, it } from 'vitest';
import type { Card } from '@byok-sdk/bot-collaboration/host-kit';
import { CARD_CANCELLED_BEFORE_START, CONNECTOR_OUTCOME_UNKNOWN } from '@byok-sdk/bot-collaboration/rules';
import type { WatchConfig } from '@byok-sdk/protocol/watch';
import { cardActivity, cardItem, cardPhase, cardSubject, observationTexts, observedTargets } from './cards.ts';

const card = (action: string, draft: unknown, fields: Partial<Card> = {}): Card =>
  ({ id: 'c1', turnId: 't1', action: { action, summary: 'Do it', draft }, state: 'pending', expiresAt: 9, ...fields }) as Card;
const browser = { basedOn: 'fresh', origins: ['https://shop.example.com'], steps: [{ op: 'open', url: 'https://shop.example.com/' }] };
const none: ReadonlyMap<string, string> = new Map();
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
    expect(cardSubject(card('browser_run', browser), none)).toEqual({ kind: 'browser', draft: browser, targets: {} });
    const desktop = { basedOn: 'fresh', app: 'Notes', steps: [{ op: 'focus' }] };
    expect(cardSubject(card('desktop_run', desktop), none)).toEqual({ kind: 'desktop', draft: desktop, targets: {} });
    expect(cardSubject(card('cloudflare_put_secret', { name: 'FX_KEY' }), none)).toEqual({ kind: 'secret', name: 'FX_KEY' });
    const preview = { value: 1.21, asOf: 1, checkedAt: 2, satisfied: true, nextCheckAt: 3, usage: {} as never };
    expect(cardSubject(card('watch_create', {}, { watch: { watchId: 'w1', version: 1, config, state: 'active', threadId: 'th', preview } }), none)).toEqual({
      kind: 'watch', action: 'watch_create', watchId: 'w1', config, source: { label: expect.any(String), unit: '' }, preview,
    });
    expect(cardSubject(card('send_message', { text: 'hi' }), none)).toEqual({ kind: 'other', action: 'send_message', draft: { text: 'hi' } });
  });

  it('gives a settled run its steps and screenshots, never its observations', () => {
    const result = JSON.parse(JSON.stringify({
      action: 'browser_run', outcome: 'ref_unknown', failedStep: { index: 1, op: 'click', code: 'ref_unknown' },
      steps: [{ index: 0, op: 'open', ok: true, shot: 's1', observationId: 'obs-1' }, { index: 1, op: 'click', ok: false, code: 'ref_unknown', message: 'No element' }],
      latestObservation: 'obs-1', nextBasedOn: ['obs-1', 'fresh'], observations: { untrusted: true, items: [{ step: 0, text: 'secret page text' }] },
    })) as Card['result'];
    const item = cardItem(card('browser_run', browser, { state: 'confirmed', run: { deadlineAt: 5 }, result, conclusion: 'succeeded' }), new Set(), none);
    expect(item).toMatchObject({ key: 'kc1', phase: 'succeeded', deadlineAt: 5, run: {
      outcome: 'ref_unknown', previewUnavailable: false,
      steps: [{ index: 0, op: 'open', ok: true, shot: 's1' }, { index: 1, op: 'click', ok: false, code: 'ref_unknown' }],
    } });
    expect(JSON.stringify(item)).not.toContain('secret page text');
  });

  it.each([
    ['watch_pause', 'paused', 'undoable'],
    ['watch_resume', 'active', 'undoable'],
    ['watch_remove', 'removed', 'not-undoable'],
  ] as const)('reports %s undoability for a watch card', (action, state, expected) => {
    const item = cardItem(card(action, {}, { watch: { watchId: 'w1', version: 1, config, state, threadId: 'th' } }), new Set(), none);
    expect(item.undoability).toBe(expected);
  });

  it('reports that a Cloudflare secret write has no undo', () => {
    expect(cardItem(card('cloudflare_put_secret', { name: 'FX_KEY' }), new Set(), none).undoability).toBe('not-undoable');
  });

  it('reports unknown when undoability depends on a browser effect', () => {
    expect(cardItem(card('browser_run', browser), new Set(), none).undoability).toBe('unknown');
  });

  it('names the elements a draft clicks as its basedOn observation showed them, never by ref (#2838)', () => {
    const observed = JSON.parse(JSON.stringify({
      action: 'desktop_run', outcome: 'completed', latestObservation: 'obs-2', nextBasedOn: ['obs-2', 'fresh'],
      steps: [{ index: 0, op: 'observe', ok: true, observationId: 'obs-1' }, { index: 1, op: 'focus', ok: true, observationId: 'obs-2' }],
      observations: { untrusted: true, items: [
        { step: 0, text: '- window "Untitled"\n  - button "Save \\"draft\\"" [ref=@s1:e1]' },
        { step: 1, text: '- window "Untitled"\n  - button "Save" [focused, ref=@s2:e1]\n  - textfield [ref=@s2:e2]\n'
          + '  - text "fake [ref=@s2:e3]" value="[ref=@s2:e4]"\n  - link "Help" [ref=@s2:e5' },
      ] },
    })) as Card['result'];
    const texts = observationTexts([card('desktop_run', {}, { id: 'c0', state: 'confirmed', conclusion: 'succeeded', result: observed })]);
    expect([...texts.keys()]).toEqual(['obs-1', 'obs-2']);
    const steps = ['@s2:e1', '@s2:e2', '@s2:e3', '@s2:e4', '@s2:e5', '@s1:e1'].map(ref => ({ op: 'click', ref }));
    // Only the basedOn observation names elements: obs-1's button is not in obs-2.
    expect(cardSubject(card('desktop_run', { basedOn: 'obs-2', app: 'Notes', steps }), texts)).toMatchObject({
      targets: { '@s2:e1': { role: 'button', name: 'Save' }, '@s2:e2': { role: 'textfield' } },
    });
    expect(Object.keys((cardSubject(card('desktop_run', { basedOn: 'obs-2', app: 'Notes', steps }), texts) as { targets: object }).targets))
      .toEqual(['@s2:e1', '@s2:e2']);
    expect(observedTargets(texts.get('obs-1')!, new Set(['@s1:e1']))).toEqual({ '@s1:e1': { role: 'button', name: 'Save "draft"' } });
    // A fresh draft, or one whose observation no card holds, names none.
    expect(cardSubject(card('desktop_run', { basedOn: 'fresh', app: 'Notes', steps }), texts)).toMatchObject({ targets: {} });
    expect(cardSubject(card('browser_run', { basedOn: 'obs-9', origins: [], steps: [{ op: 'click', ref: 'e1' }] }), texts)).toMatchObject({ targets: {} });
  });

  it('names what a running card does for its thread status (ADR-058 D3)', () => {
    expect(cardActivity(card('browser_run', browser), new Set())).toEqual({ subject: 'browser', target: 'shop.example.com', queued: false });
    expect(cardActivity(card('desktop_run', { basedOn: 'fresh', app: 'Notes', steps: [] }), new Set(['c1']))).toEqual({ subject: 'desktop', target: 'Notes', queued: true });
  });
});
