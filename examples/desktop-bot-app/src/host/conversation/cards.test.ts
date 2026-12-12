import { describe, expect, it } from 'vitest';
import { PROPOSE_RULE_ACTION, type Card } from '@byok-sdk/bot-collaboration/host-kit';
import { CARD_CANCELLED_BEFORE_START, CONNECTOR_OUTCOME_UNKNOWN } from '@byok-sdk/bot-collaboration/rules';
import type { WatchConfig } from '@byok-sdk/protocol/watch';
import { cardActivity, cardItem, cardPhase, cardSubject, type CardCatalogLabels } from './cards.ts';

const EMPTY_LABELS: CardCatalogLabels = { models: new Map(), tools: new Map(), skills: new Map() };

const card = (action: string, draft: unknown, fields: Partial<Card> = {}): Card =>
  ({ id: 'c1', turnId: 't1', action: { action, summary: 'Do it', draft }, state: 'pending', expiresAt: 9, ...fields }) as Card;
const config: WatchConfig = {
  title: 'EUR above 1.2', source: { id: 'fx-rate', params: { base: 'EUR', quote: 'USD' } }, condition: { op: 'gt', value: 1.2 },
  every: 'release', window: 'source', sustain: 1, cooldown: '1d',
};

describe('confirmation cards (DESIGN.md §26)', () => {
  it('reads each phase from K8 card state', () => {
    const secret = { name: 'DATA_API_KEY' };
    expect(cardPhase(card('cloudflare_put_secret', secret))).toBe('pending');
    expect(cardPhase(card('cloudflare_put_secret', secret, { state: 'rejected' }))).toBe('rejected');
    expect(cardPhase(card('cloudflare_put_secret', secret, { state: 'expired' }))).toBe('expired');
    expect(cardPhase(card('cloudflare_put_secret', secret, { state: 'confirmed' }))).toBe('starting');
    expect(cardPhase(card('cloudflare_put_secret', secret, { state: 'confirmed', run: { deadlineAt: 5 } }))).toBe('running');
    expect(cardPhase(card('cloudflare_put_secret', secret, { state: 'confirmed', run: { deadlineAt: 5 }, result: {}, conclusion: 'succeeded' }))).toBe('succeeded');
    expect(cardPhase(card('cloudflare_put_secret', secret, { state: 'confirmed', error: 'Nothing ran', conclusion: 'failed' }))).toBe('failed');
    expect(cardPhase(card('cloudflare_put_secret', secret, { state: 'confirmed', error: CARD_CANCELLED_BEFORE_START, conclusion: 'failed' }))).toBe('cancelled');
    expect(cardPhase(card('cloudflare_put_secret', secret, {
      state: 'confirmed', run: { deadlineAt: 5 }, error: CONNECTOR_OUTCOME_UNKNOWN, conclusion: 'failed', runEnd: 'cancelled',
    }))).toBe('unknown');
  });

  it('parses each action the Host offers into its subject, and leaves another action as it is', () => {
    expect(cardSubject(card('cloudflare_put_secret', { name: 'FX_KEY' }), EMPTY_LABELS)).toEqual({ kind: 'secret', name: 'FX_KEY' });
    const preview = { value: 1.21, asOf: 1, checkedAt: 2, satisfied: true, nextCheckAt: 3, usage: {} as never };
    expect(cardSubject(card('watch_create', {}, { watch: { watchId: 'w1', version: 1, config, state: 'active', threadId: 'th', preview } }), EMPTY_LABELS)).toEqual({
      kind: 'watch', action: 'watch_create', watchId: 'w1', config, source: { label: expect.any(String), unit: '' }, preview,
    });
    expect(cardSubject(card('send_message', { text: 'hi' }), EMPTY_LABELS)).toEqual({ kind: 'other', action: 'send_message', draft: { text: 'hi' } });
  });

  it('projects a create_bot card into a Bot subject with live catalog labels and id fallbacks (#3021)', () => {
    const draft = {
      name: 'Researcher',
      role: 'Reads papers',
      persona: 'Concise with citations.',
      model: 'claude',
      tools: ['product-read', 'custom-mcp'],
      skills: ['deep-research', 'unknown-skill'],
      autonomy: 'observe',
    };
    const botCard = card('create_bot', draft);
    const labels = {
      models: new Map([['claude', 'Claude Code']]),
      tools: new Map([['product-read', 'Product Data']]),
      skills: new Map([['deep-research', 'Deep Research']]),
    };
    expect(cardSubject(botCard, labels)).toEqual({
      kind: 'bot',
      name: 'Researcher',
      role: 'Reads papers',
      persona: 'Concise with citations.',
      model: { id: 'claude', label: 'Claude Code' },
      tools: [
        { id: 'product-read', label: 'Product Data' },
        { id: 'custom-mcp', label: 'custom-mcp' },
      ],
      skills: [
        { id: 'deep-research', label: 'Deep Research' },
        { id: 'unknown-skill', label: 'unknown-skill' },
      ],
      autonomy: 'observe',
    });
    expect(cardItem(botCard, labels)).toMatchObject({
      key: 'kc1', id: 'c1', phase: 'pending', undoability: 'undoable',
      subject: { kind: 'bot', name: 'Researcher', model: { id: 'claude', label: 'Claude Code' }, autonomy: 'observe' },
    });
    expect(cardActivity(botCard)).toEqual({ subject: 'bot', target: 'Researcher' });
  });

  it.each([
    ['watch_pause', 'paused', 'undoable'],
    ['watch_resume', 'active', 'undoable'],
    ['watch_remove', 'removed', 'not-undoable'],
  ] as const)('reports %s undoability for a watch card', (action, state, expected) => {
    const item = cardItem(card(action, {}, { watch: { watchId: 'w1', version: 1, config, state, threadId: 'th' } }), EMPTY_LABELS);
    expect(item.undoability).toBe(expected);
  });

  it('reports that a Cloudflare secret write has no undo', () => {
    expect(cardItem(card('cloudflare_put_secret', { name: 'FX_KEY' }), EMPTY_LABELS).undoability).toBe('not-undoable');
  });

  it('reports unknown for a generic action', () => {
    expect(cardItem(card('send_message', { text: 'hi' }), EMPTY_LABELS).undoability).toBe('unknown');
  });

  it('projects a card item and its thread activity without closed-draft browser/desktop subjects (ADR-058 D1)', () => {
    const watch = card('watch_create', {}, {
      state: 'confirmed', decidedAt: 4, run: { deadlineAt: 5 },
      watch: { watchId: 'w1', version: 1, config, state: 'active', threadId: 'th' },
    });
    expect(cardItem(watch, EMPTY_LABELS)).toMatchObject({
      key: 'kc1', id: 'c1', phase: 'running', decidedAt: 4, deadlineAt: 5, subject: { kind: 'watch', watchId: 'w1' },
    });
    expect(cardItem(card('send_message', { text: 'hi' }), EMPTY_LABELS).decidedAt).toBeUndefined();
    expect(cardActivity(watch)).toEqual({ subject: 'watch', target: 'EUR above 1.2' });
    expect(cardActivity(card('cloudflare_put_secret', { name: 'FX_KEY' }))).toEqual({ subject: 'secret', target: 'FX_KEY' });
    expect(cardActivity(card('send_message', { text: 'hi' }))).toEqual({ subject: 'other', target: 'send_message' });
  });

  it('projects propose_rule cards and carries confirmedBy / confirmedRuleId on CardItem (ADR-0084)', () => {
    const proposal = card(PROPOSE_RULE_ACTION, { botId: 'writer', action: 'create_bot', reason: 'Confirmed create_bot twice' });
    expect(cardSubject(proposal, EMPTY_LABELS)).toEqual({
      kind: 'rule_proposal', botId: 'writer', action: 'create_bot', reason: 'Confirmed create_bot twice',
    });
    expect(cardItem(proposal, EMPTY_LABELS)).toMatchObject({
      key: 'kc1', id: 'c1', phase: 'pending', undoability: 'undoable',
      subject: { kind: 'rule_proposal', botId: 'writer', action: 'create_bot', reason: 'Confirmed create_bot twice' },
    });
    expect(cardActivity(proposal)).toEqual({ subject: 'rule_proposal', target: 'create_bot' });

    const autoConfirmed = card('cloudflare_put_secret', { name: 'FX_KEY' }, {
      state: 'confirmed', confirmedBy: 'rule', confirmedRuleId: 'rule-42', conclusion: 'succeeded', result: {},
    });
    expect(cardItem(autoConfirmed, EMPTY_LABELS)).toMatchObject({
      phase: 'succeeded', confirmedBy: 'rule', confirmedRuleId: 'rule-42',
    });
  });
});
