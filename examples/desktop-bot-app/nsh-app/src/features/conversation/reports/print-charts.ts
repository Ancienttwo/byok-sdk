import type { RoleLocale } from "../../../../../src/host/conversation/catalog.ts";
import type { FinanceSnapshotMap } from "../../../../../src/widgets/spec.ts";
import { appLocale, priceConventionOverride } from "../../../i18n.ts";
import { priceClass, type PriceDirection } from "../../../components/price.ts";
import { SERIES } from "../finance/charts.tsx";
import { countText, currencyText, metricFigure, percentText, periodText, priceText, rebased, relativeChange } from "../finance/data.ts";
import { formatFigure } from "../finance/format.ts";
import { LABELS } from "../finance/labels.ts";
import type { BlockItem } from "./model.ts";

const ESCAPES: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** Text as HTML or SVG text or attribute value: nothing a model writes becomes markup. */
export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => ESCAPES[char]!);

/**
 * The chart of a ready block as static inline SVG for the print document (ADR-056 D18), or blank for a block that is
 * not a chart. NSH cannot capture its own drawing, so this draws the on-screen chart (`finance/charts.tsx`) a second
 * time: the values and their text come from the same `finance/data.ts` helpers, and only the geometry is drawn here.
 * Colors are the paper's light tokens, read through `var(--…)`; up and down follow the reader's price convention. The
 * `price_trend` indicators are computed by nsh-kline in Rust, so paper shows its candles and volume only.
 */
export function chartHtml(item: BlockItem, label: string): string {
  const locale = appLocale();
  switch (item.component) {
    case "price_chart":
      return priceChart(item.snapshot, label, locale);
    case "price_trend":
      return priceTrend(item.snapshot, label, locale);
    case "relative_trend":
      return relativeTrend(item.snapshot, label, locale);
    case "financial_trend":
      return financialTrend(item.snapshot, label, locale);
    case "statement_chart":
      return statementChart(item.snapshot, label, locale);
    case "peer_comparison":
      return peerComparison(item.snapshot, label, locale);
    default:
      return "";
  }
}

/** Drawing units: the print body's content width, so one unit is one CSS pixel on screen. */
const WIDTH = 712;
/** The right-hand column of the value axis, as the screen's `mr-14`/`mr-16`. */
const AXIS = 64;
const PLOT = WIDTH - AXIS;
/** Room under a plot for its dates. */
const DATES = 20;
const series = (index: number) => `var(--${SERIES[index % SERIES.length]})`;
const DASH = "4 3";

/** A coordinate with two decimals, enough at print resolution. */
const at = (value: number) => Number(value.toFixed(2));

/** The CSS color of a price move under the reader's convention: the token `priceClass` names. */
const priceColor = (direction: PriceDirection, locale: RoleLocale) =>
  `var(--${priceClass(direction, locale, priceConventionOverride()).replace(/^text-/, "")})`;

interface Scale {
  /** The tick values, lowest first; the first and the last are the domain's ends. */
  readonly ticks: readonly number[];
  /** The coordinate of a value: the lowest tick at `from`, the highest at `to`. */
  readonly map: (value: number) => number;
}

/**
 * About `count` round ticks spanning `values` (a step of 1, 2 or 5 times a power of ten), and the linear scale over
 * them. `zero` keeps 0 in the domain, for bars and changes. Arithmetic runs on halves, so any two finite values have a
 * finite difference; when round ticks would leave the finite range or collapse into one value, the domain is the data's
 * own `[low, high]` with those two ticks.
 */
function scale(values: readonly number[], from: number, to: number, zero = false, count = 4): Scale {
  let low = Math.min(...values, ...(zero ? [0] : []));
  let high = Math.max(...values, ...(zero ? [0] : []));
  if (low === high) {
    const pad = Math.abs(low) * 0.05;
    [low, high] = pad > 0 && low - pad < low && high + pad > high ? [low - pad, high + pad] : [low - 1, high + 1];
  }
  const rough = ((high / 2 - low / 2) / count) * 2;
  const power = 10 ** Math.floor(Math.log10(rough));
  const error = rough / power;
  const step = (error >= Math.sqrt(50) ? 10 : error >= Math.sqrt(10) ? 5 : error >= Math.SQRT2 ? 2 : 1) * power;
  const first = Math.floor(low / step);
  const round = Array.from({ length: Math.ceil(high / step) - first + 1 }, (_, index) => (first + index) * step);
  const ticks = round.length >= 2 && round.every(Number.isFinite) && round[0]! < round[round.length - 1]! ? round : [low, high];
  const [min, max] = [ticks[0]!, ticks[ticks.length - 1]!];
  return { ticks, map: (value) => at(from + ((value / 2 - min / 2) / (max / 2 - min / 2)) * (to - from)) };
}

