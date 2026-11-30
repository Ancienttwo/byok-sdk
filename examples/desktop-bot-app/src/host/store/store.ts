import { statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { readSqliteFileUnchanged, readSqliteSnapshot, SQLITE_USER_OBJECT, sqliteOpenPath } from '@byok-sdk/core/sqlite-node';
import { RequiredSkillsSchema, RequiredToolsetsSchema } from '@byok-sdk/protocol';
import { WIDGET_LIMITS } from '../../widgets/limits.ts';
import { isPlainObject, type BaseModelArgs } from '../../widgets/spec.ts';
import type { HostItem, RenderWidgetResult, WidgetErrorCode, WidgetFailure, WidgetOutcome } from '../../widgets/types.ts';
import { buildWidgetItem } from '../../widgets/validate.ts';
import type { BotProfile, BotRow, Roster, TranscriptEntry, TurnProjection, TurnRecord, WidgetCaller, WidgetRecord } from './types.ts';

const SCHEMA_VERSION = 3;
const WIDGETS = `
INSERT INTO meta (key, value) VALUES ('widget_seq', 0);
CREATE TABLE widgets (id INTEGER PRIMARY KEY, bot_id TEXT NOT NULL, turn_id TEXT NOT NULL,
  anchor INTEGER NOT NULL CHECK (anchor >= 0), item TEXT NOT NULL) STRICT;
CREATE INDEX widgets_bot ON widgets (bot_id, id);
CREATE INDEX widgets_turn ON widgets (turn_id);
`;
const SCHEMA = `
CREATE TABLE meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL) STRICT;
CREATE TABLE bots (id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL, persona TEXT NOT NULL, model TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL,
  toolsets TEXT NOT NULL DEFAULT '[]', skills TEXT NOT NULL DEFAULT '[]') STRICT;
CREATE TABLE entries (seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL CHECK (kind IN ('input', 'reply', 'clear')),
  bot_id TEXT NOT NULL, action_id TEXT UNIQUE, text TEXT, turn_id TEXT, task_id TEXT UNIQUE, at INTEGER NOT NULL) STRICT;
CREATE TABLE turns (turn_id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, root TEXT NOT NULL, seq INTEGER NOT NULL, projection TEXT NOT NULL,
  concluded INTEGER NOT NULL DEFAULT 0, retained INTEGER NOT NULL DEFAULT 0) STRICT;
CREATE INDEX turns_bot ON turns (bot_id, seq);
INSERT INTO meta (key, value) VALUES ('schema', ${SCHEMA_VERSION}), ('team_revision', 0);
${WIDGETS}`;
/** Each step upgrades from its key to the next version. */
const MIGRATIONS = {
  1: `
    ALTER TABLE bots ADD COLUMN toolsets TEXT NOT NULL DEFAULT '[]';
    ALTER TABLE bots ADD COLUMN skills TEXT NOT NULL DEFAULT '[]';
    UPDATE meta SET value = 2 WHERE key = 'schema';
  `,
  2: `${WIDGETS}
    UPDATE meta SET value = 3 WHERE key = 'schema';
  `,
} as const;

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

/** A file in another format than this Host's store. It is refused before any write and left as it is. */
export class StoreFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StoreFormatError';
  }
}

function hasMeta(db: DatabaseSync): boolean {
  return db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta'`).get() !== undefined;
}

function schemaVersion(db: DatabaseSync): number | undefined {
  return (db.prepare(`SELECT value FROM meta WHERE key = 'schema'`).get() as { value: number } | undefined)?.value;
}

/** Only an empty file, an older format with a migration or the current format can be opened. */
function assertSupportedStore(db: DatabaseSync, file: string): 'empty' | keyof typeof MIGRATIONS | typeof SCHEMA_VERSION {
  const objects = db.prepare(`SELECT count(*) AS n FROM sqlite_master WHERE ${SQLITE_USER_OBJECT}`).get() as { n: number };
  if (objects.n === 0) return 'empty';
  if (!hasMeta(db)) throw new StoreFormatError(`Host store ${file} holds tables but no schema version`);
  const version = schemaVersion(db);
  if (version !== 1 && version !== 2 && version !== SCHEMA_VERSION) {
    throw new StoreFormatError(`Host store ${file} has schema ${String(version)}; this Host reads 1, 2 or ${SCHEMA_VERSION}`);
  }
  return version;
}

