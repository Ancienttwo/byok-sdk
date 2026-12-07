/**
 * External-operations settings and per-Bot site/app grants (ADR-058 D1, D4, D7): the absolute paths of the native
 * `agent-browser`, Chrome for Testing, and `cua-driver` executables, plus per-Bot persisted browser-site and
 * desktop-app first-use grants. One JSON file (`schemaVersion: 2`) beside the Host stores, written atomically.
 * Older schema versions fail closed with no migration path.
 */
import { constants } from 'node:fs';
import { access, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { canonicalAppKey, canonicalOrigin, isCanonicalWebOrigin } from '../../effects/runner/permissions.ts';
import { writeJsonAtomically } from '../settings/atomic-json.ts';
import { isRecord } from '../settings/mcp-store.ts';
import type {
  EffectsBotGrants, EffectsPathRefusal, EffectsSettings, EffectsSettingsField, EffectsSettingsFile,
} from './types.ts';

export const effectsSettingsFile = (hostStorageRoot: string): string => path.join(hostStorageRoot, 'host', 'effects.json');

/** A path longer than this is refused as damaged rather than handed to a spawn. */
const PATH_MAX_LENGTH = 4096;
const GRANTS_MAX_BOTS = 256;
const GRANTS_MAX_ENTRIES = 256;
const GRANT_ENTRY_MAX_LENGTH = 256;
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

export class EffectsSettingsDamagedError extends Error {
  constructor(file: string, detail: string, cause?: unknown) {
    super(`External operations settings file ${file} is damaged: ${detail}`, { cause });
    this.name = 'EffectsSettingsDamagedError';
  }
}

function parseGrantList(raw: unknown, label: string, scope: 'site' | 'app'): readonly string[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.length > GRANTS_MAX_ENTRIES) {
    throw new TypeError(`${label} must be an array of at most ${GRANTS_MAX_ENTRIES} strings`);
  }
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string' || item.trim() === '' || item.length > GRANT_ENTRY_MAX_LENGTH || /[\u0000\r\n]/u.test(item)) {
      throw new TypeError(`${label} contains an invalid entry`);
    }
    if (scope === 'site') {
      if (!isCanonicalWebOrigin(item)) throw new TypeError(`${label} must contain canonical http:// or https:// origins`);
      if (!seen.has(item)) { seen.add(item); normalized.push(item); }
    } else {
      const trimmed = item.trim();
      const key = canonicalAppKey(trimmed);
      if (!seen.has(key)) { seen.add(key); normalized.push(trimmed); }
    }
  }
  normalized.sort();
  return normalized.length > 0 ? normalized : undefined;
}

function parseGrants(raw: unknown): Readonly<Record<string, EffectsBotGrants>> | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) throw new TypeError('grants must be an object keyed by botId');
  const entries = Object.entries(raw);
  if (entries.length > GRANTS_MAX_BOTS) throw new TypeError(`grants may contain at most ${GRANTS_MAX_BOTS} Bots`);
  const result: Record<string, EffectsBotGrants> = {};
  for (const [botId, entry] of entries.sort(([a], [b]) => a.localeCompare(b))) {
    if (botId.trim() === '' || botId.length > 128 || FORBIDDEN_KEYS.has(botId) || /[\u0000\r\n]/u.test(botId)) {
      throw new TypeError(`Invalid botId in grants: ${JSON.stringify(botId)}`);
    }
    if (!isRecord(entry)) throw new TypeError(`grants.${botId} must be an object`);
    const extra = Object.keys(entry).find(key => key !== 'sites' && key !== 'apps');
    if (extra !== undefined) throw new TypeError(`Unknown grant field ${JSON.stringify(extra)} for Bot ${botId}`);
    const sites = parseGrantList(entry.sites, `grants.${botId}.sites`, 'site');
    const apps = parseGrantList(entry.apps, `grants.${botId}.apps`, 'app');
    if (sites !== undefined || apps !== undefined) {
      result[botId] = {
        ...(sites !== undefined ? { sites } : {}),
        ...(apps !== undefined ? { apps } : {}),
      };
    }
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

/** The settings params' shape, without the file checks. Throws a message naming the first wrong part. */
export function effectsSettingsShape(value: unknown): EffectsSettings {
  if (!isRecord(value)) throw new TypeError('External operations settings must be an object');
  const extra = Object.keys(value).find(key => key !== 'browser' && key !== 'desktop' && key !== 'grants');
  if (extra !== undefined) throw new TypeError(`Unknown external operations backend ${JSON.stringify(extra)}`);
  const paths = (backend: string, entry: unknown, fields: readonly string[]): Record<string, string> => {
    if (!isRecord(entry) || Object.keys(entry).length !== fields.length || fields.some(field => typeof entry[field] !== 'string'
      || entry[field] === '' || (entry[field] as string).length > PATH_MAX_LENGTH)) {
      throw new TypeError(`${backend} must be { ${fields.map(field => `${field}: string`).join(', ')} }`);
    }
    return entry as Record<string, string>;
  };
  const browser = value.browser === undefined ? undefined : paths('browser', value.browser, ['agentBrowser', 'chrome']);
  const desktop = value.desktop === undefined ? undefined : paths('desktop', value.desktop, ['cuaDriver']);
  const grants = parseGrants(value.grants);
  return {
    ...(browser ? { browser: { agentBrowser: browser.agentBrowser!, chrome: browser.chrome! } } : {}),
    ...(desktop ? { desktop: { cuaDriver: desktop.cuaDriver! } } : {}),
    ...(grants ? { grants } : {}),
  };
}

/** Returns a new `EffectsSettings` with one site or app grant added for `botId`. */
export function withBotGrant(
  settings: EffectsSettings,
  botId: string,
  scope: 'site' | 'app',
  target: string,
): EffectsSettings {
  const normalized = scope === 'site' ? canonicalOrigin(target) : target.trim();
  if (!normalized) throw new TypeError(`Invalid ${scope} grant target`);
  const existing = settings.grants?.[botId];
  if (scope === 'site') {
    const current = existing?.sites ?? [];
    if (current.includes(normalized)) return settings;
    const sites = [...current, normalized].sort();
    return {
      ...settings,
      grants: { ...(settings.grants ?? {}), [botId]: { ...(existing ?? {}), sites } },
    };
  }
  const current = existing?.apps ?? [];
  const key = canonicalAppKey(normalized);
  if (current.some(app => canonicalAppKey(app) === key)) return settings;
  const apps = [...current, normalized].sort();
  return {
    ...settings,
    grants: { ...(settings.grants ?? {}), [botId]: { ...(existing ?? {}), apps } },
  };
}

/** Returns a new `EffectsSettings` with all persisted grants for `botId` removed. */
export function withoutBotGrants(settings: EffectsSettings, botId: string): EffectsSettings {
  if (!settings.grants || !Object.hasOwn(settings.grants, botId)) return settings;
  const rest = Object.fromEntries(Object.entries(settings.grants).filter(([id]) => id !== botId));
  const { grants: _old, ...base } = settings;
  return Object.keys(rest).length > 0 ? { ...base, grants: rest } : base;
}

function parse(file: string, text: string): EffectsSettings {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new EffectsSettingsDamagedError(file, 'not JSON', error);
  }
  if (!isRecord(value) || value.schemaVersion !== 2) {
    throw new EffectsSettingsDamagedError(file, 'expected { schemaVersion: 2 }');
  }
  const { schemaVersion: _version, ...settings } = value;
  try {
    return effectsSettingsShape(settings);
  } catch (error) {
    throw new EffectsSettingsDamagedError(file, (error as Error).message, error);
  }
}

