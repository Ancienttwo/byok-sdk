import type { RoleLocale } from "../../../../../src/host/conversation/catalog.ts";
import type { AmountUnit, FinanceSnapshotMap, Metric } from "../../../../../src/widgets/spec.ts";
import type { FinanceItem } from "../../../../../src/widgets/types.ts";
import { NO_VALUE } from "../noValue.ts";
import { dataTable as table, type DataCellInput, type DataTableModel } from "../widgets/data.ts";
import { figureValue, formatChange, formatDifference, formatFigure, formatPercentChange, type Delta, type Figure } from "./format.ts";
import { LABELS } from "./labels.ts";

type FigureValue = number | null | undefined;

/** A figure's Data cell: its text and, for CSV export, its unscaled number. */
const figureCell = (figure: Figure, locale: RoleLocale): DataCellInput => {
  const value = figureValue(figure);
  const text = formatFigure(figure, locale);
  return value === undefined ? text : { text, value };
};

/** A metric's value as its declared kind reads it. Only an amount has a unit (ADR-053 D7.4). */
export function metricFigure(metric: Pick<Metric, "kind">, unit: AmountUnit | undefined, value: FigureValue): Figure {
  const { kind } = metric;
  if (kind !== "amount") return { kind, value };
  // The Host refuses a snapshot that has an amount metric and no unit (D7.4).
  return { kind, unit: unit!, value };
}

/** A price is a per-share value in its currency, with every digit. */
export const priceText = (value: FigureValue, locale: RoleLocale) => formatFigure({ kind: "per_share", value }, locale);

/** An amount in its currency without a unit, such as a financial_trend figure. */
export const currencyText = (value: FigureValue, locale: RoleLocale) => formatFigure({ kind: "amount", unit: "one", value }, locale);

export const countText = (value: FigureValue, locale: RoleLocale) => formatFigure({ kind: "count", value }, locale);

export const percentText = (value: FigureValue, locale: RoleLocale) => formatFigure({ kind: "percent", value }, locale);

type RebasedChange =
  | { readonly value: number | null; readonly outOfRange?: never }
  | { readonly value: null; readonly outOfRange: "up" | "down" };

/**
 * The unrounded relative_trend change since the first date, in percent (ADR-053 D7.4).
 * A missing or out-of-range change leaves a gap in the chart.
 */
export function rebased(values: readonly (number | null)[], index: number): RebasedChange {
  const [base] = values;
  const value = values[index];
  if (value === null || value === undefined || base === null || base === undefined) return { value: null };
  const change = (value / base - 1) * 100;
  if (Number.isFinite(change)) return { value: change };
  // The schema requires a positive base, so comparing the original levels gives the direction even on overflow.
  return { value: null, outOfRange: value < base ? "down" : "up" };
}

/**
 * A relative_trend change as text: `rebased` to 4 significant digits, then the S0 percent change. The S0 formatter keeps
 * 17 digits, which would show the quotient's binary noise (1.0000000000000009% for 100 to 101). Significant digits,
 * unlike decimals, keep every nonzero change nonzero and keep its sign, so the direction is the raw value's direction.
 * Keep the original value if rounding overflows.
 */
export function relativeChange(values: readonly (number | null)[], index: number, locale: RoleLocale): Delta {
  const { value, outOfRange } = rebased(values, index);
  if (outOfRange !== undefined) {
    const mark = outOfRange === "up" ? "▲ +" : "▼ −";
    return { direction: outOfRange, text: `${mark} ${LABELS[locale].outOfRange}` };
  }
  if (value === null) return formatPercentChange(null);
  const rounded = Number(value.toPrecision(4));
  return formatPercentChange(Number.isFinite(rounded) ? rounded : value);
}

type Kpi = FinanceSnapshotMap["kpi_strip"]["items"][number];
type Sensitivity = FinanceSnapshotMap["valuation_sensitivity"];

/** A KPI's value as its kind reads it. */
const kpiFigure = (kpi: Kpi, unit: AmountUnit | undefined): Figure => metricFigure(kpi, unit, kpi.value);

/** A KPI's change as the data tool gave it; a KPI without one has none, which is not a missing value. */
const kpiChange = (kpi: Kpi, unit: AmountUnit | undefined, locale: RoleLocale): Delta | null =>
  kpi.change === undefined ? null : formatChange(metricFigure(kpi, unit, null), kpi.change.value, kpi.change.unit, locale);

