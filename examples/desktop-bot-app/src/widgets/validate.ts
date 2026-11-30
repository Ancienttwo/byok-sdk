import type { ResultIssue } from '@byok-sdk/protocol';
import type { z } from 'zod';
import { WIDGET_LIMITS } from './limits.ts';
import { ARGS_SCHEMAS, FINANCE_SNAPSHOTS, type FinanceModelArgs, type FinanceSnapshotMap, type ModelArgs, type WidgetItemId } from './spec.ts';
import type { HostItem, WidgetErrorCode, WidgetFailure, WidgetOutcome } from './types.ts';

/**
 * The single validation of a `render_widget` call (ADR-053 D3, D5 rule 3, D6). Both steps are pure. Finding the
 * referenced tool result, the quotas and the `replaces` target need Host state and belong to the caller.
 */

function pointerOf(path: readonly PropertyKey[]): string {
  return path.map(token => `/${String(token).replace(/~/g, '~0').replace(/\//g, '~1')}`).join('');
}

function refuse(error: WidgetErrorCode, reason: string, issues: ResultIssue[]): { ok: false; failure: WidgetFailure } {
  return { ok: false, failure: { error, reason, issues: issues.slice(0, WIDGET_LIMITS.issues), truncated: issues.length > WIDGET_LIMITS.issues } };
}

/** The JSON Schema keyword for a zod issue, or the rule name of a cross-member check. */
function keywordOf(issue: z.core.$ZodIssue): string {
  switch (issue.code) {
    case 'invalid_type': return 'type';
    case 'invalid_value': return 'enum';
    case 'invalid_union': return issue.discriminator === undefined ? 'anyOf' : 'enum';
    case 'invalid_format': return issue.format === 'regex' ? 'pattern' : 'format';
    case 'too_big': return issue.origin === 'string' ? 'maxLength' : issue.origin === 'array' ? 'maxItems' : 'maximum';
    case 'too_small': return issue.origin === 'string' ? 'minLength' : issue.origin === 'array' ? 'minItems' : 'minimum';
    case 'custom': return String(issue.params?.keyword);
    default: return issue.code;
  }
}

function issuesOf(error: z.ZodError, base = ''): ResultIssue[] {
  return error.issues.flatMap(issue => issue.code === 'unrecognized_keys'
    ? issue.keys.map(key => ({ pointer: base + pointerOf([...issue.path, key]), keyword: 'additionalProperties', message: 'Unrecognized key' }))
    : [{ pointer: base + pointerOf(issue.path), keyword: keywordOf(issue), message: issue.message }]);
}

function overCap(what: string, value: unknown, cap: number): ResultIssue[] | undefined {
  const bytes = Buffer.byteLength(JSON.stringify(value));
  return bytes > cap ? [{ pointer: '', keyword: 'over-cap', message: `The ${what} is ${bytes} bytes of JSON; the cap is ${cap}` }] : undefined;
}

/** The first path that nests deeper than the limit. The recursion stops there, so the depth of the input does not bound it. */
function tooDeep(value: unknown, path: readonly string[] = []): readonly string[] | undefined {
  if (value === null || typeof value !== 'object') return undefined;
  if (path.length === WIDGET_LIMITS.jsonDepth) return path;
  for (const [key, child] of Object.entries(value)) {
    const found = tooDeep(child, [...path, key]);
    if (found) return found;
  }
  return undefined;
}

/** Checks the arguments of one call, as parsed from JSON. An argument over the byte cap is not inspected further. */
export function validateWidgetArgs(args: Readonly<Record<string, unknown>>): WidgetOutcome<ModelArgs> {
  const large = overCap('arguments object', args, WIDGET_LIMITS.argsBytes);
  if (large) return refuse('widget_too_large', 'over-cap', large);

  const { component } = args;
  if (typeof component !== 'string') {
    return refuse('widget_invalid', 'schema-mismatch', [{ pointer: '/component', keyword: 'type', message: 'component must be a string' }]);
  }
  const schema = ARGS_SCHEMAS.get(component);
  if (!schema) {
    return refuse('widget_unknown_component', 'unknown-component', [{ pointer: '/component', keyword: 'enum', message: 'Not a component of the Host catalog' }]);
  }

  const deep = tooDeep(args);
  if (deep) {
    return refuse('widget_invalid', 'too-deep', [{
      pointer: pointerOf(deep), keyword: 'too-deep', message: `The arguments nest JSON deeper than ${WIDGET_LIMITS.jsonDepth} levels`,
    }]);
  }
  const parsed = schema.safeParse(args);
  return parsed.success ? { ok: true, value: parsed.data as ModelArgs } : refuse('widget_invalid', 'schema-mismatch', issuesOf(parsed.error));
}

