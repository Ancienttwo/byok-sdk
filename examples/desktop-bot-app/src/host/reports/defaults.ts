/**
 * The public app's implementations of the four report extension points (ADR-056 D12). None names a product: blocks
 * are the ADR-053 finance widgets of the composing Turn, evidence is their snapshot numbers, the forbidden terms are
 * credential shapes, and the outlet is the Host store.
 */
import { createHash } from 'node:crypto';
import type { Metric, Unit as AmountUnit } from '@aimpact-inc/fin-ui-spec';
import type { JsonValue } from '@byok-sdk/core';
import { redactSecrets } from '@byok-sdk/protocol';
import { canonicalReportJson, extractReportNumbers, type ReportEvidenceNumber } from '@byok-sdk/protocol/report-layout';
import { BASE_PROPS, FINANCE_PROPS, isPlainObject } from '../../widgets/spec.ts';
import type { FinanceItem, HostItem } from '../../widgets/types.ts';
import type { HostStore } from '../store/store.ts';
import type {
  ReportBlockRegistry, ReportEvidenceSource, ReportExtensions, ReportForbiddenTerms, ReportOutlet, ResolvedReportBlock,
} from './extensions.ts';

/** SHA-256 of a value's canonical JSON (L1's `canonicalReportJson`): the `snapshot.digest` of a pinned copy. */
export function copyDigest(value: unknown): string {
  return createHash('sha256').update(canonicalReportJson(value)).digest('hex');
}

const isFinanceItem = (item: HostItem): item is FinanceItem => Object.hasOwn(FINANCE_PROPS, item.component);

/** `{ widgetId: "w<n>" }` and nothing else. */
function widgetIdOf(binding: unknown): string | undefined {
  if (!isPlainObject(binding) || Object.keys(binding).length !== 1 || typeof binding.widgetId !== 'string') return undefined;
  return /^w(?:0|[1-9][0-9]*)$/.test(binding.widgetId) ? binding.widgetId : undefined;
}

/**
 * The default block registry: a block cites a finance widget that `render_widget` accepted earlier in the same Turn
 * (option D). Finance components are host-bound, base components model-filled (O11). A ready attempt pins the cited
 * `(widgetId, rev)` and the digest of that rev's item. It cannot rerun a binding: a finance snapshot resolves only in
 * its own task's observation index, and the Host calls no data tool itself (O3).
 */
export function widgetBlockRegistry(store: Pick<HostStore, 'widgetSource'>): ReportBlockRegistry {
  return {
    kindClass: kind => Object.hasOwn(FINANCE_PROPS, kind) ? 'host_bound' : Object.hasOwn(BASE_PROPS, kind) ? 'model_filled' : undefined,
    sourceOf: block => widgetIdOf(block.binding),
    resolve: (block, scope) => {
      const widgetId = widgetIdOf(block.binding);
      if (widgetId === undefined) return { ok: false, rule: 'block_ref_binding' };
      const source = store.widgetSource(scope.botId, widgetId);
      if (!source) return { ok: false, rule: 'block_ref_not_found' };
      if (source.turnId !== scope.turnId) return { ok: false, rule: 'block_ref_other_turn' };
      if (source.folded) return { ok: false, rule: 'block_ref_folded' };
      const { item } = source;
      if (item.component !== block.kind || !isFinanceItem(item)) return { ok: false, rule: 'block_ref_kind_mismatch' };
      const copy = structuredClone(item) as unknown as JsonValue;
      return {
        ok: true,
        value: {
          source: widgetId,
          attempt: { attemptId: 'a1', status: 'ready', ref: widgetId, snapshot: { ref: `${widgetId}@${item.rev}`, digest: copyDigest(copy) }, asOf: item.source.asOf },
          copy,
        },
      };
    },
    rerun: async () => null,
  };
}

const UNIT_SCALE: Readonly<Record<AmountUnit, number>> = {
  one: 1, thousand: 1e3, ten_thousand: 1e4, million: 1e6, hundred_million: 1e8, trillion: 1e12,
};

