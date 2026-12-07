import { signal, Text, View } from "nsh";
import { Bar, Grid, Line, Plot, PlotAxis } from "nsh/base/plot";
import { KLine, type KLineIndicator, type KLineOverlay } from "nsh-kline";
import type { RoleLocale } from "../../../../../src/host/conversation/catalog.ts";
import type { FinanceSnapshotMap } from "../../../../../src/widgets/spec.ts";
import { noValueLabel } from "../noValue.ts";
import { currencyText, metricFigure, percentText, periodText, priceText, rebased, relativeChange } from "./data.ts";
import { formatFigure } from "./format.ts";
import { LABELS } from "./labels.ts";
import {
  Button, cn, DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuLabel, DropdownMenuSeparator, Icon,
} from "../../../ui/index.ts";
import { type PriceConvention, type PriceDirection, priceClass, priceMarkClass } from "../../../components/index.ts";

type ChartProps<K extends keyof FinanceSnapshotMap> = {
  snapshot: FinanceSnapshotMap[K];
  /** What screen readers say of the chart. */
  label: string;
  locale: RoleLocale;
  convention?: PriceConvention;
};

const tick = (...extra: string[]): string => cn("text-xs", "tabular-nums text-muted-foreground", ...extra);
/** One color per series, in order: the five chart tokens, then the foreground. A chart has at most six series (D6); the report print draws with the same list. */
export const SERIES = ["chart-1", "chart-2", "chart-3", "chart-4", "chart-5", "foreground"] as const;
const stroke = (index: number) => `stroke-${SERIES[index % SERIES.length]}`;
const swatch = (index: number) => `bg-${SERIES[index % SERIES.length]}`;
const fill = (index: number) => `fill-${SERIES[index % SERIES.length]}`;
const DASH = { strokeDasharray: "4 3" };

interface Point {
  readonly i: number;
  readonly v: number;
}

/** The runs of values between nulls. A `Line` joins the points around a null row, so each run is a line of its own (Q17). */
function runs(values: readonly (number | null)[]): Point[][] {
  const found: Point[][] = [];
  let run: Point[] = [];
  values.forEach((v, i) => {
    if (v !== null) {
      run.push({ i, v });
      return;
    }
    if (run.length > 0) found.push(run);
    run = [];
  });
  if (run.length > 0) found.push(run);
  return found;
}

/** A series with gaps on a linear x scale of row indices. A run of one point shows as a dot. */
function GappedLine(props: { values: readonly (number | null)[]; color: number; dashed?: boolean }) {
  return (
    <>
      {runs(props.values).map((run) => (
        <Line
          data={run}
          x="i"
          y="v"
          curve="linear"
          dot={run.length === 1}
          dotClass={cn("size-1.5 rounded-full", swatch(props.color))}
          class={cn(stroke(props.color), "stroke-2")}
          style={props.dashed ? DASH : undefined}
        />
      ))}
    </>
  );
}

export interface LegendEntry {
  readonly label: string;
  readonly color: number;
  readonly dashed?: boolean;
  /** A delta beside the label, with its symbol and sign. */
  readonly delta?: { readonly text: string; readonly class: string };
}

/** The series of a chart by name: no series depends on its color alone. */
export function Legend(props: { entries: readonly LegendEntry[] }) {
  return (
    <View class="flex-row flex-wrap gap-x-3 gap-y-1">
      {props.entries.map((entry) => (
        <View class="flex-row items-center gap-1">
          <View class="flex-row gap-0.5">
            <View class={cn("h-0.5 rounded-full", entry.dashed ? "w-1" : "w-3", swatch(entry.color))} />
            {entry.dashed ? <View class={cn("h-0.5 w-1 rounded-full", swatch(entry.color))} /> : null}
          </View>
          <Text class="text-xs text-muted-foreground">{entry.label}</Text>
          {entry.delta ? (
            <Text accessibilityLabel={noValueLabel(entry.delta.text)} class={cn("text-xs", "tabular-nums", entry.delta.class)}>
              {entry.delta.text}
            </Text>
          ) : null}
        </View>
      ))}
    </View>
  );
}

