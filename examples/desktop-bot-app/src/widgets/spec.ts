import { z } from 'zod';
import { WIDGET_LIMITS as L } from './limits.ts';

/**
 * Widget spec v1 (ADR-053 D7). These schemas are its only definition: the types, the Host validator
 * (`validate.ts`) and the advertised tool schema all derive from them. Only the Host runs them; a renderer uses
 * `import type` (D3). Every object with fixed members is closed, and no member carries a style, image, script, free
 * input or secret (D8).
 */

type Ctx = z.RefinementCtx;
type Path = (string | number)[];

/** Adds one cross-member rule issue. `keyword` becomes the issue keyword the model sees. */
function rule(ctx: Ctx, path: Path, keyword: string, message: string): void {
  ctx.addIssue({ code: 'custom', path, message, params: { keyword } });
}

function unique(ctx: Ctx, values: readonly string[], at: (index: number) => Path): void {
  const seen = new Set<string>();
  values.forEach((value, index) => {
    if (seen.has(value)) rule(ctx, at(index), 'duplicate', 'Must be unique');
    seen.add(value);
  });
}

function exactKeys(ctx: Ctx, record: object, keys: ReadonlySet<string>, path: Path): void {
  for (const key of keys) if (!Object.hasOwn(record, key)) rule(ctx, [...path, key], 'missing-key', 'Missing key');
  for (const key of Object.keys(record)) if (!keys.has(key)) rule(ctx, [...path, key], 'unknown-key', 'Unknown key');
}

/** ISO dates compare as strings. */
function ordered(ctx: Ctx, dates: readonly string[], order: 'strictly ascending' | 'ascending' | 'descending', at: (index: number) => Path): void {
  dates.forEach((date, index) => {
    const previous = dates[index - 1];
    if (previous === undefined) return;
    const ok = order === 'descending' ? date <= previous : order === 'ascending' ? date >= previous : date > previous;
    if (!ok) rule(ctx, at(index), 'order', `Dates must be ${order}`);
  });
}

function aligned(ctx: Ctx, values: readonly unknown[], length: number, path: Path, each = 'date'): void {
  if (values.length !== length) rule(ctx, path, 'misaligned', `Expected ${length} values, one for each ${each}, received ${values.length}`);
}

/** `format: date` states the same rule as zod's long leap-year pattern, which would repeat for every date. */
const jsonSchemaOf = (schema: z.ZodType) => z.toJSONSchema(schema, {
  override: ({ jsonSchema }) => {
    if (jsonSchema.format === 'date') delete jsonSchema.pattern;
  },
});

/** Not an array, and not a `Date`, `Map` or other class instance: those do not serialize as their own members. */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * An object with data-defined keys, and the only record schema in this module. `z.record` skips an own `__proto__`
 * key: it neither checks that member nor returns it. This checks every own member and returns the input object itself,
 * so the cross-member rules see every key too; `validate.ts` copies what it returns. `value` must not transform. It
 * stops at one issue more than a failure reports: zod merges issues with a spread, which overflows the call stack on
 * very many. `key` describes finance keys in JSON Schema; the cross-member rules check those keys against declarations.
 */
function record<V extends z.ZodType>(value: V, key?: z.ZodType): z.ZodType<Record<string, z.output<V>>> {
  const { $schema: _, ...additionalProperties } = jsonSchemaOf(value);
  const { $schema: __, ...propertyNames } = key ? jsonSchemaOf(key) : {};
  return z.unknown().superRefine((input, ctx) => {
    // `continue: false` keeps the cross-member rules from running on a value that is not a valid record.
    if (!isPlainObject(input)) {
      ctx.addIssue({ code: 'invalid_type', expected: 'record', input: input as never, continue: false });
      return;
    }
    let found = 0;
    for (const name of Object.keys(input)) {
      for (const issue of value.safeParse(input[name]).error?.issues ?? []) {
        found += 1;
        ctx.addIssue({ ...issue, path: [name, ...issue.path], continue: false } as Parameters<Ctx['addIssue']>[0]);
      }
      if (found > L.issues) return;
    }
  }).meta({ type: 'object', ...(key ? { propertyNames } : {}), additionalProperties }) as z.ZodType<Record<string, z.output<V>>>;
}