/**
 * The numbers a line of data-tool text shows, read with L1's own tokenizer so that the text and a narrative quoting
 * it agree on every token: `HK$0.35 per share` gives 0.35, `4.8% discount` gives 4.8%, `1.2亿` gives 1.2e8. What L1
 * exempts in a narrative (dates, years, ordinals, list markers, identifiers such as `FY2025`) gives nothing.
 */
function textEvidence(text: string): ReportEvidenceNumber[] {
  // Read as cited text, so a count such as `over 6 sessions` stays a number that a narrative quoting it can match.
  return extractReportNumbers(text, { subjectCodes: [], subjectCount: 0, cited: true }).map(token => (
    token.unit === 'percent' ? { value: token.value, unit: 'percent' } : { value: token.value * token.scale, unit: 'plain' }
  ));
}

/**
 * The numbers a finance widget shows, as the model saw them in the data tool result: every figure of its snapshot.
 * A percent figure is a percentage (1.23 is 1.23%). An amount in a scaled unit counts as written and at its full value,
 * so `6,602.6亿` and `660.3bn` both match 6602.57 hundred millions. Dates are not numbers here. Labels are not
 * either, except a timeline event's title and terms, which are the event text its card shows (a link label names a
 * source, not event data).
 */
export function financeEvidence(item: FinanceItem): ReportEvidenceNumber[] {
  const out: ReportEvidenceNumber[] = [];
  const plain = (value: number | null | undefined) => { if (typeof value === 'number') out.push({ value, unit: 'plain' }); };
  const percent = (value: number | null | undefined) => { if (typeof value === 'number') out.push({ value, unit: 'percent' }); };
  const figure = (kind: Metric['kind'], value: number | null | undefined, unit: AmountUnit | undefined) => {
    if (typeof value !== 'number') return;
    if (kind === 'percent') return percent(value);
    plain(value);
    if (kind === 'amount' && unit !== undefined && unit !== 'one') plain(value * UNIT_SCALE[unit]);
  };
  const kinds = (metrics: readonly Metric[]) => new Map(metrics.map(metric => [metric.id, metric.kind]));
  switch (item.component) {
    case 'metric_compare': {
      const { metrics, values, unit } = item.snapshot;
      const kind = kinds(metrics);
      for (const [id, pair] of Object.entries(values)) for (const value of [pair.current, pair.previous]) figure(kind.get(id) ?? 'amount', value, unit);
      break;
    }
    case 'statement_chart':
      for (const period of item.snapshot.periods) for (const value of Object.values(period.metrics)) figure('amount', value, item.snapshot.unit);
      break;
    case 'price_chart':
      for (const [, value] of item.snapshot.points) plain(value);
      break;
    case 'price_trend':
      for (const bar of item.snapshot.bars) for (const value of [bar.open, bar.high, bar.low, bar.close, bar.volume]) plain(value);
      break;
    case 'relative_trend':
      for (const series of item.snapshot.series) series.values.forEach(plain);
      break;
    case 'financial_trend':
      for (const period of item.snapshot.periods) [period.revenue, period.parentNetIncome].forEach(plain);
      break;
    case 'shareholding':
      for (const holder of item.snapshot.holders) { percent(holder.heldPercent); plain(holder.heldShares); }
      plain(item.snapshot.totalHolders);
      percent(item.snapshot.freeFloatPercent);
      break;
    case 'peer_comparison': {
      const kind = kinds(item.snapshot.metrics);
      for (const [id, row] of Object.entries(item.snapshot.values)) for (const value of Object.values(row)) figure(kind.get(id) ?? 'amount', value, item.snapshot.unit);
      break;
    }
    case 'metric_table': {
      const kind = kinds(item.snapshot.metrics);
      for (const [id, row] of Object.entries(item.snapshot.cells)) for (const cell of Object.values(row)) figure(kind.get(id) ?? 'amount', cell?.value, item.snapshot.unit);
      break;
    }
    case 'event_timeline':
      for (const event of item.snapshot.events) {
        for (const text of [event.title, event.terms]) if (text !== undefined) out.push(...textEvidence(text));
      }
      break;
    case 'change_list':
      for (const entry of item.snapshot.items) { percent(entry.changePercent); entry.series.forEach(plain); }
      break;
    case 'kpi_strip':
      for (const { kind, value, change } of item.snapshot.items) {
        figure(kind, value, item.snapshot.unit);
        // A pp change reads as a plain number: `+1.2pp` is not `+1.2%`.
        if (change?.unit === 'percent') percent(change.value);
        else if (change?.unit === 'pp') plain(change.value);
        else if (change !== undefined) figure(kind, change.value, item.snapshot.unit);
      }
      break;
    case 'valuation_sensitivity': {
      const { metric, rows, columns, values, reference, unit } = item.snapshot;
      for (const row of values) for (const value of row) figure(metric.kind, value, unit);
      for (const axis of [rows, columns]) for (const value of axis.values) figure(axis.kind, value, undefined);
      figure(metric.kind, reference?.value, unit);
      break;
    }
  }
  return out;
}

