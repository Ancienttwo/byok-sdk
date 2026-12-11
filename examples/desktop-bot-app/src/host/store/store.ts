import { randomBytes } from 'node:crypto';
import { statSync, type Stats } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { StoreCompatibilityVerdict } from '@byok-sdk/core';
import { readSqliteSnapshot, SQLITE_USER_OBJECT, sqliteOpenPath, SqliteSnapshotError } from '@byok-sdk/core/sqlite-node';
import { RequiredSkillsSchema, RequiredToolsetsSchema } from '@byok-sdk/protocol';
import { reportPayload } from '@byok-sdk/protocol/report-layout';
import { PAGE_LIMITS } from '../../pages/limits.ts';
import { pageTaskInactive, refusePage, type PageOutcome, type PageVersionSummary, type PageWriteResult } from '../../pages/types.ts';
import { DRIVE_SAVE_KINDS, type DriveSaved, type DriveView } from '../../bridge/domains/drive.ts';
import type { RoleLocale } from '../conversation/catalog.ts';
import { checkWidgetAction, widgetActionText } from '../../widgets/actions.ts';
import { WIDGET_LIMITS } from '../../widgets/limits.ts';
import { BASE_PROPS, FINANCE_PROPS, isPlainObject, type ModelArgs } from '../../widgets/spec.ts';
import type { BaseItem, FinanceItem, HostItem, RenderWidgetResult, ReportToolOutcome, ToolFailure, WidgetOutcome } from '../../widgets/types.ts';
import { buildWidgetItem } from '../../widgets/validate.ts';
import { BOT_CONNECTORS } from './types.ts';
import type {
  BotConnector, BotProfile, BotResource, BotRow, EffectShot, EffectShotOwner, InputEntry, PageCaller, PageRecord,
  ReportItemCopy, ReportItemId, ReportRecord, RoomMentions, RoomMessageRecord, RoomProfile, RoomRow, Roster,
  StagedReport, TranscriptEntry, TurnProjection, TurnRecord, WidgetActionSubmission, ReportWriteResult, WidgetCaller,
  WidgetRecord, WidgetSource,
} from './types.ts';

import { INBOUND_MCP_CALL_METHODS, INBOUND_MCP_CALL_OUTCOMES, INBOUND_MCP_TRANSPORTS,
  type InboundMcpCallLogEntry, type InboundMcpKeyView, type McpCallLogParams } from '../connect/types.ts';

export interface StoredGoogleAccount {
  readonly subject: string;
  readonly email: string;
  readonly scopes: string;
  readonly locale: RoleLocale;
  readonly expired: 0 | 1;
}

export interface StoredDriveSave extends DriveSaved {
  readonly id: string;
}

export interface StoredInboundMcpKey extends InboundMcpKeyView {
  readonly salt: string;
  readonly digest: string;
}

const sqlEnum = (values: readonly string[]) => values.map(value => `'${value}'`).join(', ');

// Stores from other versions are refused under the start-fresh rule (ADR-057 D9).
const SCHEMA_VERSION = 16;
/**
 * `entries.thread_id`: an input or a clear names its thread, a reply has its Turn's. `entries.refused`: K8's refusal code
 * of an input it will never take (its thread closed, ADR-057 D4a). `turns.thread_id` is null exactly for a room seat Turn,
 * which K8 places in no thread.
 *
 * Rooms (#2713) are part of the roster (its revision covers them), with each member's first visible message, and the
 * room transcript: owner posts keyed by action id, Bot posts keyed by K8's seat id.
 *
 * `bot_resources` (#2713): a Bot's linked folders and uploaded files, each path once per Bot; a file is read-only.
 *
 * `bot_connectors` (ADR-059 D14): the device-wide connections a Bot may use, one row per switch that is on. The connection
 * itself (Settings › Connectors) is not here.
 */
const SCHEMA = `
CREATE TABLE meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL) STRICT;
CREATE TABLE bots (id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL, persona TEXT NOT NULL, model TEXT NOT NULL,
  preset TEXT CHECK (preset IS NULL OR preset <> ''),
  archived INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL,
  toolsets TEXT NOT NULL DEFAULT '[]', skills TEXT NOT NULL DEFAULT '[]', dreaming INTEGER NOT NULL DEFAULT 1) STRICT;
CREATE TABLE entries (seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL CHECK (kind IN ('input', 'reply', 'clear')),
  bot_id TEXT NOT NULL, thread_id TEXT NOT NULL, action_id TEXT UNIQUE, text TEXT, turn_id TEXT, task_id TEXT UNIQUE, refused TEXT,
  at INTEGER NOT NULL, CHECK (refused IS NULL OR (kind = 'input' AND turn_id IS NULL))) STRICT;
CREATE INDEX entries_thread ON entries (thread_id, seq);
CREATE TABLE turns (turn_id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, thread_id TEXT, root TEXT NOT NULL, seq INTEGER NOT NULL, projection TEXT NOT NULL,
  concluded INTEGER NOT NULL DEFAULT 0, retained INTEGER NOT NULL DEFAULT 0) STRICT;
CREATE INDEX turns_bot ON turns (bot_id, seq);
INSERT INTO meta (key, value) VALUES ('schema', ${SCHEMA_VERSION}), ('team_revision', 0), ('widget_seq', 0), ('report_seq', 0), ('page_seq', 0), ('inbound_mcp_enabled', 0);
CREATE TABLE widgets (id INTEGER PRIMARY KEY, bot_id TEXT NOT NULL, thread_id TEXT NOT NULL, turn_id TEXT NOT NULL,
  anchor INTEGER NOT NULL CHECK (anchor >= 0), item TEXT NOT NULL) STRICT;
CREATE INDEX widgets_bot ON widgets (bot_id, id);
CREATE INDEX widgets_turn ON widgets (turn_id);
CREATE TABLE widget_actions (
  widget_id INTEGER NOT NULL REFERENCES widgets (id), action TEXT NOT NULL,
  action_key TEXT NOT NULL REFERENCES entries (action_id),
  PRIMARY KEY (widget_id, action)
) STRICT;
CREATE TABLE reports (id INTEGER PRIMARY KEY, bot_id TEXT NOT NULL, thread_id TEXT NOT NULL, turn_id TEXT NOT NULL,
  anchor INTEGER NOT NULL CHECK (anchor >= 0), rev INTEGER NOT NULL CHECK (rev >= 1),
  payload TEXT NOT NULL, subjects TEXT NOT NULL, items TEXT NOT NULL) STRICT;
CREATE INDEX reports_bot ON reports (bot_id, id);
CREATE INDEX reports_turn ON reports (turn_id);
CREATE TABLE report_turn_patches (turn_id TEXT PRIMARY KEY, patches INTEGER NOT NULL CHECK (patches >= 1)) STRICT;
CREATE TABLE pages (id INTEGER PRIMARY KEY, bot_id TEXT NOT NULL, thread_id TEXT NOT NULL, turn_id TEXT NOT NULL,
  anchor INTEGER NOT NULL CHECK (anchor >= 0), title TEXT NOT NULL,
  current_version INTEGER NOT NULL CHECK (current_version >= 1)) STRICT;
CREATE INDEX pages_bot ON pages (bot_id, id);
CREATE INDEX pages_turn ON pages (turn_id);
CREATE TABLE page_versions (page_id INTEGER NOT NULL REFERENCES pages (id), version INTEGER NOT NULL CHECK (version >= 1),
  turn_id TEXT NOT NULL, bytes INTEGER NOT NULL CHECK (bytes >= 0), note TEXT, created_at INTEGER NOT NULL,
  PRIMARY KEY (page_id, version)) STRICT;
CREATE INDEX page_versions_turn ON page_versions (turn_id);
CREATE TABLE rooms (id TEXT PRIMARY KEY, name TEXT NOT NULL, announcement TEXT NOT NULL DEFAULT '',
  archived INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL) STRICT;
CREATE TABLE room_members (room_id TEXT NOT NULL REFERENCES rooms (id), bot_id TEXT NOT NULL REFERENCES bots (id),
  position INTEGER NOT NULL, visible_from INTEGER NOT NULL, PRIMARY KEY (room_id, bot_id)) STRICT;
CREATE TABLE room_messages (seq INTEGER PRIMARY KEY AUTOINCREMENT, room_id TEXT NOT NULL REFERENCES rooms (id), id TEXT NOT NULL UNIQUE,
  sender TEXT NOT NULL, text TEXT NOT NULL, late INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL,
  action_id TEXT UNIQUE, mentions TEXT, round_id TEXT) STRICT;
CREATE INDEX room_messages_room ON room_messages (room_id, seq);
CREATE TABLE bot_resources (id TEXT PRIMARY KEY, bot_id TEXT NOT NULL REFERENCES bots (id),
  kind TEXT NOT NULL CHECK (kind IN ('folder', 'file')), name TEXT NOT NULL, path TEXT NOT NULL,
  access TEXT NOT NULL CHECK (access IN ('read', 'write')), added INTEGER NOT NULL,
  UNIQUE (bot_id, path), CHECK (kind = 'folder' OR access = 'read')) STRICT;
CREATE INDEX bot_resources_bot ON bot_resources (bot_id, added);
CREATE TABLE bot_connectors (bot_id TEXT NOT NULL REFERENCES bots (id), connector TEXT NOT NULL CHECK (connector IN (${sqlEnum(BOT_CONNECTORS)})),
  PRIMARY KEY (bot_id, connector)) STRICT;
CREATE TABLE google_account (
  id INTEGER PRIMARY KEY CHECK (id = 1), subject TEXT NOT NULL, email TEXT NOT NULL, scopes TEXT NOT NULL,
  locale TEXT NOT NULL, expired INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE TABLE drive_folders (key TEXT PRIMARY KEY, drive_id TEXT NOT NULL) STRICT;
CREATE TABLE drive_saves (
  bot_id TEXT NOT NULL REFERENCES bots (id), artifact_key TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN (${sqlEnum(DRIVE_SAVE_KINDS)})), drive_id TEXT NOT NULL, url TEXT NOT NULL, saved_at INTEGER NOT NULL,
  PRIMARY KEY (bot_id, artifact_key, kind)
) STRICT;
CREATE TABLE effect_shots (id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, turn_id TEXT NOT NULL, card_id TEXT NOT NULL,
  step INTEGER NOT NULL CHECK (step >= 0), png BLOB NOT NULL, width INTEGER NOT NULL CHECK (width > 0),
  height INTEGER NOT NULL CHECK (height > 0), created INTEGER NOT NULL) STRICT;
CREATE INDEX effect_shots_bot ON effect_shots (bot_id);
CREATE TABLE inbound_mcp_keys (
  key_id TEXT PRIMARY KEY, name TEXT NOT NULL, salt TEXT NOT NULL, digest TEXT NOT NULL,
  scopes_json TEXT NOT NULL, created_at INTEGER NOT NULL, last_used_at INTEGER, revoked_at INTEGER
) STRICT;
CREATE TABLE inbound_mcp_calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, key_id TEXT, key_name TEXT,
  transport TEXT NOT NULL CHECK (transport IN (${sqlEnum(INBOUND_MCP_TRANSPORTS)})),
  method TEXT NOT NULL CHECK (method IN (${sqlEnum(INBOUND_MCP_CALL_METHODS)})),
  tool_name TEXT, scope TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN (${sqlEnum(INBOUND_MCP_CALL_OUTCOMES)})),
  http_status INTEGER, duration_ms INTEGER NOT NULL CHECK (duration_ms >= 0),
  CHECK ((key_id IS NULL) = (key_name IS NULL)),
  CHECK ((tool_name IS NULL) = (scope IS NULL)),
  CHECK (method = 'tools/call' OR tool_name IS NULL)
) STRICT;
`;

