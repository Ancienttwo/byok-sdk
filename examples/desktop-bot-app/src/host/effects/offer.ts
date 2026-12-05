/**
 * The external operations K8 offers a Bot Turn (ADR-058 D1, D2): `browser_run` when the browser backend is registered,
 * `desktop_run` when the desktop backend is. The Conversation adds `confirmable_action` to the Turn's actions only when
 * one of them is. The closed drafts come from `src/effects/protocol.ts`; per Bot, the Host narrows each draft's `basedOn`
 * to its session's latest observation and `fresh` when the Turn freezes.
 */
import type { ConfirmableSpec, DraftChoices } from '@byok-sdk/bot-collaboration/host-kit';
import {
  BASED_ON_FRESH, BROWSER_RUN, browserRunDraft, DESKTOP_RUN, desktopRunDraft, EFFECT_RUN_DEADLINE_MS,
} from '../../effects/protocol.ts';
import type { SessionKey } from './sessions.ts';
import type { EffectsSettings } from './types.ts';

export interface EffectsOffer {
  /** The registered external operations, for Turns frozen from now on. */
  confirmable(): ConfirmableSpec[];
  /** The `basedOn` values of one Bot's Turn, for each offered branch (K8 `draftChoices`). */
  choices(botId: string): DraftChoices;
}

/** `[latest, 'fresh']` while the session has an observation, `['fresh']` otherwise (ADR-058 D2). */
export const basedOnChoices = (latest: string | null): [string, ...string[]] => latest === null ? [BASED_ON_FRESH] : [latest, BASED_ON_FRESH];

export function effectsOffer(source: {
  settings(): EffectsSettings;
  latestObservation(key: SessionKey): string | null;
}): EffectsOffer {
  const offered = () => {
    const settings = source.settings();
    return { browser: settings.browser !== undefined, desktop: settings.desktop !== undefined };
  };
  return {
    confirmable() {
      const { browser, desktop } = offered();
      return [
        ...(browser ? [{ action: BROWSER_RUN, draft: browserRunDraft(), runDeadlineMs: EFFECT_RUN_DEADLINE_MS }] : []),
        ...(desktop ? [{ action: DESKTOP_RUN, draft: desktopRunDraft(), runDeadlineMs: EFFECT_RUN_DEADLINE_MS }] : []),
      ];
    },
    choices(botId) {
      const { browser, desktop } = offered();
      return {
        ...(browser ? { [BROWSER_RUN]: { basedOn: basedOnChoices(source.latestObservation({ kind: 'browser', botId })) } } : {}),
        ...(desktop ? { [DESKTOP_RUN]: { basedOn: basedOnChoices(source.latestObservation({ kind: 'desktop' })) } } : {}),
      };
    },
  };
}
