/**
 * Numeric watches (ADR-059): the configuration, the data-source catalog, the
 * check calendar, the usage projection and the `watch-inbox.v1` wire contract.
 *
 * One module is the single source for every party:
 *
 * - {@link checkWatchConfig} is the only config validator. The Host calls it
 *   when it builds a confirmation card and when it applies an outcome; the
 *   Worker calls it when an admin write arrives (ADR-059 D3).
 * - {@link watchDraftSchemas} derives the `watch_*` confirmable-action draft
 *   schemas from the same catalog (D9).
 * - {@link nextWatchCheck} is the only "when does this watch check next" rule;
 *   only the Worker's `WatchHub` schedules with it (D4). K4 never stores it.
 * - {@link projectWatchUsage} is the deterministic usage estimate shown on the
 *   connect card and every create/update card (D10).
 * - The `parseWatch*` functions validate the fixed `watch-inbox.v1` responses;
 *   the Host checks the Worker with the same shapes the Worker produces (D5).
 *
 * Zod-free and free of node builtins: the Worker bundles this subpath.
 */
import { ProtocolError } from './errors.js';
import type { ResultSchema } from './result-schema.js';
import { ROUTINE_DAYS_OF_WEEK, isKnownTimeZone, zonedInstant, zonedWallClock, type RoutineDayOfWeek } from './routine-schedule.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** The `watch-inbox.v1` wire contract version that `/v1/status` reports as `inboxProtocol`. */
export const WATCH_INBOX_PROTOCOL = 1;
/** Non-removed watches per Bot (D1), counted apart from the eight routines. */
export const BOT_WATCH_MAX = 8;
/** Checks one alarm invocation runs, inside the 50 external subrequests of one invocation (D5). */
export const WATCH_CHECKS_PER_ALARM = 40;
/** Unacknowledged hits per watch; at this count the watch stops checking with `inbox_full` (D6). */
export const WATCH_INBOX_PER_WATCH = 16;
/** Hits in one `/v1/inbox` page (D6). */
export const WATCH_INBOX_PAGE_MAX = 64;
/** Code points of a watch title, which is also its standing thread's title (D3). */
export const WATCH_TITLE_MAX = 80;
/** Largest `sustain` (D3). */
export const WATCH_SUSTAIN_MAX = 10;
/** Default response cap of a source (D4). */
export const WATCH_SOURCE_MAX_BYTES_DEFAULT = 65_536;
/** Largest response cap a source may declare: one check must stay inside the per-invocation CPU. */
export const WATCH_SOURCE_MAX_BYTES_LIMIT = 262_144;
/** Characters of a string parameter a source may declare. */
export const WATCH_PARAM_STRING_MAX = 128;
/** Parameters one source may declare. */
export const WATCH_SOURCE_PARAMS_MAX = 8;
/** Watch ids, binding ids and source ids: the Host's ids, bounded and URL-safe. */
const ID = /^[A-Za-z0-9_-]{1,64}$/;
/** Worker secret names a source may require. The `BYOK_WATCH_` prefix is reserved for the template's own secrets. */
const SECRET_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
export const WATCH_RESERVED_SECRET_PREFIX = 'BYOK_WATCH_';
/** Whether a name may be a data-source secret: the catalog check and the custody `cloudflare_put_secret` share this rule. */
export function isWatchSecretName(name: unknown): name is string {
  return typeof name === 'string' && SECRET_NAME.test(name) && !name.startsWith(WATCH_RESERVED_SECRET_PREFIX);
}
/** Fraction of a free-tier allowance at which a card warns (D10). */
export const WATCH_USAGE_WARN_SHARE = 0.8;

/**
 * Cloudflare's published free tier as of 2026-12-04 (ADR-059 §1). Not measured:
 * the usage disclaimer says so, and Cloudflare may change it. Daily limits reset
 * at 00:00 UTC.
 */
export const CLOUDFLARE_FREE_TIER = Object.freeze({
  workerRequestsPerDay: 100_000,
  durableObjectRequestsPerDay: 100_000,
  durableObjectRowWritesPerDay: 100_000,
  durableObjectRowReadsPerDay: 5_000_000,
  cpuMsPerInvocation: 10,
  externalSubrequestsPerInvocation: 50,
});

/** Check intervals, shortest first. A closed vocabulary: the draft schema enumerates it (D3). */
export const WATCH_INTERVALS = Object.freeze(['1m', '2m', '5m', '10m', '15m', '30m', '1h', '2h', '4h', '12h', '1d'] as const);
export type WatchInterval = (typeof WATCH_INTERVALS)[number];
/** `every` of a daily source: once per trading day, after its release time. */
export const WATCH_EVERY_RELEASE = 'release';
export type WatchEvery = WatchInterval | typeof WATCH_EVERY_RELEASE;
/** Cooldowns, shortest first: 15 minutes to 7 days (D3). */
export const WATCH_COOLDOWNS = Object.freeze(['15m', '30m', '1h', '2h', '4h', '8h', '12h', '1d', '2d', '3d', '7d'] as const);
export type WatchCooldown = (typeof WATCH_COOLDOWNS)[number];
/** A source's update cadence: an interval, or `daily` (needs `release`). */
export type WatchCadence = WatchInterval | 'daily';

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
/** Duration of an interval or cooldown, in minutes. */
export function watchDurationMinutes(value: WatchInterval | WatchCooldown): number {
  const n = Number(value.slice(0, -1));
  const unit = value.at(-1);
  return unit === 'm' ? n : unit === 'h' ? n * 60 : n * 1440;
}

// ---------------------------------------------------------------------------
// Configuration (D2, D3)
// ---------------------------------------------------------------------------

export type WatchThresholdOp = 'lt' | 'lte' | 'gt' | 'gte';
export type WatchCondition =
  | { readonly op: WatchThresholdOp; readonly value: number }
  | { readonly op: 'crosses'; readonly value: number; readonly direction: 'up' | 'down' }
  | { readonly op: 'changes'; readonly minDelta: number }
  | { readonly op: 'pctMove'; readonly pct: number; readonly window: 'check' | 'day' };
export type WatchConditionOp = WatchCondition['op'];
export const WATCH_CONDITION_OPS = Object.freeze(['lt', 'lte', 'gt', 'gte', 'crosses', 'changes', 'pctMove'] as const);

/** A local time window `HH:MM`–`HH:MM`; `to` may be `24:00`. */
export interface WatchLocalWindow { readonly from: string; readonly to: string }

/** One watch configuration version. Immutable once written: a change is a new version (D1). */
export interface WatchConfig {
  readonly title: string;
  readonly source: { readonly id: string; readonly params: { readonly [name: string]: string | number } };
  readonly condition: WatchCondition;
  readonly every: WatchEvery;
  /** `source`: the source's sessions; a local window must lie inside them. Zones and holidays come only from the catalog. */
  readonly window: 'source' | WatchLocalWindow;
  readonly sustain: number;
  readonly cooldown: WatchCooldown;
}

// ---------------------------------------------------------------------------
// Catalog (D4)
// ---------------------------------------------------------------------------

