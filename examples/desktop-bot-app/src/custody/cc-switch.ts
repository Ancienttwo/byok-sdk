/**
 * The owner's cc-switch providers, read by the custody child only (ADR-0070). cc-switch keeps every provider of every
 * AI it switches in one SQLite file, keys included, so this file is opened read-only, in this process, and what leaves
 * it is secret-free: a provider's name, address, model and whether it holds a key. The key itself is read again, by
 * id, only to store it in the owner's own key store.
 */
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { CcSwitchApp, CcSwitchProvider, ImportSources } from '../keys/import-sources.ts';
import { CustodyError } from './protocol.ts';

/** Where cc-switch keeps its providers: `~/.cc-switch/cc-switch.db` on every platform. */
export function ccSwitchDbPath(home: string = homedir()): string {
  return path.join(home, '.cc-switch', 'cc-switch.db');
}

/** The cc-switch AIs whose providers an import can bring in: Claude Code speaks Anthropic, Codex speaks OpenAI. */
const APPS: readonly CcSwitchApp[] = ['claude', 'codex'];

interface Row {
  readonly id: string;
  readonly app_type: string;
  readonly name: string;
  readonly settings_config: string;
  readonly is_current: number;
}

type Json = Record<string, unknown>;

const record = (value: unknown): Json | undefined => (typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Json : undefined);
const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined);

/** A TOML `key = "value"` line, top level or in any table. Codex's `config` holds only flat strings for these keys. */
function tomlString(config: string, key: string, topLevelOnly = false): string | undefined {
  const scope = topLevelOnly ? config.split(/^\s*\[/m)[0]! : config;
  return text(new RegExp(`^\\s*${key}\\s*=\\s*"([^"]*)"`, 'm').exec(scope)?.[1]);
}

/** What one provider row says, key included; only `found` and `keyOf` read it, and only `keyOf` returns the key. */
function parse(row: Row): { readonly baseUrl?: string; readonly model?: string; readonly key?: string } {
  let settings: Json | undefined;
  try {
    settings = record(JSON.parse(row.settings_config));
  } catch {
    // A row cc-switch could not have written: the provider is listed as having nothing to bring.
    return {};
  }
  if (row.app_type === 'claude') {
    const env = record(settings?.env) ?? {};
    return {
      baseUrl: text(env.ANTHROPIC_BASE_URL),
      model: text(env.ANTHROPIC_MODEL) ?? text(env.ANTHROPIC_DEFAULT_SONNET_MODEL) ?? text(env.ANTHROPIC_DEFAULT_OPUS_MODEL),
      key: text(env.ANTHROPIC_AUTH_TOKEN) ?? text(env.ANTHROPIC_API_KEY),
    };
  }
  const config = text(settings?.config) ?? '';
  return {
    baseUrl: tomlString(config, 'base_url'),
    model: tomlString(config, 'model', true),
    key: text(record(settings?.auth)?.OPENAI_API_KEY) ?? tomlString(config, 'experimental_bearer_token'),
  };
}

function open(db: string): DatabaseSync | undefined {
  if (!existsSync(db)) return undefined;
  try {
    return new DatabaseSync(db, { readOnly: true });
  } catch (error) {
    throw new CustodyError('import_source_unreadable', `cc-switch's providers could not be read: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function rows(database: DatabaseSync, where = '', ...params: string[]): Row[] {
  return database.prepare(
    `SELECT id, app_type, name, settings_config, is_current FROM providers WHERE app_type IN (${APPS.map(() => '?').join(', ')})${where}
     ORDER BY app_type, sort_index IS NULL, sort_index, created_at, name`,
  ).all(...APPS, ...params) as unknown as Row[];
}

/** Every Claude Code and Codex provider cc-switch holds, secret-free; `null` when cc-switch is not on this computer. */
export function readCcSwitch(db: string): ImportSources['ccSwitch'] {
  const database = open(db);
  if (database === undefined) return null;
  try {
    return rows(database).map((row): CcSwitchProvider => {
      const { baseUrl, model, key } = parse(row);
      return {
        app: row.app_type as CcSwitchApp, id: row.id, name: row.name, current: row.is_current === 1,
        baseUrl: baseUrl ?? null, model: model ?? null, hasKey: key !== undefined,
      };
    });
  } finally {
    database.close();
  }
}

/**
 * The key of one cc-switch provider, with the address it was used at. An import stores it only for that same host
 * (ADR-0070 D2), so the key never reaches a server the owner did not already send it to.
 */
export function ccSwitchKey(db: string, app: CcSwitchApp, id: string): { readonly key: string; readonly baseUrl: string } {
  const database = open(db);
  if (database === undefined) throw new CustodyError('import_source_missing', 'cc-switch is not on this computer.');
  try {
    const [row] = rows(database, ' AND app_type = ? AND id = ?', app, id);
    if (row === undefined) throw new CustodyError('import_source_missing', 'cc-switch no longer has this provider.');
    const { key, baseUrl } = parse(row);
    if (key === undefined || baseUrl === undefined) throw new CustodyError('import_source_no_key', 'This cc-switch provider has no key of its own to bring.');
    return { key, baseUrl };
  } finally {
    database.close();
  }
}
