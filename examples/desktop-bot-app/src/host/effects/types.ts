/**
 * The types of the external-operations settings, persisted per-Bot site/app grants, live sessions, and Preview
 * records (ADR-058 D1, D3, D4, D6, D7) that the effects bridge domain (`src/bridge/domains/effects.ts`) carries.
 * Pure types: the renderer and the NSH app import them.
 */

/** Per-Bot persisted first-use grants for browser sites and desktop apps (ADR-058 D1). */
export interface EffectsBotGrants {
  /** Granted browser origins (`http://host[:port]` or `https://host[:port]`). */
  readonly sites?: readonly string[];
  /** Granted desktop application names or bundle identifiers. */
  readonly apps?: readonly string[];
}

/** The registered native executables of each backend, absolute paths (ADR-058 D4, D7). Absent: not set up. */
export interface EffectsSettings {
  readonly browser?: {
    /** The native `agent-browser` executable; on Windows the `.exe`, never an npm `.cmd` shim. */
    readonly agentBrowser: string;
    /** The Chrome for Testing executable agent-browser drives. */
    readonly chrome: string;
  };
  readonly desktop?: {
    /** The native `cua-driver` executable; on Windows the `.exe`, never an npm `.cmd` shim. */
    readonly cuaDriver: string;
  };
  /** Per-Bot persisted site and app grants, keyed by Bot id. */
  readonly grants?: Readonly<Record<string, EffectsBotGrants>>;
}

/** `<hostStorageRoot>/host/effects.json`. */
export interface EffectsSettingsFile extends EffectsSettings {
  readonly schemaVersion: 2;
}

/** One settings field, for a refusal that names it. */
export type EffectsSettingsField = 'browser.agentBrowser' | 'browser.chrome' | 'desktop.cuaDriver';

/** Why a registered path is refused (ADR-058 D7). */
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

/** One live session lease (ADR-058 D3, D4). */
export interface EffectsSessionView {
  /** `opening` until the runner answers `ready`. A session that is closing is no longer listed. */
  readonly state: 'opening' | 'ready';
  /** The active tool call id, or null when idle. */
  readonly running: string | null;
  /** Tool call ids waiting behind the active call, oldest first. */
  readonly queued: readonly string[];
  /** Human-readable queue reason shown to waiting threads when Host-wide desktop serialization queues a call. */
  readonly queueReason: string | null;
}

/** One external-effect tool call record for a thread's Preview tab (ADR-058 D6). */
export interface EffectPreviewRecord {
  readonly id: string;
  readonly kind: 'browser' | 'desktop';
  readonly botId: string;
  readonly threadId: string;
  readonly turnId: string;
  readonly tool: string;
  readonly target?: string;
  readonly ok: boolean;
  readonly at: number;
  /** Stored canonical PNG screenshot id (`effects.shot`), when captured and normalized. */
  readonly shot?: string;
}

export interface EffectsView {
  readonly settings: EffectsSettings;
  /** At most one browser session per Bot, by Bot id. */
  readonly browserSessions: Readonly<Record<string, EffectsSessionView>>;
  /** The Host's one desktop session, or null. */
  readonly desktopSession: EffectsSessionView | null;
  /** Recent external-effect action records and screenshot ids, keyed by thread id (ADR-058 D6). */
  readonly threadPreviews: Readonly<Record<string, readonly EffectPreviewRecord[]>>;
}

export type EffectsSaveResult = { readonly ok: true; readonly view: EffectsView } | EffectsPathRefusal;

/** Which session the owner closes from Preview (ADR-058 D3). */
export type CloseSessionParams = { readonly botId: string } | { readonly desktop: true };

/** One canonical screenshot (ADR-058 D6): the runner's PNG, as base64, never decoded by the Host. */
export interface EffectShotView {
  readonly png: string;
  readonly width: number;
  readonly height: number;
}