/** An axis value of a sensitivity grid. An axis is never an amount, so it has no unit (ADR-056 D15). */
const axisText = (axis: Sensitivity["rows"], value: number, locale: RoleLocale) =>
  formatFigure(metricFigure(axis, undefined, value), locale);

const cellText = (snapshot: Sensitivity, value: FigureValue, locale: RoleLocale) =>
  formatFigure(metricFigure(snapshot.metric, snapshot.unit, value), locale);

/**
 * A grid cell against the reference, such as the last close, in percent to 4 significant digits, as relative_trend
 * rounds. Null without a reference; a missing value or a reference that is not positive gives no change.
 */
function referenceChange(value: FigureValue, reference: Sensitivity["reference"]): Delta | null {
  if (reference === undefined) return null;
  if (typeof value !== "number" || !(reference.value > 0)) return formatPercentChange(null);
  const change = Number(((value / reference.value - 1) * 100).toPrecision(4));
  return formatPercentChange(Number.isFinite(change) ? change : null);
}

const isBaseCell = (snapshot: Sensitivity, row: number, column: number) =>
  snapshot.base?.row === row && snapshot.base.column === column;

export const periodText = (period: FinanceSnapshotMap["metric_compare"]["current"], locale: RoleLocale) =>
  `${LABELS[locale].periods[period.periodType]} ${period.periodEnd}`;

/** Currency appears beside a metric only when its kind is read in a currency. */
const inCurrency = (metric: Metric) => metric.kind === "amount" || metric.kind === "per_share";

/** The date most of these cells carry; on a tie, the latest. */
function usualAsOf(cells: readonly ({ readonly asOf: string } | null | undefined)[]): string | undefined {
  const counts = new Map<string, number>();
  for (const cell of cells) if (cell) counts.set(cell.asOf, (counts.get(cell.asOf) ?? 0) + 1);
  let usual: string | undefined;
  let most = 0;
  for (const [date, count] of counts) {
    if (count > most || (count === most && usual !== undefined && date > usual)) [usual, most] = [date, count];
  }
  return usual;
}

/**
 * The metric_table rows as text, dated as fin-ui's metric table is (Q14): a row's usual date follows its label, a cell
 * shows its own date only when it differs from its row's, and a row's label never repeats the snapshot's `asOf`.
 */
function metricTableModel(item: Extract<FinanceItem, { component: "metric_table" }>, locale: RoleLocale): DataTableModel {
  const labels = LABELS[locale];
  const { snapshot } = item;
  const dated = (text: string, date: string | undefined) =>
    date === undefined || date === snapshot.asOf ? text : labels.qualified(text, labels.cellAsOf(date));
  return table(
    item.props.title || labels.components.metric_table,
    [
      { label: labels.columns.metric, wide: true },
      ...snapshot.companies.map(({ code, currency }) => ({ label: currency ? labels.qualified(code, currency) : code, numeric: true })),
    ],
    snapshot.metrics.map((metric) => {
      const cells = snapshot.companies.map(({ code }) => snapshot.cells[metric.id]?.[code]);
      const usual = usualAsOf(cells);
      return [
        dated(metric.label, usual),
        ...cells.map((cell) => {
          const shown = figureCell(metricFigure(metric, snapshot.unit, cell?.value), locale);
          if (!cell || cell.asOf === usual) return shown;
          // A cell with its own date stays text, so the date goes with the number into a CSV. It is dated even on the
          // snapshot's own date: what sets it apart is its row's date, which the label carries.
          return labels.qualified(typeof shown === "string" ? shown : shown.text, labels.cellAsOf(cell.asOf));
        }),
      ];
    }),
  );
}

