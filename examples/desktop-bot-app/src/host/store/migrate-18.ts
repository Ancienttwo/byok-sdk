import { HostSurfaceItem, type HostItemConfig, type HostItemRecord } from '@aimpact-inc/gen-ui-host';
import { catalogComponentOf, FINANCE_CATALOG_ID } from '@aimpact-inc/fin-ui-spec/adapters';
import { reportPayload, translateReportSpec } from '@byok-sdk/protocol/report-layout';
import { FINANCE_PROPS, FULL_CATALOG, isPlainObject, type ModelArgs } from '../../widgets/spec.ts';
import { translateWidget, type WidgetActionTable } from '../../widgets/translate.ts';
import { validateWidgetArgs } from '../../widgets/validate.ts';
import { itemConfig, TASK_OBSERVATION_SOURCE } from '../genui/config.ts';

/**
 * The one-shot conversion of schema-17 widget and report rows into gen-ui item records (#2975 decision 5). Pure: the
 * store reads the rows and writes the results. A row with no faithful gen-ui form refuses the whole migration.
 *
 * Each record is built by `create()` under the item's own catalogs and policy, without the number check and the Turn
 * quota: an accepted row was judged by the checks of its own time, and a stricter check today must not remove it. Its
 * rev and edit count are then the stored ones, and `restore()` under the live config is the check that it reads back.
 */

export class StoreMigrationRefused extends Error {
  readonly row: string;
  readonly rule: string;
  constructor(row: string, rule: string, detail: string) {
    super(`Host store row ${row} cannot move to schema 18 (${rule}): ${detail}`);
    this.name = 'StoreMigrationRefused';
    this.row = row;
    this.rule = rule;
  }
}

export interface MigratedWidget {
  readonly record: HostItemRecord;
  readonly actions: WidgetActionTable;
}

/** The migration's create config: the live item config with no number check. */
function migrationConfig(itemId: string, presentation: 'card' | 'report', snapshots: ReadonlyMap<string, unknown>): HostItemConfig {
  const { numberComparator: _numberCheck, ...config } = itemConfig(itemId, presentation, (_entry, bindingName) => (
    snapshots.has(bindingName)
      ? { ok: true, snapshotRoot: snapshots.get(bindingName), sourceId: TASK_OBSERVATION_SOURCE }
      : { ok: false, reason: 'unresolved' }
  ));
  return config;
}

/** Creates the record at rev 1, stamps the stored rev, and reads it back under the live config. */
function commit(row: string, presentation: 'card' | 'report', rev: number, submission: { components: readonly Record<string, unknown>[]; bindings?: Readonly<Record<string, unknown>> },
  uiInitial: Readonly<Record<string, unknown>>, snapshots: ReadonlyMap<string, unknown>): HostItemRecord {
  const created = HostSurfaceItem.create(migrationConfig(row, presentation, snapshots), submission as never, { uiInitial });
  if (!created.ok) throw new StoreMigrationRefused(row, created.errors[0]?.code ?? 'rejected', JSON.stringify(created.errors.slice(0, 3)));
  const record: HostItemRecord = { ...created.item.record(), rev, editsUsed: rev - 1 };
  const restored = HostSurfaceItem.restore(itemConfig(row, presentation, () => ({ ok: false, reason: 'unresolved' } as never)), JSON.parse(JSON.stringify(record)));
  if (!restored.ok) throw new StoreMigrationRefused(row, restored.errors[0]?.code ?? 'rejected', JSON.stringify(restored.errors.slice(0, 3)));
  return record;
}

const YES_NO = [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }] as const;

/** A schema-17 block's props in the narrowed shapes: removed fields are dropped, a toggle becomes a yes/no select. */
function narrowProps(row: string, component: string, props: Record<string, unknown>): Record<string, unknown> {
  const { size: _size, layout: _layout, ...rest } = props;
  switch (component) {
    case 'choice': {
      const { min: _min, max: _max, ...choice } = rest;
      return choice;
    }
    case 'form':
      return {
        ...rest,
        fields: (rest.fields as Record<string, unknown>[]).map(field => field.type !== 'toggle' ? field : {
          id: field.id, type: 'select', label: field.label, options: YES_NO,
          ...(field.default === undefined ? {} : { default: field.default === true ? 'yes' : 'no' }),
        }),
      };
    case 'key_value':
      return { ...rest, rows: (rest.rows as Record<string, unknown>[]).map(({ variant: _variant, ...cells }) => cells) };
    case 'progress':
      if (rest.value === undefined) throw new StoreMigrationRefused(row, 'progress_without_value', 'gen-ui Progress needs a fraction');
      return rest;
    case 'tabs':
      return {
        ...rest,
        tabs: (rest.tabs as Record<string, unknown>[]).map(tab => ({
          ...tab,
          blocks: (tab.blocks as Record<string, unknown>[]).map(block => ({
            component: block.component, props: narrowProps(row, block.component as string, block.props as Record<string, unknown>),
          })),
        })),
      };
    default:
      return rest;
  }
}

