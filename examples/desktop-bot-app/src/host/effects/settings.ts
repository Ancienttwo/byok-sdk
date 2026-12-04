/**
 * The external-operations settings (ADR-058 D9): the absolute paths of the native backends the user installed. The app
 * bundles none of them, and the runner role is their only client. One JSON file beside the Host stores, written atomically.
 */
import { constants } from 'node:fs';
import { access, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { writeJsonAtomically } from '../settings/atomic-json.ts';
import { isRecord } from '../settings/mcp-store.ts';
import type { EffectsPathRefusal, EffectsSettings, EffectsSettingsField, EffectsSettingsFile } from './types.ts';

export const effectsSettingsFile = (hostStorageRoot: string): string => path.join(hostStorageRoot, 'host', 'effects.json');

/** A path longer than this is refused as damaged rather than handed to a spawn. */
const PATH_MAX_LENGTH = 4096;

export class EffectsSettingsDamagedError extends Error {
  constructor(file: string, detail: string, cause?: unknown) {
    super(`External operations settings file ${file} is damaged: ${detail}`, { cause });
    this.name = 'EffectsSettingsDamagedError';
  }
}

/** The settings params' shape, without the file checks. Throws a message naming the first wrong part. */
export function effectsSettingsShape(value: unknown): EffectsSettings {
  if (!isRecord(value)) throw new TypeError('External operations settings must be an object');
  const extra = Object.keys(value).find(key => key !== 'browser' && key !== 'desktop');
  if (extra !== undefined) throw new TypeError(`Unknown external operations backend ${JSON.stringify(extra)}`);
  const paths = (backend: string, entry: unknown, fields: readonly string[]): Record<string, string> => {
    if (!isRecord(entry) || Object.keys(entry).length !== fields.length || fields.some(field => typeof entry[field] !== 'string'
      || entry[field] === '' || (entry[field] as string).length > PATH_MAX_LENGTH)) {
      throw new TypeError(`${backend} must be { ${fields.map(field => `${field}: string`).join(', ')} }`);
    }
    return entry as Record<string, string>;
  };
  const browser = value.browser === undefined ? undefined : paths('browser', value.browser, ['agentBrowser', 'chrome']);
  const desktop = value.desktop === undefined ? undefined : paths('desktop', value.desktop, ['agentDesktop']);
  return {
    ...(browser ? { browser: { agentBrowser: browser.agentBrowser!, chrome: browser.chrome! } } : {}),
    ...(desktop ? { desktop: { agentDesktop: desktop.agentDesktop! } } : {}),
  };
}

function parse(file: string, text: string): EffectsSettings {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new EffectsSettingsDamagedError(file, 'not JSON', error);
  }
  if (!isRecord(value) || value.schemaVersion !== 1) throw new EffectsSettingsDamagedError(file, 'expected { schemaVersion: 1 }');
  const { schemaVersion: _version, ...settings } = value;
  try {
    return effectsSettingsShape(settings);
  } catch (error) {
    throw new EffectsSettingsDamagedError(file, (error as Error).message, error);
  }
}

/** A missing file is no backend set up; a damaged one stops the Host. The paths are checked when they are saved and used. */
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
      const next: EffectsSettingsFile = { schemaVersion: 1, ...settings };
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
 * One registered executable (ADR-058 D9): absolute, an existing regular file, executable on POSIX, and a native `.exe` on
 * Windows. An npm `.cmd` shim needs a shell to run, so it is refused rather than wrapped.
 */
export async function checkExecutable(field: EffectsSettingsField, file: string, probe: ExecutableProbe = hostProbe): Promise<EffectsPathRefusal | undefined> {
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
    ...(settings.desktop ? [['desktop.agentDesktop', settings.desktop.agentDesktop]] as const : []),
  ].map(([field, file]) => [field, file]);
}

/** The first refused path of these settings, or undefined when every one passes. */
export async function checkSettings(settings: EffectsSettings, probe: ExecutableProbe = hostProbe): Promise<EffectsPathRefusal | undefined> {
  for (const [field, file] of settingsPaths(settings)) {
    const refusal = await checkExecutable(field, file, probe);
    if (refusal) return refusal;
  }
  return undefined;
}