/** The newest screenshots a Bot keeps; an older one is deleted when a newer one is written, so the store stays bounded. */
export const EFFECT_SHOTS_PER_BOT = 240;

/**
 * Desktop's own limit on the MCP toolsets a user selects for one Bot. It is fixed, not derived from the Host-reserved
 * toolsets that the shared protocol schema also counts.
 */
export const USER_BOT_TOOLSETS_MAX = 16;
export const UserBotToolsetsSchema = RequiredToolsetsSchema.max(USER_BOT_TOOLSETS_MAX);

/** A keyed command that was already committed with other arguments. Nothing changes. */
export class StoreConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StoreConflictError';
  }
}

/** A new widget submission that could not be validated. */
export class WidgetActionInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WidgetActionInputError';
  }
}

export type StoreFormatErrorCode = 'host_store_schema_unsupported' | 'host_store_schema_invalid';

/** A file in another format than this Host's store. It is refused before any write and left as it is. */
export class StoreFormatError extends Error {
  readonly code?: StoreFormatErrorCode;
  readonly foundVersion?: number;
  constructor(message: string, details?: { readonly code: StoreFormatErrorCode; readonly foundVersion?: number }) {
    super(message);
    this.name = 'StoreFormatError';
    if (details) {
      this.code = details.code;
      if (details.foundVersion !== undefined) this.foundVersion = details.foundVersion;
    }
  }
}

/** Only an empty file or the current format can be opened. */
function assertSupportedStore(db: DatabaseSync, file: string): 'empty' | typeof SCHEMA_VERSION {
  const objects = db.prepare(`SELECT count(*) AS n FROM sqlite_master WHERE ${SQLITE_USER_OBJECT}`).get() as { n: number };
  if (objects.n === 0) return 'empty';
  const meta = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta'`).get();
  if (meta === undefined) throw new StoreFormatError(`Host store ${file} holds tables but no schema version`, { code: 'host_store_schema_invalid' });
  const version = (db.prepare(`SELECT value FROM meta WHERE key = 'schema'`).get() as { value: unknown } | undefined)?.value;
  if (version === SCHEMA_VERSION) return version;
  throw new StoreFormatError(
    `Host store ${file} has schema ${String(version)}; this Host reads only schema ${SCHEMA_VERSION}. Start fresh with a new store and K8 ledger (ADR-057 D9)`,
    { code: 'host_store_schema_unsupported', ...(typeof version === 'number' && Number.isInteger(version) ? { foundVersion: version } : {}) },
  );
}

/** Compatibility precheck result for this Host's own SQLite store (`<hostStorageRoot>/host/store.sqlite`). */
export interface HostStoreCompatibility {
  readonly store: 'host-store';
  readonly path: string;
  readonly verdict: StoreCompatibilityVerdict;
  readonly code?: string;
  readonly reason: string;
}