/** A tick as its label shows it: twelve significant digits, so `0.1 + 0.2` reads 0.3. */
const tickValue = (tick: number) => Number(tick.toPrecision(12));

/** A value scale up a plot from `top` to `top + height`. */
const vertical = (values: readonly number[], top: number, height: number, zero = false) => scale(values, top + height, top, zero);

const svg = (label: string, height: number, body: string) =>
  `<svg role="img" aria-label="${escapeHtml(label)}" viewBox="0 0 ${WIDTH} ${height}">${body}</svg>`;

const text = (x: number, y: number, content: string, anchor: "start" | "middle" | "end" = "start", style = "") =>
  `<text x="${at(x)}" y="${at(y)}" text-anchor="${anchor}"${style === "" ? "" : ` style="${style}"`}>${escapeHtml(content)}</text>`;

const hLine = (y: number, x1: number, x2: number, color: string) =>
  `<line x1="${at(x1)}" y1="${y}" x2="${at(x2)}" y2="${y}" style="stroke:${color}"/>`;

/** The grid at each tick, its value at the right, and the zero line when asked. */
function valueAxis(scale: Scale, format: (value: number) => string, zero = false): string {
  return [
    ...scale.ticks.map((tick) => hLine(scale.map(tick), 0, PLOT, "var(--border)") + text(PLOT + 6, scale.map(tick) + 3.5, format(tickValue(tick)))),
    zero ? hLine(scale.map(0), 0, PLOT, "var(--muted-foreground)") : "",
  ].join("");
}

/** The first and the last date under a plot, as the screen's date axis; one date when there is one row. */
function dateAxis(dates: readonly string[], y: number): string {
  const last = dates[dates.length - 1]!;
  return text(0, y, dates[0]!) + (dates.length > 1 ? text(PLOT, y, last, "end") : "");
}

/** What the axis numbers are in, as the screen's caption. */
const caption = (content: string) => `<p class="chart-caption">${escapeHtml(content)}</p>`;

interface LegendEntry {
  readonly label: string;
  readonly color: string;
  readonly dashed?: boolean;
  readonly delta?: { readonly text: string; readonly color: string };
}

/** The series by name, a dashed series with a dashed swatch: no series depends on its color alone. */
function legend(entries: readonly LegendEntry[]): string {
  const swatch = (entry: LegendEntry) =>
    `<svg viewBox="0 0 16 4" width="16" height="4" aria-hidden="true"><line x1="0" y1="2" x2="16" y2="2" stroke-width="2" style="stroke:${entry.color}"${
      entry.dashed ? ` stroke-dasharray="${DASH}"` : ""
    }/></svg>`;
  return `<p class="chart-legend">${entries
    .map((entry) => `<span>${swatch(entry)} ${escapeHtml(entry.label)}${
      entry.delta ? ` <span class="num" style="color:${entry.delta.color}">${escapeHtml(entry.delta.text)}</span>` : ""
    }</span>`)
    .join("")}</p>`;
}

const chart = (...parts: string[]) => `<div class="chart">${parts.join("")}</div>`;

/** A line over row indices with a gap at each null; a run of one point is a dot (the screen's `GappedLine`). */
function gappedLine(values: readonly (number | null)[], x: (index: number) => number, y: (value: number) => number, color: string, dashed = false): string {
  const runs: { i: number; v: number }[][] = [[]];
  values.forEach((v, i) => (v === null ? runs.push([]) : runs[runs.length - 1]!.push({ i, v })));
  return runs
    .filter((run) => run.length > 0)
    .map((run) =>
      run.length === 1
        ? `<circle cx="${at(x(run[0]!.i))}" cy="${y(run[0]!.v)}" r="2" style="fill:${color}"/>`
        : `<path d="${run.map(({ i, v }, index) => `${index === 0 ? "M" : "L"}${at(x(i))} ${y(v)}`).join("")}" fill="none" stroke-width="1.5" style="stroke:${color}"${
            dashed ? ` stroke-dasharray="${DASH}"` : ""
          }/>`,
    )
    .join("");
}