const label = z.string().max(L.labelChars);
const cell = z.string().max(L.cellChars);
const actionLabel = z.string().max(L.actionLabelChars);
/** ADR-053 limits an identifier's length and sets no character set. */
const identifier = z.string().min(1).max(L.identifierChars);
const isoDate = z.iso.date();
const nullableNumber = z.number().nullable();
const count = z.int().nonnegative();
/** The cap also keeps zod from collecting one issue for each member of an oversized array, which can overflow its call stack. */
const seriesValues = z.array(nullableNumber).max(L.seriesPoints);

const variant = z.enum(['default', 'muted', 'positive', 'negative', 'warning']);
/** Host-rendered text only: `links.ts` alone decides whether the URL opens (D8), so no scheme or origin rule here. */
const linkValue = z.strictObject({ label, url: z.string().max(L.urlChars) });

const common = {
  title: label.optional(),
  code: label.optional(),
  size: z.enum(['sm', 'md', 'lg']).optional(),
  layout: z.enum(['compact', 'full']).optional(),
};
const baseCommon = { ...common, asOf: isoDate.optional() };

// Base catalog (D7.3)

const actionSpec = z.strictObject({
  actionId: identifier,
  label: actionLabel,
  destructive: z.boolean().optional(),
  confirm: z.strictObject({ title: label, body: cell, confirmLabel: actionLabel, cancelLabel: actionLabel.optional() }).optional(),
});

const CELL = {
  text: cell,
  number: z.number(),
  percent: z.number(),
  date: isoDate,
} as const;

const table = z.strictObject({
  ...baseCommon,
  columns: z.array(z.strictObject({ key: identifier, label, type: z.enum(['text', 'number', 'percent', 'date']) })).min(1).max(L.tableColumns),
  rows: z.array(record(z.union([z.string(), z.number(), z.null()]))).max(L.tableRows),
  total: z.int().optional(),
}).superRefine((props, ctx) => {
  unique(ctx, props.columns.map(column => column.key), index => ['columns', index, 'key']);
  const types = new Map(props.columns.map(column => [column.key, column.type]));
  props.rows.forEach((row, index) => {
    for (const [key, value] of Object.entries(row)) {
      const type = types.get(key);
      if (type === undefined) rule(ctx, ['rows', index, key], 'unknown-key', 'Not a column key');
      else if (value !== null && !CELL[type].safeParse(value).success) rule(ctx, ['rows', index, key], 'cell-type', `Not a valid ${type} cell`);
    }
  });
  if (props.total !== undefined && props.total < props.rows.length) rule(ctx, ['total'], 'minimum', 'total must be at least the number of rows');
});

const choice = z.strictObject({
  ...baseCommon,
  prompt: label,
  mode: z.enum(['single', 'multi']),
  options: z.array(z.strictObject({ id: identifier, label })).min(1).max(L.options),
  min: z.int().min(1).optional(),
  max: z.int().optional(),
  submit: actionSpec,
}).superRefine((props, ctx) => {
  unique(ctx, props.options.map(option => option.id), index => ['options', index, 'id']);
  if (props.mode === 'single') {
    for (const key of ['min', 'max'] as const) if (props[key] !== undefined) rule(ctx, [key], 'multi-only', 'Only a multi choice takes min and max');
    return;
  }
  const max = props.max ?? props.options.length;
  if (max > props.options.length) rule(ctx, ['max'], 'maximum', 'max must be at most the number of options');
  if ((props.min ?? 1) > max) rule(ctx, [props.min === undefined ? 'max' : 'min'], 'range', 'min must be at most max');
});

