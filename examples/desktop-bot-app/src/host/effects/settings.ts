/**
 * The external-operations switches (ADR-058 D7): browser use and computer use, both on until the owner turns one off.
 * One JSON file beside the Host stores, written atomically. The programs behind the switches are installed by the Host
 * itself (`tools.ts`), so nothing here names a path.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { writeJsonAtomically } from '../settings/atomic-json.ts';
import { isRecord } from '../settings/mcp-store.ts';
import type { EffectsSettings, EffectsSettingsFile } from './types.ts';

export const effectsSettingsFile = (hostStorageRoot: string): string => path.join(hostStorageRoot, 'host', 'external-operations.json');

/** Both kinds on: what a new device starts with. */
export const DEFAULT_EFFECTS_SETTINGS: EffectsSettings = { browser: true, desktop: true };

export class EffectsSettingsDamagedError extends Error {
  constructor(file: string, detail: string, cause?: unknown) {
    super(`External operations settings file ${file} is damaged: ${detail}`, { cause });
    this.name = 'EffectsSettingsDamagedError';
  }
}

function parse(file: string, text: string): EffectsSettings {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new EffectsSettingsDamagedError(file, 'not JSON', error);
  }
  if (!isRecord(value) || value.schemaVersion !== 1 || typeof value.browser !== 'boolean' || typeof value.desktop !== 'boolean'
    || Object.keys(value).length !== 3) {
    throw new EffectsSettingsDamagedError(file, 'expected { schemaVersion: 1, browser: boolean, desktop: boolean }');
  }
  return { browser: value.browser, desktop: value.desktop };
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
      const next: EffectsSettingsFile = { schemaVersion: 1, browser: settings.browser, desktop: settings.desktop };
      await writeJsonAtomically(file, next);
    },
  };
}
export type EffectsSettingsStore = ReturnType<typeof effectsSettingsStore>;