/** The x of row `index` of `count` across the plot, first at the left edge and last at the right. */
const across = (count: number) => (index: number) => (count === 1 ? PLOT / 2 : (index / (count - 1)) * PLOT);

const LINE_TOP = 6;
const LINE_HEIGHT = 140;

function priceChart(snapshot: FinanceSnapshotMap["price_chart"], label: string, locale: RoleLocale): string {
  const closes = snapshot.points.map(([, close]) => close);
  const y = vertical(closes, LINE_TOP, LINE_HEIGHT);
  const bottom = LINE_TOP + LINE_HEIGHT;
  return chart(
    caption(snapshot.currency),
    legend([{ label: LABELS[locale].columns.close, color: series(0) }]),
    svg(label, bottom + DATES, [
      valueAxis(y, (value) => priceText(value, locale)),
      gappedLine(closes, across(closes.length), y.map, series(0)),
      dateAxis(snapshot.points.map(([date]) => date), bottom + 14),
    ].join("")),
  );
}

function relativeTrend(snapshot: FinanceSnapshotMap["relative_trend"], label: string, locale: RoleLocale): string {
  const labels = LABELS[locale];
  const last = snapshot.dates.length - 1;
  const changes = snapshot.series.map(({ values }) => values.map((_, index) => rebased(values, index).value));
  const y = vertical(changes.flat().filter((value): value is number => value !== null), LINE_TOP, LINE_HEIGHT, true);
  const bottom = LINE_TOP + LINE_HEIGHT;
  return chart(
    legend(snapshot.series.map(({ name, role, values }, index) => {
      const delta = relativeChange(values, last, locale);
      return {
        label: role === "benchmark" ? labels.qualified(name, labels.benchmark) : name,
        color: series(index),
        dashed: role === "benchmark",
        delta: { text: delta.text, color: delta.direction ? priceColor(delta.direction, locale) : "var(--muted-foreground)" },
      };
    })),
    svg(label, bottom + DATES, [
      valueAxis(y, (value) => percentText(value, locale), true),
      ...changes.map((values, index) => gappedLine(values, across(snapshot.dates.length), y.map, series(index), snapshot.series[index]!.role === "benchmark")),
      dateAxis(snapshot.dates, bottom + 14),
    ].join("")),
  );
}

/** A bar from zero to its value, up or down; a null has no bar. */
function bar(x: number, width: number, y: Scale, value: number | null, fill: string, opacity = 1): string {
  if (value === null) return "";
  const [from, to] = [y.map(0), y.map(value)];
  const top = Math.min(from, to);
  return `<rect x="${at(x)}" y="${top}" width="${at(width)}" height="${at(Math.max(Math.abs(to - from), 0.5))}" style="fill:${fill}"${
    opacity === 1 ? "" : ` fill-opacity="${opacity}"`
  }/>`;
}

/** The bands of `count` columns across `width`: each band's left edge and its width, at most `max` wide. */
function bands(count: number, width: number, max: number) {
  const step = width / count;
  const band = Math.min(step * 0.7, max);
  return { band, left: (index: number) => index * step + (step - band) / 2 };
}

function financialTrend(snapshot: FinanceSnapshotMap["financial_trend"], label: string, locale: RoleLocale): string {
  const columns = LABELS[locale].columns;
  const { periods } = snapshot;
  const keys = ["revenue", "parentNetIncome"] as const;
  const values = periods.flatMap((period) => keys.map((key) => period[key])).filter((value): value is number => value !== null);
  const y = vertical(values, LINE_TOP, LINE_HEIGHT, true);
  const bottom = LINE_TOP + LINE_HEIGHT;
  const { band, left } = bands(periods.length, PLOT, 2 * 64);
  const gap = band * 0.1;
  const width = (band - gap) / 2;
  return chart(
    caption(snapshot.currency),
    legend([{ label: columns.revenue, color: series(0) }, { label: columns.parentNetIncome, color: series(1) }]),
    svg(label, bottom + DATES, [
      valueAxis(y, (value) => currencyText(value, locale), true),
      ...periods.flatMap((period, index) => keys.map((key, k) => bar(left(index) + k * (width + gap), width, y, period[key], series(k)))),
      text(left(0), bottom + 14, periods[0]!.periodEnd),
      periods.length > 1 ? text(left(periods.length - 1) + band, bottom + 14, periods[periods.length - 1]!.periodEnd, "end") : "",
    ].join("")),
  );
}

