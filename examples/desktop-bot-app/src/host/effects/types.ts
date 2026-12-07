/**
 * The types of the external-operations settings and views (ADR-058 D5, D6, D9) that the effects bridge domain
 * (`src/bridge/domains/effects.ts`) carries. Pure types: the renderer and the NSH app import them.
 */

/** The two kinds of external operations, each with its own switch. */
export type EffectsBackend = 'browser' | 'desktop';

/**
 * The owner's switches (ADR-058 D7): whether Bots may use the browser and the computer on this device. Both start on;
 * turning one off is the only setting. The programs behind them are the Host's own business (`tools.ts`).
 */
export interface EffectsSettings {
  readonly browser: boolean;
  readonly desktop: boolean;
}

/** `<hostStorageRoot>/host/external-operations.json`. */
export interface EffectsSettingsFile extends EffectsSettings {
  readonly schemaVersion: 1;
}

/**
 * Where a kind's programs stand: `off` while its switch is off; `missing` before the first install starts; `installing`
 * while the Host downloads them; `ready`; `failed` when the last install failed (a retry or the next card tries again);
 * `unsupported` on a platform the programs are not published for.
 */
export type ToolState = 'off' | 'missing' | 'installing' | 'ready' | 'failed' | 'unsupported';

/** One live session lease (ADR-058 D5). */
export interface EffectsSessionView {
  /** `opening` until the runner answers `ready`. A session that is closing is no longer listed. */
  readonly state: 'opening' | 'ready';
  /** The card the session runs now, by card id. */
  readonly running: string | null;
  /** Cards waiting behind it, by card id, oldest first. */
  readonly queued: readonly string[];
  /** The latest observation id, which the next card may name as `basedOn`; null before the first one. */
  readonly latestObservation: string | null;
}

export interface EffectsView {
  readonly settings: EffectsSettings;
  /** Each kind's programs, `off` while its switch is off. */
  readonly tools: Readonly<Record<EffectsBackend, ToolState>>;
  /** At most one browser session per Bot, by Bot id. */
  readonly browserSessions: Readonly<Record<string, EffectsSessionView>>;
  /** The Host's one desktop session, or null. */
  readonly desktopSession: EffectsSessionView | null;
}

/** `effects.setEnabled`: one switch. */
export interface SetEnabledParams {
  readonly backend: EffectsBackend;
  readonly enabled: boolean;
}

/** Which session the owner closes from Preview (ADR-058 D5). */
export type CloseSessionParams = { readonly botId: string } | { readonly desktop: true };

/** One canonical screenshot (ADR-058 D8): the runner's PNG, as base64, never decoded by the Host. */
export interface EffectShotView {
  readonly png: string;
  readonly width: number;
  readonly height: number;
}
