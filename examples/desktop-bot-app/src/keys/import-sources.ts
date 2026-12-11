/**
 * Setups an owner already has elsewhere, offered as one-time imports into the keys store (ADR-0071). Types only: the
 * custody child reads cc-switch (`src/custody/cc-switch.ts`), the Host finds Magpie (`src/host/keys/magpie.ts`), and
 * no value here is ever a key.
 */

/** The cc-switch AIs an import reads: Claude Code's providers speak Anthropic, Codex's speak OpenAI. */
export type CcSwitchApp = 'claude' | 'codex';

/** One cc-switch provider, secret-free. */
export interface CcSwitchProvider {
  readonly app: CcSwitchApp;
  /** cc-switch's own id, unique within `app`; an import names the provider by it and custody reads the key again. */
  readonly id: string;
  readonly name: string;
  /** The provider cc-switch has switched on for `app` now. */
  readonly current: boolean;
  /** Absent for the AI's own sign-in (Claude Official, OpenAI Official): nothing to import, the AI signs in itself. */
  readonly baseUrl: string | null;
  readonly model: string | null;
  readonly hasKey: boolean;
}

/** `keys.sources`: what custody found. `ccSwitch` is `null` when cc-switch is not on this computer. */
export interface ImportSources {
  readonly ccSwitch: readonly CcSwitchProvider[] | null;
}

/** Where an imported key is read from: custody reads it by id and stores it, so the renderer never holds it. */
export interface ImportSource {
  readonly app: CcSwitchApp;
  readonly id: string;
}

/** One model Magpie's gateway serves, as its `/v1/models` lists it. */
export interface MagpieModel {
  readonly id: string;
  readonly label: string;
  readonly contextWindow: number | null;
  readonly maxTokens: number | null;
  readonly reasoning: boolean;
  readonly images: boolean;
}

/** `keys.magpie`: Magpie's local gateway when it is running here, or why it is not offered. */
export type MagpieGateway =
  | { readonly status: 'running'; readonly baseUrl: string; readonly version: string; readonly models: readonly MagpieModel[] }
  | { readonly status: 'not_running' | 'not_installed' };
