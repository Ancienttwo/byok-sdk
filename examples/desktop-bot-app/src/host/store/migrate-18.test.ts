import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { GOLDEN } from '../../widgets/fixtures.ts';
import { convertStoreRows, migrateHostStore, migrateReport, migrateWidget, StoreMigrationRefused } from './migrate-18.ts';

const finance = GOLDEN.find(fixture => fixture.item.snapshot !== null && Object.hasOwn(fixture.item.snapshot as object, 'subject'))!.item;
const { subject: _subject, ...withoutSubject } = finance.snapshot as unknown as Record<string, unknown>;
const go = { actionId: 'go', label: 'Go' };

const oldWidget = (component: string, props: Record<string, unknown>) =>
  JSON.stringify({ kind: 'widget', specVersion: 1, id: 'w7', rev: 2, component, props, snapshot: null, state: 'ready' });
const components = (json: string) => migrateWidget(7, json).record.components;
const refusal = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    if (error instanceof StoreMigrationRefused) return error.rule;
    throw error;
  }
  return undefined;
};

describe('schema-17 widget rows', () => {
  it('keeps the stored rev and makes a toggle a required yes/no choice', () => {
    const migrated = migrateWidget(7, oldWidget('form', { fields: [{ id: 'notify', type: 'toggle', label: 'Notify me', default: true }], submit: go }));
    expect(migrated.record).toMatchObject({ itemId: 'w7', rev: 2, uiInitial: { f0: 'yes' } });
    expect(migrated.record.components).toContainEqual(expect.objectContaining({
      component: 'ChoicePicker', options: [{ label: 'Yes', value: 'yes' }, { label: 'No', value: 'no' }],
    }));
    expect(migrated.actions).toEqual({ go: { label: 'Go', required: ['notify'] } });
  });

  it('drops a choice min and max, a key_value variant, and size and layout', () => {
    expect(components(oldWidget('choice', {
      prompt: 'Pick', mode: 'multi', options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], min: 1, max: 2, submit: go, size: 'lg',
    }))).toContainEqual(expect.objectContaining({ component: 'ChoicePicker', selectionMode: 'multiple', value: { '@path': '/ui/choices' } }));
    expect(components(oldWidget('key_value', { rows: [{ label: 'x', value: 'y', variant: 'positive' }], layout: 'full' })))
      .toContainEqual({ id: 'c1', component: 'KeyValue', entries: [{ label: 'x', valueText: 'y' }] });
  });

  it('draws a progress without value, top-level or in a tab, as a partial Status', () => {
    expect(components(oldWidget('progress', { label: 'Building', detail: 'step 2' }))).toEqual(expect.arrayContaining([
      { id: 'c1', component: 'Status', state: 'partial', label: 'Building' },
      { id: 'c2', component: 'Text', variant: 'caption', text: 'step 2' },
    ]));
    expect(components(oldWidget('tabs', { tabs: [{ label: 'A', blocks: [{ component: 'progress', props: { label: 'Build' } }] }] })))
      .toContainEqual({ id: 'c1', component: 'Status', state: 'partial', label: 'Build' });
  });

  it('binds a finance snapshot and drops the model-written code', () => {
    const migrated = migrateWidget(4, JSON.stringify({ ...finance, id: 'w4', props: { ...finance.props, code: '00700' } }));
    expect(Object.keys(migrated.record.bindings)).toHaveLength(1);
    expect(JSON.stringify(migrated.record.components)).not.toContain('00700');
  });

  it('keeps a finance card whose snapshot fin-ui no longer reads as UpgradeRequired, never filling the subject', () => {
    const migrated = migrateWidget(4, JSON.stringify({ ...finance, id: 'w4', props: { ...finance.props, code: '00700', title: 'Px' }, snapshot: withoutSubject }));
    expect(migrated.record.bindings).toEqual({});
    expect(migrated.record.components).toEqual([
      { id: 'root', component: 'Card', title: 'Px', child: 'c1' },
      { id: 'c1', component: 'Column', children: ['c2', 'c3'] },
      expect.objectContaining({ id: 'c2', component: 'UpgradeRequired', missingCatalogId: 'aimpact-inc/fin-ui/finance/v1' }),
      { id: 'c3', component: 'Text', variant: 'caption', text: `00700 · ${(finance as { source: { asOf: string } }).source.asOf}` },
    ]);
  });

  it('refuses a row with no faithful gen-ui form', () => {
    expect(refusal(() => migrateWidget(7, oldWidget('table', { columns: 'nope' })))).toBe('schema-mismatch');
  });
});

const good = { ...finance, id: 'w4' };
const bad = { ...finance, id: 'w5', snapshot: withoutSubject };