/** The Data tables of one finance item, built apart from its drawing so that they stay when the drawing fails (D1). */
export function financeTables(item: FinanceItem, locale: RoleLocale): readonly DataTableModel[] {
  const labels = LABELS[locale];
  const { columns } = labels;
  const title = item.props.title || labels.components[item.component];
  const titled = (...parts: string[]) => [title, ...parts].join(" · ");
  switch (item.component) {
    case "metric_compare": {
      const { snapshot } = item;
      const { unit, previous } = snapshot;
      // The props pick the rows and their order; the snapshot may declare more metrics.
      const metrics = item.props.metrics.flatMap((id) => snapshot.metrics.filter((metric) => metric.id === id));
      return [table(
        titled(labels.reports[snapshot.reportKind], snapshot.currency),
        [
          { label: columns.metric, wide: true },
          { label: periodText(snapshot.current, locale), numeric: true },
          { label: previous ? periodText(previous, locale) : columns.previous, numeric: true },
          { label: columns.change, numeric: true },
        ],
        metrics.map((metric) => {
          const values = snapshot.values[metric.id];
          const { kind } = metric;
          const current = values?.current;
          const before = values?.previous;
          return [
            metric.label,
            figureCell(metricFigure(metric, unit, current), locale),
            figureCell(metricFigure(metric, unit, before), locale),
            formatDifference(
              kind === "amount" ? { kind, unit, current, previous: before } : { kind, current, previous: before },
              locale,
            ).text,
          ];
        }),
      )];
    }
    case "statement_chart": {
      const { snapshot } = item;
      return [table(
        titled(labels.reports[snapshot.reportKind], snapshot.currency),
        [
          { label: columns.metric, wide: true },
          ...snapshot.periods.map((period) => ({ label: periodText(period, locale), numeric: true })),
        ],
        snapshot.metrics.map((metric) => [
          metric.label,
          ...snapshot.periods.map((period) => figureCell(metricFigure(metric, snapshot.unit, period.metrics[metric.id]), locale)),
        ]),
      )];
    }
    case "price_chart":
      return [table(
        titled(item.snapshot.currency),
        [{ label: columns.date }, { label: columns.close, numeric: true }],
        item.snapshot.points.map(([date, close]) => [date, figureCell({ kind: "per_share", value: close }, locale)]),
      )];
    case "price_trend":
      return [table(
        titled(item.snapshot.currency),
        [
          { label: columns.date },
          ...[columns.open, columns.high, columns.low, columns.close, columns.volume].map((label) => ({ label, numeric: true })),
        ],
        item.snapshot.bars.map((bar) => [
          bar.date,
          figureCell({ kind: "per_share", value: bar.open }, locale),
          figureCell({ kind: "per_share", value: bar.high }, locale),
          figureCell({ kind: "per_share", value: bar.low }, locale),
          figureCell({ kind: "per_share", value: bar.close }, locale),
          figureCell({ kind: "count", value: bar.volume }, locale),
        ]),
      )];
    case "relative_trend": {
      const { dates, series } = item.snapshot;
      return [table(
        // `dates` has at least two entries (D7.4).
        titled(labels.changeSince(dates[0]!)),
        [
          { label: columns.date },
          ...series.map(({ name, role }) => ({ label: role === "benchmark" ? labels.qualified(name, labels.benchmark) : name, numeric: true })),
        ],
        dates.map((date, index) => [date, ...series.map(({ values }) => relativeChange(values, index, locale).text)]),
      )];
    }
    case "financial_trend":
      return [table(
        titled(item.snapshot.currency),
        [{ label: columns.periodEnd }, { label: columns.revenue, numeric: true }, { label: columns.parentNetIncome, numeric: true }],
        item.snapshot.periods.map((period) => [
          period.periodEnd,
          figureCell({ kind: "amount", unit: "one", value: period.revenue }, locale),
          figureCell({ kind: "amount", unit: "one", value: period.parentNetIncome }, locale),
        ]),
      )];
    case "shareholding": {
      const { holders, totalHolders, freeFloatPercent } = item.snapshot;
      return [
        table(
          title,
          [{ label: columns.holder, wide: true }, { label: columns.heldPercent, numeric: true }, { label: columns.heldShares, numeric: true }],
          holders.map((holder) => [
            holder.name,
            figureCell({ kind: "percent", value: holder.heldPercent }, locale),
            figureCell({ kind: "count", value: holder.heldShares }, locale),
          ]),
        ),
        table(
          titled(labels.summary),
          [{ label: columns.item }, { label: columns.value, numeric: true }],
          [
            [labels.totalHolders, figureCell({ kind: "count", value: totalHolders }, locale)],
            ...(freeFloatPercent === undefined ? [] : [[labels.freeFloat, figureCell({ kind: "percent", value: freeFloatPercent }, locale)]]),
          ],
        ),
      ];
    }
    case "peer_comparison": {
      const { snapshot } = item;
      // A metric read in a currency has one currency for every company (D7.4).
      const currency = snapshot.companies[0]?.currency;
      return [table(
        title,
        [
          { label: columns.company, wide: true },
          ...snapshot.metrics.map((metric) => ({
            label: currency !== undefined && inCurrency(metric) ? labels.qualified(metric.label, currency) : metric.label,
            numeric: true,
          })),
        ],
        snapshot.companies.map(({ code, name }) => [
          code === snapshot.subject ? labels.qualified(`${code} · ${name}`, labels.subject) : `${code} · ${name}`,
          ...snapshot.metrics.map((metric) => figureCell(metricFigure(metric, snapshot.unit, snapshot.values[metric.id]?.[code]), locale)),
        ]),
      )];
    }
    case "metric_table":
      return [metricTableModel(item, locale)];
    case "event_timeline":
      return [table(
        title,
        [{ label: columns.date }, { label: columns.type }, { label: columns.event, wide: true }, { label: columns.terms, wide: true }],
        item.snapshot.events.map((event) => [event.date, labels.events[event.type], event.title, event.terms ?? NO_VALUE]),
      )];
    case "change_list":
      return [table(
        title,
        [{ label: columns.code }, { label: columns.name, wide: true }, { label: columns.change, numeric: true }, { label: columns.note, wide: true }],
        item.snapshot.items.map((entry) => [entry.code, entry.name, formatPercentChange(entry.changePercent).text, entry.note]),
      )];
    case "kpi_strip": {
      const { unit, currency } = item.snapshot;
      return [table(
        currency === undefined ? title : titled(currency),
        [{ label: columns.metric, wide: true }, { label: columns.value, numeric: true }, { label: columns.change, numeric: true }, { label: columns.versus }],
        item.snapshot.items.map((kpi) => [
          kpi.label,
          figureCell(kpiFigure(kpi, unit), locale),
          kpiChange(kpi, unit, locale)?.text ?? NO_VALUE,
          kpi.change?.vs ?? NO_VALUE,
        ]),
      )];
    }
    case "valuation_sensitivity": {
      const { snapshot } = item;
      const { rows, columns: across, values, reference } = snapshot;
      const header = [
        { label: labels.at(rows.label, across.label), wide: true },
        ...across.values.map((value) => ({ label: axisText(across, value, locale), numeric: true })),
      ];
      const grid = (cell: (value: number | null) => DataCellInput) =>
        rows.values.map((rowValue, row): DataCellInput[] => [
          figureCell(metricFigure(rows, undefined, rowValue), locale),
          ...across.values.map((_, column) => {
            const shown = cell(values[row]?.[column] ?? null);
            if (!isBaseCell(snapshot, row, column)) return shown;
            const text = typeof shown === "string" ? shown : shown.text;
            // A missing base value stays blank, so the Data table reads it as No value; the card still marks the base cell.
            return text === NO_VALUE ? shown : labels.qualified(text, labels.baseCase);
          }),
        ]);
      const tables = [table(titled(...[snapshot.metric.label, snapshot.currency].filter((part) => part !== undefined)), header, grid((value) => figureCell(metricFigure(snapshot.metric, snapshot.unit, value), locale)))];
      if (reference !== undefined) {
        tables.push(table(
          titled(labels.against(columns.change, `${reference.label} ${cellText(snapshot, reference.value, locale)}`)),
          header,
          grid((value) => referenceChange(value, reference)!.text),
        ));
      }
      return tables;
    }
  }
}

/**
 * The gaps that make a finance item `degraded`, for its notice line (ADR-053 D7.2). A price_trend counts the null open,
 * high, low and volume fields.
 */
export function financeMissingValues(item: FinanceItem): number {
  const missing = (values: readonly (number | null)[]) => values.filter((value) => value === null).length;
  switch (item.component) {
    case "price_trend":
      return missing(item.snapshot.bars.flatMap((bar) => [bar.open, bar.high, bar.low, bar.volume]));
    case "relative_trend":
      return missing(item.snapshot.series.flatMap((series) => series.values));
    case "financial_trend":
      return missing(item.snapshot.periods.flatMap((period) => [period.revenue, period.parentNetIncome]));
    default:
      return 0;
  }
}