/** Preset options only: a model-defined form takes no typed input (D8, I1). */
const formField = z.discriminatedUnion('type', [
  z.strictObject({
    id: identifier,
    type: z.literal('select'),
    label,
    options: z.array(z.strictObject({ value: identifier, label })).min(1).max(L.options),
    required: z.boolean().optional(),
    default: identifier.optional(),
  }),
  z.strictObject({ id: identifier, type: z.literal('toggle'), label, default: z.boolean().optional() }),
]);

const form = z.strictObject({
  ...baseCommon,
  fields: z.array(formField).min(1).max(L.formFields),
  submit: actionSpec,
}).superRefine((props, ctx) => {
  unique(ctx, props.fields.map(field => field.id), index => ['fields', index, 'id']);
  props.fields.forEach((field, index) => {
    if (field.type !== 'select') return;
    unique(ctx, field.options.map(option => option.value), option => ['fields', index, 'options', option, 'value']);
    if (field.default !== undefined && !field.options.some(option => option.value === field.default)) {
      rule(ctx, ['fields', index, 'default'], 'enum', 'The default must be the value of an option');
    }
  });
});

const BLOCK_PROPS = {
  text: z.strictObject({ ...baseCommon, markdown: z.string().max(L.markdownChars) }),
  key_value: z.strictObject({
    ...baseCommon,
    rows: z.array(z.strictObject({ label, value: z.union([cell, z.number()]), variant: variant.optional() })).min(1).max(L.keyValueRows),
  }),
  table,
  list: z.strictObject({
    ...baseCommon,
    items: z.array(z.strictObject({
      title: label, detail: cell.optional(), status: z.strictObject({ label, variant }).optional(),
    })).max(L.listItems),
  }),
  badge: z.strictObject({ ...baseCommon, items: z.array(z.strictObject({ label, variant })).min(1).max(L.badges) }),
  status: z.strictObject({ ...baseCommon, label, detail: cell.optional(), variant }),
  progress: z.strictObject({ ...baseCommon, label, value: z.number().min(0).max(100).optional(), detail: cell.optional() }),
  metric_tiles: z.strictObject({
    ...baseCommon,
    tiles: z.array(z.strictObject({
      label,
      value: label,
      delta: z.strictObject({
        value: z.number(),
        unit: z.enum(['percent', 'abs', 'pp']),
        direction: z.enum(['up', 'down', 'flat']),
        sentiment: z.enum(['positive', 'negative', 'neutral']).optional(),
      }).optional(),
      vs: label.optional(),
    })).min(L.tiles.min).max(L.tiles.max),
  }),
  link: z.strictObject({ ...baseCommon, links: z.array(linkValue).min(1).max(L.links) }),
};

function block<K extends keyof typeof BLOCK_PROPS>(component: K) {
  return z.strictObject({ component: z.literal(component), props: BLOCK_PROPS[component] });
}

/** No `tabs`, and no action surface: a widget has at most one, its own top-level component (D7.3). */
const tabs = z.strictObject({
  ...baseCommon,
  tabs: z.array(z.strictObject({
    label,
    blocks: z.array(z.discriminatedUnion('component', [
      block('text'), block('key_value'), block('table'), block('list'), block('badge'),
      block('status'), block('progress'), block('metric_tiles'), block('link'),
    ])),
  })).min(1).max(L.tabs),
}).superRefine((props, ctx) => {
  const blocks = props.tabs.reduce((sum, tab) => sum + tab.blocks.length, 0);
  if (blocks < 1 || blocks > L.blocks) rule(ctx, ['tabs'], 'blocks', `The tabs must hold 1 to ${L.blocks} blocks in total, received ${blocks}`);
});

export const BASE_PROPS = {
  ...BLOCK_PROPS,
  choice,
  form,
  confirm_action: z.strictObject({ ...baseCommon, description: cell, action: actionSpec }),
  tabs,
};

// Finance catalog (D7.4)

