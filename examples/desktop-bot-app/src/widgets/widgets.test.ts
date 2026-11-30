import { describe, expect, it } from 'vitest';
import { ADDED, GOLDEN, HOST_REFUSED, LIVE_UPDATES, peers, priceTrend, REFUSED, relativeTrend } from './fixtures.ts';
import { WIDGET_LIMITS } from './limits.ts';
import {
  ARGS_SCHEMAS, FINANCE_SNAPSHOTS, renderWidgetInput, renderWidgetInputSchema, type FinanceComponent, type FinanceModelArgs,
} from './spec.ts';
import type { WidgetFailure, WidgetOutcome } from './types.ts';
import { buildWidgetItem, validateWidgetArgs } from './validate.ts';

const first = { id: 'w1', rev: 1 } as const;
const ref = { server: 'findata', tool: 'get', input: {} };
const submit = { actionId: 'go', label: 'Go' };
const option = { id: 'a', label: 'A' };

/** Both steps, as the Host runs them. */
function render(args: Record<string, unknown>, payload?: unknown): WidgetOutcome<unknown> {
  const parsed = validateWidgetArgs(args);
  return parsed.ok ? buildWidgetItem(parsed.value, first, payload) : parsed;
}

function failure(outcome: WidgetOutcome<unknown>): WidgetFailure {
  if (outcome.ok) throw new Error('Expected a refusal');
  return outcome.failure;
}

const summary = (outcome: WidgetOutcome<unknown>) => {
  const { error, issues } = failure(outcome);
  return [error, ...issues.map(({ pointer, keyword }) => `${pointer} ${keyword}`)];
};

const snapshotIssues = (component: FinanceComponent, snapshot: unknown, props: Record<string, unknown> = {}) =>
  summary(render({ component, props, snapshotRef: ref }, snapshot));

describe('golden fixtures', () => {
  it.each([...GOLDEN, ...LIVE_UPDATES, ...ADDED])('$name builds its item', ({ args, payload, item }) => {
    const parsed = validateWidgetArgs({ ...args });
    expect(parsed).toEqual({ ok: true, value: args });
    expect(buildWidgetItem(args, { id: item.id, rev: item.rev }, payload)).toEqual({ ok: true, value: item });
    expect(renderWidgetInput.safeParse(args).success).toBe(true);
  });

  it.each(REFUSED)('$name is refused by the spec', ({ args, payload, error, pointers }) => {
    const refused = failure(render(args, payload));
    expect({ error: refused.error, pointers: refused.issues.map(({ pointer }) => pointer) }).toEqual({ error, pointers });
  });

  it.each(HOST_REFUSED)('$name has valid arguments', ({ args }) => {
    expect(validateWidgetArgs({ ...args }).ok).toBe(true);
  });
});