export type WatchParamSpec =
  | { readonly type: 'string'; readonly maxLength: number; readonly enum?: readonly string[]; readonly description?: string }
  | { readonly type: 'integer'; readonly minimum: number; readonly maximum: number; readonly description?: string };

export interface WatchSourceCalendar {
  /** IANA zone of the sessions, the release time and the holiday dates. */
  readonly tz: string;
  /** Trading weekdays. */
  readonly days: readonly RoutineDayOfWeek[];
  /** Local sessions, ascending and disjoint, each `from < to` within one day (`to` may be `24:00`). */
  readonly sessions: readonly WatchLocalWindow[];
  /**
   * Non-trading dates (`YYYY-MM-DD`, local) through the end of year `through`.
   * After that year the calendar is expired: its watches stop with `calendar_expired`
   * until a template upgrade brings a new table; nothing guesses holidays (D4).
   * Absent: the source has no holidays (for example a 24/7 market).
   */
  readonly holidays?: { readonly through: number; readonly dates: readonly string[] };
}

/** The data part of one source; its fetch code lives in the Worker template (D4, D5). */
export interface WatchSourceDescriptor {
  readonly id: string;
  readonly label: string;
  readonly unit: string;
  /** Closed parameter schema: every parameter is required, nothing else is accepted. */
  readonly params: { readonly [name: string]: WatchParamSpec };
  /** The source's update interval, the floor of `every`; `daily` sources check once after `release`. */
  readonly cadence: WatchCadence;
  readonly calendar: WatchSourceCalendar;
  /** Local `HH:MM` publication time of a daily source; present exactly when `cadence` is `daily`. */
  readonly release?: string;
  /** Worker secret names the source reads. */
  readonly secrets: readonly string[];
  /** Response byte cap; default {@link WATCH_SOURCE_MAX_BYTES_DEFAULT}. */
  readonly maxBytes?: number;
}
export type WatchCatalog = readonly WatchSourceDescriptor[];

export type WatchCatalogIssueCode = 'watch_catalog_invalid';
export class WatchCatalogError extends ProtocolError {
  readonly code: WatchCatalogIssueCode = 'watch_catalog_invalid';
  constructor(message: string) { super(message); this.name = 'WatchCatalogError'; }
}

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
/** Minutes after local midnight of `HH:MM`, or of `24:00` when `end` allows it; null when malformed. */
function minutesOf(value: unknown, end: boolean): number | null {
  if (typeof value !== 'string') return null;
  if (end && value === '24:00') return 1440;
  const m = HHMM.exec(value);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
function isCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const m = DATE.exec(value);
  if (!m) return false;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return new Date(t).toISOString().slice(0, 10) === value;
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function onlyKeys(value: Record<string, unknown>, keys: readonly string[], where: string, fail: (message: string) => never): void {
  for (const key of Object.keys(value)) if (!keys.includes(key)) fail(`${where}: unknown field ${key}`);
}
function boundedText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length > 0 && [...value].length <= max && !/[\u0000-\u001f\u007f]/.test(value);
}

/** Sessions as minute pairs; assumes a checked calendar. */
function sessionMinutes(sessions: readonly WatchLocalWindow[]): Array<readonly [number, number]> {
  return sessions.map(s => [minutesOf(s.from, false)!, minutesOf(s.to, true)!] as const);
}

/**
 * Validates a catalog. The Worker calls it once in `createWatchWorker`; the Host
 * calls it once when it loads the catalog that matches its template. Throws
 * {@link WatchCatalogError}.
 */
export function checkWatchCatalog(catalog: WatchCatalog): WatchCatalog {
  function fail(message: string): never { throw new WatchCatalogError(message); }
  if (!Array.isArray(catalog) || catalog.length < 1) fail('catalog must list at least one source');
  const ids = new Set<string>();
  for (const source of catalog as readonly unknown[]) {
    if (!isRecord(source)) fail('each source must be an object');
    onlyKeys(source, ['id', 'label', 'unit', 'params', 'cadence', 'calendar', 'release', 'secrets', 'maxBytes'], 'source', fail);
    const where = `source ${JSON.stringify(source.id)}`;
    if (typeof source.id !== 'string' || !ID.test(source.id)) fail(`${where}: id must match ${ID}`);
    if (ids.has(source.id)) fail(`${where}: duplicate id`);
    ids.add(source.id);
    if (!boundedText(source.label, 80)) fail(`${where}: label must be 1-80 characters`);
    if (typeof source.unit !== 'string' || [...source.unit].length > 16 || /[\u0000-\u001f]/.test(source.unit)) fail(`${where}: unit must be at most 16 characters`);
    if (!isRecord(source.params)) fail(`${where}: params must be an object`);
    const params = Object.entries(source.params);
    if (params.length > WATCH_SOURCE_PARAMS_MAX) fail(`${where}: at most ${WATCH_SOURCE_PARAMS_MAX} params`);
    for (const [name, spec] of params) {
      if (!/^[a-z][A-Za-z0-9]{0,31}$/.test(name)) fail(`${where}: param name ${JSON.stringify(name)} must be camelCase`);
      if (!isRecord(spec)) fail(`${where}: param ${name} must be an object`);
      if (spec.description !== undefined && !boundedText(spec.description, 200)) fail(`${where}: param ${name} description must be 1-200 characters`);
      if (spec.type === 'string') {
        onlyKeys(spec, ['type', 'maxLength', 'enum', 'description'], `${where} param ${name}`, fail);
        if (!Number.isInteger(spec.maxLength) || (spec.maxLength as number) < 1 || (spec.maxLength as number) > WATCH_PARAM_STRING_MAX) fail(`${where}: param ${name} maxLength must be 1-${WATCH_PARAM_STRING_MAX}`);
        if (spec.enum !== undefined) {
          if (!Array.isArray(spec.enum) || spec.enum.length < 1 || spec.enum.length > 64) fail(`${where}: param ${name} enum must list 1-64 values`);
          for (const v of spec.enum as unknown[]) if (!boundedText(v, spec.maxLength as number)) fail(`${where}: param ${name} enum value ${JSON.stringify(v)} is out of bounds`);
          if (new Set(spec.enum as unknown[]).size !== (spec.enum as unknown[]).length) fail(`${where}: param ${name} enum repeats a value`);
        }
      } else if (spec.type === 'integer') {
        onlyKeys(spec, ['type', 'minimum', 'maximum', 'description'], `${where} param ${name}`, fail);
        if (!Number.isSafeInteger(spec.minimum) || !Number.isSafeInteger(spec.maximum) || (spec.minimum as number) > (spec.maximum as number)) fail(`${where}: param ${name} needs safe-integer minimum <= maximum`);
      } else fail(`${where}: param ${name} type must be string or integer`);
    }
    const daily = source.cadence === 'daily';
    if (!daily && !(WATCH_INTERVALS as readonly unknown[]).includes(source.cadence)) fail(`${where}: cadence must be one of ${WATCH_INTERVALS.join(', ')} or daily`);
    if (daily !== (source.release !== undefined)) fail(`${where}: release is required exactly when cadence is daily`);
    if (daily && minutesOf(source.release, false) === null) fail(`${where}: release must be HH:MM`);
    if (!Array.isArray(source.secrets) || source.secrets.length > 4) fail(`${where}: secrets must list at most 4 names`);
    for (const name of source.secrets as unknown[]) {
      if (!isWatchSecretName(name)) fail(`${where}: secret name ${JSON.stringify(name)} must match ${SECRET_NAME} and not start with ${WATCH_RESERVED_SECRET_PREFIX}`);
    }
    if (source.maxBytes !== undefined && (!Number.isInteger(source.maxBytes) || (source.maxBytes as number) < 1 || (source.maxBytes as number) > WATCH_SOURCE_MAX_BYTES_LIMIT)) fail(`${where}: maxBytes must be 1-${WATCH_SOURCE_MAX_BYTES_LIMIT}`);
    const cal = source.calendar;
    if (!isRecord(cal)) fail(`${where}: calendar must be an object`);
    onlyKeys(cal, ['tz', 'days', 'sessions', 'holidays'], `${where} calendar`, fail);
    if (!isKnownTimeZone(cal.tz)) fail(`${where}: calendar.tz must be a known IANA zone`);
    if (!Array.isArray(cal.days) || cal.days.length < 1 || cal.days.length > 7) fail(`${where}: calendar.days must list 1-7 weekdays`);
    for (const d of cal.days as unknown[]) if (!(ROUTINE_DAYS_OF_WEEK as readonly unknown[]).includes(d)) fail(`${where}: unknown weekday ${JSON.stringify(d)}`);
    if (new Set(cal.days as unknown[]).size !== (cal.days as unknown[]).length) fail(`${where}: calendar.days repeats a day`);
    if (!Array.isArray(cal.sessions) || cal.sessions.length < 1 || cal.sessions.length > 4) fail(`${where}: calendar.sessions must list 1-4 sessions`);
    let last = -1;
    for (const s of cal.sessions as unknown[]) {
      if (!isRecord(s)) fail(`${where}: each session must be an object`);
      onlyKeys(s, ['from', 'to'], `${where} session`, fail);
      const from = minutesOf(s.from, false), to = minutesOf(s.to, true);
      if (from === null || to === null || from >= to) fail(`${where}: session must be HH:MM-HH:MM with from < to`);
      if (from! <= last) fail(`${where}: sessions must be ascending and disjoint`);
      last = to!;
    }
    if (cal.holidays !== undefined) {
      const h = cal.holidays;
      if (!isRecord(h)) fail(`${where}: calendar.holidays must be an object`);
      onlyKeys(h, ['through', 'dates'], `${where} holidays`, fail);
      if (!Number.isInteger(h.through) || (h.through as number) < 2000 || (h.through as number) > 2199) fail(`${where}: holidays.through must be a year 2000-2199`);
      if (!Array.isArray(h.dates) || h.dates.length > 400) fail(`${where}: holidays.dates must list at most 400 dates`);
      for (const d of h.dates as unknown[]) {
        if (!isCalendarDate(d)) fail(`${where}: holiday ${JSON.stringify(d)} must be YYYY-MM-DD`);
        if (Number(d.slice(0, 4)) > (h.through as number)) fail(`${where}: holiday ${d} is after holidays.through`);
      }
    }
  }
  return catalog;
}

