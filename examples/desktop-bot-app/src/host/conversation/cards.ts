/**
 * The confirmation cards of a thread as the owner sees them (ADR-058 D2; ADR-059 D9; DESIGN.md §26). K8 holds every
 * card; this file only reads a card into its phase and its subject, already parsed, so the renderer never parses a draft
 * or a result. The Host knows each action it offers: K8's `watch_*` branches, `cloudflare_put_secret`, and `create_bot`.
 * An action it does not know shows as `other`. The view types are in `card-types.ts`, which the renderer reads.
 */
import { PROPOSE_RULE_ACTION, type Card, type ProposeRuleDraft } from '@byok-sdk/bot-collaboration/host-kit';
import { CARD_CANCELLED_BEFORE_START } from '@byok-sdk/bot-collaboration/rules';
import { WATCH_ACTIONS, type WatchAction } from '@byok-sdk/protocol/watch';
import type { JsonValue as Json } from '@byok-sdk/core';
import { WATCH_CATALOG } from '../../watch/sources.ts';
import { CLOUDFLARE_PUT_SECRET } from '../watch/service.ts';
import type { CardActivity, CardItem, CardLabelledId, CardPhase, CardSubject } from './card-types.ts';
import type { CreateBotDraft } from './create-bot.ts';
import { CREATE_BOT_ACTION } from './create-bot-guidance.ts';
import type { Undoability } from '../task-links.ts';

/** Live catalog labels used to project a `create_bot` card into display-ready `{ id, label }` entries. */
export interface CardCatalogLabels {
  readonly models: ReadonlyMap<string, string>;
  readonly tools: ReadonlyMap<string, string>;
  readonly skills: ReadonlyMap<string, string>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isWatchAction = (action: string): action is WatchAction => (WATCH_ACTIONS as readonly string[]).includes(action);

// A historical card can outlive a removed keys profile, toolset or skill, so fall back to its raw id when absent.
const labelOf = (map: ReadonlyMap<string, string>, id: string): CardLabelledId => ({ id, label: map.get(id) ?? id });

/**
 * The subject of a card, from the action the Host offered. K8 checked the draft against that action's frozen schema.
 */
export function cardSubject(card: Card, labels: CardCatalogLabels): CardSubject {
  const { action, draft } = card.action;
  if (isWatchAction(action) && card.watch) {
    const source = WATCH_CATALOG.find(entry => entry.id === card.watch!.config.source.id);
    return {
      kind: 'watch', action, watchId: card.watch.watchId, config: card.watch.config,
      ...(source ? { source: { label: source.label, unit: source.unit } } : {}),
      ...(card.watch.preview ? { preview: card.watch.preview } : {}),
    };
  }
  if (action === CREATE_BOT_ACTION) {
    const parsed = draft as unknown as CreateBotDraft;
    return {
      kind: 'bot',
      name: parsed.name,
      role: parsed.role,
      persona: parsed.persona,
      model: labelOf(labels.models, parsed.model),
      tools: parsed.tools.map(id => labelOf(labels.tools, id)),
      skills: parsed.skills.map(id => labelOf(labels.skills, id)),
      autonomy: parsed.autonomy,
    };
  }
  if (action === PROPOSE_RULE_ACTION) {
    const parsed = draft as unknown as ProposeRuleDraft;
    return { kind: 'rule_proposal', botId: parsed.botId, action: parsed.action, reason: parsed.reason };
  }
  if (action === CLOUDFLARE_PUT_SECRET && isRecord(draft) && typeof draft.name === 'string') return { kind: 'secret', name: draft.name };
  return { kind: 'other', action, draft: draft as Json };
}

/** A card's phase from K8's card state. */
export function cardPhase(card: Card): CardPhase {
  if (card.state !== 'confirmed') return card.state;
  if (card.conclusion === 'succeeded') return 'succeeded';
  if (card.runEnd !== undefined) return 'unknown';
  if (card.error === CARD_CANCELLED_BEFORE_START) return 'cancelled';
  if (card.error !== undefined || card.conclusion === 'failed') return 'failed';
  if (!card.run) return 'starting';
  return 'running';
}

function undoability(subject: CardSubject): Undoability {
  if (subject.kind === 'secret') return 'not-undoable';
  // A created Bot can be archived afterwards; a standing rule can be removed afterwards.
  if (subject.kind === 'bot' || subject.kind === 'rule_proposal') return 'undoable';
  if (subject.kind === 'watch') {
    switch (subject.action) {
      case 'watch_pause':
      case 'watch_resume': return 'undoable';
      case 'watch_remove': return 'not-undoable';
    }
  }
  return 'unknown';
}

/** One card as its thread shows it, without its placement (the view folds it with its Turn). */
export function cardItem(card: Card, labels: CardCatalogLabels): Omit<CardItem, 'folded'> {
  const subject = cardSubject(card, labels);
  return {
    kind: 'card', key: `k${card.id}`, id: card.id, subject, undoability: undoability(subject), summary: card.action.summary,
    phase: cardPhase(card), expiresAt: card.expiresAt,
    ...(card.decidedAt === undefined ? {} : { decidedAt: card.decidedAt }),
    ...(card.run ? { deadlineAt: card.run.deadlineAt } : {}),
    ...(card.error === undefined ? {} : { error: card.error }),
    ...(card.runEnd === undefined ? {} : { runEnd: card.runEnd }),
    ...(card.confirmedBy === undefined ? {} : { confirmedBy: card.confirmedBy }),
    ...(card.confirmedRuleId === undefined ? {} : { confirmedRuleId: card.confirmedRuleId }),
  };
}

export function cardActivity(card: Card): CardActivity {
  const { action, draft } = card.action;
  if (isWatchAction(action) && card.watch) return { subject: 'watch', target: card.watch.config.title };
  if (action === CREATE_BOT_ACTION) return { subject: 'bot', target: (draft as unknown as CreateBotDraft).name };
  if (action === PROPOSE_RULE_ACTION) return { subject: 'rule_proposal', target: (draft as unknown as ProposeRuleDraft).action };
  if (action === CLOUDFLARE_PUT_SECRET && isRecord(draft) && typeof draft.name === 'string') return { subject: 'secret', target: draft.name };
  return { subject: 'other', target: action };
}