/** The x axis of a chart over dates: the first and the last. */
function DateAxis(props: { dates: readonly string[] }) {
  return (
    <PlotAxis
      tickValues={[0, props.dates.length - 1]}
      format={(index) => props.dates[index] ?? ""}
      labelClass={tick("pt-2")}
    />
  );
}

/** What the axis numbers are in: the currency, and for a statement its report. */
function Caption(props: { text: string }) {
  return <Text class="text-xs text-muted-foreground">{props.text}</Text>;
}

export function PriceChart(props: ChartProps<"price_chart">) {
  const rows = () => props.snapshot.points.map(([date, close]) => ({ date, close }));
  return (
    <View class="gap-2">
      <Caption text={props.snapshot.currency} />
      <Plot data={rows()} y="close" interactive={false} accessibilityLabel={props.label} class="mr-14 mb-6 h-40">
        <Grid ticks={4} class="stroke-border" />
        <Line curve="linear" class="stroke-chart-1 stroke-2" />
        <PlotAxis placement="right" ticks={4} format={(value) => priceText(value, props.locale)} labelClass={tick("pl-2")} />
        <DateAxis dates={rows().map((row) => row.date)} />
      </Plot>
    </View>
  );
}

const OVERLAYS = ["ma", "ema", "boll", "none"] as const satisfies readonly KLineOverlay[];
const PANES = ["macd", "rsi", "kdj", "none"] as const satisfies readonly KLineIndicator[];

/**
 * Candles, volume and indicators, drawn by nsh-kline from the snapshot's OHLCV (ADR-061). The Bot's props pick the first
 * indicators; the menu at the top right lets the reader switch the main chart's overlay and the lower pane. A new rev
 * remounts the body, so the Bot's choice wins again then. A day without open, high or low draws only its close
 * (ADR-053 D7.4); a day without volume has no volume bar.
 */