/** Whether K8 accepts a Bot's toolsets merged with the ones its model template requires. */
export function fitsToolsetLimit(bot: Pick<BotProfile, 'toolsets'>, required: readonly string[]): boolean {
  const merged = [...new Set([...required, ...(bot.toolsets ?? [])])];
  return merged.length === 0 || RequiredToolsetsSchema.safeParse(merged).success;
}

/**
 * The first unarchived Bot of a v2 store whose toolsets no longer fit beside `required`. One such Bot stops K8 from
 * opening, so the Host asks before it opens, and so migrates, the store. It reads a private copy, because even a
 * read-only SQLite open can change the `-wal` and `-shm` files. v1 Bots have no toolsets, and a v3 store was checked
 * on save. `HostStore.open` refuses the other versions.
 */
export function botOverToolsetLimit(file: string, required: readonly string[]): BotProfile | undefined {
  if (readSqliteFileUnchanged(file, db => hasMeta(db) && schemaVersion(db) === SCHEMA_VERSION)) return undefined;
  return readSqliteSnapshot(file, db => {
    if (!hasMeta(db) || schemaVersion(db) !== 2) return undefined;
    const rows = db.prepare(`SELECT * FROM bots WHERE archived = 0 ORDER BY created, id`).all() as BotRecord[];
    return rows.map(profileOf).find(bot => !fitsToolsetLimit(bot, required));
  });
}

type BotRecord = Omit<BotProfile, 'toolsets' | 'skills'> & { archived: number; toolsets: string; skills: string };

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
  const { id, name, role, persona, model } = row;
  const toolsets = decodeIds(row, 'toolsets');
  const skills = decodeIds(row, 'skills');
  return { id, name, role, persona, model, ...(toolsets ? { toolsets } : {}), ...(skills ? { skills } : {}) };
}

function sameList(left: readonly string[] = [], right: readonly string[] = []): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

interface EntryRow { seq: number; kind: string; bot_id: string; action_id: string | null; text: string | null; turn_id: string | null; task_id: string | null; at: number }
interface TurnRow { turn_id: string; bot_id: string; root: string; seq: number; projection: string; reply: string | null }

function entryOf(row: EntryRow): TranscriptEntry {
  const base = { seq: row.seq, botId: row.bot_id, at: row.at };
  if (row.kind === 'input') return { ...base, kind: 'input', actionId: row.action_id!, text: row.text!, ...(row.turn_id === null ? {} : { turnId: row.turn_id }) };
  if (row.kind === 'reply') return { ...base, kind: 'reply', turnId: row.turn_id!, taskId: row.task_id!, text: row.text! };
  return { ...base, kind: 'clear', actionId: row.action_id! };
}
function turnOf(row: TurnRow): TurnRecord {
  return { turnId: row.turn_id, botId: row.bot_id, root: row.root, seq: row.seq, projection: JSON.parse(row.projection) as TurnProjection,
    ...(row.reply === null ? {} : { reply: row.reply }) };
}

interface WidgetRow { id: number; bot_id: string; anchor: number; item: string }

const WIDGET_STATES: readonly unknown[] = ['ready', 'partial', 'empty', 'degraded'] satisfies HostItem['state'][];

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
    || typeof item.component !== 'string' || item.component === '' || !isPlainObject(item.props) || !WIDGET_STATES.includes(item.state)
    || !Object.hasOwn(item, 'snapshot') || (item.snapshot !== null && !isPlainObject(item.snapshot))
    || (item.acceptedActions !== undefined && !(Array.isArray(item.acceptedActions) && item.acceptedActions.every(id => typeof id === 'string')))) {
    throw new StoreFormatError(`Invalid item for widget ${row.id}`);
  }
  // SAFETY: The envelope was checked above, and only `buildWidgetItem` makes the items that this store writes.
  return { anchor: row.anchor, item: item as unknown as HostItem };
}

/** A refusal that only Host state decides, in the shape of the validator's refusals. */
export function refuseWidget(error: WidgetErrorCode, keyword: string, pointer: string, message: string): { ok: false; failure: WidgetFailure } {
  return { ok: false, failure: { error, reason: keyword, issues: [{ pointer, keyword, message }], truncated: false } };
}