const metricKind = z.enum(['amount', 'per_share', 'percent', 'ratio', 'count', 'days']);
const metric = z.strictObject({ id: identifier, label: label.min(1), kind: metricKind });
const amountMetric = metric.extend({ kind: metricKind.extract(['amount']) });
const reportKind = z.enum(['income_statement', 'balance_sheet', 'cash_flow', 'ratios']);
const period = z.strictObject({ periodEnd: isoDate, periodType: z.enum(['FY', 'H1', 'Q1', 'Q2', 'Q3', 'Q4', '9M', 'TTM']) });
const periodKey = ({ periodEnd, periodType }: z.output<typeof period>) => `${periodEnd}/${periodType}`;
const currency = z.string().regex(/^[A-Z]{3}$/);
const company = z.strictObject({ code: label, name: label, currency: currency.optional() });
const unit = z.enum(['one', 'thousand', 'ten_thousand', 'million', 'hundred_million', 'trillion']);
const dated = { asOf: isoDate };
const priced = { ...dated, currency };
const scaled = { ...priced, unit };
const companyScaled = { ...dated, unit: unit.optional() };
const financeDetail = z.string().max(L.financeDetailChars);

type CompanyMetrics = {
  metrics: readonly Metric[];
  companies: readonly z.output<typeof company>[];
};

function uniqueMetrics(metrics: readonly Metric[], ctx: Ctx): void {
  unique(ctx, metrics.map(({ id }) => id), index => [index, 'id']);
}

/** Every metric maps every company so that a missing figure keeps its key. */
function coversMatrix(
  ctx: Ctx, snapshot: CompanyMetrics, member: string, matrix: Record<string, object>,
): void {
  const codes = snapshot.companies.map(({ code }) => code);
  unique(ctx, codes, index => ['companies', index, 'code']);
  const companyKeys = new Set(codes);
  exactKeys(ctx, matrix, new Set(snapshot.metrics.map(({ id }) => id)), [member]);
  for (const [id, row] of Object.entries(matrix)) exactKeys(ctx, row, companyKeys, [member, id]);
}

function checkCompanyUnits(
  ctx: Ctx, snapshot: CompanyMetrics & { unit?: AmountUnit }, singleCurrency: boolean,
): void {
  const hasAmount = snapshot.metrics.some(({ kind }) => kind === 'amount');
  if (hasAmount && snapshot.unit === undefined) rule(ctx, ['unit'], 'required', 'Amount metrics need a unit');
  if (!hasAmount && !snapshot.metrics.some(({ kind }) => kind === 'per_share')) return;

  let scaleCurrency: string | undefined;
  snapshot.companies.forEach(({ currency }, index) => {
    if (currency === undefined) {
      rule(ctx, ['companies', index, 'currency'], 'required', 'Amount and per-share metrics need a currency');
    } else if (singleCurrency) {
      scaleCurrency ??= currency;
      if (currency !== scaleCurrency) rule(ctx, ['companies', index, 'currency'], 'currency', 'The chart uses one currency for all companies');
    }
  });
}

/** A snapshot with one currency and unit for all its figures: amounts need both, per-share values the currency. */
function checkScale(ctx: Ctx, kinds: readonly Metric['kind'][], snapshot: { currency?: string; unit?: AmountUnit }): void {
  if (kinds.includes('amount') && snapshot.unit === undefined) rule(ctx, ['unit'], 'required', 'Amount figures need a unit');
  if (kinds.some(kind => kind === 'amount' || kind === 'per_share') && snapshot.currency === undefined) {
    rule(ctx, ['currency'], 'required', 'Amount and per-share figures need a currency');
  }
}

/** A change is a percent change, a percentage-point change of a percent figure, or a difference in the figure's own kind. */
const changeUnit = z.enum(['percent', 'pp', 'abs']);

/** One axis of a sensitivity grid: the assumption it varies and its values. An amount axis would need its own unit. */
const sensitivityAxis = z.strictObject({
  label: label.min(1),
  kind: metricKind.exclude(['amount']),
  values: z.array(z.number()).min(L.sensitivityAxis.min).max(L.sensitivityAxis.max),
}).superRefine((axis, ctx) => unique(ctx, axis.values.map(String), index => ['values', index]));