/** RFC 6901. A pointer that selects nothing, or is malformed, gives `undefined`, which is not a JSON value. */
function select(document: unknown, pointer: string): unknown {
  if (pointer === '') return document;
  const [root, ...tokens] = pointer.split('/');
  if (root !== '' || /~(?![01])/.test(pointer)) return undefined;
  let node = document;
  for (const raw of tokens) {
    const token = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (node === null || typeof node !== 'object' || !Object.hasOwn(node, token)) return undefined;
    if (Array.isArray(node) && !/^(?:0|[1-9][0-9]*)$/.test(token)) return undefined;
    node = (node as Record<string, unknown>)[token];
  }
  return node;
}

function validateSnapshot(args: FinanceModelArgs, payload: unknown): WidgetOutcome<FinanceSnapshotMap[FinanceModelArgs['component']]> {
  const base = args.snapshotRef.pointer ?? '';
  const selected = select(payload, base);
  if (selected === undefined) {
    return refuse('snapshot_invalid', 'pointer-not-found', [{ pointer: base, keyword: 'pointer', message: 'snapshotRef.pointer selects nothing in the tool result' }]);
  }
  const parsed = FINANCE_SNAPSHOTS[args.component].safeParse(selected);
  if (!parsed.success) return refuse('snapshot_invalid', 'schema-mismatch', issuesOf(parsed.error, base));
  if (args.component === 'metric_compare') {
    const { values } = parsed.data as FinanceSnapshotMap['metric_compare'];
    const missing = args.props.metrics.filter(metric => !Object.hasOwn(values, metric));
    if (missing.length > 0) {
      return refuse('snapshot_invalid', 'schema-mismatch', missing.map(metric => ({
        pointer: base + pointerOf(['values', metric]), keyword: 'missing-key', message: 'The props show this metric',
      })));
    }
  }
  return { ok: true, value: parsed.data };
}

type Presentation = Pick<HostItem, 'state'> & { page?: { shown: number; total: number } };

/** The state of a validated item (D7.2). Only these two snapshots treat `null` as a gap; elsewhere it means not applicable. */
function present({ component, props, snapshot }: HostItem): Presentation {
  const emptyIf = (rows: readonly unknown[]): Presentation => ({ state: rows.length === 0 ? 'empty' : 'ready' });
  switch (component) {
    case 'table': {
      const shown = props.rows.length;
      return props.total !== undefined && props.total > shown ? { state: 'partial', page: { shown, total: props.total } } : emptyIf(props.rows);
    }
    case 'list': return emptyIf(props.items);
    case 'shareholding': return emptyIf(snapshot.holders);
    case 'event_timeline': return emptyIf(snapshot.events);
    case 'change_list': return emptyIf(snapshot.items);
    case 'relative_trend': return { state: snapshot.series.some(series => series.values.includes(null)) ? 'degraded' : 'ready' };
    case 'financial_trend':
      return { state: snapshot.periods.some(period => period.revenue === null || period.parentNetIncome === null) ? 'degraded' : 'ready' };
    default: return { state: 'ready' };
  }
}

/**
 * Builds the item for validated arguments under the id and rev that the Host assigned. `payload` is the canonical
 * result of the call that `snapshotRef` names; a base widget has none.
 */
export function buildWidgetItem(args: ModelArgs, identity: { id: WidgetItemId; rev: number }, payload?: unknown): WidgetOutcome<HostItem> {
  const common = { kind: 'widget', specVersion: 1, id: identity.id, rev: identity.rev, component: args.component, props: args.props };
  let item: HostItem;
  if ('snapshotRef' in args) {
    const snapshot = validateSnapshot(args, payload);
    if (!snapshot.ok) return snapshot;
    const content = { ...common, snapshot: snapshot.value } as HostItem;
    item = {
      ...content,
      ...present(content),
      source: { label: `${args.snapshotRef.server} · ${args.snapshotRef.tool}`, asOf: snapshot.value.asOf },
    } as HostItem;
  } else {
    const content = { ...common, snapshot: null } as HostItem;
    item = { ...content, ...present(content) } as HostItem;
  }
  const large = overCap('resolved item', item, WIDGET_LIMITS.itemBytes);
  return large ? refuse('widget_too_large', 'over-cap', large) : { ok: true, value: item };
}