export const widgetTaskInactive = () => refuseWidget('widget_task_inactive', 'task-inactive', '', 'This task can no longer render widgets');

/**
 * The Host store (#1499 s1.4): the app's own SQLite with the roster and its revision, the transcript, the
 * widgets and the per-Bot clear epochs. It is the team and history authority of K8 in `team: 'external'` mode. Every write is one transaction.
 */
export class HostStore {
  private readonly db: DatabaseSync;
  private readonly now: () => number;
  private constructor(db: DatabaseSync, now: () => number) {
    this.db = db;
    this.now = now;
  }

  /** Opens the store and upgrades an older one in one transaction. Unsupported versions are refused before a writable open. */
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
      if (version !== SCHEMA_VERSION) {
        store.transaction(() => {
          if (version === 'empty') db.exec(SCHEMA);
          else for (let from: number = version; from < SCHEMA_VERSION; from++) db.exec(MIGRATIONS[from as keyof typeof MIGRATIONS]);
        });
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

  private bumpRevision(to?: number): void {
    if (to === undefined) this.db.prepare(`UPDATE meta SET value = value + 1 WHERE key = 'team_revision'`).run();
    else this.db.prepare(`UPDATE meta SET value = ? WHERE key = 'team_revision'`).run(to);
  }

  /** The current roster: what `applyTeam` sends. */
  roster(): Roster {
    const { value } = this.db.prepare(`SELECT value FROM meta WHERE key = 'team_revision'`).get() as { value: number };
    const rows = this.db.prepare(`SELECT * FROM bots WHERE archived = 0 ORDER BY created, id`).all() as BotRecord[];
    return { revision: value, bots: rows.map(profileOf) };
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
      const { toolsets: selectedToolsets, skills: selectedSkills, ...base } = profile;
      // Omitted fields leave selections alone on a profile-only edit. An explicit [] clears them.
      const toolsets = canonicalIds(selectedToolsets ?? prior?.toolsets);
      const skills = canonicalIds(selectedSkills ?? prior?.skills);
      if (prior && prior.name === profile.name && prior.role === profile.role && prior.persona === profile.persona && prior.model === profile.model
        && sameList(prior.toolsets, toolsets) && sameList(prior.skills, skills)) return this.roster();
      const next = { ...base, ...(toolsets ? { toolsets } : {}), ...(skills ? { skills } : {}) };
      const current = this.roster();
      const bots = prior ? current.bots.map(bot => bot.id === next.id ? next : bot) : [...current.bots, next];
      admit({ revision: current.revision + 1, bots }, prior);
      this.db.prepare(`INSERT INTO bots (id, name, role, persona, model, created, toolsets, skills) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (id) DO UPDATE SET name = excluded.name, role = excluded.role, persona = excluded.persona, model = excluded.model,
          toolsets = excluded.toolsets, skills = excluded.skills`)
        .run(next.id, next.name, next.role, next.persona, next.model, this.now(), JSON.stringify(toolsets ?? []), JSON.stringify(skills ?? []));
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

  /** Writes a user send keyed by its action id before K8 sees it. A retry with the same arguments returns the first entry. */
  recordInput(actionId: string, botId: string, text: string): Extract<TranscriptEntry, { kind: 'input' }> {
    return this.transaction(() => {
      const prior = this.db.prepare(`SELECT * FROM entries WHERE action_id = ?`).get(actionId) as EntryRow | undefined;
      if (prior) {
        if (prior.kind !== 'input' || prior.bot_id !== botId || prior.text !== text) throw new StoreConflictError(`Action ${actionId} was committed with other arguments`);
        return entryOf(prior) as Extract<TranscriptEntry, { kind: 'input' }>;
      }
      this.requireBot(botId);
      const row = this.db.prepare(`INSERT INTO entries (kind, bot_id, action_id, text, at) VALUES ('input', ?, ?, ?, ?) RETURNING *`)
        .get(botId, actionId, text, this.now()) as unknown as EntryRow;
      return entryOf(row) as Extract<TranscriptEntry, { kind: 'input' }>;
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

  /** Inputs written to the transcript whose K8 commit is not recorded yet: a restart resolves them through `inputRoot`. */
  unboundInputs(): Array<Extract<TranscriptEntry, { kind: 'input' }>> {
    return (this.db.prepare(`SELECT * FROM entries WHERE kind = 'input' AND turn_id IS NULL ORDER BY seq`).all() as unknown as EntryRow[])
      .map(row => entryOf(row) as Extract<TranscriptEntry, { kind: 'input' }>);
  }

  /** Advances the Bot's context epoch. A retry with the same action id writes nothing. */
  recordClear(actionId: string, botId: string): void {
    this.transaction(() => {
      const prior = this.db.prepare(`SELECT kind, bot_id FROM entries WHERE action_id = ?`).get(actionId) as { kind: string; bot_id: string } | undefined;
      if (prior) {
        if (prior.kind !== 'clear' || prior.bot_id !== botId) throw new StoreConflictError(`Action ${actionId} was committed with other arguments`);
        return;
      }
      this.requireBot(botId);
      this.db.prepare(`INSERT INTO entries (kind, bot_id, action_id, at) VALUES ('clear', ?, ?, ?)`).run(botId, actionId, this.now());
    });
  }

  /**
   * Writes the latest projection of a Turn and, when given, its accepted reply in one transaction. A Turn first seen here
   * (not an input Turn) is placed after every entry so far. The reply is keyed by task id, so a replay writes it once.
   */
  recordTurn(projection: TurnProjection, reply?: { taskId: string; text: string }): void {
    this.transaction(() => {
      const seq = (this.db.prepare(`SELECT COALESCE(MAX(seq), 0) AS seq FROM entries`).get() as { seq: number }).seq;
      this.db.prepare(`INSERT INTO turns (turn_id, bot_id, root, seq, projection, concluded) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (turn_id) DO UPDATE SET projection = excluded.projection, concluded = excluded.concluded`)
        .run(projection.id, projection.botId, projection.root, this.boundSeq(projection.id) ?? seq, JSON.stringify(projection), projection.conclusion === undefined ? 0 : 1);
      if (!reply) return;
      const prior = this.db.prepare(`SELECT turn_id, text FROM entries WHERE task_id = ?`).get(reply.taskId) as { turn_id: string; text: string } | undefined;
      if (prior) {
        if (prior.turn_id !== projection.id || prior.text !== reply.text) throw new StoreConflictError(`Reply of task ${reply.taskId} was written with another body`);
        return;
      }
      this.db.prepare(`INSERT INTO entries (kind, bot_id, text, turn_id, task_id, at) VALUES ('reply', ?, ?, ?, ?, ?)`)
        .run(projection.botId, reply.text, projection.id, reply.taskId, this.now());
    });
  }

  /** The Bot's whole transcript in commit order. The UI folds entries above the latest `clear`; nothing is deleted. */
  transcript(botId: string): TranscriptEntry[] {
    return (this.db.prepare(`SELECT * FROM entries WHERE bot_id = ? ORDER BY seq`).all(botId) as unknown as EntryRow[]).map(entryOf);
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
  writeWidget(args: BaseModelArgs, caller: WidgetCaller): WidgetOutcome<RenderWidgetResult> {
    // `send` binds an input only after K8's drain, so a running Turn may have none yet. The lookup comes before BEGIN
    // because it can wait for the `k8.sqlite` lock, and this way it does not hold the write lock of this store.
    const asking = args.replaces === undefined ? caller.activeTurn() : undefined;
    const unbound = asking?.source === 'user' && this.boundSeq(asking.id) === undefined
      ? this.unboundInputs().find(input => input.botId === asking.botId && caller.inputRoot(input.actionId, input.botId) === asking.id)
      : undefined;
    return this.transaction(() => {
      const turn = caller.activeTurn();
      if (!turn) return widgetTaskInactive();
      return args.replaces === undefined ? this.addWidget(args, turn, unbound?.seq) : this.replaceWidget(args, turn.botId, Number(args.replaces.slice(1)));
    });
  }

  private addWidget(args: BaseModelArgs, turn: { id: string; botId: string }, unboundSeq: number | undefined): WidgetOutcome<RenderWidgetResult> {
    const { n } = this.db.prepare(`SELECT count(*) AS n FROM widgets WHERE turn_id = ?`).get(turn.id) as { n: number };
    if (n >= WIDGET_LIMITS.widgetsPerTurn) {
      return refuseWidget('widget_turn_limit', 'widgets-per-turn', '', `This turn already has ${WIDGET_LIMITS.widgetsPerTurn} widgets`);
    }
    const { value } = this.db.prepare(`SELECT value FROM meta WHERE key = 'widget_seq'`).get() as { value: number };
    const id = value + 1;
    const built = buildWidgetItem(args, { id: `w${id}`, rev: 1 });
    if (!built.ok) return built;
    const last = this.db.prepare(`SELECT COALESCE(MAX(seq), 0) AS seq FROM entries WHERE bot_id = ?`).get(turn.botId) as { seq: number };
    this.db.prepare(`UPDATE meta SET value = ? WHERE key = 'widget_seq'`).run(id);
    this.db.prepare(`INSERT INTO widgets (id, bot_id, turn_id, anchor, item) VALUES (?, ?, ?, ?, ?)`)
      .run(id, turn.botId, turn.id, this.boundSeq(turn.id) ?? unboundSeq ?? last.seq, JSON.stringify(built.value));
    return { ok: true, value: { id: built.value.id, rev: 1 } };
  }

  private replaceWidget(args: BaseModelArgs, botId: string, id: number): WidgetOutcome<RenderWidgetResult> {
    const row = this.db.prepare(`SELECT * FROM widgets WHERE id = ? AND bot_id = ?`).get(id, botId) as WidgetRow | undefined;
    if (!row || row.anchor < this.clearSeq(botId)) {
      return refuseWidget('widget_not_found', 'not-found', '/replaces', 'No widget that this Bot can replace has this id');
    }
    const { item } = widgetOf(row);
    if (item.component !== args.component) {
      return refuseWidget('widget_invalid', 'component-mismatch', '/component', `The replaced widget is a ${item.component}`);
    }
    if (item.rev >= WIDGET_LIMITS.revsPerWidget) {
      return refuseWidget('widget_turn_limit', 'revs-per-widget', '/replaces', `This widget already has ${WIDGET_LIMITS.revsPerWidget} revs`);
    }
    const built = buildWidgetItem(args, { id: item.id, rev: item.rev + 1 });
    if (!built.ok) return built;
    this.db.prepare(`UPDATE widgets SET item = ? WHERE id = ?`).run(JSON.stringify(built.value), id);
    return { ok: true, value: { id: built.value.id, rev: built.value.rev } };
  }

  /** The Bot's widgets in the order of their numeric ids. */
  widgets(botId: string): WidgetRecord[] {
    return (this.db.prepare(`SELECT * FROM widgets WHERE bot_id = ? ORDER BY id`).all(botId) as unknown as WidgetRow[]).map(widgetOf);
  }

  /** The Bot's Turns in transcript order. */
  turns(botId: string): TurnRecord[] {
    return (this.db.prepare(`SELECT t.*, e.text AS reply FROM turns t LEFT JOIN entries e ON e.kind = 'reply' AND e.turn_id = t.turn_id
      WHERE t.bot_id = ? ORDER BY t.seq, t.turn_id`).all(botId) as unknown as TurnRow[]).map(turnOf);
  }

  /** The `seq` of the Bot's latest clear, or 0. Rows below it are folded. */
  private clearSeq(botId: string): number {
    return (this.db.prepare(`SELECT COALESCE(MAX(seq), 0) AS seq FROM entries WHERE bot_id = ? AND kind = 'clear'`).get(botId) as { seq: number }).seq;
  }

  /** The Bot's ended Turns after its latest clear, oldest first, except `turnId`: the ContextPack history of `turnId`. */
  history(botId: string, turnId: string): TurnRecord[] {
    const epoch = this.clearSeq(botId);
    return this.turns(botId).filter(turn => turn.seq >= epoch && turn.turnId !== turnId && turn.projection.conclusion !== undefined);
  }

  /** Roots whose every recorded Turn ended and that K8 still holds: retention candidates. */
  retainableRoots(): string[] {
    return (this.db.prepare(`SELECT root FROM turns GROUP BY root HAVING MIN(concluded) = 1 AND MAX(retained) = 0 ORDER BY MIN(seq)`).all() as Array<{ root: string }>)
      .map(row => row.root);
  }

  markRetained(root: string): void {
    this.db.prepare(`UPDATE turns SET retained = 1 WHERE root = ?`).run(root);
  }
}