describe('arguments', () => {
  const props = { columns: [{ key: 'a', label: 'A', type: 'text' }], rows: [] as Record<string, unknown>[] };

  it('reports only widget_too_large over the byte cap, whatever else is wrong', () => {
    expect(summary(render({ component: 'nope', props: 'x'.repeat(WIDGET_LIMITS.argsBytes) }))).toEqual(['widget_too_large', ' over-cap']);
  });

  it('stops at 20 issues and says so', () => {
    const extra = Object.fromEntries(Array.from({ length: 21 }, (_, index) => [`x/${index}`, 1]));
    const { issues, truncated } = failure(render({ component: 'text', props: { markdown: '', ...extra } }));
    expect({ first: issues[0]?.pointer, count: issues.length, truncated }).toEqual({ first: '/props/x~10', count: 20, truncated: true });
  });

  it.each<[string, Record<string, unknown>, string[]]>([
    ['a missing component', { props: {} }, ['/component type']],
    ['a finance widget without snapshotRef', { component: 'price_chart', props: {} }, ['/snapshotRef type']],
    ['a base widget with snapshotRef', { component: 'text', props: { markdown: '' }, snapshotRef: ref }, ['/snapshotRef additionalProperties']],
    ['a number in finance props', { component: 'price_chart', props: { price: 1 }, snapshotRef: ref }, ['/props/price additionalProperties']],
    ['a padded replaces id', { component: 'text', props: { markdown: '' }, replaces: 'w05' }, ['/replaces pattern']],
    ['an unknown MetricId', { component: 'metric_compare', props: { period: 'FY', metrics: ['roe', 'ebitda'] }, snapshotRef: ref }, ['/props/metrics/1 enum']],
    ['a repeated MetricId', { component: 'metric_compare', props: { period: 'FY', metrics: ['roe', 'roe'] }, snapshotRef: ref }, ['/props/metrics/1 duplicate']],
    ['a free-text form field', { component: 'form', props: { fields: [{ id: 'key', type: 'text', label: 'API key' }], submit } }, ['/props/fields/0/type enum']],
    ['a default outside the options', {
      component: 'form',
      props: { fields: [{ id: 'f', type: 'select', label: 'F', options: [{ value: 'a', label: 'A' }], default: 'b' }], submit },
    }, ['/props/fields/0/default enum']],
    ['repeated field ids and option values', {
      component: 'form',
      props: {
        fields: [
          { id: 'f', type: 'toggle', label: 'F' },
          { id: 'f', type: 'select', label: 'F', options: [{ value: 'a', label: 'A' }, { value: 'a', label: 'B' }] },
        ],
        submit,
      },
    }, ['/props/fields/1/id duplicate', '/props/fields/1/options/1/value duplicate']],
    ['repeated option ids', { component: 'choice', props: { prompt: '', mode: 'single', options: [option, option], submit } }, ['/props/options/1/id duplicate']],
    ['min on a single choice', { component: 'choice', props: { prompt: '', mode: 'single', min: 1, options: [option], submit } }, ['/props/min multi-only']],
    ['min over max', { component: 'choice', props: { prompt: '', mode: 'multi', min: 2, max: 1, options: [option, { id: 'b', label: 'B' }], submit } }, ['/props/min range']],
    ['max over the options', { component: 'choice', props: { prompt: '', mode: 'multi', max: 2, options: [option], submit } }, ['/props/max maximum']],
    ['repeated column keys', { component: 'table', props: { ...props, columns: [...props.columns, ...props.columns] } }, ['/props/columns/1/key duplicate']],
    ['a cell of another type', { component: 'table', props: { ...props, rows: [{ a: null }, { a: 1 }] } }, ['/props/rows/1/a cell-type']],
    ['a cell outside the columns', { component: 'table', props: { ...props, rows: [{ b: '' }] } }, ['/props/rows/0/b unknown-key']],
    ['a total below the rows', { component: 'table', props: { ...props, rows: [{ a: '' }], total: 0 } }, ['/props/total minimum']],
    ['an action surface in tabs', {
      component: 'tabs', props: { tabs: [{ label: '', blocks: [{ component: 'choice', props: {} }] }] },
    }, ['/props/tabs/0/blocks/0/component enum']],
    ['17 blocks in tabs', {
      component: 'tabs', props: { tabs: [8, 9].map(length => ({ label: '', blocks: Array.from({ length }, () => ({ component: 'text', props: { markdown: '' } })) })) },
    }, ['/props/tabs blocks']],
  ])('refuses %s', (_name, args, issues) => {
    expect(summary(render(args))).toEqual(['widget_invalid', ...issues]);
  });
});