/** What the data tool returns at the snapshotRef pointer. The Host copies a valid snapshot as it is (D5, O4). */
export const FINANCE_SNAPSHOTS = {
  metric_compare: z.strictObject({
    ...scaled,
    reportKind,
    current: period,
    previous: period.nullable(),
    metrics: z.array(metric).superRefine(uniqueMetrics),
    values: record(z.strictObject({ current: nullableNumber, previous: nullableNumber }), identifier),
  }).superRefine((snapshot, ctx) => {
    exactKeys(ctx, snapshot.values, new Set(snapshot.metrics.map(({ id }) => id)), ['values']);
    if (snapshot.previous === null) {
      for (const [id, values] of Object.entries(snapshot.values)) {
        if (values.previous !== null) rule(ctx, ['values', id, 'previous'], 'period', 'A previous value needs a previous period');
      }
    } else {
      unique(ctx, [periodKey(snapshot.current), periodKey(snapshot.previous)], () => ['previous']);
    }
  }),
  statement_chart: z.strictObject({
    ...scaled,
    reportKind: reportKind.exclude(['ratios']),
    metrics: z.array(amountMetric).min(1).max(L.statementMetrics).superRefine(uniqueMetrics),
    periods: z.array(period.extend({ metrics: record(nullableNumber, identifier) })).min(1).max(L.statementPeriods),
  }).superRefine((snapshot, ctx) => {
    const metricKeys = new Set(snapshot.metrics.map(({ id }) => id));
    snapshot.periods.forEach((entry, index) => exactKeys(ctx, entry.metrics, metricKeys, ['periods', index, 'metrics']));
    unique(ctx, snapshot.periods.map(periodKey), index => ['periods', index]);
  }),
  price_chart: z.strictObject({
    ...priced,
    points: z.array(z.tuple([isoDate, z.number()])).min(2).max(L.seriesPoints),
  }).superRefine((snapshot, ctx) => {
    ordered(ctx, snapshot.points.map(([date]) => date), 'strictly ascending', index => ['points', index, 0]);
  }),
  price_trend: z.strictObject({
    ...priced,
    bars: z.array(z.strictObject({
      date: isoDate, open: nullableNumber, high: nullableNumber, low: nullableNumber, close: z.number(), volume: count.nullable(),
    })).min(1).max(L.seriesPoints),
    // OHLCV only: the chart computes its indicators from the bars (ADR-061 D5).
  }).superRefine((snapshot, ctx) => {
    ordered(ctx, snapshot.bars.map(bar => bar.date), 'strictly ascending', index => ['bars', index, 'date']);
  }),
  relative_trend: z.strictObject({
    ...dated,
    dates: z.array(isoDate).min(2).max(L.seriesPoints),
    series: z.array(z.strictObject({
      name: label, role: z.enum(['subject', 'benchmark']), values: seriesValues,
    })).min(1).max(L.relativeTrendSeries),
  }).superRefine((snapshot, ctx) => {
    ordered(ctx, snapshot.dates, 'strictly ascending', index => ['dates', index]);
    snapshot.series.forEach(({ values }, index) => {
      aligned(ctx, values, snapshot.dates.length, ['series', index, 'values']);
      // Every series shares dates[0] as its zero point, so it must have a usable value there.
      if (!((values[0] ?? 0) > 0)) rule(ctx, ['series', index, 'values', 0], 'base', 'The first value must be a positive number');
    });
  }),
  financial_trend: z.strictObject({
    ...priced,
    periods: z.array(z.strictObject({ periodEnd: isoDate, revenue: nullableNumber, parentNetIncome: nullableNumber })).min(1).max(L.seriesPoints),
  }).superRefine((snapshot, ctx) => {
    ordered(ctx, snapshot.periods.map(period => period.periodEnd), 'ascending', index => ['periods', index, 'periodEnd']);
  }),
  shareholding: z.strictObject({
    ...dated,
    holders: z.array(z.strictObject({ name: label, heldPercent: z.number(), heldShares: count })).max(L.snapshotRows),
    totalHolders: count,
    freeFloatPercent: z.number().optional(),
  }),
  peer_comparison: z.strictObject({
    ...companyScaled,
    subject: label,
    metrics: z.array(metric).min(1).max(L.peerMetrics).superRefine(uniqueMetrics),
    companies: z.array(company).min(1).max(L.seriesPerChart),
    values: record(record(nullableNumber), identifier),
  }).superRefine((snapshot, ctx) => {
    coversMatrix(ctx, snapshot, 'values', snapshot.values);
    checkCompanyUnits(ctx, snapshot, true);
    if (!snapshot.companies.some(({ code }) => code === snapshot.subject)) rule(ctx, ['subject'], 'enum', 'subject must be the code of a company');
  }),
  metric_table: z.strictObject({
    ...companyScaled,
    metrics: z.array(metric).min(1).max(L.tableRows).superRefine(uniqueMetrics),
    // One column holds the metric names.
    companies: z.array(company).min(1).max(L.tableColumns - 1),
    cells: record(record(z.strictObject({ value: z.number(), asOf: isoDate }).nullable()), identifier),
  }).superRefine((snapshot, ctx) => {
    coversMatrix(ctx, snapshot, 'cells', snapshot.cells);
    checkCompanyUnits(ctx, snapshot, false);
  }),
  event_timeline: z.strictObject({
    ...dated,
    events: z.array(z.strictObject({
      date: isoDate,
      type: z.enum(['dividend', 'buyback', 'split', 'consolidation', 'bonus', 'rights', 'placing', 'announcement', 'other']),
      title: label,
      terms: financeDetail.optional(),
      link: linkValue.optional(),
    })).max(L.snapshotRows),
  }).superRefine((snapshot, ctx) => {
    ordered(ctx, snapshot.events.map(event => event.date), 'descending', index => ['events', index, 'date']);
  }),
  change_list: z.strictObject({
    ...dated,
    items: z.array(z.strictObject({
      code: label, name: label, changePercent: nullableNumber,
      series: z.array(z.number()).max(L.seriesPoints).superRefine((series, ctx) => {
        if (series.length === 1) rule(ctx, [], 'minItems', 'A sparkline needs at least two values');
      }),
      note: financeDetail,
    })).max(L.snapshotRows),
  }),
  // Headline figures of one subject: the host-bound counterpart of the model-filled metric_tiles (ADR-056 D15).
  kpi_strip: z.strictObject({
    ...dated,
    currency: currency.optional(),
    unit: unit.optional(),
    items: z.array(z.strictObject({
      id: identifier,
      label: label.min(1),
      kind: metricKind,
      value: nullableNumber,
      change: z.strictObject({ value: nullableNumber, unit: changeUnit, vs: label.min(1).optional() }).optional(),
    })).min(L.kpis.min).max(L.kpis.max),
  }).superRefine((snapshot, ctx) => {
    unique(ctx, snapshot.items.map(({ id }) => id), index => ['items', index, 'id']);
    checkScale(ctx, snapshot.items.map(({ kind }) => kind), snapshot);
    snapshot.items.forEach(({ kind, change }, index) => {
      if (change?.unit === 'pp' && kind !== 'percent') rule(ctx, ['items', index, 'change', 'unit'], 'enum', 'A pp change needs a percent KPI');
    });
  }),
  // A two-way valuation grid, such as DCF value per share by WACC and terminal growth (ADR-056 D15).
  valuation_sensitivity: z.strictObject({
    ...dated,
    currency: currency.optional(),
    unit: unit.optional(),
    metric: z.strictObject({ label: label.min(1), kind: metricKind }),
    rows: sensitivityAxis,
    columns: sensitivityAxis,
    values: z.array(z.array(nullableNumber).max(L.sensitivityAxis.max)).max(L.sensitivityAxis.max),
    base: z.strictObject({ row: count, column: count }).optional(),
    reference: z.strictObject({ label: label.min(1), value: z.number() }).optional(),
  }).superRefine((snapshot, ctx) => {
    checkScale(ctx, [snapshot.metric.kind], snapshot);
    aligned(ctx, snapshot.values, snapshot.rows.values.length, ['values'], 'row');
    snapshot.values.forEach((row, index) => aligned(ctx, row, snapshot.columns.values.length, ['values', index], 'column'));
    if (snapshot.base !== undefined) {
      if (snapshot.base.row >= snapshot.rows.values.length) rule(ctx, ['base', 'row'], 'maximum', 'base.row must index a row');
      if (snapshot.base.column >= snapshot.columns.values.length) rule(ctx, ['base', 'column'], 'maximum', 'base.column must index a column');
    }
  }),
};