/** Why a configuration was refused. The card and the rejected-action record carry the code (D9). */
export type WatchConfigIssueCode =
  | 'watch_config_invalid'
  | 'watch_source_unknown'
  | 'watch_params_invalid'
  | 'watch_every_invalid'
  | 'watch_window_invalid';
export type WatchConfigCheck =
  | { readonly ok: true; readonly config: WatchConfig; readonly source: WatchSourceDescriptor }
  | { readonly ok: false; readonly code: WatchConfigIssueCode; readonly message: string };

class ConfigIssue extends Error {
  readonly code: WatchConfigIssueCode;
  constructor(code: WatchConfigIssueCode, message: string) { super(message); this.code = code; }
}
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

function checkCondition(value: unknown): WatchCondition {
  function bad(message: string): never { throw new ConfigIssue('watch_config_invalid', `condition: ${message}`); }
  if (!isRecord(value)) return bad('must be an object');
  switch (value.op) {
    case 'lt': case 'lte': case 'gt': case 'gte':
      onlyKeys(value, ['op', 'value'], 'condition', bad);
      if (!finite(value.value)) bad('value must be a finite number');
      return { op: value.op, value: value.value as number };
    case 'crosses':
      onlyKeys(value, ['op', 'value', 'direction'], 'condition', bad);
      if (!finite(value.value)) bad('value must be a finite number');
      if (value.direction !== 'up' && value.direction !== 'down') bad('direction must be up or down');
      return { op: 'crosses', value: value.value as number, direction: value.direction as 'up' | 'down' };
    case 'changes':
      onlyKeys(value, ['op', 'minDelta'], 'condition', bad);
      if (!finite(value.minDelta) || (value.minDelta as number) <= 0) bad('minDelta must be a number > 0');
      return { op: 'changes', minDelta: value.minDelta as number };
    case 'pctMove':
      onlyKeys(value, ['op', 'pct', 'window'], 'condition', bad);
      if (!finite(value.pct) || (value.pct as number) <= 0 || (value.pct as number) > 1000) bad('pct must be a number in (0, 1000]');
      if (value.window !== 'check' && value.window !== 'day') bad('window must be check or day');
      return { op: 'pctMove', pct: value.pct as number, window: value.window as 'check' | 'day' };
    default:
      return bad(`op must be one of ${WATCH_CONDITION_OPS.join(', ')}`);
  }
}

/**
 * The only watch configuration validator (D3). Returns the canonical config
 * (fields in declaration order, params in the source's order) and its source.
 */