/** Subject codes fit the envelope summary: 1 to 24 characters. */
const SUBJECT = /^[A-Za-z0-9.:_-]{1,24}$/;

/** The codes a finance widget is about, from its snapshot only: its `subject`, and each company of a comparison or table. */
function subjectsOf(item: FinanceItem): string[] {
  const { snapshot } = item;
  const codes = 'subject' in snapshot ? [typeof snapshot.subject === 'string' ? snapshot.subject : snapshot.subject.code] : [];
  if (item.component === 'peer_comparison' || item.component === 'metric_table') codes.push(...item.snapshot.companies.map(company => company.code));
  if (item.component === 'change_list') codes.push(...item.snapshot.items.map(entry => entry.code));
  return codes.filter((code): code is string => code !== undefined && SUBJECT.test(code));
}

/** A pinned copy is the widget item that the default registry wrote. */
const pinnedItem = (block: ResolvedReportBlock): FinanceItem | undefined => {
  if (block.attempt.status !== 'ready' || !isPlainObject(block.copy)) return undefined;
  const item = block.copy as unknown as HostItem;
  return isFinanceItem(item) ? item : undefined;
};

/**
 * The default evidence: the snapshot numbers of the cited finance block (ADR-056 D3). A model-written number is never
 * evidence (O4): base widgets cannot be data blocks, and no block contributes anything but its own snapshot.
 */
export const snapshotEvidence: ReportEvidenceSource = {
  evidence: (_blockId, block) => {
    const item = pinnedItem(block);
    return item ? financeEvidence(item) : null;
  },
  subjects: blocks => [...new Set(blocks.flatMap(block => {
    const item = pinnedItem(block);
    return item ? subjectsOf(item) : [];
  }))].slice(0, 8),
};

/**
 * The default forbidden terms: credential shapes only (O2), the same shapes that `redactSecrets` removes from a task
 * failure reason. A product adds its own wording rules and keeps this one.
 */
export const credentialTerms: ReportForbiddenTerms = {
  forbiddenTerm: text => redactSecrets(text) === text ? null : 'credential',
};

/** The default outlet: the Host store's `reports` table. */
export function hostStoreOutlet(store: Pick<HostStore, 'writeReport' | 'patchReport' | 'updateReport'>): ReportOutlet {
  return {
    write: (caller, stage) => store.writeReport(caller, stage),
    patch: (caller, key, stage) => store.patchReport(caller, key, stage),
    update: (botId, key, stage) => store.updateReport(botId, key, stage),
  };
}

/** The public app's extension points. */
export function defaultReportExtensions(store: HostStore): ReportExtensions {
  return { registry: widgetBlockRegistry(store), evidence: snapshotEvidence, terms: credentialTerms, outlet: hostStoreOutlet(store) };
}