/** Points per statement line, as the screen's `LINE_HEIGHT`. */
const STATEMENT_LINE = 32;
/** The width of the statement's line labels, as the screen's `w-40`. */
const STATEMENT_LABELS = 160;
/** The current period in the first chart color, the comparison period in the fifth (the screen's `periodColor`). */
const periodColor = (index: number) => series(index === 0 ? 0 : 4);

/** Bars across, one band per statement line with a bar per period; each bar's value beside its end. */
function statementChart(snapshot: FinanceSnapshotMap["statement_chart"], label: string, locale: RoleLocale): string {
  const { periods, metrics } = snapshot;
  const values = metrics.flatMap((metric) => periods.map((period) => period.metrics[metric.id] ?? null)).filter((value): value is number => value !== null);
  const width = WIDTH - STATEMENT_LABELS - AXIS;
  const xOf = scale(values, STATEMENT_LABELS, STATEMENT_LABELS + width, true).map;
  const height = metrics.length * STATEMENT_LINE;
  const barHeight = ((STATEMENT_LINE * 0.8) - (periods.length - 1) * 2) / periods.length;
  const rows = metrics.map((metric, row) => {
    const top = row * STATEMENT_LINE + STATEMENT_LINE * 0.1;
    // A nested svg clips a long line label at its column, as the screen truncates it.
    const name = `<svg x="0" y="${row * STATEMENT_LINE}" width="${STATEMENT_LABELS - 8}" height="${STATEMENT_LINE}">${text(0, STATEMENT_LINE / 2 + 3.5, metric.label, "start", "fill:var(--foreground)")}</svg>`;
    const drawn = periods.map((period, index) => {
      const value = period.metrics[metric.id] ?? null;
      const y = at(top + index * (barHeight + 2));
      const shown = formatFigure(metricFigure(metric, snapshot.unit, value), locale);
      if (value === null) return text(xOf(0) + 4, y + barHeight / 2 + 3.5, shown);
      const [from, to] = [xOf(0), xOf(value)];
      const rect = `<rect x="${at(Math.min(from, to))}" y="${y}" width="${at(Math.max(Math.abs(to - from), 0.5))}" height="${at(barHeight)}" style="fill:${periodColor(index)}"/>`;
      return rect + text(value < 0 ? to - 4 : to + 4, y + barHeight / 2 + 3.5, shown, value < 0 ? "end" : "start");
    });
    return name + drawn.join("");
  });
  const zero = `<line x1="${at(xOf(0))}" y1="0" x2="${at(xOf(0))}" y2="${height}" style="stroke:var(--muted-foreground)"/>`;
  return chart(
    caption(`${LABELS[locale].reports[snapshot.reportKind]} · ${snapshot.currency}`),
    legend(periods.map((period, index) => ({ label: periodText(period, locale), color: periodColor(index) }))),
    svg(label, height, zero + rows.join("")),
  );
}

const PEER_TOP = 16;
const PEER_HEIGHT = 64;

/** One bar chart per metric across the companies: the subject in the first chart color and starred, the peers muted. */
function peerComparison(snapshot: FinanceSnapshotMap["peer_comparison"], label: string, locale: RoleLocale): string {
  const labels = LABELS[locale];
  // A metric read in a currency has one currency for every company (D7.4).
  const currency = snapshot.companies[0]?.currency;
  const { band, left } = bands(snapshot.companies.length, WIDTH, 48);
  const charts = snapshot.metrics.map((metric) => {
    const values = snapshot.companies.map(({ code }) => snapshot.values[metric.id]?.[code] ?? null);
    const y = vertical(values.filter((value): value is number => value !== null), PEER_TOP, PEER_HEIGHT, true);
    const bottom = PEER_TOP + PEER_HEIGHT;
    const heading = currency !== undefined && (metric.kind === "amount" || metric.kind === "per_share") ? labels.qualified(metric.label, currency) : metric.label;
    const columns = snapshot.companies.map(({ code }, index) => {
      const value = values[index]!;
      const subject = code === snapshot.subject;
      const center = left(index) + band / 2;
      const shown = formatFigure(metricFigure(metric, snapshot.unit, value), locale);
      // A value's label sits above its bar's top; a negative or missing value's sits above the zero line, so no label
      // reaches the company codes under the plot.
      const valueY = (value === null || value < 0 ? y.map(0) : y.map(value)) - 4;
      return [
        bar(left(index), band, y, value, subject ? series(0) : "var(--muted-foreground)", subject ? 1 : 0.4),
        text(center, valueY, shown, "middle"),
        text(center, bottom + 14, subject ? `★ ${code}` : code, "middle", subject ? "fill:var(--foreground)" : ""),
      ].join("");
    });
    const zero = `<line x1="0" y1="${y.map(0)}" x2="${WIDTH}" y2="${y.map(0)}" style="stroke:var(--muted-foreground)"/>`;
    return `<p class="chart-heading">${escapeHtml(heading)}</p>${svg(`${label} · ${metric.label}`, bottom + DATES, zero + columns.join(""))}`;
  });
  return chart(...charts);
}