export function checkWatchConfig(config: unknown, catalog: WatchCatalog): WatchConfigCheck {
  try {
    function bad(message: string): never { throw new ConfigIssue('watch_config_invalid', message); }
    if (!isRecord(config)) return bad('config must be an object');
    onlyKeys(config, ['title', 'source', 'condition', 'every', 'window', 'sustain', 'cooldown'], 'config', bad);
    if (!boundedText(config.title, WATCH_TITLE_MAX) || (config.title as string).trim() !== config.title) bad(`title must be 1-${WATCH_TITLE_MAX} code points without control characters or edge spaces`);
    const sourceRef = config.source;
    if (!isRecord(sourceRef)) return bad('source must be an object');
    onlyKeys(sourceRef, ['id', 'params'], 'source', bad);
    const source = catalog.find(s => s.id === sourceRef.id);
    if (!source) throw new ConfigIssue('watch_source_unknown', `source ${JSON.stringify(sourceRef.id)} is not in the catalog`);
    const rawParams = sourceRef.params;
    if (!isRecord(rawParams)) throw new ConfigIssue('watch_params_invalid', 'source.params must be an object');
    const params: Record<string, string | number> = {};
    for (const key of Object.keys(rawParams)) if (!(key in source.params)) throw new ConfigIssue('watch_params_invalid', `source ${source.id} has no param ${key}`);
    for (const [name, spec] of Object.entries(source.params)) {
      const v = rawParams[name];
      if (spec.type === 'string') {
        if (!boundedText(v, spec.maxLength)) throw new ConfigIssue('watch_params_invalid', `param ${name} must be a string of 1-${spec.maxLength} characters`);
        if (spec.enum && !spec.enum.includes(v)) throw new ConfigIssue('watch_params_invalid', `param ${name} must be one of ${spec.enum.join(', ')}`);
        params[name] = v;
      } else {
        if (!Number.isSafeInteger(v) || (v as number) < spec.minimum || (v as number) > spec.maximum) throw new ConfigIssue('watch_params_invalid', `param ${name} must be an integer ${spec.minimum}-${spec.maximum}`);
        params[name] = v as number;
      }
    }
    const condition = checkCondition(config.condition);
    const every = config.every;
    if (source.cadence === 'daily') {
      if (every !== WATCH_EVERY_RELEASE) throw new ConfigIssue('watch_every_invalid', `source ${source.id} is daily: every must be "release"`);
    } else {
      if (!(WATCH_INTERVALS as readonly unknown[]).includes(every)) throw new ConfigIssue('watch_every_invalid', `every must be one of ${WATCH_INTERVALS.join(', ')}`);
      if (watchDurationMinutes(every as WatchInterval) < watchDurationMinutes(source.cadence)) throw new ConfigIssue('watch_every_invalid', `every must not be shorter than the source cadence ${source.cadence}`);
    }
    let window: WatchConfig['window'];
    if (config.window === 'source') window = 'source';
    else {
      const w = config.window;
      if (!isRecord(w)) throw new ConfigIssue('watch_window_invalid', 'window must be "source" or { from, to }');
      onlyKeys(w, ['from', 'to'], 'window', bad);
      const from = minutesOf(w.from, false), to = minutesOf(w.to, true);
      if (from === null || to === null || from >= to) throw new ConfigIssue('watch_window_invalid', 'window must be HH:MM-HH:MM with from < to');
      if (source.cadence === 'daily') throw new ConfigIssue('watch_window_invalid', `source ${source.id} is daily: window must be "source"`);
      const sessions = sessionMinutes(source.calendar.sessions);
      if (from < sessions[0]![0] || to > sessions.at(-1)![1]) throw new ConfigIssue('watch_window_invalid', 'window must lie inside the source sessions');
      if (!sessions.some(([a, b]) => Math.max(a, from) < Math.min(b, to))) throw new ConfigIssue('watch_window_invalid', 'window overlaps no source session');
      window = { from: w.from as string, to: w.to as string };
    }
    if (!Number.isInteger(config.sustain) || (config.sustain as number) < 1 || (config.sustain as number) > WATCH_SUSTAIN_MAX) bad(`sustain must be an integer 1-${WATCH_SUSTAIN_MAX}`);
    if (!(WATCH_COOLDOWNS as readonly unknown[]).includes(config.cooldown)) bad(`cooldown must be one of ${WATCH_COOLDOWNS.join(', ')}`);
    return {
      ok: true,
      source,
      config: {
        title: config.title as string,
        source: { id: source.id, params },
        condition,
        every: every as WatchEvery,
        window,
        sustain: config.sustain as number,
        cooldown: config.cooldown as WatchCooldown,
      },
    };
  } catch (error) {
    if (error instanceof ConfigIssue) return { ok: false, code: error.code, message: error.message };
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Calendar (D4)
// ---------------------------------------------------------------------------

const UTC_DAY_NAME: readonly RoutineDayOfWeek[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
/** Calendar lookups. Search bound: a year and a few days of local dates. */
const CALENDAR_SEARCH_DAYS = 370;

/** The local minute segments a configuration checks in, intersected with the source sessions. */
function checkSegments(config: WatchConfig, source: WatchSourceDescriptor): Array<readonly [number, number]> {
  const sessions = sessionMinutes(source.calendar.sessions);
  if (config.window === 'source') return sessions;
  const from = minutesOf(config.window.from, false)!, to = minutesOf(config.window.to, true)!;
  return sessions.map(([a, b]) => [Math.max(a, from), Math.min(b, to)] as const).filter(([a, b]) => a <= b);
}

/**
 * Local minutes of one trading day at which an interval watch checks: from the
 * first segment's start, every `every`, keeping points inside a segment
 * (both ends included). A daily watch checks at `release`.
 */
export function watchCheckMinutes(config: WatchConfig, source: WatchSourceDescriptor): readonly number[] {
  if (config.every === WATCH_EVERY_RELEASE) return [minutesOf(source.release, false)!];
  const segments = checkSegments(config, source);
  if (segments.length === 0) return [];
  const step = watchDurationMinutes(config.every);
  const start = segments[0]![0];
  const points: number[] = [];
  for (const [a, b] of segments) {
    for (let m = start + Math.ceil((a - start) / step) * step; m <= b && m < 1440; m += step) points.push(m);
  }
  return points;
}

export type WatchNextCheck =
  | { readonly at: number }
  /** The holiday table ran out: stop with `calendar_expired` (D4). */
  | { readonly expired: true }
  /** No trading day with a check point within the search horizon. */
  | { readonly none: true };

/**
 * The first check instant strictly after `after` (epoch ms): a trading day of
 * the source calendar (weekday listed, not a holiday), at one of
 * {@link watchCheckMinutes}. Assumes a config that passed
 * {@link checkWatchConfig} against `source`. Local times resolve as routines
 * do: a skipped time moves later by the gap, a repeated one takes the earlier
 * instant.
 */
export function nextWatchCheck(config: WatchConfig, source: WatchSourceDescriptor, after: number): WatchNextCheck {
  if (!Number.isSafeInteger(after)) throw new RangeError('after must be a safe-integer epoch ms');
  const cal = source.calendar;
  const minutes = watchCheckMinutes(config, source);
  if (minutes.length === 0) return { none: true };
  const holidays = cal.holidays ? new Set(cal.holidays.dates) : undefined;
  const days = new Set(cal.days);
  const localAfter = zonedWallClock(cal.tz, after);
  const day0 = Math.floor(localAfter / DAY_MS) * DAY_MS;
  for (let k = -1; k <= CALENDAR_SEARCH_DAYS; k += 1) {
    const midnight = day0 + k * DAY_MS;
    const date = new Date(midnight);
    if (cal.holidays && date.getUTCFullYear() > cal.holidays.through) return { expired: true };
    if (!days.has(UTC_DAY_NAME[date.getUTCDay()]!)) continue;
    if (holidays?.has(date.toISOString().slice(0, 10))) continue;
    const at = firstPointAfter(cal.tz, midnight, minutes, after);
    if (at !== null) return { at };
  }
  return { none: true };
}

/**
 * The earliest of one day's check points that resolves after `after`, or null.
 * CPU matters here: the Worker calls this once per check inside a 10 ms
 * invocation budget (ADR-059 D5), and each zone resolution costs several Intl
 * calls, so a day costs at most about 2 + log2(1440) resolutions.
 *
 * Within a day a point resolves with the offset in force before the day's
 * offset change or with the one after it, and which one is monotonic in wall
 * time: a point inside a spring-forward gap moves later by the gap (still the
 * earlier offset), a repeated time takes the earlier instant (still the
 * earlier offset). So: read the two offsets from the first and last points;
 * when equal every point is arithmetic; otherwise binary-search the first
 * point that resolves with the later offset, and take the earliest qualifying
 * instant of each arithmetic run. Instants need not be monotonic across the
 * two runs (gap points resolve after the gap's end), hence the minimum.
 */
function firstPointAfter(tz: string, midnight: number, minutes: readonly number[], after: number): number | null {
  const local = (i: number) => midnight + minutes[i]! * MINUTE_MS;
  const n = minutes.length;
  const before = local(0) - zonedInstant(tz, local(0)).instant;
  const later = local(n - 1) - zonedInstant(tz, local(n - 1)).instant;
  /** Earliest instant `local(i) - offset > after` over i in [from, n_to); arithmetic, so monotonic. */
  const earliest = (from: number, to: number, offset: number): number | null => {
    if (from >= to || local(to - 1) - offset <= after) return null;
    let lo = from - 1, hi = to - 1; // local(hi) - offset > after; lo is below the run or does not qualify
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (local(mid) - offset > after) hi = mid; else lo = mid;
    }
    return local(hi) - offset;
  };
  if (before === later) return earliest(0, n, before);
  let lo = 0, hi = n - 1; // point lo resolves with `before`, point hi with `later`
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (local(mid) - zonedInstant(tz, local(mid)).instant === later) hi = mid; else lo = mid;
  }
  const a = earliest(0, hi, before), b = earliest(hi, n, later);
  return a === null ? b : b === null ? a : Math.min(a, b);
}

/** The local trading date (`YYYY-MM-DD`) of an instant in the source's zone: the key of the `pctMove` day base (D2). */
export function watchLocalDate(source: WatchSourceDescriptor, instant: number): string {
  return new Date(zonedWallClock(source.calendar.tz, instant)).toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Usage projection (D10)
// ---------------------------------------------------------------------------

export interface WatchUsageProjection {
  /** Checks on a full trading day of every watch: each is one external subrequest and one row write. */
  readonly checksPerDay: number;
  /** Upper bound of hits on such a day, from each watch's cooldown and check count. */
  readonly hitsPerDayMax: number;
  /** Alarm invocations, bounded by checks (no two watches assumed to share an instant). */
  readonly alarmsPerDay: number;
  /** Row writes, an upper bound: the watch row per check, the counter row per alarm (alarms ≤ checks), and per hit its inbox insert, its delete and the counter row of the ack that deletes it. */
  readonly rowWritesPerDay: number;
  /** Durable Object requests: alarms plus a read and an ack per hit; Host status reads are extra. */
  readonly durableObjectRequestsPerDay: number;
  /** Share of each free-tier daily allowance, 0..n. */
  readonly share: { readonly durableObjectRowWrites: number; readonly durableObjectRequests: number };
  /** True when either share reaches {@link WATCH_USAGE_WARN_SHARE}. */
  readonly warn: boolean;
}

/**
 * Deterministic usage estimate from configurations and the catalog (D10).
 * Not a measurement. Configs must have passed {@link checkWatchConfig}.
 */
export function projectWatchUsage(configs: readonly WatchConfig[], catalog: WatchCatalog): WatchUsageProjection {
  let checks = 0, hits = 0;
  for (const config of configs) {
    const source = catalog.find(s => s.id === config.source.id);
    if (!source) throw new WatchCatalogError(`source ${JSON.stringify(config.source.id)} is not in the catalog`);
    const points = watchCheckMinutes(config, source);
    checks += points.length;
    if (points.length === 0) continue;
    const span = points.at(-1)! - points[0]!;
    hits += Math.min(points.length, Math.floor(span / watchDurationMinutes(config.cooldown)) + 1);
  }
  const alarms = checks;
  const rowWrites = 2 * checks + 3 * hits;
  const requests = alarms + 2 * hits;
  const share = {
    durableObjectRowWrites: rowWrites / CLOUDFLARE_FREE_TIER.durableObjectRowWritesPerDay,
    durableObjectRequests: requests / CLOUDFLARE_FREE_TIER.durableObjectRequestsPerDay,
  };
  return {
    checksPerDay: checks,
    hitsPerDayMax: hits,
    alarmsPerDay: alarms,
    rowWritesPerDay: rowWrites,
    durableObjectRequestsPerDay: requests,
    share,
    warn: share.durableObjectRowWrites >= WATCH_USAGE_WARN_SHARE || share.durableObjectRequests >= WATCH_USAGE_WARN_SHARE,
  };
}

// ---------------------------------------------------------------------------
// Catalog upgrade impact analysis (ADR-059)
// ---------------------------------------------------------------------------

export interface WatchUpgradeEntry {
  readonly id: string;
  readonly title: string;
  readonly state: WatchRunState;
  readonly config: WatchConfig;
  readonly health?: WatchHealth | null;
}

export type WatchUpgradeImpactReason =
  | 'source_removed'
  | 'params_incompatible'
  | 'cadence_incompatible'
  | 'window_incompatible'
  | 'config_invalid'
  | 'secret_missing'
  | 'secret_not_in_worker'
  | 'calendar_expired'
  | 'calendar_recovered';

export type WatchUpgradeImpactSeverity = 'breaking' | 'action_required' | 'recovered';

export interface WatchUpgradeImpactItem {
  readonly watchId: string;
  readonly title: string;
  readonly sourceId: string;
  readonly state: WatchRunState;
  readonly severity: WatchUpgradeImpactSeverity;
  readonly reasons: readonly WatchUpgradeImpactReason[];
  readonly configMessage?: string;
  readonly missingSecrets: readonly string[];
  readonly pendingSecrets: readonly string[];
}

export interface WatchUpgradeImpactOptions {
  readonly now: number;
  readonly secrets?: Readonly<Record<string, 'missing' | 'in_custody' | 'in_worker'>>;
}

export interface WatchUpgradeImpact {
  readonly totalWatches: number;
  readonly affectedCount: number;
  readonly breakingCount: number;
  readonly actionRequiredCount: number;
  readonly recoveredCount: number;
  readonly items: readonly WatchUpgradeImpactItem[];
}

const UPGRADE_REASON: Readonly<Record<WatchConfigIssueCode, WatchUpgradeImpactReason>> = {
  watch_source_unknown: 'source_removed',
  watch_params_invalid: 'params_incompatible',
  watch_every_invalid: 'cadence_incompatible',
  watch_window_invalid: 'window_incompatible',
  watch_config_invalid: 'config_invalid',
};

/**
 * Evaluates standing watches against a target catalog before a template upgrade.
 * Single source of truth: reuses {@link checkWatchCatalog}, {@link checkWatchConfig}
 * and {@link nextWatchCheck}, never secret values.
 */
export function analyzeWatchUpgradeImpact(
  watches: readonly WatchUpgradeEntry[],
  targetCatalog: WatchCatalog,
  options: WatchUpgradeImpactOptions,
): WatchUpgradeImpact {
  if (!Number.isSafeInteger(options.now)) throw new RangeError('now must be a safe-integer epoch ms');
  checkWatchCatalog(targetCatalog);
  const secrets = options.secrets;
  if (secrets !== undefined && (!isRecord(secrets) || Object.values(secrets).some(s => s !== 'missing' && s !== 'in_custody' && s !== 'in_worker'))) {
    throw new RangeError('invalid secret state');
  }
  const items: WatchUpgradeImpactItem[] = [];
  const counts = { breaking: 0, action_required: 0, recovered: 0 };
  for (const w of watches) {
    const sourceId = isRecord(w.config?.source) && typeof w.config.source.id === 'string' ? w.config.source.id : '';
    const c = checkWatchConfig(w.config, targetCatalog);
    const reasons: WatchUpgradeImpactReason[] = c.ok ? [] : [UPGRADE_REASON[c.code]];
    const src = c.ok ? c.source : targetCatalog.find(s => s.id === sourceId);
    const miss: string[] = [];
    const pend: string[] = [];
    if (src && secrets !== undefined) {
      for (const n of new Set(src.secrets)) {
        const s = Object.hasOwn(secrets, n) ? secrets[n] : 'missing';
        if (s === 'missing') miss.push(n);
        else if (s === 'in_custody') pend.push(n);
      }
      if (miss.length) reasons.push('secret_missing');
      if (pend.length) reasons.push('secret_not_in_worker');
    }
    if (c.ok) {
      const next = nextWatchCheck(c.config, c.source, options.now);
      if ('expired' in next) reasons.push('calendar_expired');
      else if ('at' in next && w.health === 'calendar_expired') reasons.push('calendar_recovered');
    }
    if (!reasons.length) continue;
    const severity: WatchUpgradeImpactSeverity = !c.ok || reasons.includes('calendar_expired')
      ? 'breaking'
      : miss.length || pend.length ? 'action_required' : 'recovered';
    counts[severity] += 1;
    items.push({
      watchId: w.id, title: w.title, sourceId, state: w.state, severity, reasons,
      ...(c.ok ? {} : { configMessage: c.message }),
      missingSecrets: miss, pendingSecrets: pend,
    });
  }
  return {
    totalWatches: watches.length, affectedCount: items.length,
    breakingCount: counts.breaking, actionRequiredCount: counts.action_required, recoveredCount: counts.recovered,
    items,
  };
}

// ---------------------------------------------------------------------------
// Confirmable-action drafts (D9)
// ---------------------------------------------------------------------------

export const WATCH_ACTIONS = Object.freeze(['watch_create', 'watch_update', 'watch_pause', 'watch_resume', 'watch_remove'] as const);
export type WatchAction = (typeof WATCH_ACTIONS)[number];

function paramSchema(spec: WatchParamSpec): ResultSchema {
  const description = spec.description === undefined ? {} : { description: spec.description };
  return spec.type === 'string'
    ? { type: 'string', minLength: 1, maxLength: spec.maxLength, ...(spec.enum ? { enum: spec.enum } : {}), ...description }
    : { type: 'integer', minimum: spec.minimum, maximum: spec.maximum, ...description };
}

function conditionSchema(): ResultSchema {
  const number: ResultSchema = { type: 'number' };
  const closed = (op: readonly string[], properties: Record<string, ResultSchema>): ResultSchema => ({
    type: 'object', additionalProperties: false, required: ['op', ...Object.keys(properties)],
    properties: { op: { enum: op }, ...properties },
  });
  return {
    oneOf: [
      closed(['lt', 'lte', 'gt', 'gte'], { value: number }),
      closed(['crosses'], { value: number, direction: { enum: ['up', 'down'] } }),
      closed(['changes'], { minDelta: { type: 'number', minimum: 0 } }),
      closed(['pctMove'], { pct: { type: 'number', minimum: 0, maximum: 1000 }, window: { enum: ['check', 'day'] } }),
    ],
  };
}

/** The `config` draft schema: one branch per source, each with that source's params, intervals and window. */
export function watchConfigSchema(catalog: WatchCatalog): ResultSchema {
  const branches = catalog.map((source): ResultSchema => {
    const daily = source.cadence === 'daily';
    const every = daily ? [WATCH_EVERY_RELEASE] : WATCH_INTERVALS.filter(i => watchDurationMinutes(i) >= watchDurationMinutes(source.cadence as WatchInterval));
    const window: ResultSchema = daily ? { const: 'source' } : {
      oneOf: [
        { const: 'source' },
        { type: 'object', additionalProperties: false, required: ['from', 'to'], description: 'Local HH:MM inside the source sessions', properties: { from: { type: 'string', minLength: 5, maxLength: 5 }, to: { type: 'string', minLength: 5, maxLength: 5 } } },
      ],
    };
    return {
      type: 'object', additionalProperties: false,
      required: ['title', 'source', 'condition', 'every', 'window', 'sustain', 'cooldown'],
      properties: {
        title: { type: 'string', minLength: 1, maxLength: WATCH_TITLE_MAX },
        source: {
          type: 'object', additionalProperties: false, required: ['id', 'params'],
          properties: {
            id: { const: source.id, description: `${source.label} (${source.unit})` },
            params: { type: 'object', additionalProperties: false, required: Object.keys(source.params), properties: Object.fromEntries(Object.entries(source.params).map(([k, v]) => [k, paramSchema(v)])) },
          },
        },
        condition: conditionSchema(),
        every: { enum: every },
        window,
        sustain: { type: 'integer', minimum: 1, maximum: WATCH_SUSTAIN_MAX },
        cooldown: { enum: WATCH_COOLDOWNS },
      },
    };
  });
  return branches.length === 1 ? branches[0]! : { oneOf: branches };
}

/**
 * Draft schemas of the `watch_*` branches the Host declares while connected
 * (D9). `watchIds` are this Bot's non-removed watches; with none, only
 * `watch_create` is offered. Each schema still passes through the K8 offer's
 * own size checks.
 */
export function watchDraftSchemas(catalog: WatchCatalog, watchIds: readonly string[]): ReadonlyArray<{ readonly action: WatchAction; readonly draft: ResultSchema }> {
  const config = watchConfigSchema(catalog);
  const create = { action: 'watch_create' as const, draft: { type: 'object', additionalProperties: false, required: ['config'], properties: { config } } as ResultSchema };
  if (watchIds.length === 0) return [create];
  const watchId: ResultSchema = { enum: [...watchIds] };
  const byId = (action: WatchAction) => ({ action, draft: { type: 'object', additionalProperties: false, required: ['watchId'], properties: { watchId } } as ResultSchema });
  return [
    create,
    { action: 'watch_update', draft: { type: 'object', additionalProperties: false, required: ['watchId', 'config'], properties: { watchId, config } } },
    byId('watch_pause'),
    byId('watch_resume'),
    byId('watch_remove'),
  ];
}

// ---------------------------------------------------------------------------
// watch-inbox.v1 and the admin routes (D5, D6)
// ---------------------------------------------------------------------------

/** Routes of a bound Worker. The inbox key reaches only the first five; the admin key only the watch and generation routes. */
export const WATCH_ROUTES = Object.freeze({
  inbox: '/v1/inbox',
  ack: '/v1/inbox/ack',
  status: '/v1/status',
  dryRun: '/v1/dry-run',
  doorbell: '/v1/doorbell',
  /** `PUT` writes a version and state, `DELETE` removes; followed by `/<watchId>`. */
  watches: '/v1/watches',
  /** `POST {@link WatchGenerationRequest}`: the generation stops checking and waits for checks in flight (D5 handoff). */
  seal: '/v1/generation/seal',
  /** `POST {@link WatchGenerationRequest}`: a sealed generation checks again, the recovery of a failed handoff (D5). */
  resume: '/v1/generation/resume',
});

/** Why one check produced no value. Recorded on the watch row, never a hit (D2). */
export const WATCH_CHECK_ERRORS = Object.freeze([
  'source_http_error', 'source_timeout', 'source_too_large', 'source_not_json', 'source_not_number', 'secret_missing', 'source_failed',
] as const);
export type WatchCheckError = (typeof WATCH_CHECK_ERRORS)[number];
export const WATCH_HEALTH = Object.freeze(['ok', 'source_error', 'inbox_full', 'calendar_expired'] as const);
export type WatchHealth = (typeof WATCH_HEALTH)[number];
export type WatchRunState = 'active' | 'paused';

/** One hit as `/v1/inbox` returns it. Its identity is `(bindingId, generation, seq)` (D1). */
export interface WatchInboxHit {
  readonly generation: number;
  readonly seq: number;
  readonly watchId: string;
  readonly version: number;
  readonly checkedAt: number;
  /** The data timestamp: "data as of" in the hit Turn (D7). */
  readonly asOf: number;
  readonly value: number;
  readonly previous: number | null;
}
/** `GET /v1/inbox?after=<seq>`: up to {@link WATCH_INBOX_PAGE_MAX} hits with `seq > after`, ascending. */
export interface WatchInboxPage {
  readonly inboxProtocol: typeof WATCH_INBOX_PROTOCOL;
  readonly bindingId: string;
  readonly generation: number;
  readonly hits: readonly WatchInboxHit[];
  /** The newest seq ever issued by this generation; equal to the last hit's seq when the page drained the inbox. */
  readonly latestSeq: number;
}
/** `POST /v1/inbox/ack` body: deletes hits with `seq <= through`. Idempotent. */
export interface WatchInboxAck { readonly through: number }
export interface WatchInboxAckResult { readonly through: number; readonly pending: number }
/** The doorbell's only message: never hit content (D6). */
export interface WatchDoorbell { readonly latestSeq: number }

export interface WatchRunStatus {
  readonly watchId: string;
  readonly version: number;
  readonly state: WatchRunState;
  readonly health: WatchHealth;
  readonly lastCheckedAt: number | null;
  readonly nextCheckAt: number | null;
  readonly lastValue: number | null;
  readonly lastAsOf: number | null;
  readonly lastError: WatchCheckError | null;
  readonly pendingHits: number;
}
/** `GET /v1/status`. */
export interface WatchStatus {
  readonly inboxProtocol: typeof WATCH_INBOX_PROTOCOL;
  /** Lowercase hex SHA-256 of the deployed template bytes. */
  readonly templateDigest: string;
  readonly bindingId: string;
  readonly generation: number;
  /** UTC date of the counters; they reset with Cloudflare's daily limits. */
  readonly day: string;
  readonly usage: { readonly checks: number; readonly rowWrites: number; readonly alarms: number };
  readonly watches: readonly WatchRunStatus[];
}

/** `POST /v1/dry-run { config }`: one fetch and one evaluation, nothing stored (D9). */
export interface WatchDryRunRequest { readonly config: WatchConfig }
export type WatchDryRunErrorCode = WatchConfigIssueCode | WatchCheckError | 'calendar_expired';
export type WatchDryRunResult =
  | {
    readonly ok: true;
    readonly value: number;
    readonly asOf: number;
    readonly checkedAt: number;
    /** Whether the condition holds on this single reading; `crosses`, `changes` and `pctMove` need history, so false. */
    readonly satisfied: boolean;
    readonly nextCheckAt: number | null;
  }
  | { readonly ok: false; readonly code: WatchDryRunErrorCode; readonly message: string };

/** Admin `PUT /v1/watches/<id>`: the Host's ledger version, rewritten as is (D1, D5). */
export interface WatchAdminPut { readonly version: number; readonly config: WatchConfig; readonly state: WatchRunState }

/** Admin `PUT /v1/watches/<id>` answers 200 with the watch's run status; `DELETE` answers 204, also for an unknown id. */
export type WatchAdminPutResult = WatchRunStatus;

/**
 * Admin `POST /v1/generation/seal` and `/v1/generation/resume` body: the
 * generation the caller means. The hub changes only when it serves exactly
 * this generation; either way it answers with its own {@link WatchGenerationState}.
 */
export interface WatchGenerationRequest { readonly generation: number }
/**
 * The hub that answered a generation route (D5 handoff). A sealed hub runs no
 * new check and writes no new hit; `latestSeq` is then final, and `pending`
 * counts the hits it still holds unacknowledged. The template may switch
 * generation only from `sealed: true, pending: 0`.
 */
export interface WatchGenerationState {
  readonly generation: number;
  readonly sealed: boolean;
  readonly latestSeq: number;
  readonly pending: number;
}

/** Error body of every non-2xx route response. */
export interface WatchRouteError { readonly error: WatchRouteErrorCode; readonly message: string }
export type WatchRouteErrorCode =
  | 'unauthorized' | 'not_found' | 'method_not_allowed' | 'bad_request' | 'version_stale' | 'watch_limit' | 'not_configured'
  | WatchConfigIssueCode;

export class WatchWireError extends ProtocolError {
  readonly code = 'watch_wire_invalid';
  constructor(message: string) { super(message); this.name = 'WatchWireError'; }
}

const wire = (message: string): never => { throw new WatchWireError(message); };
const seqLike = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const epoch = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;
const nullable = <T>(v: unknown, test: (v: unknown) => v is T): v is T | null => v === null || test(v);
function exactKeys(value: unknown, keys: readonly string[], where: string): Record<string, unknown> {
  if (!isRecord(value)) return wire(`${where} must be an object`);
  for (const key of Object.keys(value)) if (!keys.includes(key)) wire(`${where}: unknown field ${key}`);
  for (const key of keys) if (!(key in value)) wire(`${where}: missing field ${key}`);
  return value;
}
/** Lowercase hex SHA-256. */
export const WATCH_DIGEST = /^[0-9a-f]{64}$/;
export function isWatchId(value: unknown): value is string { return typeof value === 'string' && ID.test(value); }

function hit(value: unknown, i: number): WatchInboxHit {
  const v = exactKeys(value, ['generation', 'seq', 'watchId', 'version', 'checkedAt', 'asOf', 'value', 'previous'], `hits[${i}]`);
  if (!Number.isSafeInteger(v.generation) || (v.generation as number) < 1) wire(`hits[${i}].generation must be a positive integer`);
  if (!seqLike(v.seq) || v.seq === 0) wire(`hits[${i}].seq must be a positive integer`);
  if (!isWatchId(v.watchId)) wire(`hits[${i}].watchId is malformed`);
  if (!Number.isSafeInteger(v.version) || (v.version as number) < 1) wire(`hits[${i}].version must be a positive integer`);
  if (!epoch(v.checkedAt) || !epoch(v.asOf)) wire(`hits[${i}] times must be epoch ms`);
  if (!finite(v.value) || !nullable(v.previous, finite)) wire(`hits[${i}] values must be finite numbers`);
  return v as unknown as WatchInboxHit;
}

/** Validates a `/v1/inbox` page, including ascending seqs past `after` and one generation. */
export function parseWatchInboxPage(value: unknown, after: number): WatchInboxPage {
  const v = exactKeys(value, ['inboxProtocol', 'bindingId', 'generation', 'hits', 'latestSeq'], 'inbox page');
  if (v.inboxProtocol !== WATCH_INBOX_PROTOCOL) wire(`inboxProtocol must be ${WATCH_INBOX_PROTOCOL}`);
  if (!isWatchId(v.bindingId)) wire('bindingId is malformed');
  if (!Number.isSafeInteger(v.generation) || (v.generation as number) < 1) wire('generation must be a positive integer');
  if (!seqLike(v.latestSeq)) wire('latestSeq must be a non-negative integer');
  if (!Array.isArray(v.hits) || v.hits.length > WATCH_INBOX_PAGE_MAX) wire(`hits must be an array of at most ${WATCH_INBOX_PAGE_MAX}`);
  let last = after;
  const hits = (v.hits as unknown[]).map((h, i) => {
    const parsed = hit(h, i);
    if (parsed.generation !== v.generation) wire(`hits[${i}] is from generation ${parsed.generation}, page is ${String(v.generation)}`);
    if (parsed.seq <= last) wire(`hits[${i}].seq ${parsed.seq} is not ascending past ${last}`);
    if (parsed.seq > (v.latestSeq as number)) wire(`hits[${i}].seq ${parsed.seq} is past latestSeq`);
    last = parsed.seq;
    return parsed;
  });
  return { inboxProtocol: WATCH_INBOX_PROTOCOL, bindingId: v.bindingId as string, generation: v.generation as number, hits, latestSeq: v.latestSeq as number };
}

export function parseWatchInboxAckResult(value: unknown): WatchInboxAckResult {
  const v = exactKeys(value, ['through', 'pending'], 'ack result');
  if (!seqLike(v.through) || !seqLike(v.pending)) wire('ack result fields must be non-negative integers');
  return v as unknown as WatchInboxAckResult;
}

export function parseWatchDoorbell(value: unknown): WatchDoorbell {
  const v = exactKeys(value, ['latestSeq'], 'doorbell');
  if (!seqLike(v.latestSeq)) wire('latestSeq must be a non-negative integer');
  return v as unknown as WatchDoorbell;
}

/** Validates a `/v1/generation/seal` or `/v1/generation/resume` response. */
export function parseWatchGenerationState(value: unknown): WatchGenerationState {
  const v = exactKeys(value, ['generation', 'sealed', 'latestSeq', 'pending'], 'generation state');
  if (!Number.isSafeInteger(v.generation) || (v.generation as number) < 1) wire('generation must be a positive integer');
  if (typeof v.sealed !== 'boolean') wire('sealed must be a boolean');
  if (!seqLike(v.latestSeq) || !seqLike(v.pending)) wire('latestSeq and pending must be non-negative integers');
  return v as unknown as WatchGenerationState;
}

function runStatus(value: unknown, i: number): WatchRunStatus {
  const v = exactKeys(value, ['watchId', 'version', 'state', 'health', 'lastCheckedAt', 'nextCheckAt', 'lastValue', 'lastAsOf', 'lastError', 'pendingHits'], `watches[${i}]`);
  if (!isWatchId(v.watchId)) wire(`watches[${i}].watchId is malformed`);
  if (!Number.isSafeInteger(v.version) || (v.version as number) < 1) wire(`watches[${i}].version must be a positive integer`);
  if (v.state !== 'active' && v.state !== 'paused') wire(`watches[${i}].state is unknown`);
  if (!(WATCH_HEALTH as readonly unknown[]).includes(v.health)) wire(`watches[${i}].health is unknown`);
  if (!nullable(v.lastCheckedAt, epoch) || !nullable(v.nextCheckAt, epoch) || !nullable(v.lastAsOf, epoch)) wire(`watches[${i}] times must be epoch ms or null`);
  if (!nullable(v.lastValue, finite)) wire(`watches[${i}].lastValue must be a finite number or null`);
  if (v.lastError !== null && !(WATCH_CHECK_ERRORS as readonly unknown[]).includes(v.lastError)) wire(`watches[${i}].lastError is unknown`);
  if (!seqLike(v.pendingHits) || (v.pendingHits as number) > WATCH_INBOX_PER_WATCH) wire(`watches[${i}].pendingHits is out of range`);
  return v as unknown as WatchRunStatus;
}

/** Validates `/v1/status`. A different `inboxProtocol` is refused: the Host speaks exactly v1. */
export function parseWatchStatus(value: unknown): WatchStatus {
  const v = exactKeys(value, ['inboxProtocol', 'templateDigest', 'bindingId', 'generation', 'day', 'usage', 'watches'], 'status');
  if (v.inboxProtocol !== WATCH_INBOX_PROTOCOL) wire(`inboxProtocol must be ${WATCH_INBOX_PROTOCOL}`);
  if (typeof v.templateDigest !== 'string' || !WATCH_DIGEST.test(v.templateDigest)) wire('templateDigest must be lowercase hex SHA-256');
  if (!isWatchId(v.bindingId)) wire('bindingId is malformed');
  if (!Number.isSafeInteger(v.generation) || (v.generation as number) < 1) wire('generation must be a positive integer');
  if (!isCalendarDate(v.day)) wire('day must be YYYY-MM-DD');
  const usage = exactKeys(v.usage, ['checks', 'rowWrites', 'alarms'], 'usage');
  if (!seqLike(usage.checks) || !seqLike(usage.rowWrites) || !seqLike(usage.alarms)) wire('usage counters must be non-negative integers');
  if (!Array.isArray(v.watches) || v.watches.length > 256) wire('watches must be an array of at most 256');
  const watches = (v.watches as unknown[]).map(runStatus);
  return { ...(v as unknown as WatchStatus), watches };
}

/** Validates a `/v1/dry-run` response. */
export function parseWatchDryRunResult(value: unknown): WatchDryRunResult {
  if (isRecord(value) && value.ok === false) {
    const v = exactKeys(value, ['ok', 'code', 'message'], 'dry-run');
    if (typeof v.code !== 'string' || !/^[a-z_]{1,64}$/.test(v.code)) wire('dry-run code is malformed');
    if (typeof v.message !== 'string' || v.message.length > 1000) wire('dry-run message must be at most 1000 characters');
    return v as unknown as WatchDryRunResult;
  }
  const v = exactKeys(value, ['ok', 'value', 'asOf', 'checkedAt', 'satisfied', 'nextCheckAt'], 'dry-run');
  if (v.ok !== true) wire('dry-run ok must be a boolean');
  if (!finite(v.value)) wire('dry-run value must be a finite number');
  if (!epoch(v.asOf) || !epoch(v.checkedAt) || !nullable(v.nextCheckAt, epoch)) wire('dry-run times must be epoch ms');
  if (typeof v.satisfied !== 'boolean') wire('dry-run satisfied must be a boolean');
  return v as unknown as WatchDryRunResult;
}
