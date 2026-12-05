/**
 * The types of the external-operations settings and views (ADR-058 D5, D6, D9) that the effects bridge domain
 * (`src/bridge/domains/effects.ts`) carries. Pure types: the renderer and the NSH app import them.
 */

/** The registered native executables of each backend, absolute paths (ADR-058 D9). Absent: the backend is not set up. */
export interface EffectsSettings {
  readonly browser?: {
    /** The native `agent-browser` executable; on Windows the `.exe`, never an npm `.cmd` shim. */
    readonly agentBrowser: string;
    /** The Chrome for Testing executable agent-browser drives. */
    readonly chrome: string;
  };
  readonly desktop?: {
    /** The native `agent-desktop` executable. */
    readonly agentDesktop: string;
  };
}

/** `<hostStorageRoot>/host/effects.json`. */
export interface EffectsSettingsFile extends EffectsSettings {
  readonly schemaVersion: 1;
}

/** One settings field, for a refusal that names it. */
export type EffectsSettingsField = 'browser.agentBrowser' | 'browser.chrome' | 'desktop.agentDesktop';

/** Why a registered path is refused (ADR-058 D9). */
export type EffectsPathRefusalCode =
  | 'effects_path_not_absolute'
  | 'effects_path_not_exe'
  | 'effects_path_missing'
  | 'effects_path_not_file'
  | 'effects_path_not_executable';

export interface EffectsPathRefusal {
  readonly ok: false;
  readonly code: EffectsPathRefusalCode;
  readonly field: EffectsSettingsField;
  readonly message: string;
}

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
  /** At most one browser session per Bot, by Bot id. */
  readonly browserSessions: Readonly<Record<string, EffectsSessionView>>;
  /** The Host's one desktop session, or null. */
  readonly desktopSession: EffectsSessionView | null;
}

export type EffectsSaveResult = { readonly ok: true; readonly view: EffectsView } | EffectsPathRefusal;

/** Which session the owner closes from Preview (ADR-058 D5). */
export type CloseSessionParams = { readonly botId: string } | { readonly desktop: true };

/** One canonical screenshot (ADR-058 D8): the runner's PNG, as base64, never decoded by the Host. */
export interface EffectShotView {
  readonly png: string;
  readonly width: number;
  readonly height: number;
}