function statOrUndefined(file: string): Stats | undefined {
  try {
    return statSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function hostStoreRefusal(file: string, error: unknown): HostStoreCompatibility {
  const reason = error instanceof Error ? error.message : String(error);
  if (error instanceof StoreFormatError) {
    const older = error.code === 'host_store_schema_unsupported'
      && error.foundVersion !== undefined && error.foundVersion >= 0 && error.foundVersion < SCHEMA_VERSION;
    return {
      store: 'host-store', path: file, verdict: older ? 'new-path-repair' : 'rejected',
      ...(error.code ? { code: error.code } : {}), reason,
    };
  }
  const code = (error as { code?: unknown } | null)?.code;
  return { store: 'host-store', path: file, verdict: 'rejected', ...(typeof code === 'string' ? { code } : {}), reason };
}

/**
 * Read-only compatibility precheck for the Host store. Runs {@link assertSupportedStore} on a private snapshot copy
 * (including any WAL or rollback journal) so the original files are never opened or written by SQLite.
 */
export function inspectHostStore(storePath: string): HostStoreCompatibility {
  const file = path.resolve(storePath);
  const stat = statOrUndefined(file);
  if (stat === undefined) return { store: 'host-store', path: file, verdict: 'absent', reason: 'No store file at this path' };
  if (!stat.isFile()) return { store: 'host-store', path: file, verdict: 'rejected', reason: 'The store path is not a regular file' };
  try {
    return readSqliteSnapshot(file, db => {
      try {
        assertSupportedStore(db, file);
        return { store: 'host-store', path: file, verdict: 'accepted' as const, reason: 'This build opens the store' };
      } catch (error) {
        return hostStoreRefusal(file, error);
      }
    }) ?? { store: 'host-store', path: file, verdict: 'accepted', reason: 'This build opens the store' };
  } catch (error) {
    if ((error instanceof SqliteSnapshotError && error.reason === 'hot-journal')
      || (error as { code?: unknown } | null)?.code === 'ERR_SQLITE_ERROR') {
      return hostStoreRefusal(file, error);
    }
    throw error;
  }
}

type BotRecord = Omit<BotProfile, 'preset' | 'toolsets' | 'skills' | 'dreaming'> & { preset: string | null; archived: number; toolsets: string; skills: string; dreaming: number };

function decodeIds(row: BotRecord, column: 'toolsets' | 'skills'): string[] | undefined {
  let value: unknown;
  try {
    value = JSON.parse(row[column]);
  } catch {
    throw new StoreFormatError(`Invalid ${column} JSON for Bot ${row.id}`);
  }
  if (Array.isArray(value) && value.length === 0) return undefined;
  const schema = column === 'toolsets' ? UserBotToolsetsSchema : RequiredSkillsSchema;
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new StoreFormatError(`Invalid ${column} for Bot ${row.id}: ${parsed.error.issues[0]?.message}`);
  return canonicalIds(parsed.data);
}

function canonicalIds(ids: readonly string[] | undefined): string[] | undefined {
  return ids?.length ? [...ids].sort() : undefined;
}

function profileOf(row: BotRecord): BotProfile {
  const { id, name, role, persona, model, preset } = row;
  if (preset === '') throw new StoreFormatError(`Invalid preset for Bot ${row.id}`);
  const toolsets = decodeIds(row, 'toolsets');
  const skills = decodeIds(row, 'skills');
  return { id, name, role, persona, model, ...(preset === null ? {} : { preset }), ...(toolsets ? { toolsets } : {}), ...(skills ? { skills } : {}),
    ...(row.dreaming === 0 ? { dreaming: false as const } : {}) };
}

function sameList(left: readonly string[] = [], right: readonly string[] = []): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

interface ResourceRecord { id: string; bot_id: string; kind: BotResource['kind']; name: string; path: string; access: BotResource['access']; added: number }

function resourceOf(row: ResourceRecord): BotResource {
  return { id: row.id, kind: row.kind, name: row.name, path: row.path, access: row.access, added: row.added };
}

interface RoomRecord { id: string; name: string; announcement: string; archived: number; created: number }
interface RoomMessageRow {
  seq: number; room_id: string; id: string; sender: string; text: string; late: number; at: number;
  action_id: string | null; mentions: string | null; round_id: string | null;
}

function roomMessageOf(row: RoomMessageRow): RoomMessageRecord {
  let mentions: RoomMentions | undefined;
  if (row.mentions !== null) {
    const value: unknown = JSON.parse(row.mentions);
    if (value !== 'all' && !(Array.isArray(value) && value.every(id => typeof id === 'string'))) throw new StoreFormatError(`Invalid mentions of room message ${row.id}`);
    mentions = value as RoomMentions;
  }
  return {
    seq: row.seq, roomId: row.room_id, id: row.id, from: row.sender, text: row.text, late: row.late === 1, at: row.at,
    ...(row.action_id === null ? {} : { actionId: row.action_id }), ...(mentions === undefined ? {} : { mentions }),
    ...(row.round_id === null ? {} : { roundId: row.round_id }),
  };
}

interface EntryRow {
  seq: number; kind: string; bot_id: string; thread_id: string; action_id: string | null; text: string | null; turn_id: string | null; task_id: string | null;
  refused: string | null; at: number;
}
interface TurnRow { turn_id: string; bot_id: string; thread_id: string | null; root: string; seq: number; projection: string; reply: string | null }

function entryOf(row: EntryRow): TranscriptEntry {
  const base = { seq: row.seq, botId: row.bot_id, threadId: row.thread_id, at: row.at };
  if (row.kind === 'input') {
    return { ...base, kind: 'input', actionId: row.action_id!, text: row.text!, ...(row.turn_id === null ? {} : { turnId: row.turn_id }),
      ...(row.refused === null ? {} : { refused: row.refused }) };
  }
  if (row.kind === 'reply') return { ...base, kind: 'reply', turnId: row.turn_id!, taskId: row.task_id!, text: row.text! };
  return { ...base, kind: 'clear', actionId: row.action_id! };
}
function turnOf(row: TurnRow): TurnRecord {
  return { turnId: row.turn_id, botId: row.bot_id, ...(row.thread_id === null ? {} : { threadId: row.thread_id }), root: row.root, seq: row.seq,
    projection: JSON.parse(row.projection) as TurnProjection,
    ...(row.reply === null ? {} : { reply: row.reply }) };
}

interface WidgetRow { id: number; bot_id: string; thread_id: string; turn_id: string; anchor: number; item: string }

const BASE_STATES: readonly unknown[] = ['ready', 'partial', 'empty'] satisfies BaseItem['state'][];
const FINANCE_STATES: readonly unknown[] = ['ready', 'empty', 'degraded'] satisfies FinanceItem['state'][];

/** The envelope fields that depend on the component, as `BaseItem` and `FinanceItem` define them. */
function fitsComponent({ component, state, snapshot, page, source }: Record<string, unknown>): boolean {
  if (typeof component !== 'string') return false;
  if (Object.hasOwn(BASE_PROPS, component)) {
    return BASE_STATES.includes(state) && snapshot === null && (page === undefined || (component === 'table' && state === 'partial'
      && isPlainObject(page) && typeof page.shown === 'number' && typeof page.total === 'number'));
  }
  return Object.hasOwn(FINANCE_PROPS, component) && FINANCE_STATES.includes(state) && isPlainObject(snapshot) && page === undefined
    && isPlainObject(source) && typeof source.label === 'string' && typeof source.asOf === 'string';
}

/** Checks the envelope only. The catalog validated the props before the write. */
function widgetOf(row: WidgetRow): WidgetRecord {
  let item: unknown;
  try {
    item = JSON.parse(row.item);
  } catch {
    throw new StoreFormatError(`Invalid item JSON for widget ${row.id}`);
  }
  if (!isPlainObject(item) || item.kind !== 'widget' || item.specVersion !== 1 || item.id !== `w${row.id}`
    || !Number.isInteger(item.rev) || (item.rev as number) < 1 || (item.rev as number) > WIDGET_LIMITS.revsPerWidget
    || !isPlainObject(item.props) || !fitsComponent(item)
    || Object.hasOwn(item, 'acceptedActions')) {
    throw new StoreFormatError(`Invalid item for widget ${row.id}`);
  }
  // SAFETY: The envelope was checked above, and only `buildWidgetItem` makes the items that this store writes.
  return { anchor: row.anchor, threadId: row.thread_id, turnId: row.turn_id, item: item as unknown as HostItem };
}

interface ReportRow { id: number; bot_id: string; thread_id: string; turn_id: string; anchor: number; rev: number; payload: string; subjects: string; items: string }
const VISIBLE_REPORT = 'bot_id = ? AND thread_id = ? AND anchor >= ?';

const isStrings = (value: unknown): value is string[] => Array.isArray(value) && value.every(entry => typeof entry === 'string');
const isCopies = (value: unknown): value is ReportItemCopy[] => Array.isArray(value)
  && value.every(copy => isPlainObject(copy) && typeof copy.ref === 'string' && Object.hasOwn(copy, 'item') && Object.keys(copy).length === 2);

/** A stored report: its payload must be an L1 payload under this row's id. */
function reportOf(row: ReportRow): ReportRecord {
  let payload: unknown, subjects: unknown, items: unknown;
  try {
    [payload, subjects, items] = [JSON.parse(row.payload), JSON.parse(row.subjects), JSON.parse(row.items)];
  } catch {
    throw new StoreFormatError(`Invalid JSON for report ${row.id}`);
  }
  const parsed = reportPayload.safeParse(payload);
  if (!parsed.success || parsed.data.reportId !== `r${row.id}` || !Number.isSafeInteger(row.rev) || row.rev < 1
    || !isStrings(subjects) || !isCopies(items)) {
    throw new StoreFormatError(`Invalid report ${row.id}`);
  }
  return { id: `r${row.id}`, botId: row.bot_id, threadId: row.thread_id, turnId: row.turn_id, anchor: row.anchor, rev: row.rev, payload: parsed.data, subjects, items };
}

/** The row id of a well-formed `r<n>` key, or undefined. */
function reportRowId(key: string): number | undefined {
  const id = Number(key.slice(1));
  return key.startsWith('r') && Number.isSafeInteger(id) && `r${id}` === key ? id : undefined;
}

interface PageRow { id: number; bot_id: string; thread_id: string; turn_id: string; anchor: number; title: string; current_version: number }
interface PageVersionRow { page_id: number; version: number; bytes: number; note: string | null; created_at: number }

function pageVersionOf(row: PageVersionRow): PageVersionSummary {
  return {
    version: row.version,
    bytes: row.bytes,
    ...(row.note === null ? {} : { note: row.note }),
    createdAt: row.created_at,
  };
}

function pageOf(row: PageRow, versions: readonly PageVersionSummary[]): PageRecord {
  return {
    id: `g${row.id}`,
    pageId: row.id,
    botId: row.bot_id,
    threadId: row.thread_id,
    turnId: row.turn_id,
    anchor: row.anchor,
    title: row.title,
    version: row.current_version,
    versions,
  };
}

/** A refusal that only Host state decides, in the shape of the validator's refusals. */
export function refuseCall<E extends string>(error: E, keyword: string, pointer: string, message: string): { ok: false; failure: ToolFailure<E> } {
  return { ok: false, failure: { error, reason: keyword, issues: [{ pointer, keyword, message }], truncated: false } };
}

export const widgetTaskInactive = () => refuseCall('WIDGET_TASK_INACTIVE', 'task-inactive', '', 'This task can no longer use the widget toolset');
export const reportNotFound = () => refuseCall('REPORT_NOT_FOUND', 'report-not-found', '/reportId',
  'No visible report has this id; call read_report without reportId to list visible reports in this thread');

/**
 * The Host store (#1499 s1.4): the app's own SQLite with the roster and its revision, the transcript, the
 * widgets and reports, and the per-thread clear epochs. It is the team and history authority of K8 in `team: 'external'` mode. Every write is one transaction.
 */
export class HostStore {
  private readonly db: DatabaseSync;
  private readonly now: () => number;
  private constructor(db: DatabaseSync, now: () => number) {
    this.db = db;
    this.now = now;
  }

  /** Opens the store, creating the schema in an empty file. Another version is refused before a writable open. */
  static open(file: string, now: () => number = Date.now): HostStore {
    const dbPath = sqliteOpenPath(file);
    if (file !== ':memory:' && statSync(dbPath, { throwIfNoEntry: false })) {
      // A read-only SQLite connection sees committed WAL frames without checkpointing on close.
      const reader = new DatabaseSync(dbPath, { readOnly: true });
      try {
        assertSupportedStore(reader, file);
      } finally {
        reader.close();
      }
    }
    const db = new DatabaseSync(dbPath);
    const store = new HostStore(db, now);
    try {
      // Recheck in case the existing file changed between the two opens.
      const version = assertSupportedStore(db, file);
      db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
      if (version === 'empty') {
        store.transaction(() => db.exec(SCHEMA));
        db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      }
      return store;
    } catch (error) {
      db.close();
      throw error;
    }
  }

  close(): void { this.db.close(); }

  private transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  inboundMcpEnabled(): boolean {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = 'inbound_mcp_enabled'").get();
    return row?.value === 1;
  }

  setInboundMcpEnabled(enabled: boolean): void {
    this.db.prepare("UPDATE meta SET value = ? WHERE key = 'inbound_mcp_enabled'").run(Number(enabled));
  }

  addInboundMcpKey(key: StoredInboundMcpKey): void {
    this.db.prepare(`INSERT INTO inbound_mcp_keys (key_id, name, salt, digest, scopes_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run(key.keyId, key.name, key.salt, key.digest, JSON.stringify(key.scopes), key.createdAt);
  }

  inboundMcpKey(keyId: string): StoredInboundMcpKey | undefined {
    const row = this.db.prepare(`SELECT key_id AS keyId, name, salt, digest, scopes_json AS scopesJson, created_at AS createdAt,
      last_used_at AS lastUsedAt, revoked_at AS revokedAt FROM inbound_mcp_keys WHERE key_id = ?`).get(keyId) as
      (Omit<StoredInboundMcpKey, 'scopes'> & { scopesJson: string }) | undefined;
    if (row === undefined) return undefined;
    const { scopesJson, ...key } = row;
    return { ...key, scopes: JSON.parse(scopesJson) };
  }

  inboundMcpKeys(): InboundMcpKeyView[] {
    const rows = this.db.prepare(`SELECT key_id AS keyId, name, scopes_json AS scopesJson, created_at AS createdAt,
      last_used_at AS lastUsedAt, revoked_at AS revokedAt FROM inbound_mcp_keys ORDER BY created_at DESC, key_id`).all() as
      (Omit<InboundMcpKeyView, 'scopes'> & { scopesJson: string })[];
    return rows.map(({ scopesJson, ...key }) => ({ ...key, scopes: JSON.parse(scopesJson) }));
  }

  revokeInboundMcpKey(keyId: string): boolean {
    return this.db.prepare(`UPDATE inbound_mcp_keys SET revoked_at = coalesce(revoked_at, ?) WHERE key_id = ?`)
      .run(this.now(), keyId).changes !== 0;
  }

  recordInboundMcpCall(call: Omit<InboundMcpCallLogEntry, 'id'>): void {
    this.transaction(() => {
      this.db.prepare(`INSERT INTO inbound_mcp_calls
        (at, key_id, key_name, transport, method, tool_name, scope, outcome, http_status, duration_ms)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(call.at, call.keyId, call.keyName, call.transport, call.method,
          call.toolName, call.scope, call.outcome, call.httpStatus, call.durationMs);
      this.db.prepare(`DELETE FROM inbound_mcp_calls WHERE id <= (
        SELECT id FROM inbound_mcp_calls ORDER BY id DESC LIMIT 1 OFFSET 500)`).run();
      if (call.keyId !== null) {
        this.db.prepare('UPDATE inbound_mcp_keys SET last_used_at = max(coalesce(last_used_at, 0), ?) WHERE key_id = ?')
          .run(call.at, call.keyId);
      }
    });
  }

  inboundMcpCallCount(): number {
    return this.db.prepare('SELECT count(*) AS count FROM inbound_mcp_calls').get()!.count as number;
  }

  inboundMcpCalls({ limit = 50, beforeId, keyId }: McpCallLogParams): InboundMcpCallLogEntry[] {
    return this.db.prepare(`SELECT id, at, key_id AS keyId, key_name AS keyName, transport, method,
      tool_name AS toolName, scope, outcome, http_status AS httpStatus, duration_ms AS durationMs
      FROM inbound_mcp_calls WHERE (? IS NULL OR id < ?) AND (? IS NULL OR key_id = ?)
      ORDER BY id DESC LIMIT ?`).all(beforeId ?? null, beforeId ?? null, keyId ?? null, keyId ?? null, limit) as unknown as InboundMcpCallLogEntry[];
  }

  private bumpRevision(to?: number): void {
    if (to === undefined) this.db.prepare(`UPDATE meta SET value = value + 1 WHERE key = 'team_revision'`).run();
    else this.db.prepare(`UPDATE meta SET value = ? WHERE key = 'team_revision'`).run(to);
  }

  /** The current roster: what `applyTeam` sends. */
  roster(): Roster {
    const { value } = this.db.prepare(`SELECT value FROM meta WHERE key = 'team_revision'`).get() as { value: number };
    const rows = this.db.prepare(`SELECT * FROM bots WHERE archived = 0 ORDER BY created, id`).all() as BotRecord[];
    return { revision: value, bots: rows.map(profileOf), rooms: this.rooms().filter(room => !room.archived).map(({ archived: _, ...room }) => room) };
  }

  /** Every Bot, archived ones included, for the UI. */
  bots(): BotRow[] {
    const rows = this.db.prepare(`SELECT * FROM bots ORDER BY created, id`).all() as BotRecord[];
    return rows.map(row => ({ ...profileOf(row), archived: row.archived === 1 }));
  }

  /**
   * Creates or edits a Bot and bumps the team revision. An archived Bot cannot be edited. An unchanged profile writes nothing.
   * `admit` sees the candidate roster and the Bot's prior profile before anything is written; a throw leaves the store unchanged.
   */
  saveBot(profile: BotProfile, admit: (candidate: Roster, prior: BotProfile | undefined) => void): Roster {
    return this.transaction(() => {
      const row = this.db.prepare(`SELECT * FROM bots WHERE id = ?`).get(profile.id) as BotRecord | undefined;
      if (row?.archived === 1) throw new StoreConflictError(`Bot ${profile.id} is archived`);
      const prior = row && profileOf(row);
      const { toolsets: selectedToolsets, skills: selectedSkills, preset: selectedPreset, ...base } = profile;
      if (selectedPreset === '') throw new Error('Bot preset must be a non-empty string');
      // Omitted fields leave selections and preset alone on a profile-only edit. An explicit [] clears selections.
      const toolsets = canonicalIds(selectedToolsets ?? prior?.toolsets);
      const skills = canonicalIds(selectedSkills ?? prior?.skills);
      const preset = selectedPreset ?? prior?.preset;
      if (prior && prior.name === profile.name && prior.role === profile.role && prior.persona === profile.persona && prior.model === profile.model
        && prior.preset === preset
        && sameList(prior.toolsets, toolsets) && sameList(prior.skills, skills) && prior.dreaming === profile.dreaming) return this.roster();
      const next = { ...base, ...(preset === undefined ? {} : { preset }), ...(toolsets ? { toolsets } : {}), ...(skills ? { skills } : {}) };
      const current = this.roster();
      const bots = prior ? current.bots.map(bot => bot.id === next.id ? next : bot) : [...current.bots, next];
      admit({ revision: current.revision + 1, bots, rooms: current.rooms }, prior);
      this.db.prepare(`INSERT INTO bots (id, name, role, persona, model, preset, created, toolsets, skills, dreaming) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (id) DO UPDATE SET name = excluded.name, role = excluded.role, persona = excluded.persona, model = excluded.model,
          preset = excluded.preset, toolsets = excluded.toolsets, skills = excluded.skills, dreaming = excluded.dreaming`)
        .run(next.id, next.name, next.role, next.persona, next.model, preset ?? null, this.now(), JSON.stringify(toolsets ?? []), JSON.stringify(skills ?? []),
          next.dreaming === false ? 0 : 1);
      this.bumpRevision();
      return this.roster();
    });
  }

  /** Archives a Bot for good and bumps the team revision. Its transcript stays. */
  archiveBot(id: string): Roster {
    return this.transaction(() => {
      const row = this.db.prepare(`SELECT archived FROM bots WHERE id = ?`).get(id) as { archived: number } | undefined;
      if (!row) throw new StoreConflictError(`Unknown Bot ${id}`);
      if (row.archived === 1) return this.roster();
      this.db.prepare(`UPDATE bots SET archived = 1 WHERE id = ?`).run(id);
      // A snapshot lists only unarchived Bots, so the archived Bot leaves every room in the same revision.
      this.db.prepare(`DELETE FROM room_members WHERE bot_id = ?`).run(id);
      this.bumpRevision();
      return this.roster();
    });
  }

  /**
   * K8 refused the store's roster as `stale_team`: its ledger holds a revision at or above this one. The store stays the
   * authority, so the same roster moves to the first revision above K8's.
   */
  raiseRevision(above: number): Roster {
    return this.transaction(() => {
      if (this.roster().revision <= above) this.bumpRevision(above + 1);
      return this.roster();
    });
  }

  private requireBot(botId: string): void {
    const row = this.db.prepare(`SELECT archived FROM bots WHERE id = ?`).get(botId) as { archived: number } | undefined;
    if (!row) throw new StoreConflictError(`Unknown Bot ${botId}`);
    if (row.archived === 1) throw new StoreConflictError(`Bot ${botId} is archived`);
  }

  private entryByActionId(actionId: string): EntryRow | undefined {
    return this.db.prepare(`SELECT * FROM entries WHERE action_id = ?`).get(actionId) as EntryRow | undefined;
  }

  private insertInput(actionId: string, botId: string, threadId: string, text: string): InputEntry {
    this.requireBot(botId);
    const row = this.db.prepare(`INSERT INTO entries (kind, bot_id, thread_id, action_id, text, at) VALUES ('input', ?, ?, ?, ?, ?) RETURNING *`)
      .get(botId, threadId, actionId, text, this.now()) as unknown as EntryRow;
    return entryOf(row) as InputEntry;
  }

  /**
   * Writes a user send to one thread, keyed by its action id, before K8 sees it. A retry with the same arguments returns
   * the first entry. K8 judges the thread (its Bot, closed or not) when it receives the input.
   */
  recordInput(actionId: string, botId: string, threadId: string, text: string): InputEntry {
    return this.transaction(() => {
      const prior = this.entryByActionId(actionId);
      if (prior) {
        if (prior.kind !== 'input' || prior.bot_id !== botId || prior.thread_id !== threadId || prior.text !== text) {
          throw new StoreConflictError(`Action ${actionId} was committed with other arguments`);
        }
        return entryOf(prior) as InputEntry;
      }
      return this.insertInput(actionId, botId, threadId, text);
    });
  }

  /** Commits a first submission against the current revision, or returns the input already bound to that action. */
  recordWidgetAction({ botId, widgetId, action, actionKey, values }: WidgetActionSubmission): InputEntry {
    const id = Number(widgetId.slice(1));
    if (!Number.isSafeInteger(id) || `w${id}` !== widgetId) throw new WidgetActionInputError('Unknown widget for this Bot');
    return this.transaction(() => {
      const row = this.db.prepare(`SELECT * FROM widgets WHERE id = ? AND bot_id = ?`).get(id, botId) as WidgetRow | undefined;
      if (!row) throw new WidgetActionInputError('Unknown widget for this Bot');
      // SQLite TEXT replaces lone surrogates, so encode the action ID before binding it.
      const storedAction = JSON.stringify(action);
      const binding = this.db.prepare(`SELECT action_key FROM widget_actions WHERE widget_id = ? AND action = ?`)
        .get(id, storedAction) as { action_key: string } | undefined;
      if (binding) {
        if (binding.action_key !== actionKey) throw new StoreConflictError('Widget action was committed with another action key');
        const input = this.entryByActionId(actionKey);
        if (input?.kind !== 'input' || input.bot_id !== botId) throw new StoreFormatError(`Invalid input binding for widget ${id}`);
        return entryOf(input) as InputEntry;
      }

      const { item } = widgetOf(row);
      const checked = checkWidgetAction(item, action, values);
      if (!checked.ok) throw new WidgetActionInputError(checked.message);
      if (this.entryByActionId(actionKey)) throw new StoreConflictError(`Action ${actionKey} was already committed`);
      // A widget action is an input to the thread that owns the widget.
      const input = this.insertInput(actionKey, botId, row.thread_id, widgetActionText(item, checked.values));
      this.db.prepare(`INSERT INTO widget_actions (widget_id, action, action_key) VALUES (?, ?, ?)`).run(id, storedAction, actionKey);
      return input;
    });
  }

  /** Records the Turn that K8 committed for an input, and places that Turn at the input's position. */
  bindInput(actionId: string, turnId: string): void {
    this.transaction(() => {
      const row = this.db.prepare(`SELECT * FROM entries WHERE action_id = ? AND kind = 'input'`).get(actionId) as EntryRow | undefined;
      if (!row) throw new StoreConflictError(`Unknown input ${actionId}`);
      if (row.turn_id !== null && row.turn_id !== turnId) throw new StoreConflictError(`Input ${actionId} is bound to Turn ${row.turn_id}`);
      this.db.prepare(`UPDATE entries SET turn_id = ? WHERE seq = ?`).run(turnId, row.seq);
      this.db.prepare(`UPDATE turns SET seq = ? WHERE turn_id = ?`).run(row.seq, turnId);
    });
  }

  /**
   * Inputs written to the transcript whose K8 commit is not recorded yet and that K8 did not refuse: a restart resolves
   * them through `inputRoot`.
   */
  unboundInputs(): InputEntry[] {
    return (this.db.prepare(`SELECT * FROM entries WHERE kind = 'input' AND turn_id IS NULL AND refused IS NULL ORDER BY seq`).all() as unknown as EntryRow[])
      .map(row => entryOf(row) as InputEntry);
  }

  /**
   * Records that K8 refused an unbound input for good (ADR-057 D4a: its thread closed before K8 took it). The entry stays
   * in its thread with the code, and no restart sends it again.
   */
  refuseInput(actionId: string, code: string): void {
    this.transaction(() => {
      const row = this.entryByActionId(actionId);
      if (row?.kind !== 'input') throw new StoreConflictError(`Unknown input ${actionId}`);
      if (row.turn_id !== null) throw new StoreConflictError(`Input ${actionId} is bound to Turn ${row.turn_id}`);
      this.db.prepare(`UPDATE entries SET refused = ? WHERE seq = ?`).run(code, row.seq);
    });
  }

  /** Advances one thread's context epoch. A retry with the same action id writes nothing. */
  recordClear(actionId: string, botId: string, threadId: string): void {
    this.transaction(() => {
      const prior = this.db.prepare(`SELECT kind, bot_id, thread_id FROM entries WHERE action_id = ?`).get(actionId) as { kind: string; bot_id: string; thread_id: string } | undefined;
      if (prior) {
        if (prior.kind !== 'clear' || prior.bot_id !== botId || prior.thread_id !== threadId) throw new StoreConflictError(`Action ${actionId} was committed with other arguments`);
        return;
      }
      this.requireBot(botId);
      this.db.prepare(`INSERT INTO entries (kind, bot_id, thread_id, action_id, at) VALUES ('clear', ?, ?, ?, ?)`).run(botId, threadId, actionId, this.now());
    });
  }

  /**
   * Writes the latest projection of a Turn and, when given, its accepted reply in one transaction. A Turn first seen here
   * (not an input Turn) is placed after every entry so far. The reply is keyed by task id, so a replay writes it once.
   */
  recordTurn(projection: TurnProjection, reply?: { taskId: string; text: string }): void {
    this.transaction(() => {
      const seq = (this.db.prepare(`SELECT COALESCE(MAX(seq), 0) AS seq FROM entries`).get() as { seq: number }).seq;
      this.db.prepare(`INSERT INTO turns (turn_id, bot_id, thread_id, root, seq, projection, concluded) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (turn_id) DO UPDATE SET projection = excluded.projection, concluded = excluded.concluded`)
        .run(projection.id, projection.botId, projection.threadId ?? null, projection.root, this.boundSeq(projection.id) ?? seq, JSON.stringify(projection),
          projection.conclusion === undefined ? 0 : 1);
      if (!reply) return;
      if (projection.threadId === undefined) throw new StoreConflictError(`Turn ${projection.id} has a reply but no thread`);
      const prior = this.db.prepare(`SELECT turn_id, text FROM entries WHERE task_id = ?`).get(reply.taskId) as { turn_id: string; text: string } | undefined;
      if (prior) {
        if (prior.turn_id !== projection.id || prior.text !== reply.text) throw new StoreConflictError(`Reply of task ${reply.taskId} was written with another body`);
        return;
      }
      this.db.prepare(`INSERT INTO entries (kind, bot_id, thread_id, text, turn_id, task_id, at) VALUES ('reply', ?, ?, ?, ?, ?, ?)`)
        .run(projection.botId, projection.threadId, reply.text, projection.id, reply.taskId, this.now());
    });
  }

  /** One thread's whole transcript in commit order. The UI folds entries above its latest `clear`; nothing is deleted. */
  transcript(threadId: string): TranscriptEntry[] {
    return (this.db.prepare(`SELECT * FROM entries WHERE thread_id = ? ORDER BY seq`).all(threadId) as unknown as EntryRow[]).map(entryOf);
  }

  /** One entry by its `seq`, or undefined. */
  entry(seq: number): TranscriptEntry | undefined {
    const row = this.db.prepare(`SELECT * FROM entries WHERE seq = ?`).get(seq) as EntryRow | undefined;
    return row && entryOf(row);
  }

  /**
   * What the rail previews (#2698 D1): each Bot's latest transcript entry, and the Turn records the conversation places
   * after it (at or past its `seq`, in the order {@link turns} gives), for every Bot at once.
   */
  latest(): { entries: TranscriptEntry[]; turns: TurnRecord[] } {
    const last = `SELECT bot_id, MAX(seq) AS seq FROM entries GROUP BY bot_id`;
    const entries = (this.db.prepare(`SELECT e.* FROM entries e JOIN (${last}) m ON e.seq = m.seq`).all() as unknown as EntryRow[]).map(entryOf);
    const turns = (this.db.prepare(`SELECT t.*, e.text AS reply FROM turns t LEFT JOIN (${last}) m ON m.bot_id = t.bot_id
      LEFT JOIN entries e ON e.kind = 'reply' AND e.turn_id = t.turn_id
      WHERE t.seq >= COALESCE(m.seq, 0) ORDER BY t.seq, t.turn_id`).all() as unknown as TurnRow[]).map(turnOf);
    return { entries, turns };
  }

  /** When each thread's transcript rows last changed, epoch ms, by thread id: the threads' times (#2711). */
  threadTimes(): Map<string, number> {
    return new Map((this.db.prepare(`SELECT thread_id, MAX(at) AS at FROM entries GROUP BY thread_id`).all() as Array<{ thread_id: string; at: number }>)
      .map(row => [row.thread_id, row.at] as const));
  }

  /** The `seq` of the input that a Turn answers, once the input is bound to it. */
  private boundSeq(turnId: string): number | undefined {
    return (this.db.prepare(`SELECT seq FROM entries WHERE kind = 'input' AND turn_id = ?`).get(turnId) as { seq: number } | undefined)?.seq;
  }

  /**
   * Writes one `render_widget` call: a new widget, or the next rev of the one that `replaces` names. A refusal writes
   * nothing. Like `recordTurn`, it takes the started Turn of an archived Bot. The caller must not await between its
   * last check and this call.
   */
  writeWidget(args: ModelArgs, caller: WidgetCaller, payload?: unknown): WidgetOutcome<RenderWidgetResult> {
    const unboundSeq = args.replaces === undefined ? this.unboundSeq(caller) : undefined;
    return this.transaction(() => {
      const turn = caller.activeTurn();
      if (!turn) return widgetTaskInactive();
      return args.replaces === undefined
        ? this.addWidget(args, turn, unboundSeq, payload)
        : this.replaceWidget(args, turn, Number(args.replaces.slice(1)), payload);
    });
  }

  /**
   * The `seq` of the input that the caller's user Turn answers while K8 has not bound it: `send` binds an input only
   * after K8's drain, so a running Turn may have none yet. Call it before BEGIN: the lookup can wait for the
   * `k8.sqlite` lock, and this way it does not hold the write lock of this store.
   */
  private unboundSeq(caller: WidgetCaller): number | undefined {
    const asking = caller.activeTurn();
    if (asking?.source !== 'user' || this.boundSeq(asking.id) !== undefined) return undefined;
    return this.unboundInputs().find(input => input.threadId === asking.threadId && caller.inputRoot(input.actionId, input.threadId) === asking.id)?.seq;
  }

  /** The anchor base of a Turn's widgets and report (ADR-053 D2): its input, else its thread's latest entry. */
  private turnAnchor(turn: { id: string; threadId: string }, unboundSeq: number | undefined): number {
    const last = this.db.prepare(`SELECT COALESCE(MAX(seq), 0) AS seq FROM entries WHERE thread_id = ?`).get(turn.threadId) as { seq: number };
    return this.boundSeq(turn.id) ?? unboundSeq ?? last.seq;
  }

  private addWidget(args: ModelArgs, turn: { id: string; botId: string; threadId: string }, unboundSeq: number | undefined, payload: unknown): WidgetOutcome<RenderWidgetResult> {
    const { n } = this.db.prepare(`SELECT count(*) AS n FROM widgets WHERE turn_id = ?`).get(turn.id) as { n: number };
    if (n >= WIDGET_LIMITS.widgetsPerTurn) {
      return refuseCall('WIDGET_TURN_LIMIT', 'widgets-per-turn', '', `This turn already has ${WIDGET_LIMITS.widgetsPerTurn} widgets`);
    }
    const { value } = this.db.prepare(`SELECT value FROM meta WHERE key = 'widget_seq'`).get() as { value: number };
    const id = value + 1;
    const built = buildWidgetItem(args, { id: `w${id}`, rev: 1 }, payload);
    if (!built.ok) return built;
    this.db.prepare(`UPDATE meta SET value = ? WHERE key = 'widget_seq'`).run(id);
    this.db.prepare(`INSERT INTO widgets (id, bot_id, thread_id, turn_id, anchor, item) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(id, turn.botId, turn.threadId, turn.id, this.turnAnchor(turn, unboundSeq), JSON.stringify(built.value));
    return { ok: true, value: { id: built.value.id, rev: 1 } };
  }

  /** A Turn replaces only a widget of its own thread that no clear of that thread folded (ADR-057: a thread owns its widgets). */
  private replaceWidget(args: ModelArgs, turn: { botId: string; threadId: string }, id: number, payload: unknown): WidgetOutcome<RenderWidgetResult> {
    const row = this.db.prepare(`SELECT * FROM widgets WHERE id = ? AND bot_id = ? AND thread_id = ?`).get(id, turn.botId, turn.threadId) as WidgetRow | undefined;
    if (!row || row.anchor < this.clearSeq(turn.threadId)) {
      return refuseCall('WIDGET_NOT_FOUND', 'not-found', '/replaces', 'No widget that this Bot can replace has this id');
    }
    const { item } = widgetOf(row);
    if (item.component !== args.component) {
      return refuseCall('WIDGET_INVALID', 'component-mismatch', '/component', `The replaced widget is a ${item.component}`);
    }
    if (item.rev >= WIDGET_LIMITS.revsPerWidget) {
      return refuseCall('WIDGET_TURN_LIMIT', 'revs-per-widget', '/replaces', `This widget already has ${WIDGET_LIMITS.revsPerWidget} revs`);
    }
    const built = buildWidgetItem(args, { id: item.id, rev: item.rev + 1 }, payload);
    if (!built.ok) return built;
    this.db.prepare(`UPDATE widgets SET item = ? WHERE id = ?`).run(JSON.stringify(built.value), id);
    return { ok: true, value: { id: built.value.id, rev: built.value.rev } };
  }

  /** The Bot's widgets in the order of their numeric ids. */
  widgets(botId: string): WidgetRecord[] {
    const rows = this.db.prepare(`SELECT w.*, (
      SELECT json_group_array(a.action ORDER BY e.seq) FROM widget_actions a
      JOIN entries e ON e.action_id = a.action_key AND e.bot_id = w.bot_id
      WHERE a.widget_id = w.id AND e.kind = 'input' AND e.turn_id IS NOT NULL
    ) AS accepted_actions FROM widgets w WHERE w.bot_id = ? ORDER BY w.id`).all(botId) as unknown as (WidgetRow & { accepted_actions: string })[];
    return rows.map(row => {
      const record = widgetOf(row);
      const acceptedActions = (JSON.parse(row.accepted_actions) as string[]).map(action => JSON.parse(action) as string);
      return acceptedActions.length === 0 ? record : { ...record, item: { ...record.item, acceptedActions } };
    });
  }

  /**
   * A widget as a report block may cite it (ADR-056 D3): its Turn, whether a clear folded it, and its current item.
   * Undefined when the Bot has no widget with this id.
   */
  widgetSource(botId: string, widgetId: string): WidgetSource | undefined {
    const id = Number(widgetId.slice(1));
    if (!widgetId.startsWith('w') || !Number.isSafeInteger(id) || `w${id}` !== widgetId) return undefined;
    const row = this.db.prepare(`SELECT * FROM widgets WHERE id = ? AND bot_id = ?`).get(id, botId) as (WidgetRow & { turn_id: string }) | undefined;
    if (!row) return undefined;
    return { turnId: row.turn_id, folded: row.anchor < this.clearSeq(row.thread_id), item: widgetOf(row).item };
  }

  /**
   * Writes one accepted `compose_report` call (ADR-056 D3, D5): K8's check, the per-Turn quota, the report's id, then
   * `stage`, which forms the payload under that id and may still refuse. A refusal writes nothing and uses no id. The
   * caller must not await between its last check and this call.
   */
  writeReport(caller: WidgetCaller, stage: (id: ReportItemId) => ReportToolOutcome<StagedReport>): ReportToolOutcome<ReportWriteResult> {
    const unboundSeq = this.unboundSeq(caller);
    return this.transaction(() => {
      const turn = caller.activeTurn();
      if (!turn) return widgetTaskInactive();
      const { n } = this.db.prepare(`SELECT count(*) AS n FROM reports WHERE turn_id = ?`).get(turn.id) as { n: number };
      if (n >= WIDGET_LIMITS.reportsPerTurn) {
        return refuseCall('REPORT_TURN_LIMIT', 'reports-per-turn', '', `This turn already has ${WIDGET_LIMITS.reportsPerTurn} report`);
      }
      const { value } = this.db.prepare(`SELECT value FROM meta WHERE key = 'report_seq'`).get() as { value: number };
      const id: ReportItemId = `r${value + 1}`;
      const staged = stage(id);
      if (!staged.ok) return staged;
      const { payload, subjects, items } = staged.value;
      if (payload.reportId !== id) throw new Error(`A staged report must carry its id ${id}`);
      this.db.prepare(`UPDATE meta SET value = ? WHERE key = 'report_seq'`).run(value + 1);
      this.db.prepare(`INSERT INTO reports (id, bot_id, thread_id, turn_id, anchor, rev, payload, subjects, items) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)`)
        .run(value + 1, turn.botId, turn.threadId, turn.id, this.turnAnchor(turn, unboundSeq), JSON.stringify(payload), JSON.stringify(subjects), JSON.stringify(items));
      return { ok: true, value: { id, rev: 1 } };
    });
  }

  /** One report of a Bot, or undefined when the Bot has no report under this key. */
  report(botId: string, key: string): ReportRecord | undefined {
    const id = reportRowId(key);
    if (id === undefined) return undefined;
    const row = this.db.prepare(`SELECT * FROM reports WHERE id = ? AND bot_id = ?`).get(id, botId) as ReportRow | undefined;
    return row && reportOf(row);
  }

  /** Model tools may address only reports visible in the calling Turn's thread. */
  visibleReport(turn: Pick<ReportRecord, 'botId' | 'threadId'>, key: string): ReportRecord | undefined {
    const id = reportRowId(key);
    if (id === undefined) return undefined;
    const row = this.db.prepare(`SELECT * FROM reports WHERE ${VISIBLE_REPORT} AND id = ?`)
      .get(turn.botId, turn.threadId, this.clearSeq(turn.threadId), id) as ReportRow | undefined;
    return row && reportOf(row);
  }

  /** Visible reports in transcript order, newest first. */
  visibleReports(turn: Pick<ReportRecord, 'botId' | 'threadId'>, limit = 20): { reports: ReportRecord[]; truncated: boolean } {
    const rows = this.db.prepare(`SELECT * FROM reports WHERE ${VISIBLE_REPORT} ORDER BY anchor DESC, id DESC LIMIT ?`)
      .all(turn.botId, turn.threadId, this.clearSeq(turn.threadId), limit + 1) as unknown as ReportRow[];
    return { reports: rows.slice(0, limit).map(reportOf), truncated: rows.length > limit };
  }

  /** Checks visibility and quotas, then materializes and charges an accepted patch in one transaction. */
  patchReport(caller: WidgetCaller, key: string, stage: (record: ReportRecord, turnId: string) => ReportToolOutcome<StagedReport>):
    ReportToolOutcome<ReportWriteResult> {
    return this.transaction(() => {
      const turn = caller.activeTurn();
      if (!turn) return widgetTaskInactive();
      const record = this.visibleReport(turn, key);
      if (!record) return reportNotFound();
      if (record.rev >= WIDGET_LIMITS.revsPerReport) {
        return refuseCall('REPORT_TURN_LIMIT', 'revs-per-report', '', 'This report has reached its patch revision limit');
      }
      const count = this.db.prepare(`SELECT patches FROM report_turn_patches WHERE turn_id = ?`).get(turn.id) as { patches: number } | undefined;
      if ((count?.patches ?? 0) >= WIDGET_LIMITS.reportPatchesPerTurn) {
        return refuseCall('REPORT_TURN_LIMIT', 'report-patches-per-turn', '', 'This turn has reached its report patch limit');
      }
      const staged = stage(record, turn.id);
      if (!staged.ok) return staged;
      const rev = this.replaceReport(record, staged.value);
      this.db.prepare(`INSERT INTO report_turn_patches (turn_id, patches) VALUES (?, 1)
        ON CONFLICT(turn_id) DO UPDATE SET patches = patches + 1`).run(turn.id);
      return { ok: true, value: { id: record.id, rev } };
    });
  }

  /** The Bot's reports in the order of their numeric ids. */
  reports(botId: string): ReportRecord[] {
    return (this.db.prepare(`SELECT * FROM reports WHERE bot_id = ? ORDER BY id`).all(botId) as unknown as ReportRow[]).map(reportOf);
  }

  /**
   * Creates one web page artifact (ADR-0070 D2–D4): checks active Turn, per-Turn write cap, per-Bot page count, and
   * per-Bot total bytes in one transaction, allocates `pageId`, writes `v1.html` once, and commits metadata only.
   */
  createPage(
    caller: PageCaller,
    input: { readonly title: string; readonly bytes: number },
    writeVersion: (botId: string, pageId: number) => () => void,
  ): PageOutcome<PageWriteResult> {
    const unboundSeq = this.unboundSeq(caller);
    return this.transaction(() => {
      const turn = caller.activeTurn();
      if (!turn) return pageTaskInactive();
      const { n: turnWrites } = this.db.prepare(`SELECT count(*) AS n FROM page_versions WHERE turn_id = ?`).get(turn.id) as { n: number };
      if (turnWrites >= PAGE_LIMITS.writesPerTurn) {
        return refusePage('PAGE_TURN_LIMIT', 'writes-per-turn', '', `This turn already reached the limit of ${PAGE_LIMITS.writesPerTurn} page writes`);
      }
      const { n: botPages } = this.db.prepare(`SELECT count(*) AS n FROM pages WHERE bot_id = ?`).get(turn.botId) as { n: number };
      if (botPages >= PAGE_LIMITS.pagesPerBot) {
        return refusePage('PAGE_COUNT_LIMIT', 'pages-per-bot', '', `This Bot already has the maximum of ${PAGE_LIMITS.pagesPerBot} pages`);
      }
      const { total } = this.db.prepare(`SELECT COALESCE(SUM(v.bytes), 0) AS total FROM page_versions v JOIN pages p ON p.id = v.page_id WHERE p.bot_id = ?`)
        .get(turn.botId) as { total: number };
      if (total + input.bytes > PAGE_LIMITS.botTotalBytes) {
        return refusePage('PAGE_STORAGE_LIMIT', 'bot-total-bytes', '', `This page would exceed the ${PAGE_LIMITS.botTotalBytes}-byte per-Bot page storage limit`);
      }
      const { value } = this.db.prepare(`SELECT value FROM meta WHERE key = 'page_seq'`).get() as { value: number };
      const pageId = value + 1;
      const rollback = writeVersion(turn.botId, pageId);
      try {
        this.db.prepare(`UPDATE meta SET value = ? WHERE key = 'page_seq'`).run(pageId);
        this.db.prepare(`INSERT INTO pages (id, bot_id, thread_id, turn_id, anchor, title, current_version) VALUES (?, ?, ?, ?, ?, ?, 1)`)
          .run(pageId, turn.botId, turn.threadId, turn.id, this.turnAnchor(turn, unboundSeq), input.title);
        this.db.prepare(`INSERT INTO page_versions (page_id, version, turn_id, bytes, note, created_at) VALUES (?, 1, ?, ?, NULL, ?)`)
          .run(pageId, turn.id, input.bytes, this.now());
        return { ok: true, value: { pageId, version: 1 } };
      } catch (error) {
        rollback();
        throw error;
      }
    });
  }

  /**
   * Appends one immutable version to a page owned by the calling Bot (ADR-0070 D2–D4). Refuses stale `baseVersion`,
   * per-Turn write cap, per-page version cap, and per-Bot storage cap without writing files or rows.
   */
  updatePage(
    caller: PageCaller,
    input: { readonly pageId: number; readonly baseVersion: number; readonly note?: string },
    prepare: (page: PageRecord) => PageOutcome<{ readonly bytes: number; write(): () => void }>,
  ): PageOutcome<PageWriteResult> {
    return this.transaction(() => {
      const turn = caller.activeTurn();
      if (!turn) return pageTaskInactive();
      const page = this.page(turn.botId, input.pageId);
      if (!page) {
        return refusePage('PAGE_NOT_FOUND', 'page-not-found', '/pageId', 'No page owned by this Bot has this pageId; call read_page without pageId to list pages');
      }
      if (page.version !== input.baseVersion) {
        return refusePage(
          'PAGE_VERSION_CONFLICT',
          'version-conflict',
          '/baseVersion',
          `Page ${page.pageId} is at version ${page.version}, not ${input.baseVersion}; call read_page and retry`,
          { currentVersion: page.version },
        );
      }
      const { n: turnWrites } = this.db.prepare(`SELECT count(*) AS n FROM page_versions WHERE turn_id = ?`).get(turn.id) as { n: number };
      if (turnWrites >= PAGE_LIMITS.writesPerTurn) {
        return refusePage('PAGE_TURN_LIMIT', 'writes-per-turn', '', `This turn already reached the limit of ${PAGE_LIMITS.writesPerTurn} page writes`);
      }
      if (page.version >= PAGE_LIMITS.versionsPerPage) {
        return refusePage('PAGE_VERSION_LIMIT', 'versions-per-page', '/pageId', `Page ${page.pageId} has reached the limit of ${PAGE_LIMITS.versionsPerPage} versions; create a new page instead`);
      }
      const prepared = prepare(page);
      if (!prepared.ok) return prepared;
      const { total } = this.db.prepare(`SELECT COALESCE(SUM(v.bytes), 0) AS total FROM page_versions v JOIN pages p ON p.id = v.page_id WHERE p.bot_id = ?`)
        .get(turn.botId) as { total: number };
      if (total + prepared.value.bytes > PAGE_LIMITS.botTotalBytes) {
        return refusePage('PAGE_STORAGE_LIMIT', 'bot-total-bytes', '', `This version would exceed the ${PAGE_LIMITS.botTotalBytes}-byte per-Bot page storage limit`);
      }
      const nextVersion = page.version + 1;
      const rollback = prepared.value.write();
      try {
        this.db.prepare(`UPDATE pages SET current_version = ? WHERE id = ?`).run(nextVersion, page.pageId);
        this.db.prepare(`INSERT INTO page_versions (page_id, version, turn_id, bytes, note, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
          .run(page.pageId, nextVersion, turn.id, prepared.value.bytes, input.note ?? null, this.now());
        return { ok: true, value: { pageId: page.pageId, version: nextVersion } };
      } catch (error) {
        rollback();
        throw error;
      }
    });
  }

  /** One page of a Bot with its version metadata in ascending version order, or undefined. */
  page(botId: string, pageId: number): PageRecord | undefined {
    const row = this.db.prepare(`SELECT * FROM pages WHERE id = ? AND bot_id = ?`).get(pageId, botId) as PageRow | undefined;
    if (!row) return undefined;
    const versions = (this.db.prepare(`SELECT page_id, version, bytes, note, created_at FROM page_versions WHERE page_id = ? ORDER BY version ASC`)
      .all(pageId) as unknown as PageVersionRow[]).map(pageVersionOf);
    return pageOf(row, versions);
  }

  /** All pages of a Bot in ascending `pageId` order, each with its version history. */
  pages(botId: string): PageRecord[] {
    const rows = this.db.prepare(`SELECT * FROM pages WHERE bot_id = ? ORDER BY id ASC`).all(botId) as unknown as PageRow[];
    if (rows.length === 0) return [];
    const versionRows = this.db.prepare(`SELECT v.page_id, v.version, v.bytes, v.note, v.created_at
      FROM page_versions v JOIN pages p ON p.id = v.page_id WHERE p.bot_id = ? ORDER BY v.page_id ASC, v.version ASC`)
      .all(botId) as unknown as PageVersionRow[];
    const byPage = new Map<number, PageVersionSummary[]>();
    for (const version of versionRows) {
      const list = byPage.get(version.page_id);
      if (list) list.push(pageVersionOf(version));
      else byPage.set(version.page_id, [pageVersionOf(version)]);
    }
    return rows.map(row => pageOf(row, byPage.get(row.id) ?? []));
  }

  /**
   * Replaces a report's payload and copies with what `stage` makes of the stored report, and adds one to its rev, in one
   * transaction (ADR-056 D4). `stage` may refuse; then nothing changes. Undefined when the Bot has no such report.
   */
  updateReport<R>(botId: string, key: string, stage: (record: ReportRecord) => { ok: true; value: StagedReport } | { ok: false; refusal: R }):
    { ok: true; rev: number } | { ok: false; refusal: R } | undefined {
    return this.transaction(() => {
      const record = this.report(botId, key);
      if (!record) return undefined;
      const staged = stage(record);
      if (!staged.ok) return staged;
      return { ok: true, rev: this.replaceReport(record, staged.value) };
    });
  }

  private replaceReport(record: ReportRecord, { payload, subjects, items }: StagedReport): number {
    if (payload.reportId !== record.id) throw new Error(`A staged report must keep its id ${record.id}`);
    const rev = record.rev + 1;
    this.db.prepare(`UPDATE reports SET rev = ?, payload = ?, subjects = ?, items = ? WHERE id = ?`)
      .run(rev, JSON.stringify(payload), JSON.stringify(subjects), JSON.stringify(items), reportRowId(record.id)!);
    return rev;
  }

  /** The Bot's Turns in transcript order. */
  turns(botId: string): TurnRecord[] {
    return (this.db.prepare(`SELECT t.*, e.text AS reply FROM turns t LEFT JOIN entries e ON e.kind = 'reply' AND e.turn_id = t.turn_id
      WHERE t.bot_id = ? ORDER BY t.seq, t.turn_id`).all(botId) as unknown as TurnRow[]).map(turnOf);
  }

  /** The `seq` of the thread's latest clear, or 0. Its rows below it are folded. */
  private clearSeq(threadId: string): number {
    return (this.db.prepare(`SELECT COALESCE(MAX(seq), 0) AS seq FROM entries WHERE thread_id = ? AND kind = 'clear'`).get(threadId) as { seq: number }).seq;
  }

  /**
   * The ContextPack history of `turnId`: the ended Turns of `threadId` after that thread's latest clear, oldest first,
   * except `turnId`. `threadId` null (a dream) reads every thread of the Bot, each after its own latest clear; a room
   * seat Turn is in no thread and so in no history.
   */
  history(botId: string, threadId: string | null, turnId: string): TurnRecord[] {
    const epochs = new Map<string, number>();
    const epoch = (id: string) => epochs.get(id) ?? epochs.set(id, this.clearSeq(id)).get(id)!;
    return this.turns(botId).filter(turn => turn.threadId !== undefined && (threadId === null || turn.threadId === threadId)
      && turn.seq >= epoch(turn.threadId) && turn.turnId !== turnId && turn.projection.conclusion !== undefined);
  }

  /** Roots whose every recorded Turn ended and that K8 still holds: retention candidates. */
  retainableRoots(): string[] {
    return (this.db.prepare(`SELECT root FROM turns GROUP BY root HAVING MIN(concluded) = 1 AND MAX(retained) = 0 ORDER BY MIN(seq)`).all() as Array<{ root: string }>)
      .map(row => row.root);
  }

  markRetained(root: string): void {
    this.db.prepare(`UPDATE turns SET retained = 1 WHERE root = ?`).run(root);
  }

  /**
   * Writes one run's screenshots under opaque random ids, in step order, and returns the ids. The Bot then keeps its
   * EFFECT_SHOTS_PER_BOT newest, so a run that pushes older ones out deletes them in the same transaction.
   */
  recordShots(owner: EffectShotOwner, shots: readonly EffectShot[]): string[] {
    if (!shots.length) return [];
    return this.transaction(() => {
      const insert = this.db.prepare(`INSERT INTO effect_shots (id, bot_id, turn_id, card_id, step, png, width, height, created)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      const ids = shots.map(shot => {
        const id = `shot-${randomBytes(16).toString('hex')}`;
        insert.run(id, owner.botId, owner.turnId, owner.cardId, shot.step, shot.png, shot.width, shot.height, this.now());
        return id;
      });
      this.db.prepare(`DELETE FROM effect_shots WHERE bot_id = ? AND rowid NOT IN (
        SELECT rowid FROM effect_shots WHERE bot_id = ? ORDER BY rowid DESC LIMIT ?)`).run(owner.botId, owner.botId, EFFECT_SHOTS_PER_BOT);
      return ids;
    });
  }

  /** One screenshot by id, or undefined once it was deleted. */
  shot(id: string): (EffectShotOwner & EffectShot) | undefined {
    const row = this.db.prepare(`SELECT * FROM effect_shots WHERE id = ?`).get(id) as {
      bot_id: string; turn_id: string; card_id: string; step: number; png: Uint8Array; width: number; height: number;
    } | undefined;
    return row && { botId: row.bot_id, turnId: row.turn_id, cardId: row.card_id, step: row.step, png: row.png, width: row.width, height: row.height };
  }

  /** Deletes every screenshot of a Bot, as when it is archived. */
  deleteShots(botId: string): void {
    this.db.prepare(`DELETE FROM effect_shots WHERE bot_id = ?`).run(botId);
  }

  /** Every room, archived ones included, oldest first, each with its members in the owner's order. */
  rooms(): RoomRow[] {
    const rows = this.db.prepare(`SELECT * FROM rooms ORDER BY created, id`).all() as unknown as RoomRecord[];
    const members = this.db.prepare(`SELECT room_id, bot_id FROM room_members ORDER BY room_id, position`).all() as Array<{ room_id: string; bot_id: string }>;
    return rows.map(row => ({
      id: row.id, name: row.name, members: members.filter(member => member.room_id === row.id).map(member => member.bot_id),
      ...(row.announcement === '' ? {} : { announcement: row.announcement }), archived: row.archived === 1,
    }));
  }

  /**
   * Creates or edits a room and bumps the team revision. Its members are unarchived Bots; a member that joins sees the
   * room's messages from now on, one that stays keeps what it saw, and one that leaves and comes back starts again from
   * now. An archived room cannot be edited, and an unchanged room writes nothing. `admit` sees the candidate roster first.
   */
  saveRoom(room: RoomProfile, admit: (candidate: Roster) => void): Roster {
    return this.transaction(() => {
      const row = this.db.prepare(`SELECT archived FROM rooms WHERE id = ?`).get(room.id) as { archived: number } | undefined;
      if (row?.archived === 1) throw new StoreConflictError(`Room ${room.id} is archived`);
      for (const botId of room.members) this.requireBot(botId);
      const current = this.roster();
      const prior = current.rooms.find(entry => entry.id === room.id);
      const next: RoomProfile = { id: room.id, name: room.name, members: [...room.members], ...(room.announcement ? { announcement: room.announcement } : {}) };
      if (prior && prior.name === next.name && (prior.announcement ?? '') === (next.announcement ?? '') && sameList(prior.members, next.members)) return current;
      admit({ ...current, revision: current.revision + 1, rooms: prior ? current.rooms.map(entry => entry.id === room.id ? next : entry) : [...current.rooms, next] });
      this.db.prepare(`INSERT INTO rooms (id, name, announcement, created) VALUES (?, ?, ?, ?)
        ON CONFLICT (id) DO UPDATE SET name = excluded.name, announcement = excluded.announcement`)
        .run(next.id, next.name, next.announcement ?? '', this.now());
      const from = (this.db.prepare(`SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM room_messages`).get() as { seq: number }).seq;
      const stay = new Set(prior?.members ?? []);
      this.db.prepare(`DELETE FROM room_members WHERE room_id = ? AND bot_id NOT IN (SELECT value FROM json_each(?))`).run(room.id, JSON.stringify(next.members));
      next.members.forEach((botId, position) => {
        if (stay.has(botId)) this.db.prepare(`UPDATE room_members SET position = ? WHERE room_id = ? AND bot_id = ?`).run(position, room.id, botId);
        else this.db.prepare(`INSERT INTO room_members (room_id, bot_id, position, visible_from) VALUES (?, ?, ?, ?)`).run(room.id, botId, position, from);
      });
      this.bumpRevision();
      return this.roster();
    });
  }

  /** Archives a room for good and bumps the team revision. Its messages stay. */
  archiveRoom(id: string): Roster {
    return this.transaction(() => {
      const row = this.db.prepare(`SELECT archived FROM rooms WHERE id = ?`).get(id) as { archived: number } | undefined;
      if (!row) throw new StoreConflictError(`Unknown room ${id}`);
      if (row.archived === 1) return this.roster();
      this.db.prepare(`UPDATE rooms SET archived = 1 WHERE id = ?`).run(id);
      this.db.prepare(`DELETE FROM room_members WHERE room_id = ?`).run(id);
      this.bumpRevision();
      return this.roster();
    });
  }

  /**
   * Writes an owner post keyed by its action id before K8 sees it, so the next seat reads it (K8 `roomHistory`). A retry
   * with the same arguments returns the first record. The mentions must be members of the room.
   */
  recordRoomInput(actionId: string, roomId: string, text: string, mentions: RoomMentions): RoomMessageRecord {
    return this.transaction(() => {
      const prior = this.db.prepare(`SELECT * FROM room_messages WHERE action_id = ?`).get(actionId) as RoomMessageRow | undefined;
      if (prior) {
        if (prior.room_id !== roomId || prior.text !== text || prior.mentions !== JSON.stringify(mentions)) {
          throw new StoreConflictError(`Action ${actionId} was committed with other arguments`);
        }
        return roomMessageOf(prior);
      }
      const room = this.rooms().find(entry => entry.id === roomId);
      if (!room) throw new StoreConflictError(`Unknown room ${roomId}`);
      if (room.archived) throw new StoreConflictError(`Room ${roomId} is archived`);
      if (mentions !== 'all' && mentions.some(botId => !room.members.includes(botId))) throw new StoreConflictError(`A mention is not a member of room ${roomId}`);
      const row = this.db.prepare(`INSERT INTO room_messages (room_id, id, sender, text, at, action_id, mentions) VALUES (?, ?, 'user', ?, ?, ?, ?) RETURNING *`)
        .get(roomId, `input:${actionId}`, text, this.now(), actionId, JSON.stringify(mentions)) as unknown as RoomMessageRow;
      return roomMessageOf(row);
    });
  }

  /** Records the round K8 committed for an owner post. */
  bindRoomInput(actionId: string, roundId: string): void {
    const row = this.db.prepare(`SELECT round_id FROM room_messages WHERE action_id = ?`).get(actionId) as { round_id: string | null } | undefined;
    if (!row) throw new StoreConflictError(`Unknown room input ${actionId}`);
    if (row.round_id !== null && row.round_id !== roundId) throw new StoreConflictError(`Room input ${actionId} is bound to round ${row.round_id}`);
    this.db.prepare(`UPDATE room_messages SET round_id = ? WHERE action_id = ?`).run(roundId, actionId);
  }

  /** Owner posts whose K8 commit is not recorded yet: a restart gives them to K8 again under the same key. */
  unboundRoomInputs(): RoomMessageRecord[] {
    return (this.db.prepare(`SELECT * FROM room_messages WHERE action_id IS NOT NULL AND round_id IS NULL ORDER BY seq`).all() as unknown as RoomMessageRow[])
      .map(roomMessageOf);
  }

  /**
   * Writes one Bot post from K8's `room-message:` projection. K8 delivers it at least once, so a repeat with the same body
   * writes nothing; another body under the same id is refused.
   */
  recordRoomMessage(message: { readonly roomId: string; readonly id: string; readonly from: string; readonly text: string; readonly late: boolean }): void {
    this.transaction(() => {
      const prior = this.db.prepare(`SELECT * FROM room_messages WHERE id = ?`).get(message.id) as RoomMessageRow | undefined;
      if (prior) {
        if (prior.room_id !== message.roomId || prior.sender !== message.from || prior.text !== message.text || (prior.late === 1) !== message.late) {
          throw new StoreConflictError(`Room message ${message.id} was written with another body`);
        }
        return;
      }
      if (!this.db.prepare(`SELECT 1 FROM rooms WHERE id = ?`).get(message.roomId)) throw new StoreConflictError(`Unknown room ${message.roomId}`);
      this.db.prepare(`INSERT INTO room_messages (room_id, id, sender, text, late, at) VALUES (?, ?, ?, ?, ?, ?)`)
        .run(message.roomId, message.id, message.from, message.text, message.late ? 1 : 0, this.now());
    });
  }

  /** The room's whole transcript in commit order. */
  roomMessages(roomId: string): RoomMessageRecord[] {
    return (this.db.prepare(`SELECT * FROM room_messages WHERE room_id = ? ORDER BY seq`).all(roomId) as unknown as RoomMessageRow[]).map(roomMessageOf);
  }

  /** Each room's latest message time, epoch ms. */
  roomTimes(): Map<string, number> {
    const rows = this.db.prepare(`SELECT room_id, MAX(at) AS at FROM room_messages GROUP BY room_id`).all() as Array<{ room_id: string; at: number }>;
    return new Map(rows.map(row => [row.room_id, row.at]));
  }

  /**
   * K8 `roomHistory` (#883): the last `limit` messages of the room that member `botId` can see, oldest first, from the
   * message it joined at. A Bot that is not a member sees nothing.
   */
  roomHistory(roomId: string, botId: string, limit: number): RoomMessageRecord[] {
    const member = this.db.prepare(`SELECT visible_from FROM room_members WHERE room_id = ? AND bot_id = ?`).get(roomId, botId) as { visible_from: number } | undefined;
    if (!member) return [];
    return (this.db.prepare(`SELECT * FROM (SELECT * FROM room_messages WHERE room_id = ? AND seq >= ? ORDER BY seq DESC LIMIT ?) ORDER BY seq`)
      .all(roomId, member.visible_from, limit) as unknown as RoomMessageRow[]).map(roomMessageOf);
  }

  /** One Bot's resources, oldest first. An unknown or archived Bot is refused. */
  resources(botId: string): BotResource[] {
    this.requireBot(botId);
    return this.resourceRows(botId);
  }

  /** The Bots that have resources, each with its resources, for applying every Bot's file scope at Host start. */
  allResources(): Map<string, BotResource[]> {
    const rows = this.db.prepare(`SELECT r.* FROM bot_resources r JOIN bots b ON b.id = r.bot_id WHERE b.archived = 0 ORDER BY r.added, r.id`)
      .all() as unknown as ResourceRecord[];
    const byBot = new Map<string, BotResource[]>();
    for (const row of rows) byBot.set(row.bot_id, [...byBot.get(row.bot_id) ?? [], resourceOf(row)]);
    return byBot;
  }

  /**
   * Adds a resource to an unarchived Bot. A retry with the same id and the same resource changes nothing; a path the Bot
   * already has, or an id in use for another resource, is refused.
   */
  addResource(botId: string, resource: Omit<BotResource, 'added'>): BotResource[] {
    return this.transaction(() => {
      this.requireBot(botId);
      const prior = this.db.prepare(`SELECT * FROM bot_resources WHERE id = ?`).get(resource.id) as ResourceRecord | undefined;
      if (prior) {
        const same = prior.bot_id === botId && prior.kind === resource.kind && prior.path === resource.path && prior.access === resource.access;
        if (!same) throw new StoreConflictError(`Resource ${resource.id} is another resource`);
        return this.resourceRows(botId);
      }
      if (this.db.prepare(`SELECT 1 FROM bot_resources WHERE bot_id = ? AND path = ?`).get(botId, resource.path)) {
        throw new StoreConflictError(`This Bot already has ${resource.kind === 'folder' ? 'the folder' : 'a file at'} ${resource.path}`);
      }
      this.db.prepare(`INSERT INTO bot_resources (id, bot_id, kind, name, path, access, added) VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(resource.id, botId, resource.kind, resource.name, resource.path, resource.access, this.now());
      return this.resourceRows(botId);
    });
  }

  /** Removes one resource of the Bot; an id it does not have is refused. Returns the removed resource and the rest. */
  removeResource(botId: string, id: string): { removed: BotResource; resources: BotResource[] } {
    return this.transaction(() => {
      this.requireBot(botId);
      const removed = this.requireResource(botId, id);
      this.db.prepare(`DELETE FROM bot_resources WHERE id = ?`).run(id);
      return { removed, resources: this.resourceRows(botId) };
    });
  }

  /** Sets whether the Bot may edit a linked folder. A file is always read-only. */
  setResourceAccess(botId: string, id: string, access: BotResource['access']): BotResource[] {
    return this.transaction(() => {
      this.requireBot(botId);
      const resource = this.requireResource(botId, id);
      if (resource.kind !== 'folder') throw new StoreConflictError('An uploaded file is always read-only');
      this.db.prepare(`UPDATE bot_resources SET access = ? WHERE id = ?`).run(access, id);
      return this.resourceRows(botId);
    });
  }

  /**
   * The connectors the owner turned on for one Bot. A Bot not created yet has none (the Bot sheet of a new Bot reads it);
   * an archived Bot is refused.
   */
  botConnectors(botId: string): BotConnector[] {
    const row = this.db.prepare(`SELECT archived FROM bots WHERE id = ?`).get(botId) as { archived: number } | undefined;
    if (row?.archived === 1) throw new StoreConflictError(`Bot ${botId} is archived`);
    return this.connectorRows(botId);
  }

  /** The unarchived Bots that may use `connector`, oldest switch first. */
  connectorBots(connector: BotConnector): string[] {
    const rows = this.db.prepare(`SELECT c.bot_id FROM bot_connectors c JOIN bots b ON b.id = c.bot_id WHERE c.connector = ? AND b.archived = 0
      ORDER BY c.rowid`).all(connector) as unknown as { bot_id: string }[];
    return rows.map(row => row.bot_id);
  }

  /** Turns one connector on or off for an unarchived Bot; setting the state it has changes nothing. */
  setBotConnector(botId: string, connector: BotConnector, enabled: boolean): BotConnector[] {
    return this.transaction(() => {
      this.requireBot(botId);
      if (enabled) this.db.prepare(`INSERT OR IGNORE INTO bot_connectors (bot_id, connector) VALUES (?, ?)`).run(botId, connector);
      else this.db.prepare(`DELETE FROM bot_connectors WHERE bot_id = ? AND connector = ?`).run(botId, connector);
      return this.connectorRows(botId);
    });
  }

  googleAccount(): StoredGoogleAccount | undefined {
    return this.db.prepare(`SELECT subject, email, scopes, locale, expired FROM google_account WHERE id = 1`).get() as StoredGoogleAccount | undefined;
  }

  setGoogleAccount(account: Omit<StoredGoogleAccount, 'expired'>): void {
    this.transaction(() => {
      if (this.googleAccount()?.subject !== account.subject) this.clearDriveRows();
      this.db.prepare(`INSERT OR REPLACE INTO google_account (id, subject, email, scopes, locale) VALUES (1, ?, ?, ?, ?)`)
        .run(account.subject, account.email, account.scopes, account.locale);
    });
  }

  expireGoogleAccount(): void {
    this.db.prepare(`UPDATE google_account SET expired = 1 WHERE id = 1`).run();
  }

  clearGoogleAccount(): void {
    this.transaction(() => {
      this.db.prepare(`DELETE FROM google_account`).run();
      this.clearDriveRows();
    });
  }

  private clearDriveRows(): void {
    this.db.exec(`DELETE FROM drive_saves; DELETE FROM drive_folders; DELETE FROM bot_connectors WHERE connector = 'google_drive';`);
  }

  driveFolder(key: string): string | undefined {
    return (this.db.prepare(`SELECT drive_id FROM drive_folders WHERE key = ?`).get(key) as { drive_id: string } | undefined)?.drive_id;
  }

  setDriveFolder(key: string, id: string): void {
    this.db.prepare(`INSERT OR REPLACE INTO drive_folders (key, drive_id) VALUES (?, ?)`).run(key, id);
  }

  driveSummary(): Pick<DriveView, 'saved' | 'lastSavedAt'> {
    return this.db.prepare(`SELECT count(*) AS saved, max(saved_at) AS lastSavedAt FROM drive_saves`).get() as unknown as Pick<DriveView, 'saved' | 'lastSavedAt'>;
  }

  driveSaved(botId: string): DriveSaved[] {
    return this.db.prepare(`SELECT artifact_key AS key, kind, url, saved_at AS savedAt FROM drive_saves
      WHERE bot_id = ? ORDER BY saved_at DESC, artifact_key, kind`).all(botId) as unknown as DriveSaved[];
  }

  driveFile(botId: string, key: string, kind: DriveSaved['kind']): string | undefined {
    return (this.db.prepare(`SELECT drive_id FROM drive_saves WHERE bot_id = ? AND artifact_key = ? AND kind = ?`)
      .get(botId, key, kind) as { drive_id: string } | undefined)?.drive_id;
  }

  recordDriveSave(botId: string, file: StoredDriveSave): void {
    this.db.prepare(`INSERT OR REPLACE INTO drive_saves (bot_id, artifact_key, kind, drive_id, url, saved_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run(botId, file.key, file.kind, file.id, file.url, file.savedAt);
  }

  private connectorRows(botId: string): BotConnector[] {
    const rows = this.db.prepare(`SELECT connector FROM bot_connectors WHERE bot_id = ? ORDER BY connector`).all(botId) as unknown as { connector: BotConnector }[];
    return rows.map(row => row.connector);
  }

  private resourceRows(botId: string): BotResource[] {
    const rows = this.db.prepare(`SELECT * FROM bot_resources WHERE bot_id = ? ORDER BY added, id`).all(botId) as unknown as ResourceRecord[];
    return rows.map(resourceOf);
  }

  private requireResource(botId: string, id: string): BotResource {
    const row = this.db.prepare(`SELECT * FROM bot_resources WHERE id = ? AND bot_id = ?`).get(id, botId) as ResourceRecord | undefined;
    if (!row) throw new StoreConflictError(`Bot ${botId} has no resource ${id}`);
    return resourceOf(row);
  }
}