/** No number, no `asOf` and no `metrics`: a finance widget's figures and their date come only from its snapshot. */
const financeCommon = z.strictObject(common).describe(
  'Display options only (optional title, code, size, layout); no asOf, no metrics, and no figures.',
);

export const FINANCE_PROPS = {
  metric_compare: z.strictObject({
    ...common,
    metrics: z.array(identifier).min(L.compareMetrics.min).max(L.compareMetrics.max).describe(
      `Required for metric_compare only: ${L.compareMetrics.min} to ${L.compareMetrics.max} unique metric id strings from the snapshot's metrics list.`,
    ),
  }).superRefine((props, ctx) => unique(ctx, props.metrics, index => ['metrics', index])),
  statement_chart: financeCommon,
  price_chart: financeCommon,
  // The indicators that the chart computes from the bars (ADR-061 D5).
  price_trend: z.strictObject({
    ...common,
    overlay: z.enum(['ma', 'ema', 'boll', 'none']).optional().describe(
      'price_trend only: the line drawn over the candles: ma (5, 10, 20, 60; the default), ema (6, 12, 20), boll (20, 2) or none.',
    ),
    indicator: z.enum(['none', 'macd', 'rsi', 'kdj']).optional().describe(
      'price_trend only: the indicator pane under the volume: none (the default), macd (12, 26, 9), rsi (6, 12, 24) or kdj (9, 3, 3).',
    ),
  }),
  relative_trend: financeCommon,
  financial_trend: financeCommon,
  shareholding: financeCommon,
  peer_comparison: financeCommon,
  metric_table: financeCommon,
  event_timeline: financeCommon,
  change_list: financeCommon,
  kpi_strip: financeCommon,
  valuation_sensitivity: financeCommon,
} satisfies Record<keyof typeof FINANCE_SNAPSHOTS, z.ZodType>;