/** One schema-17 `widgets.item`: the record of its current rev and the app's action table. */
export function migrateWidget(id: number, itemJson: string): MigratedWidget {
  const row = `w${id}`;
  let item: unknown;
  try { item = JSON.parse(itemJson); } catch { throw new StoreMigrationRefused(row, 'json', 'item is not JSON'); }
  if (!isPlainObject(item) || item.id !== row || !Number.isSafeInteger(item.rev) || (item.rev as number) < 1
    || typeof item.component !== 'string' || !isPlainObject(item.props)) {
    throw new StoreMigrationRefused(row, 'envelope', 'not a schema-17 widget item');
  }
  const rev = item.rev as number;
  const finance = Object.hasOwn(FINANCE_PROPS, item.component);
  // A finance item's subject code now comes from its snapshot only (ADR-068 D3.5).
  const { code: _code, ...financeProps } = item.props;
  const args = finance
    ? { component: item.component, props: financeProps, snapshotRef: { server: 'host-store', tool: 'schema-17', input: {} } }
    : { component: item.component, props: narrowProps(row, item.component, item.props) };
  const valid = validateWidgetArgs(args, FULL_CATALOG);
  if (!valid.ok) throw new StoreMigrationRefused(row, valid.failure.reason, JSON.stringify(valid.failure.issues.slice(0, 3)));
  const submission = translateWidget(valid.value as ModelArgs, rev);
  const snapshots = new Map(Object.keys(submission.bindings ?? {}).map(name => [name, item.snapshot]));
  const record = commit(row, 'card', rev, { components: submission.components, ...(submission.bindings ? { bindings: submission.bindings } : {}) },
    submission.uiInitial, snapshots);
  return { record, actions: submission.actions };
}

/**
 * One schema-17 report row. Every block of a report that this app stored has one ready attempt that pins a copy of
 * the cited finance widget (`widgetBlockRegistry`); the block keeps that copy, never the widget's current rev.
 */
export function migrateReport(id: number, rev: number, payloadJson: string, itemsJson: string): HostItemRecord {
  const row = `r${id}`;
  let payload: unknown, items: unknown;
  try { [payload, items] = [JSON.parse(payloadJson), JSON.parse(itemsJson)]; } catch { throw new StoreMigrationRefused(row, 'json', 'payload or items is not JSON'); }
  const parsed = reportPayload.safeParse(payload);
  if (!parsed.success || parsed.data.reportId !== row || !Array.isArray(items)) throw new StoreMigrationRefused(row, 'envelope', 'not a schema-17 report');
  const copies = new Map<string, Record<string, unknown>>();
  for (const copy of items) if (isPlainObject(copy) && typeof copy.ref === 'string' && isPlainObject(copy.item)) copies.set(copy.ref, copy.item);
  const pinned = new Map<string, Record<string, unknown>>();
  for (const block of parsed.data.blocks) {
    const [attempt, ...retries] = block.attempts;
    // gen-ui pins a snapshot on a block's first attempt; a first attempt without one has no faithful form.
    if (attempt?.status !== 'ready' || retries.length > 0) throw new StoreMigrationRefused(row, 'block_attempts', `block ${block.blockId} is not one ready attempt`);
    const copy = copies.get(attempt.snapshot.ref);
    if (copy === undefined || typeof copy.component !== 'string' || !Object.hasOwn(FINANCE_PROPS, copy.component) || !isPlainObject(copy.props)) {
      throw new StoreMigrationRefused(row, 'block_copy', `block ${block.blockId} has no pinned finance copy`);
    }
    pinned.set(block.blockId, copy);
  }
  const translated = translateReportSpec(parsed.data.spec, block => {
    const copy = pinned.get(block.blockId)!;
    const { code: _code, ...props } = copy.props as Record<string, unknown>;
    return { ok: true, catalogId: FINANCE_CATALOG_ID, component: catalogComponentOf(copy.component as never), props };
  });
  if (!translated.ok) throw new StoreMigrationRefused(row, translated.rule, `element ${translated.index}`);
  const snapshots = new Map([...pinned].map(([blockId, copy]) => [blockId, copy.snapshot]));
  return commit(row, 'report', rev, translated.value, {}, snapshots);
}
