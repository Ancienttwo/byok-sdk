/**
 * The view types of a thread's confirmation cards (DESIGN.md §26): what `board.view` carries to the renderer. Pure
 * types; `cards.ts` builds them from K8's cards.
 */
import type { WatchCard } from '@byok-sdk/bot-collaboration/host-kit';
import type { CardRunEnd } from '@byok-sdk/bot-collaboration/rules';
import type { WatchAction, WatchConfig } from '@byok-sdk/protocol/watch';
import type { JsonValue as Json } from '@byok-sdk/core';
import type { BrowserRunDraft, DesktopRunDraft, RunFailureCode } from '../../effects/protocol.ts';
import type { Undoability } from '../task-links.ts';

/**
 * Where a card is. `queued`: a confirmed browser or desktop card waits behind another card of the same session (ADR-058
 * D6). `stopped`: the owner stopped a card that had started, so its outcome is unknown; `unknown` is the same for its
 * deadline, a Host restart or a start that outlasted its timeout (`runEnd` says which). `cancelled`: stopped before
 * anything ran.
 */
export type CardPhase =
  | 'pending' | 'rejected' | 'expired' | 'starting' | 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'unknown';

/** A watch change (ADR-059 D9): the watch it names and, for a create or update, the configuration and its dry run. */
export interface WatchSubject {
  readonly kind: 'watch';
  readonly action: WatchAction;
  readonly watchId: string;
  readonly config: WatchConfig;
  /** The catalog's label and unit of the watch's source; absent when this build's catalog lacks the source. */
  readonly source?: { readonly label: string; readonly unit: string };
  readonly preview?: NonNullable<WatchCard['preview']>;
}

/**
 * An element a draft's step names by ref, as the card's `basedOn` observation showed it to the Bot: its role and its
 * accessible name, in the page's or app's own words. The card shows these, never the ref (#2838).
 */
export interface StepTarget {
  readonly role: string;
  readonly name?: string;
}

/** The elements a draft's refs name, by ref. A ref its `basedOn` observation did not show has no entry. */
export type StepTargets = Readonly<Record<string, StepTarget>>;

/** What a card would do, parsed from its draft by the action the Host offered. */
export type CardSubject =
  | { readonly kind: 'browser'; readonly draft: BrowserRunDraft; readonly targets: StepTargets }
  | { readonly kind: 'desktop'; readonly draft: DesktopRunDraft; readonly targets: StepTargets }
  | WatchSubject
  /** `cloudflare_put_secret`: the data key's name, never its value (ADR-058 D7). */
  | { readonly kind: 'secret'; readonly name: string }
  | { readonly kind: 'other'; readonly action: string; readonly draft: Json };

/** One step of a settled browser or desktop run, as the runner logged it (ADR-058 D5). */
export interface EffectStepView {
  readonly index: number;
  readonly op: string;
  readonly ok: boolean;
  readonly code?: RunFailureCode;
  /** The stored screenshot after this step (`effects.shot`), when there is one. */
  readonly shot?: string;
}

/** A settled browser or desktop run: its outcome and its step log. The observations are the model's, never shown. */
export interface EffectRunView {
  readonly outcome: 'completed' | RunFailureCode;
  readonly steps: readonly EffectStepView[];
  /** The screenshots could not be stored: the steps name none (ADR-058 D8). */
  readonly previewUnavailable: boolean;
}

/** A card of the thread, after the reply of the Turn that proposed it (`k<cardId>`). */
export interface CardItem {
  readonly kind: 'card';
  readonly key: string;
  /** K8's card id: `thread.decideCard` and `thread.cancelCard` take it. */
  readonly id: string;
  readonly folded: boolean;
  readonly subject: CardSubject;
  /** Whether the Host knows an inverse for the approved effect. */
  readonly undoability?: Undoability;
  /** The model's one-line summary of the card. The Bot's words, never the Host's: the subject is what runs. */
  readonly summary: string;
  readonly phase: CardPhase;
  /** When a pending card expires, epoch ms. */
  readonly expiresAt: number;
  /** When a started card's outcome becomes unknown, epoch ms. */
  readonly deadlineAt?: number;
  /** A settled browser or desktop card's run. */
  readonly run?: EffectRunView;
  /** Why a card failed, as K8 or the connector wrote it (English, for Technical details). */
  readonly error?: string;
  /** Why a started card's outcome is unknown. */
  readonly runEnd?: CardRunEnd;
}

/** The words a running card's thread status needs (ADR-058 D3): what runs and where. */
export interface CardActivity {
  readonly subject: CardSubject['kind'];
  /** The first allowed site (browser), the app (desktop), the watch title, the data key's name, or the action. */
  readonly target: string;
  /** It waits behind another card of its session (ADR-058 D6). */
  readonly queued: boolean;
}