// render_widget arguments (D7.1)

/** `w` and the Host counter in decimal, without zero padding. Also the transcript key and the `thread.act` itemKey. */
export type WidgetItemId = `w${number}`;
const widgetItemId = z.string().regex(/^w(?:0|[1-9][0-9]*)$/) as unknown as z.ZodType<WidgetItemId, WidgetItemId>;

const snapshotRef = z.strictObject({
  server: z.string(),
  tool: z.string(),
  input: record(z.unknown()),
  pointer: z.string().optional(),
});

const envelope = { specVersion: z.literal(1).optional(), replaces: widgetItemId.optional() };

interface Component { readonly name: string; readonly props: z.ZodType; readonly finance: boolean }

/** The one component table. Every catalog derives from it. */
const COMPONENTS: readonly Component[] = [
  ...Object.entries(BASE_PROPS).map(([name, props]) => ({ name, props, finance: false })),
  ...Object.entries(FINANCE_PROPS).map(([name, props]) => ({ name, props, finance: true })),
];

/** The components that a Host accepts. `Args` is the arguments type that they validate to. */
export interface Catalog<Args extends ModelArgs> {
  /** The closed arguments schema of each component. */
  readonly argsSchemas: ReadonlyMap<string, z.ZodType<Args>>;
  /**
   * The `inputSchema` of `render_widget`. It accepts everything that `argsSchemas` accepts, and more: its root is one
   * object, because OpenAI refuses a root union in strict mode, so it cannot pair a `component` with its `props` and
   * `snapshotRef`. `argsSchemas` enforces that pairing.
   */
  readonly inputSchema: ReturnType<typeof jsonSchemaOf>;
}