/** A missing file is no backend set up; a damaged one stops the Host. The paths are checked when saved and used. */
export function effectsSettingsStore(file: string) {
  return {
    file,
    async read(): Promise<EffectsSettings> {
      let text: string;
      try {
        text = await readFile(file, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
        throw error;
      }
      return parse(file, text);
    },
    async write(settings: EffectsSettings): Promise<void> {
      const next: EffectsSettingsFile = { schemaVersion: 2, ...settings };
      await writeJsonAtomically(file, next);
    },
  };
}
export type EffectsSettingsStore = ReturnType<typeof effectsSettingsStore>;

/** The file-system reads the path check needs; the tests inject a platform and these. */
export interface ExecutableProbe {
  readonly platform: NodeJS.Platform;
  stat(file: string): Promise<{ isFile(): boolean }>;
  /** Resolves when the file is executable by this process (POSIX `X_OK`). */
  executable(file: string): Promise<void>;
}
export const hostProbe: ExecutableProbe = {
  platform: process.platform,
  stat: file => stat(file),
  executable: file => access(file, constants.X_OK),
};

/**
 * One registered executable (ADR-058 D7): absolute, an existing regular file, executable on POSIX, and a native `.exe`
 * on Windows. An npm `.cmd` shim needs a shell to run, so it is refused rather than wrapped.
 */
export async function checkExecutable(
  field: EffectsSettingsField,
  file: string,
  probe: ExecutableProbe = hostProbe,
): Promise<EffectsPathRefusal | undefined> {
  const refuse = (code: EffectsPathRefusal['code'], message: string): EffectsPathRefusal => ({ ok: false, code, field, message });
  const win32 = probe.platform === 'win32';
  // On Windows a rooted path without a drive (`\tools\x.exe`) depends on the current drive, so only `C:\…` and UNC count.
  if (win32 ? !/^(?:[A-Za-z]:[\\/]|\\\\[^\\])/.test(file) : !path.posix.isAbsolute(file)) {
    return refuse('effects_path_not_absolute', `${field} must be an absolute path`);
  }
  if (win32 && !file.toLowerCase().endsWith('.exe')) {
    return refuse('effects_path_not_exe', `${field} must be the native .exe, not an npm .cmd shim or a script`);
  }
  let info: { isFile(): boolean };
  try {
    info = await probe.stat(file);
  } catch {
    return refuse('effects_path_missing', `${field} does not exist: ${file}`);
  }
  if (!info.isFile()) return refuse('effects_path_not_file', `${field} is not a regular file: ${file}`);
  if (!win32) {
    try {
      await probe.executable(file);
    } catch {
      return refuse('effects_path_not_executable', `${field} is not executable: ${file}`);
    }
  }
  return undefined;
}

/** Every registered path of these settings, in field order. */
export function settingsPaths(settings: EffectsSettings): [EffectsSettingsField, string][] {
  return [
    ...(settings.browser ? [['browser.agentBrowser', settings.browser.agentBrowser], ['browser.chrome', settings.browser.chrome]] as const : []),
    ...(settings.desktop ? [['desktop.cuaDriver', settings.desktop.cuaDriver]] as const : []),
  ].map(([field, file]) => [field, file]);
}

/** The first refused path of these settings, or undefined when every one passes. */
export async function checkSettings(
  settings: EffectsSettings,
  probe: ExecutableProbe = hostProbe,
): Promise<EffectsPathRefusal | undefined> {
  for (const [field, file] of settingsPaths(settings)) {
    const refusal = await checkExecutable(field, file, probe);
    if (refusal) return refusal;
  }
  return undefined;
}
