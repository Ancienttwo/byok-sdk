/**
 * Magpie's local model gateway (ADR-0070): found the way Magpie asks apps to find it, read-only. Its `settings.json`
 * names the port (3425 when absent), `GET /api/hello` says it is Magpie, and `GET /v1/models` lists what the owner turned
 * on there. On this computer the gateway takes no key, so nothing here is a secret.
 */
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import type { MagpieGateway, MagpieModel } from '../../keys/import-sources.ts';

const DEFAULT_PORT = 3425;
/** A local gateway answers at once; a slow answer means it is not the one to use. */
const TIMEOUT_MS = 1500;

export interface MagpiePlaces {
  readonly home: string;
  readonly env: NodeJS.ProcessEnv;
  readonly fetch: typeof fetch;
}

/** `$XDG_CONFIG_HOME/magpie`, else `~/.config/magpie` (the same under the user's folder on Windows). */
export function magpieConfigDir(places: Pick<MagpiePlaces, 'home' | 'env'>): string {
  const xdg = places.env.XDG_CONFIG_HOME?.trim();
  return path.join(xdg ? xdg : path.join(places.home, '.config'), 'magpie');
}

async function readPort(dir: string): Promise<number | undefined> {
  let raw: string;
  try {
    raw = await readFile(path.join(dir, 'settings.json'), 'utf8');
  } catch {
    return undefined;
  }
  try {
    const port = (JSON.parse(raw) as { port?: unknown }).port;
    return typeof port === 'number' && Number.isInteger(port) && port > 0 && port < 65536 ? port : DEFAULT_PORT;
  } catch {
    return DEFAULT_PORT;
  }
}

async function getJson(places: MagpiePlaces, url: string): Promise<unknown> {
  const response = await places.fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { authorization: 'Bearer magpie-byok' } });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return await response.json();
}

const positive = (value: unknown): number | null => (typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null);

/** One `/v1/models` entry, or nothing when it is not a chat model with an id. */
function modelOf(entry: unknown): MagpieModel[] {
  if (typeof entry !== 'object' || entry === null) return [];
  const model = entry as Record<string, unknown>;
  if (typeof model.id !== 'string' || model.id === '' || (model.kind !== undefined && model.kind !== 'chat')) return [];
  const modalities = Array.isArray(model.modalities) ? model.modalities : [];
  return [{
    id: model.id,
    label: typeof model.display_name === 'string' && model.display_name.trim() !== '' ? model.display_name.trim() : model.id,
    contextWindow: positive(model.context_window),
    maxTokens: positive(model.max_output_tokens),
    reasoning: model.reasoning === true,
    images: modalities.includes('image'),
  }];
}

/** Magpie's gateway when it runs here; `not_installed` when Magpie has no settings here, `not_running` when it does not answer. */
export async function findMagpie(places: MagpiePlaces = { home: homedir(), env: process.env, fetch }): Promise<MagpieGateway> {
  const settingsPort = await readPort(magpieConfigDir(places));
  const port = settingsPort ?? DEFAULT_PORT;
  const origin = `http://127.0.0.1:${port}`;
  try {
    const hello = await getJson(places, `${origin}/api/hello`) as { name?: unknown; version?: unknown };
    if (hello?.name !== 'magpie') throw new Error('not magpie');
    const listed = await getJson(places, `${origin}/v1/models`) as { data?: unknown };
    const models = (Array.isArray(listed?.data) ? listed.data : []).flatMap(modelOf);
    return { status: 'running', baseUrl: `${origin}/v1`, version: typeof hello.version === 'string' ? hello.version : '', models };
  } catch {
    return { status: settingsPort === undefined ? 'not_installed' : 'not_running' };
  }
}