function oldReport(copies: readonly Record<string, unknown>[], attempts = (_index: number) => [{ attemptId: 'a1', status: 'ready', snapshot: { ref: '' } }]) {
  const blocks = copies.map((copy, index) => ({ blockId: `b_${index}`, kind: copy.component, binding: { widgetId: copy.id } }));
  const spec = {
    schemaVersion: 'dynamic_report.v1', root: 'root', blocks,
    elements: [
      { id: 'root', type: 'report_root', props: { title: 'Weekly', layout: 'report' }, children: ['n1', ...copies.map((_, index) => `d${index}`)] },
      { id: 'n1', type: 'narrative', props: { markdown: 'Price moved.', citations: blocks.map(block => block.blockId) } },
      ...copies.map((_, index) => ({ id: `d${index}`, type: 'data_block', props: { blockId: `b_${index}`, emphasis: 'primary' } })),
    ],
  };
  const payload = {
    schemaVersion: 'dynamic_report.v1', reportId: 'r2', spec,
    blocks: copies.map((copy, index) => ({
      blockId: `b_${index}`,
      attempts: attempts(index).map(attempt => ({ ...attempt, snapshot: { ref: `${copy.id as string}@${copy.rev as number}` } })),
    })),
  };
  return [JSON.stringify(payload), JSON.stringify(copies.map(copy => ({ ref: `${copy.id as string}@${copy.rev as number}`, item: copy })))] as const;
}

describe('schema-17 report rows', () => {
  it('pins each ready copy at the stored rev', () => {
    const migrated = migrateReport(2, 3, ...oldReport([good]));
    expect(migrated.record).toMatchObject({ itemId: 'r2', rev: 3 });
    expect(Object.keys(migrated.record.bindings)).toEqual(['b_0']);
  });

  it('keeps a block citing an unreadable copy as UpgradeRequired in place and drops citations of it', () => {
    const { record } = migrateReport(2, 3, ...oldReport([good, bad]));
    expect(Object.keys(record.bindings)).toEqual(['b_0']);
    expect(record.components).toContainEqual(expect.objectContaining({ id: 'd1', component: 'UpgradeRequired' }));
    expect(record.components).toContainEqual(expect.objectContaining({ id: 'n1', component: 'Narrative', citations: ['d0'] }));
  });

  it('refuses a report left with no ready block, and a block whose first attempt is not one ready attempt', () => {
    expect(refusal(() => migrateReport(2, 3, ...oldReport([bad])))).toBe('no_ready_block');
    expect(refusal(() => migrateReport(2, 3, ...oldReport([good], () => [{ attemptId: 'a1', status: 'failed', snapshot: { ref: '' } }])))).toBe('block_attempts');
  });
});

const OLD_SCHEMA = `CREATE TABLE meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL) STRICT; INSERT INTO meta VALUES ('schema', 17), ('widget_seq', 1);
CREATE TABLE entries (seq INTEGER PRIMARY KEY AUTOINCREMENT, action_id TEXT UNIQUE) STRICT;
CREATE TABLE topics (id TEXT PRIMARY KEY, viewed INTEGER NOT NULL) STRICT; INSERT INTO topics VALUES ('t1', 3);
CREATE TABLE widgets (id INTEGER PRIMARY KEY, bot_id TEXT NOT NULL, thread_id TEXT NOT NULL, turn_id TEXT NOT NULL, anchor INTEGER NOT NULL, item TEXT NOT NULL) STRICT;
CREATE TABLE widget_actions (widget_id INTEGER NOT NULL REFERENCES widgets (id), action TEXT NOT NULL, action_key TEXT NOT NULL REFERENCES entries (action_id), PRIMARY KEY (widget_id, action)) STRICT;
CREATE TABLE reports (id INTEGER PRIMARY KEY, bot_id TEXT NOT NULL, thread_id TEXT NOT NULL, turn_id TEXT NOT NULL, anchor INTEGER NOT NULL, rev INTEGER NOT NULL, payload TEXT NOT NULL, subjects TEXT NOT NULL, items TEXT NOT NULL) STRICT;`;
const NEW_SCHEMA = `CREATE TABLE meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL) STRICT; INSERT INTO meta VALUES ('schema', 18), ('widget_seq', 0);
CREATE TABLE entries (seq INTEGER PRIMARY KEY AUTOINCREMENT, action_id TEXT UNIQUE) STRICT;
CREATE TABLE topics (id TEXT PRIMARY KEY, viewed INTEGER NOT NULL, budget INTEGER) STRICT;
CREATE TABLE widgets (id INTEGER PRIMARY KEY, bot_id TEXT NOT NULL, thread_id TEXT NOT NULL, turn_id TEXT NOT NULL, anchor INTEGER NOT NULL, component TEXT NOT NULL, record TEXT NOT NULL, actions TEXT NOT NULL) STRICT;
CREATE TABLE widget_actions (widget_id INTEGER NOT NULL REFERENCES widgets (id), action TEXT NOT NULL, action_key TEXT NOT NULL REFERENCES entries (action_id), PRIMARY KEY (widget_id, action)) STRICT;
CREATE TABLE reports (id INTEGER PRIMARY KEY, bot_id TEXT NOT NULL, thread_id TEXT NOT NULL, turn_id TEXT NOT NULL, anchor INTEGER NOT NULL, spec TEXT NOT NULL, record TEXT NOT NULL) STRICT;`;