export function PriceTrendChart(props: ChartProps<"price_trend"> & { overlay?: KLineOverlay; indicator?: KLineIndicator }) {
  const mark = (direction: PriceDirection) => priceMarkClass(direction, props.locale, props.convention);
  const words = () => LABELS[props.locale].indicators;
  const overlay = signal<KLineOverlay>(props.overlay ?? "ma");
  const pane = signal<KLineIndicator>(props.indicator ?? "none");
  /** What is drawn now: "MA · MACD", or empty when both are off. */
  const drawn = () => [overlay(), pane()].filter((key) => key !== "none").map((key) => key.toUpperCase()).join(" · ");
  /** The button shows what is drawn, or the menu's name when nothing is. */
  const summary = () => drawn() || words().menu;
  return (
    <View class="gap-1">
      <View class="flex-row items-center justify-between gap-2">
        <Caption text={props.snapshot.currency} />
        <DropdownMenu
          testID="kline-indicators"
          align="end"
          trigger={
            <Button
              variant="ghost"
              size="sm"
              testID="kline-indicators-button"
              accessibilityLabel={`${words().menu}: ${drawn() || words().none}`}
              class="h-7 gap-1 px-2"
            >
              <Text class="text-xs tabular-nums text-muted-foreground">{summary()}</Text>
              <Icon name="chevron-down" class="size-3.5 text-muted-foreground" />
            </Button>
          }
        >
          <DropdownMenuLabel>{words().main}</DropdownMenuLabel>
          {OVERLAYS.map((key) => (
            <DropdownMenuCheckboxItem
              testID={`kline-overlay-${key}`}
              indicator="radio"
              checked={overlay() === key}
              onSelect={() => overlay.set(key)}
            >
              {words()[key]}
            </DropdownMenuCheckboxItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuLabel>{words().pane}</DropdownMenuLabel>
          {PANES.map((key) => (
            <DropdownMenuCheckboxItem
              testID={`kline-pane-${key}`}
              indicator="radio"
              checked={pane() === key}
              onSelect={() => pane.set(key)}
            >
              {words()[key]}
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenu>
      </View>
      <KLine
        data={props.snapshot.bars}
        overlay={overlay()}
        indicator={pane()}
        upClass={mark("up")}
        downClass={mark("down")}
        flatClass={mark("flat")}
        seriesClasses={SERIES.map((_, index) => stroke(index))}
        gridClass="stroke-border"
        crosshairClass="stroke-muted-foreground"
        labelClass={tick()}
        tagClass="rounded-sm bg-muted px-1"
        accessibilityLabel={props.label}
        class="h-84"
      />
    </View>
  );
}

/** Each series as its change since the first date, the benchmark dashed, a missing value left as a gap. */
export function RelativeTrendChart(props: ChartProps<"relative_trend">) {
  const labels = () => LABELS[props.locale];
  const changes = (values: readonly (number | null)[]) => values.map((_, index) => rebased(values, index).value);
  const last = () => props.snapshot.dates.length - 1;
  return (
    <View class="gap-2">
      <Legend
        entries={props.snapshot.series.map(({ name, role, values }, index) => {
          const delta = relativeChange(values, last(), props.locale);
          return {
            label: role === "benchmark" ? labels().qualified(name, labels().benchmark) : name,
            color: index,
            dashed: role === "benchmark",
            delta: {
              text: delta.text,
              class: delta.direction ? priceClass(delta.direction, props.locale, props.convention) : "text-muted-foreground",
            },
          };
        })}
      />
      <Plot
        data={props.snapshot.dates.map((_, i) => ({ i }))}
        xScale={{ type: "linear", domain: [0, last()] }}
        interactive={false}
        accessibilityLabel={props.label}
        class="mr-14 mb-6 h-36"
      >
        <Grid ticks={4} class="stroke-border" />
        <Grid y={[0]} class="stroke-muted-foreground" />
        {props.snapshot.series.map(({ role, values }, index) => (
          <GappedLine values={changes(values)} color={index} dashed={role === "benchmark"} />
        ))}
        <PlotAxis placement="right" ticks={4} format={(value) => percentText(value, props.locale)} labelClass={tick("pl-2")} />
        <DateAxis dates={props.snapshot.dates} />
      </Plot>
    </View>
  );
}

/** Revenue and net income side by side per period. A negative value grows down; a missing one has no bar. */
export function FinancialTrendChart(props: ChartProps<"financial_trend">) {
  const columns = () => LABELS[props.locale].columns;
  return (
    <View class="gap-2">
      <Caption text={props.snapshot.currency} />
      <Legend entries={[{ label: columns().revenue, color: 0 }, { label: columns().parentNetIncome, color: 1 }]} />
      <Plot
        data={props.snapshot.periods}
        xScale={{ type: "band", paddingInner: 0.3, paddingOuter: 0.15, groupPadding: 0.1, maxBandWidth: 64 }}
        interactive={false}
        accessibilityLabel={props.label}
        class="mr-16 mb-6 h-36"
      >
        <Grid ticks={4} class="stroke-border" />
        <Grid y={[0]} class="stroke-muted-foreground" />
        <Bar value="revenue" class="fill-chart-1" />
        <Bar value="parentNetIncome" class="fill-chart-2" />
        <PlotAxis placement="right" ticks={4} format={(value) => currencyText(value, props.locale)} labelClass={tick("pl-2")} />
        <DateAxis dates={props.snapshot.periods.map((period) => period.periodEnd)} />
      </Plot>
    </View>
  );
}

/** Points per statement line: the bands of the bars and the rows of the labels beside them have this height. */
const LINE_HEIGHT = 32;
/** The current period in the first chart color, the comparison period muted. */
const periodColor = (index: number) => (index === 0 ? 0 : 4);

/** Bars across: `periods[0]` is the upper bar of each line and `periods[1]` the one below it (D7.4). */
export function StatementChart(props: ChartProps<"statement_chart">) {
  const rows = () =>
    props.snapshot.metrics.map((metric) => {
      const [current, previous] = props.snapshot.periods.map((period) => period.metrics[metric.id] ?? null);
      const text = (value: number | null | undefined) =>
        formatFigure(metricFigure(metric, props.snapshot.unit, value), props.locale);
      return { label: metric.label, p0: current ?? null, p1: previous ?? null, t0: text(current), t1: text(previous) };
    });
  return (
    <View class="gap-2">
      <Caption text={`${LABELS[props.locale].reports[props.snapshot.reportKind]} · ${props.snapshot.currency}`} />
      <Legend
        entries={props.snapshot.periods.map((period, index) => ({ label: periodText(period, props.locale), color: periodColor(index) }))}
      />
      <View class="flex-row">
        <View class="w-40 shrink-0">
          {rows().map((row) => (
            <View class="justify-center pr-2" style={{ height: LINE_HEIGHT }}>
              <Text class="text-xs text-foreground truncate">{row.label}</Text>
            </View>
          ))}
        </View>
        <Plot
          data={rows()}
          yScale={{ type: "band", paddingInner: 0.2, groupPadding: 0.1 }}
          interactive={false}
          accessibilityLabel={props.label}
          class="flex-1 mr-16"
          style={{ height: rows().length * LINE_HEIGHT }}
        >
          <Grid x={[0]} class="stroke-muted-foreground" />
          {props.snapshot.periods.map((_, index) => (
            <Bar
              value={index === 0 ? "p0" : "p1"}
              label={index === 0 ? "t0" : "t1"}
              labelClass={tick("px-1")}
              class={fill(periodColor(index))}
            />
          ))}
        </Plot>
      </View>
    </View>
  );
}

/** One bar chart per metric across the companies, the subject in its own color and marked on its axis label. */
export function PeerComparisonChart(props: ChartProps<"peer_comparison">) {
  const labels = () => LABELS[props.locale];
  // A metric read in a currency has one currency for every company (D7.4).
  const currency = () => props.snapshot.companies[0]?.currency;
  return (
    <View class="gap-3">
      {props.snapshot.metrics.map((metric) => {
        const rows = props.snapshot.companies.map(({ code }) => {
          const value = props.snapshot.values[metric.id]?.[code] ?? null;
          const subject = code === props.snapshot.subject;
          return {
            code: subject ? `★ ${code}` : code,
            subject: subject ? value : null,
            peer: subject ? null : value,
            text: formatFigure(metricFigure(metric, props.snapshot.unit, value), props.locale),
          };
        });
        const heading = () => {
          const unit = currency();
          return unit !== undefined && (metric.kind === "amount" || metric.kind === "per_share")
            ? labels().qualified(metric.label, unit)
            : metric.label;
        };
        return (
          <View class="gap-1">
            <Text class="text-xs font-medium text-foreground">{heading()}</Text>
            <Plot
              data={rows}
              xScale={{ type: "band", paddingInner: 0.3, paddingOuter: 0.15, maxBandWidth: 48 }}
              interactive={false}
              accessibilityLabel={`${props.label} · ${metric.label}`}
              class="mt-4 mb-6 h-16"
            >
              <Grid y={[0]} class="stroke-muted-foreground" />
              <Bar value="subject" stack="company" label="text" labelClass={tick("pb-1")} class="fill-chart-1" />
              <Bar value="peer" stack="company" label="text" labelClass={tick("pb-1")} class="fill-muted-foreground/40" />
              <PlotAxis format={(index) => rows[index]?.code ?? ""} labelClass={tick("pt-2")} />
            </Plot>
          </View>
        );
      })}
    </View>
  );
}