/** The candle pane, the room for the volume pane's name, and the volume pane under them. */
const KLINE_MAIN = 180;
const KLINE_GAP = 18;
const KLINE_VOLUME = 48;

/**
 * Candles and volume, as nsh-kline draws them: a session's move is open to close (up, down, or flat in the foreground);
 * a session without open, high or low draws its close only, and one without volume has no volume bar.
 */
function priceTrend(snapshot: FinanceSnapshotMap["price_trend"], label: string, locale: RoleLocale): string {
  const { bars } = snapshot;
  // A session with open, high and low is a candle; any one missing leaves its close only, with no direction.
  const complete = (bar: (typeof bars)[number]) => bar.open !== null && bar.high !== null && bar.low !== null;
  const prices = bars.flatMap((bar) => (complete(bar) ? [bar.open!, bar.high!, bar.low!, bar.close] : [bar.close]));
  const y = vertical(prices, LINE_TOP, KLINE_MAIN);
  const volumeTop = LINE_TOP + KLINE_MAIN + KLINE_GAP;
  const volumes = bars.map((bar) => bar.volume).filter((value): value is number => value !== null);
  const maxVolume = Math.max(0, ...volumes);
  const volumeY = (value: number) => at(volumeTop + KLINE_VOLUME - (maxVolume === 0 ? 0 : (value / maxVolume) * KLINE_VOLUME));
  const step = PLOT / bars.length;
  const width = Math.max(1, step * 0.7);
  const marks = bars.map((bar, index) => {
    const candle = complete(bar);
    const direction: PriceDirection = !candle ? "flat" : bar.close > bar.open! ? "up" : bar.close < bar.open! ? "down" : "flat";
    const color = priceColor(direction, locale);
    const center = at(index * step + step / 2);
    const wick = candle ? `<line x1="${center}" y1="${y.map(bar.high!)}" x2="${center}" y2="${y.map(bar.low!)}" style="stroke:${color}"/>` : "";
    const [from, to] = [y.map(candle ? bar.open! : bar.close), y.map(bar.close)];
    // A flat body or a close tick is 1 unit tall, centred on its value.
    const tall = Math.abs(to - from);
    const body = `<rect x="${at(center - width / 2)}" y="${at(tall < 1 ? Math.min(from, to) - 0.5 : Math.min(from, to))}" width="${at(width)}" height="${at(Math.max(tall, 1))}" style="fill:${color}"/>`;
    const volume = bar.volume === null
      ? ""
      : `<rect x="${at(center - width / 2)}" y="${volumeY(bar.volume)}" width="${at(width)}" height="${at(Math.max(volumeTop + KLINE_VOLUME - volumeY(bar.volume), 1))}" style="fill:${color}" fill-opacity="0.5"/>`;
    return wick + body + volume;
  });
  const bottom = volumeTop + KLINE_VOLUME;
  return chart(
    caption(snapshot.currency),
    svg(label, bottom + DATES, [
      valueAxis(y, (value) => priceText(value, locale)),
      hLine(bottom, 0, PLOT, "var(--border)"),
      text(0, volumeTop - 4, LABELS[locale].columns.volume),
      text(PLOT + 6, volumeTop + 8, countText(maxVolume, locale)),
      ...marks,
      dateAxis(bars.map((bar) => bar.date), bottom + 14),
    ].join("")),
  );
}
