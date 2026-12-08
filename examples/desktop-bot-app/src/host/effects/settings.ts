/**
 * The external-operations switches and per-Bot grants (ADR-058 D1, D7): browser use and computer use, both on until the owner turns one off.
 * One JSON file beside the Host stores, written atomically. The programs behind the switches are installed by the Host
 * itself (`tools.ts`), so nothing here names a path.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { canonicalAppKey, canonicalOrigin, isCanonicalWebOrigin } from '../../effects/runner/permissions.ts';
import { writeJsonAtomically } from '../settings/atomic-json.ts';
import { isRecord } from '../settings/mcp-store.ts';
import type { EffectsBotGrants, EffectsSettings, EffectsSettingsFile } from './types.ts';

export const effectsSettingsFile = (hostStorageRoot: string): string => path.join(hostStorageRoot, 'host', 'external-operations.json');

/** Both kinds on: what a new device starts with. */
export const DEFAULT_EFFECTS_SETTINGS: EffectsSettings = { browser: true, desktop: true };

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
  if (!isRecord(value) || value.schemaVersion !== 1 || typeof value.browser !== 'boolean' || typeof value.desktop !== 'boolean'
    || Object.keys(value).some(key => !['schemaVersion', 'browser', 'desktop', 'grants'].includes(key))) {
    throw new EffectsSettingsDamagedError(file, 'expected { schemaVersion: 1, browser: boolean, desktop: boolean, grants? }');
  }
  try {
    const grants = parseGrants(value.grants);
    return { browser: value.browser, desktop: value.desktop, ...(grants ? { grants } : {}) };
  } catch (error) {
    throw new EffectsSettingsDamagedError(file, (error as Error).message, error);
  }
}

/** A missing file is the defaults; a damaged one stops the Host. */
export function effectsSettingsStore(file: string) {
  return {
    file,
    async read(): Promise<EffectsSettings> {
      let text: string;
      try {
        text = await readFile(file, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return DEFAULT_EFFECTS_SETTINGS;
        throw error;
      }
      return parse(file, text);
    },
    async write(settings: EffectsSettings): Promise<void> {
      const next: EffectsSettingsFile = { schemaVersion: 1, ...settings };
      await writeJsonAtomically(file, next);
    },
  };
}
export type EffectsSettingsStore = ReturnType<typeof effectsSettingsStore>;