describe('migrateHostStore', () => {
  let dir: string | undefined;
  afterEach(() => { if (dir !== undefined) rmSync(dir, { recursive: true, force: true }); });

  /** A schema-17 store whose rows sit in a WAL that a writer left without a checkpoint, as a crash does. */
  function store17(item: string): string {
    dir = mkdtempSync(path.join(os.tmpdir(), 'host-store-18-'));
    const file = path.join(dir, 'store.sqlite');
    execFileSync(process.execPath, ['-e', `
      const { DatabaseSync } = require('node:sqlite');
      const db = new DatabaseSync(process.argv[1]);
      db.exec(process.argv[2]);
      db.prepare("INSERT INTO widgets VALUES (1, 'b', 't', 'u', 0, ?)").run(process.argv[3]);
      db.exec("INSERT INTO widget_actions VALUES (1, '\\"go\\"', 'k1')");
      process.exit(0);
    `, file, `PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; ${OLD_SCHEMA}
      INSERT INTO entries (action_id) VALUES ('k1'), ('k2'); DELETE FROM entries WHERE seq = 2;`, item]);
    return file;
  }
  const digest = (file: string) => (existsSync(file) ? createHash('sha256').update(readFileSync(file)).digest('hex') : null);

  it('folds the WAL, copies every other table by column name and its sequence, and replaces the file', () => {
    const file = store17(JSON.stringify({ ...finance, id: 'w1' }));
    expect(existsSync(`${file}-wal`)).toBe(true);
    migrateHostStore(file, NEW_SCHEMA, convertStoreRows);
    const migrated = new DatabaseSync(file, { readOnly: true });
    try {
      expect(migrated.prepare(`SELECT key, value FROM meta ORDER BY key`).all()).toEqual([{ key: 'schema', value: 18 }, { key: 'widget_seq', value: 1 }]);
      expect(migrated.prepare(`SELECT name, seq FROM sqlite_sequence`).all()).toEqual([{ name: 'entries', seq: 2 }]);
      expect(migrated.prepare(`SELECT component FROM widgets`).all()).toEqual([{ component: finance.component }]);
      expect(migrated.prepare(`SELECT count(*) AS n FROM widget_actions`).get()).toEqual({ n: 1 });
      expect(migrated.prepare(`SELECT id, viewed, budget FROM topics`).all()).toEqual([{ id: 't1', viewed: 3, budget: null }]);
    } finally {
      migrated.close();
    }
    expect(existsSync(`${file}.schema-18`)).toBe(false);
  });

  it('keeps the schema-17 file as <store>.schema17, replacing an older backup, and puts schema 18 at the main path with its mode', () => {
    const file = store17(JSON.stringify({ ...finance, id: 'w1' }));
    const folded = new DatabaseSync(file);
    try { folded.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } finally { folded.close(); }
    if (process.platform !== 'win32') chmodSync(file, 0o600);
    writeFileSync(`${file}.schema17`, 'an earlier run');
    const before = digest(file);
    migrateHostStore(file, NEW_SCHEMA, convertStoreRows);
    expect(digest(`${file}.schema17`)).toBe(before);
    expect(statSync(`${file}.schema17`).mode).toBe(statSync(file).mode);
    if (process.platform !== 'win32') {
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(statSync(`${file}.schema17`).mode & 0o777).toBe(0o600);
    }
    const migrated = new DatabaseSync(file, { readOnly: true });
    try {
      expect(migrated.prepare(`SELECT value FROM meta WHERE key = 'schema'`).get()).toEqual({ value: 18 });
    } finally {
      migrated.close();
    }
  });

  it('refuses a row that cannot move and leaves the store and its WAL byte-identical', () => {
    const file = store17(oldWidget('table', { columns: 'nope' }));
    const before = [digest(file), digest(`${file}-wal`)];
    expect(() => migrateHostStore(file, NEW_SCHEMA, convertStoreRows)).toThrow(StoreMigrationRefused);
    expect([digest(file), digest(`${file}-wal`)]).toEqual(before);
    expect(existsSync(`${file}.schema-18`)).toBe(false);
    expect(existsSync(`${file}.schema17`)).toBe(false);
  });
});