/** Derives the validator's schemas and the advertised one from the same components. */
function catalogOf<Args extends ModelArgs>(components: readonly Component[]): Catalog<Args> {
  const finance = components.filter(component => component.finance).map(({ name }) => name);
  // One branch for each distinct props schema, titled with every component that uses it.
  const propsBranches = [...new Set(components.map(({ props }) => props))].map(props =>
    props.meta({ title: components.filter(component => component.props === props).map(({ name }) => name).join(', ') }));
  return {
    // SAFETY: `Args` must name exactly the components that the caller passes. A test pins the names of both catalogs.
    argsSchemas: new Map(components.map(component => [component.name, z.strictObject({
      ...envelope, component: z.literal(component.name), props: component.props, ...(component.finance ? { snapshotRef } : {}),
    }) as unknown as z.ZodType<Args>])),
    inputSchema: jsonSchemaOf(z.strictObject({
      ...envelope,
      replaces: envelope.replaces.describe('The id of an existing widget of the same component to update in place.'),
      component: z.enum(components.map(({ name }) => name)),
      props: z.union(propsBranches).describe(`The props of the chosen component; each schema is titled with its components.${finance.length === 0 ? '' : ` Snapshot-bound components (those taking snapshotRef) have no asOf and no figures: their date and figures come from the snapshot. Only metric_compare takes props.metrics (${L.compareMetrics.min} to ${L.compareMetrics.max} unique metric id strings from the snapshot); price_trend also takes optional overlay and indicator; all other snapshotRef components take only optional title, code, size, layout (never metrics or asOf).`}`),
      ...(finance.length === 0 ? {} : {
        snapshotRef: snapshotRef.optional().describe(
          `Where the figures come from: the exact server, tool and input of a data tool call made earlier in this task, and an optional JSON Pointer into its result. Required for ${finance.join(', ')}; not allowed for any other component.`,
        ),
      }),
    })),
  };
}

export const BASE_CATALOG = catalogOf<BaseModelArgs>(COMPONENTS.filter(({ finance }) => !finance));
export const FULL_CATALOG = catalogOf<ModelArgs>(COMPONENTS);

// Types

type Output<T extends Record<string, z.ZodType>> = { [K in keyof T]: z.output<T[K]> };

export type BasePropsMap = Output<typeof BASE_PROPS>;
export type FinancePropsMap = Output<typeof FINANCE_PROPS>;
export type FinanceSnapshotMap = Output<typeof FINANCE_SNAPSHOTS>;
export type BaseComponent = keyof BasePropsMap;
export type FinanceComponent = keyof FinanceSnapshotMap;
export type BlockComponent = keyof typeof BLOCK_PROPS;
export type Block = { [K in BlockComponent]: { component: K; props: BasePropsMap[K] } }[BlockComponent];
export type Variant = z.output<typeof variant>;
export type LinkValue = z.output<typeof linkValue>;
export type ActionSpec = z.output<typeof actionSpec>;
export type FormField = z.output<typeof formField>;
export type MetricId = z.output<typeof identifier>;
export type Metric = z.output<typeof metric>;
export type AmountUnit = z.output<typeof unit>;
export type SnapshotRef = z.output<typeof snapshotRef>;
export type ISODate = z.output<typeof isoDate>;

interface Envelope { specVersion?: 1; replaces?: WidgetItemId }
export type BaseModelArgs = { [K in BaseComponent]: Envelope & { component: K; props: BasePropsMap[K] } }[BaseComponent];
export type FinanceModelArgs = {
  [K in FinanceComponent]: Envelope & { component: K; props: FinancePropsMap[K]; snapshotRef: SnapshotRef }
}[FinanceComponent];
export type ModelArgs = BaseModelArgs | FinanceModelArgs;
