/**
 * The confirmation cards of a thread as the owner sees them (ADR-058 D2, D3; ADR-059 D9; DESIGN.md §26). K8 holds every
 * card; this file only reads a card into its phase and its subject, already parsed, so the renderer never parses a draft
 * or a result. The Host knows each action it offers: `browser_run` and `desktop_run` (src/effects/protocol.ts), K8's
 * `watch_*` branches and `cloudflare_put_secret`. An action it does not know shows as `other`. The view types are in
 * `card-types.ts`, which the renderer reads.
 */
import type { Card } from '@byok-sdk/bot-collaboration/host-kit';
import { CARD_CANCELLED_BEFORE_START } from '@byok-sdk/bot-collaboration/rules';
import { WATCH_ACTIONS, type WatchAction } from '@byok-sdk/protocol/watch';
import type { JsonValue as Json } from '@byok-sdk/core';
import {
  BROWSER_RUN, DESKTOP_RUN, RUN_FAILURE_CODES, type BrowserRunDraft, type DesktopRunDraft, type RunFailureCode,
} from '../../effects/protocol.ts';
import { WATCH_CATALOG } from '../../watch/sources.ts';
import { CLOUDFLARE_PUT_SECRET } from '../watch/service.ts';
import type { CardActivity, CardItem, CardPhase, CardSubject, EffectRunView } from './card-types.ts';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isWatchAction = (action: string): action is WatchAction => (WATCH_ACTIONS as readonly string[]).includes(action);
const FAILURE_CODES: ReadonlySet<string> = new Set(RUN_FAILURE_CODES);

/** The subject of a card, from the action the Host offered. K8 checked the draft against that action's frozen schema. */
export function cardSubject(card: Card): CardSubject {
  const { action, draft } = card.action;
  if (action === BROWSER_RUN) return { kind: 'browser', draft: draft as unknown as BrowserRunDraft };
  if (action === DESKTOP_RUN) return { kind: 'desktop', draft: draft as unknown as DesktopRunDraft };
  if (isWatchAction(action) && card.watch) {
    const source = WATCH_CATALOG.find(entry => entry.id === card.watch!.config.source.id);
    return {
      kind: 'watch', action, watchId: card.watch.watchId, config: card.watch.config,
      ...(source ? { source: { label: source.label, unit: source.unit } } : {}),
      ...(card.watch.preview ? { preview: card.watch.preview } : {}),
    };
  }
  if (action === CLOUDFLARE_PUT_SECRET && isRecord(draft) && typeof draft.name === 'string') return { kind: 'secret', name: draft.name };
  return { kind: 'other', action, draft: draft as Json };
}

/** A card's phase. `queued` holds the card ids that wait behind another card of their session. */
export function cardPhase(card: Card, queued: ReadonlySet<string>): CardPhase {
  if (card.state !== 'confirmed') return card.state;
  if (card.conclusion === 'succeeded') return 'succeeded';
  if (card.runEnd !== undefined) return 'unknown';
  if (card.error === CARD_CANCELLED_BEFORE_START) return 'cancelled';
  if (card.error !== undefined || card.conclusion === 'failed') return 'failed';
  if (!card.run) return 'starting';
  return queued.has(card.id) ? 'queued' : 'running';
}

/** The run of a settled browser or desktop card: the result `settleOf` (src/host/effects/report.ts) wrote. */
export function effectRun(card: Card): EffectRunView | undefined {
  if ((card.action.action !== BROWSER_RUN && card.action.action !== DESKTOP_RUN) || !isRecord(card.result)) return undefined;
  const { outcome, steps, previewUnavailable } = card.result;
  if ((outcome !== 'completed' && !(typeof outcome === 'string' && FAILURE_CODES.has(outcome))) || !Array.isArray(steps)) return undefined;
  return {
    outcome: outcome as EffectRunView['outcome'],
    steps: (steps as unknown[]).flatMap(step => isRecord(step) ? [{
      index: Number(step.index), op: String(step.op), ok: step.ok === true,
      ...(typeof step.code === 'string' && FAILURE_CODES.has(step.code) ? { code: step.code as RunFailureCode } : {}),
      ...(typeof step.shot === 'string' ? { shot: step.shot } : {}),
    }] : []),
    previewUnavailable: previewUnavailable === true,
  };
}

/** One card as its thread shows it, without its placement (the view folds it with its Turn). */
export function cardItem(card: Card, queued: ReadonlySet<string>): Omit<CardItem, 'folded'> {
  const run = effectRun(card);
  return {
    kind: 'card', key: `k${card.id}`, id: card.id, subject: cardSubject(card), summary: card.action.summary,
    phase: cardPhase(card, queued), expiresAt: card.expiresAt,
    ...(card.run ? { deadlineAt: card.run.deadlineAt } : {}),
    ...(run ? { run } : {}),
    ...(card.error === undefined ? {} : { error: card.error }),
    ...(card.runEnd === undefined ? {} : { runEnd: card.runEnd }),
  };
}

export function cardActivity(card: Card, queued: ReadonlySet<string>): CardActivity {
  const subject = cardSubject(card);
  const target = subject.kind === 'browser' ? hostOf(subject.draft.origins[0] ?? '')
    : subject.kind === 'desktop' ? subject.draft.app
      : subject.kind === 'watch' ? subject.config.title
        : subject.kind === 'secret' ? subject.name : subject.action;
  return { subject: subject.kind, target, queued: queued.has(card.id) };
}

const hostOf = (origin: string): string => {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
};
