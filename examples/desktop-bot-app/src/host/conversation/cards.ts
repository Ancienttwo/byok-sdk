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
  BASED_ON_FRESH, BROWSER_RUN, DESKTOP_RUN, RUN_FAILURE_CODES, type BrowserRunDraft, type BrowserStep, type DesktopRunDraft,
  type DesktopStep, type RunFailureCode,
} from '../../effects/protocol.ts';
import { WATCH_CATALOG } from '../../watch/sources.ts';
import { CLOUDFLARE_PUT_SECRET } from '../watch/service.ts';
import type { CardActivity, CardItem, CardPhase, CardSubject, EffectRunView, StepTarget, StepTargets } from './card-types.ts';
import type { Undoability } from '../task-links.ts';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isWatchAction = (action: string): action is WatchAction => (WATCH_ACTIONS as readonly string[]).includes(action);
const FAILURE_CODES: ReadonlySet<string> = new Set(RUN_FAILURE_CODES);

/** The observation text of every settled browser or desktop run step, by observation id: what `settleOf` stored for the Bot. */
export type ObservationTexts = ReadonlyMap<string, string>;

/**
 * The observations the Host's cards hold, by observation id. A run's result (`settleOf`, src/host/effects/report.ts)
 * names each step's observation id and carries the bounded text of each step's observation; a later card's `basedOn` is
 * one of those ids. The cards of every Bot and thread count: the desktop session is the Host's one session.
 */
export function observationTexts(cards: Iterable<Card>): ObservationTexts {
  const texts = new Map<string, string>();
  for (const card of cards) {
    if ((card.action.action !== BROWSER_RUN && card.action.action !== DESKTOP_RUN) || !isRecord(card.result)) continue;
    const { steps, observations } = card.result;
    if (!Array.isArray(steps) || !isRecord(observations) || !Array.isArray(observations.items)) continue;
    const byStep = new Map<number, string>();
    for (const item of observations.items) {
      if (isRecord(item) && typeof item.step === 'number' && typeof item.text === 'string') byStep.set(item.step, item.text);
    }
    for (const step of steps) {
      if (!isRecord(step) || typeof step.observationId !== 'string' || typeof step.index !== 'number') continue;
      const text = byStep.get(step.index);
      if (text !== undefined) texts.set(step.observationId, text);
    }
  }
  return texts;
}

/** A quoted label as both backends print it (`"Save \\"draft\\""`), unquoted. */
const unquote = (quoted: string): string => quoted.slice(1, -1).replace(/\\(.)/g, '$1');
/** `- role "name" …`: the start of one node line of an observation (src/effects/runner/desktop.ts `renderTree`, agent-browser). */
const NODE_LINE = /^\s*- (\S+)(?: ("(?:[^"\\]|\\.)*"))?(.*)$/;
const QUOTED = /"(?:[^"\\]|\\.)*"/g;
/** The ref in a node's bracketed attributes (`[ref=e3]`, `[checked=false, ref=@s1:e2]`), as `visibleRefs` reads it. */
const REF_ATTRIBUTE = /ref=([^\s,\]]+)(?=[\],])/g;

/**
 * What the observation `text` showed of each of `refs`: the role and name on the node line that carries the ref. The
 * rest of the line is read with its quoted values removed, so a label that contains `ref=` names nothing.
 */
export function observedTargets(text: string, refs: ReadonlySet<string>): StepTargets {
  const targets: Record<string, StepTarget> = {};
  if (refs.size === 0) return targets;
  for (const line of text.split('\n')) {
    const node = NODE_LINE.exec(line);
    if (!node) continue;
    const [, role, quoted, rest] = node;
    for (const [, ref] of (rest ?? '').replace(QUOTED, '').matchAll(REF_ATTRIBUTE)) {
      if (!refs.has(ref!) || Object.hasOwn(targets, ref!)) continue;
      const name = quoted === undefined ? '' : unquote(quoted).trim();
      targets[ref!] = { role: role!, ...(name === '' ? {} : { name }) };
    }
  }
  return targets;
}

/**
 * The elements a draft's steps name, as its `basedOn` observation showed them: the observation the Bot read when it wrote
 * the draft, and the one whose refs the runner lets the card use first. A `fresh` draft, or one whose observation no card
 * holds, names none, and its steps then read without one.
 */
function draftTargets(draft: { readonly basedOn: string; readonly steps: readonly (BrowserStep | DesktopStep)[] }, observations: ObservationTexts): StepTargets {
  const text = draft.basedOn === BASED_ON_FRESH ? undefined : observations.get(draft.basedOn);
  if (text === undefined) return {};
  return observedTargets(text, new Set(draft.steps.flatMap(step => 'ref' in step ? [step.ref] : [])));
}

/**
 * The subject of a card, from the action the Host offered. K8 checked the draft against that action's frozen schema.
 * `observations` names the elements of a browser or desktop draft (#2838).
 */
export function cardSubject(card: Card, observations: ObservationTexts): CardSubject {
  const { action, draft } = card.action;
  if (action === BROWSER_RUN) {
    const parsed = draft as unknown as BrowserRunDraft;
    return { kind: 'browser', draft: parsed, targets: draftTargets(parsed, observations) };
  }
  if (action === DESKTOP_RUN) {
    const parsed = draft as unknown as DesktopRunDraft;
    return { kind: 'desktop', draft: parsed, targets: draftTargets(parsed, observations) };
  }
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

function undoability(subject: CardSubject): Undoability {
  if (subject.kind === 'secret') return 'not-undoable';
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
export function cardItem(card: Card, queued: ReadonlySet<string>, observations: ObservationTexts): Omit<CardItem, 'folded'> {
  const run = effectRun(card);
  const subject = cardSubject(card, observations);
  return {
    kind: 'card', key: `k${card.id}`, id: card.id, subject, undoability: undoability(subject), summary: card.action.summary,
    phase: cardPhase(card, queued), expiresAt: card.expiresAt,
    ...(card.run ? { deadlineAt: card.run.deadlineAt } : {}),
    ...(run ? { run } : {}),
    ...(card.error === undefined ? {} : { error: card.error }),
    ...(card.runEnd === undefined ? {} : { runEnd: card.runEnd }),
  };
}

const NO_OBSERVATIONS: ObservationTexts = new Map();

export function cardActivity(card: Card, queued: ReadonlySet<string>): CardActivity {
  // The thread status names the site or app only, never an element.
  const subject = cardSubject(card, NO_OBSERVATIONS);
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