describe('snapshots', () => {
  const [bar] = priceTrend.bars;
  const asOf = '2026-11-27';
  const priced = { asOf, currency: 'HKD' };
  const scaled = { ...priced, unit: 'million' };
  const [subject] = relativeTrend.series;
  const withSeries = (values: (number | null)[]) => ({ ...relativeTrend, series: [{ ...subject, values }] });
  const event = (date: string) => ({ date, type: 'split', title: '', terms: '' });
  const period = (periodEnd: string) => ({ periodEnd, revenue: 1, parentNetIncome: 1 });

  it.each<[string, FinanceComponent, unknown, string[]]>([
    ['an undeclared member', 'shareholding', { asOf, holders: [], totalHolders: 0, note: '' }, ['/note additionalProperties']],
    ['an unknown MetricId', 'peer_comparison', { ...peers, metrics: ['ebitda'], values: {} }, ['/metrics/0 enum']],
    ['a metric that is not an amount', 'statement_chart', { ...scaled, metricIds: ['roe'], periods: [{ periodEnd: asOf, metrics: { roe: 1 } }] }, ['/metricIds/0 enum']],
    ['a period without every metricId', 'statement_chart', {
      ...scaled, metricIds: ['revenue'], periods: [{ periodEnd: asOf, metrics: { market_cap: 1 } }],
    }, ['/periods/0/metrics/revenue missing-key', '/periods/0/metrics/market_cap unknown-key']],
    ['a repeated date', 'price_chart', { ...priced, points: [[asOf, 1], [asOf, 2]] }, ['/points/1/0 order']],
    ['a series over 250 points', 'change_list', {
      asOf, items: [{ code: '', name: '', changePercent: null, note: '', series: Array.from({ length: 251 }, () => 1) }],
    }, ['/items/0/series maxItems']],
    ['a moving average that does not line up', 'price_trend', { ...priced, bars: [bar], movingAverages: [{ window: 5, values: [] }] }, ['/movingAverages/0/values misaligned']],
    ['a gap after the warm-up', 'price_trend', {
      ...priceTrend, movingAverages: [{ window: 2, values: priceTrend.bars.map((_, index) => index < 2 ? null : 1) }],
    }, ['/movingAverages/0/values/1 gap']],
    ['a relative series that does not line up', 'relative_trend', withSeries([1]), ['/series/0/values misaligned']],
    ['a relative series without a base', 'relative_trend', withSeries(relativeTrend.dates.map((_, index) => index === 0 ? null : 1)), ['/series/0/values/0 base']],
    ['periods out of order', 'financial_trend', { ...priced, periods: [period('2025-12-31'), period('2024-12-31')] }, ['/periods/1/periodEnd order']],
    ['events out of order', 'event_timeline', { asOf, events: [event('2026-01-01'), event('2026-01-02')] }, ['/events/1/date order']],
    ['a missing metric and a missing company', 'peer_comparison', {
      ...peers, values: { roe: peers.values.roe, pe_ttm: { HBLH: 1, KWNE: 1, PRLR: 1, TMSQ: 1 } },
    }, ['/values/dividend_yield missing-key', '/values/pe_ttm/LNTU missing-key']],
    ['a subject outside the companies', 'peer_comparison', { ...peers, subject: 'NONE' }, ['/subject enum']],
    ['a repeated company code', 'metric_table', {
      ...scaled, metrics: ['roe'], companies: [{ code: 'A', name: '' }, { code: 'A', name: '' }], cells: { roe: { A: null } },
    }, ['/companies/1/code duplicate']],
  ])('refuses %s', (_name, component, snapshot, issues) => {
    expect(snapshotIssues(component, snapshot)).toEqual(['snapshot_invalid', ...issues]);
  });

  it('refuses a comparison without a metric that the props show', () => {
    const values = { roe: { current: 1, previous: null } };
    expect(snapshotIssues('metric_compare', { ...scaled, values }, { period: 'FY', metrics: ['roe', 'pb'] }))
      .toEqual(['snapshot_invalid', '/values/pb missing-key']);
  });

  it('reports an item over the byte cap as too large, though its snapshot is valid', () => {
    const series = Array.from({ length: WIDGET_LIMITS.seriesPoints }, () => 12345.67);
    const items = Array.from({ length: WIDGET_LIMITS.snapshotRows }, () => ({ code: '', name: '', changePercent: 0, note: '', series }));
    expect(FINANCE_SNAPSHOTS.change_list.safeParse({ asOf, items }).success).toBe(true);
    expect(snapshotIssues('change_list', { asOf, items })).toEqual(['widget_too_large', ' over-cap']);
  });

  it('follows RFC 6901 escapes and array indexes, and refuses a malformed pointer', () => {
    const snapshot = { asOf, holders: [], totalHolders: 0 };
    const at = (pointer: string) =>
      buildWidgetItem({ component: 'shareholding', props: {}, snapshotRef: { ...ref, pointer } } as FinanceModelArgs, first, { 'a/b~c': [snapshot] }).ok;
    expect(['/a~1b~0c/0', '/a~1b~0c/00', '/a~1b~0c/length', 'a~1b~0c/0', '/a~1b~2c/0'].map(at)).toEqual([true, false, false, false, false]);
  });
});

it('advertises one closed root object that names every component', () => {
  expect(renderWidgetInputSchema).toMatchObject({
    type: 'object', additionalProperties: false, required: ['component', 'props'],
    properties: { component: { enum: [...ARGS_SCHEMAS.keys()] } },
  });
  expect(ARGS_SCHEMAS.size).toBe(24);
  for (const union of ['oneOf', 'anyOf', 'allOf']) expect(renderWidgetInputSchema).not.toHaveProperty(union);
});
