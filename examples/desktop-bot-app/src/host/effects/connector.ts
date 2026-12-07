/**
 * The Host's card connector (ADR-058 D4): `start` takes a confirmed `browser_run` or `desktop_run` card over within K8's
 * start timeout and queues it on its session without awaiting the run; the run's end settles the card with K8's
 * `settleCard`. The connector never retries a card: K8 calls `start` at most once.
 */
import type { BotOptions } from '@byok-sdk/bot-collaboration';
import type { CardStart } from '@byok-sdk/bot-collaboration/host-kit';
import type { Json } from '@byok-sdk/server/execution-core';
import { validateBrowserDraft, validateDesktopDraft } from '../../effects/draft.ts';
import { BROWSER_RUN, DESKTOP_RUN, type BrowserRunDraft, type DesktopRunDraft } from '../../effects/protocol.ts';
import { isRecord } from '../settings/mcp-store.ts';
import type { EffectShot, EffectShotOwner } from '../store/types.ts';
import { basedOnChoices } from './offer.ts';
import { reportShots, settleOf } from './report.ts';
import type { EffectSessions, RunJob, SessionKey } from './sessions.ts';
import type { EffectsBackend } from './types.ts';

/** K8's side of the connector, bound after K8 exists. */
export interface CardPort {
  /** The Bot and Turn of a card, or undefined when K8 has no such card or its Bot is archived. */
  owner(cardId: string): { readonly botId: string; readonly turnId: string } | undefined;
  /** K8 `settleCard`. A refusal (`card_not_running`: cancelled, past its deadline) needs nothing more. */
  settle(cardId: string, outcome: { result: Json } | { error: string }): Promise<unknown>;
}

export interface ConnectorDependencies {
  readonly sessions: EffectSessions;
  /** Whether the owner's switch for this kind is on. */
  enabled(kind: EffectsBackend): boolean;
  /** Resolves once the kind's programs are installed, installing them first when needed (`EffectsTools.ensure`). */
  ensure(kind: EffectsBackend): Promise<unknown>;
  /** Aborts when the owner turns the kind off; a card confirmed before that never starts afterwards, even once turned on again. */
  turnedOff(kind: EffectsBackend): AbortSignal;
  recordShots(owner: EffectShotOwner, shots: readonly EffectShot[]): string[];
  /**
   * True once the Host closes. A run that ends then is not settled: its card stays running, and the next Host start ends
   * it with the unknown outcome (K8 `restart`), which is what a run cut by the Host's close is.
   */
  closed(): boolean;
  /** A card settled. */
  changed(): void;
}

/** The draft K8 checked against the frozen schema; the runner checks it again and refuses it as `invalid_draft`. */
function job(card: CardStart, signal: AbortSignal): RunJob {
  if (!isRecord(card.draft) || typeof card.draft.basedOn !== 'string') throw new Error(`Card ${card.id} has no basedOn`);
  return card.action === BROWSER_RUN
    ? { runId: card.id, signal, action: BROWSER_RUN, draft: card.draft as unknown as BrowserRunDraft }
    : { runId: card.id, signal, action: DESKTOP_RUN, draft: card.draft as unknown as DesktopRunDraft };
}

/**
 * `work`, or `'off'` once `off` aborts first. The listener on `off` goes away as soon as either side ends: `off` lives
 * as long as the kind stays on, so a listener left behind by each finished card would pile up.
 */
export function untilTurnedOff<T>(work: Promise<T>, off: AbortSignal): Promise<T | 'off'> {
  if (off.aborted) return Promise.resolve('off');
  return new Promise<T | 'off'>((resolve, reject) => {
    const onOff = () => resolve('off');
    off.addEventListener('abort', onOff, { once: true });
    work.then(resolve, reject).finally(() => off.removeEventListener('abort', onOff));
  });
}

export function effectsConnector(deps: ConnectorDependencies, port: CardPort): BotOptions['connector'] {
  return {
    validateDraft(action, draft) {
      // K8 matched the draft to this action's frozen schema before calling the connector.
      const problem = action === BROWSER_RUN ? validateBrowserDraft(draft as unknown as BrowserRunDraft)
        : action === DESKTOP_RUN ? validateDesktopDraft(draft as unknown as DesktopRunDraft)
        : undefined;
      if (problem !== undefined) return `invalid_draft: ${problem.message}`;
    },
    async start(card, signal) {
      if (card.action !== BROWSER_RUN && card.action !== DESKTOP_RUN) throw new Error(`This Host has no connector for ${card.action}`);
      const owner = port.owner(card.id);
      if (!owner) throw new Error(`Card ${card.id} belongs to no active Bot`);
      const kind: EffectsBackend = card.action === BROWSER_RUN ? 'browser' : 'desktop';
      if (!deps.enabled(kind)) throw new Error(`${kind === 'browser' ? 'Browser' : 'Computer'} use is turned off on this device`);
      const run = job(card, signal);
      const key: SessionKey = run.action === BROWSER_RUN ? { kind: 'browser', botId: owner.botId } : { kind: 'desktop' };
      // The first card after a fresh install waits for the programs here. A failed install settles the card as failed;
      // the kind turned off while it waits settles it as not run, and nothing starts.
      const off = deps.turnedOff(kind);
      const ready = untilTurnedOff(deps.ensure(kind).then(() => 'installed' as const), off).then(async state => {
        if (deps.closed()) return false;
        if (state === 'off' || off.aborted || !deps.enabled(kind)) {
          await port.settle(card.id, { error: `Nothing ran: ${kind === 'browser' ? 'Browser' : 'Computer'} use was turned off` });
          deps.changed();
          return false;
        }
        return true;
      }, async (error: unknown) => {
        if (deps.closed()) return false;
        await port.settle(card.id, { error: `tools_unavailable: ${error instanceof Error ? error.message : String(error)}` });
        deps.changed();
        return false;
      });
      void ready.then(async installed => {
        if (!installed || deps.closed()) return;
        const outcome = await deps.sessions.run(key, run);
        if (deps.closed()) return;
        const shots = new Map<number, string>();
        let previewUnavailable = false;
        if (outcome.kind === 'report') {
          const stored = reportShots(outcome.report);
          // The screenshots are the owner's Preview only. A failed write loses them, never the run's result: the card still
          // settles once with the report, its steps name no screenshot, and the result says the Preview is unavailable.
          try {
            deps.recordShots({ ...owner, cardId: card.id }, stored).forEach((id, index) => shots.set(stored[index]!.step, id));
          } catch (error) {
            previewUnavailable = stored.length > 0;
            console.error(`The screenshots of external operation card ${card.id} could not be stored:`, error);
          }
        }
        await port.settle(card.id, settleOf(run.action, outcome, shots, basedOnChoices(deps.sessions.latestObservation(key)), previewUnavailable));
        deps.changed();
      }).catch((error: unknown) => {
        console.error(`External operation card ${card.id} could not settle:`, error);
      });
    },
  };
}
