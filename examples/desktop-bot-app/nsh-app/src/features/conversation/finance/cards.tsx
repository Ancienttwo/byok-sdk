import { Canvas, Text, token, View } from "nsh";
import type { RoleLocale } from "../../../../../src/host/conversation/catalog.ts";
import type { FinanceSnapshotMap } from "../../../../../src/widgets/spec.ts";
import type { FinanceItem } from "../../../../../src/widgets/types.ts";
import { formatNumber } from "../../../i18n.ts";
import { DataTable } from "../widgets/DataTable.tsx";
import { LinkRow } from "../widgets/LinkRow.tsx";
import { noValueLabel, NO_VALUE } from "../noValue.ts";
import {
  axisText, cellText, countText, isBaseCell, kpiChange, kpiFigure, metricFigure, metricTableModel, percentText, periodText,
  referenceChange,
} from "./data.ts";
import { formatDifference, formatFigure, formatPercentChange, type Delta } from "./format.ts";
import { LABELS } from "./labels.ts";
import { Badge, Button, Card, cn } from "../../../ui/index.ts";
import { type PriceConvention, priceClass } from "../../../components/index.ts";

type CardProps<K extends keyof FinanceSnapshotMap> = {
  item: Extract<FinanceItem, { component: K }>;
  locale: RoleLocale;
  convention?: PriceConvention;
};

/** A delta's color follows the price convention; its symbol and sign say the same without color. */
function DeltaText(props: { delta: Delta; locale: RoleLocale; convention?: PriceConvention; class?: string }) {
  const color = () => (props.delta.direction ? priceClass(props.delta.direction, props.locale, props.convention) : "text-muted-foreground");
  return (
    <Text accessibilityLabel={noValueLabel(props.delta.text)} class={cn("tabular-nums", color(), props.class)}>
      {props.delta.text}
    </Text>
  );
}

/** One tile per metric that the props pick, in their order, with its label as the data tool wrote it (Q9). */
export function MetricCompareCard(props: CardProps<"metric_compare">) {
  const labels = () => LABELS[props.locale];
  const snapshot = () => props.item.snapshot;
  const metrics = () => props.item.props.metrics.flatMap((id) => snapshot().metrics.filter((metric) => metric.id === id));
  const heading = () => {
    const { reportKind, current, previous } = snapshot();
    return [labels().reports[reportKind], periodText(current, props.locale), previous && periodText(previous, props.locale), snapshot().currency]
      .filter(Boolean)
      .join(" · ");
  };
  return (
    <View class="gap-2">
      <Text class="text-xs text-muted-foreground">{heading()}</Text>
      <View class="flex-row flex-wrap gap-2">
        {metrics().map((metric) => {
          const { unit, previous } = snapshot();
          const values = snapshot().values[metric.id];
          const current = values?.current;
          const before = values?.previous;
          const { kind } = metric;
          const delta = formatDifference(
            kind === "amount" ? { kind, unit, current, previous: before } : { kind, current, previous: before },
            props.locale,
          );
          const earlier = formatFigure(metricFigure(metric, unit, before), props.locale);
          const figure = formatFigure(metricFigure(metric, unit, current), props.locale);
          const period = previous ? periodText(previous, props.locale) : labels().columns.previous;
          return (
            <Card size="xs" variant="muted" class="min-w-32 flex-1 items-start gap-1">
              <Text class="text-xs text-muted-foreground">{metric.label}</Text>
              <Text accessibilityLabel={noValueLabel(figure)} class="text-lg font-semibold text-foreground tabular-nums">
                {figure}
              </Text>
              <Text
                accessibilityLabel={earlier === NO_VALUE ? labels().labelled(period, noValueLabel(earlier)!) : undefined}
                class="text-xs text-muted-foreground tabular-nums"
              >
                {labels().labelled(period, earlier)}
              </Text>
              <DeltaText delta={delta} locale={props.locale} convention={props.convention} class={"text-xs"} />
            </Card>
          );
        })}
      </View>
    </View>
  );
}

export function ShareholdingCard(props: CardProps<"shareholding">) {
  const labels = () => LABELS[props.locale];
  const summary = () => {
    const { totalHolders, freeFloatPercent } = props.item.snapshot;
    return [
      `${labels().totalHolders}: ${countText(totalHolders, props.locale)}`,
      freeFloatPercent === undefined ? "" : `${labels().freeFloat}: ${percentText(freeFloatPercent, props.locale)}`,
    ].filter(Boolean).join(" · ");
  };
  return (
    <View class="gap-2">
      <Text class="text-xs text-muted-foreground tabular-nums">{summary()}</Text>
      <View role="list" class="gap-1">
        {props.item.snapshot.holders.map((holder) => (
          <View class="flex-row items-center gap-3 border-b border-border pb-1">
            <Text class="min-w-0 flex-1 text-sm text-foreground truncate">{holder.name}</Text>
            <Text class="w-16 shrink-0 text-right text-sm tabular-nums text-foreground">
              {percentText(holder.heldPercent, props.locale)}
            </Text>
            <Text class="text-xs w-20 shrink-0 text-right tabular-nums text-muted-foreground">
              {countText(holder.heldShares, props.locale)}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

/** The same table as the Data tab: per-company currency and the Q14 cell dates. */
export function MetricTableCard(props: CardProps<"metric_table">) {
  return <DataTable table={metricTableModel(props.item, props.locale)} />;
}

/** The card shows three events; the rest are in the Data tab, which "+N more" opens (Q18). */
const PREVIEW_EVENTS = 3;

/** "+N more" comes first: long terms can push the end of the fixed-height body out of view. */
export function EventTimelineCard(
  props: CardProps<"event_timeline"> & { allowedOrigins: readonly string[]; onExpand: () => void },
) {
  const labels = () => LABELS[props.locale];
  const hidden = () => props.item.snapshot.events.length - PREVIEW_EVENTS;
  return (
    <View class="gap-2">
      <If when={hidden() > 0}>
        <View class="items-end">
          <Button testID="finance-more" variant="ghost" size="sm" onPress={props.onExpand}>
            {labels().more(formatNumber(hidden()))}
          </Button>
        </View>
      </If>
      <View role="list" class="gap-2">
        {props.item.snapshot.events.slice(0, PREVIEW_EVENTS).map((event, index) => (
          <View testID={`finance-event-${index}`} class="items-start gap-1 border-b border-border pb-2">
            <View class="flex-row items-center gap-2">
              <Text class="text-xs tabular-nums text-muted-foreground">{event.date}</Text>
              <Badge variant="secondary">{labels().events[event.type]}</Badge>
            </View>
            <Text class="text-sm font-medium text-foreground">{event.title}</Text>
            {event.terms === undefined ? null : <Text class="text-xs text-muted-foreground">{event.terms}</Text>}
            {event.link === undefined ? null : <LinkRow link={event.link} allowedOrigins={props.allowedOrigins} />}
          </View>
        ))}
      </View>
    </View>
  );
}

/**
 * A fixed-size line of price levels, drawn in a chart token: a canvas cannot take a class, so the direction's color
 * stays on the change beside it. `token` is read in `draw`, which runs again when the appearance changes.
 */
function Sparkline(props: { values: readonly number[]; testID: string }) {
  return (
    <Canvas
      testID={props.testID}
      class="h-6 w-20"
      draw={(context, { width, height }) => {
        const { values } = props;
        const low = Math.min(...values);
        const high = Math.max(...values);
        const span = high - low;
        const at = (index: number) => (index / (values.length - 1)) * width;
        // A flat series has no range; it runs along the middle.
        const level = (value: number) => (span === 0 ? height / 2 : height - 1 - ((value - low) / span) * (height - 2));
        context.strokeStyle = token("chart-1");
        context.lineWidth = 1.5;
        context.lineJoin = "round";
        context.beginPath();
        values.forEach((value, index) => {
          if (index === 0) context.moveTo(at(index), level(value));
          else context.lineTo(at(index), level(value));
        });
        context.stroke();
      }}
    />
  );
}

export function ChangeListCard(props: CardProps<"change_list">) {
  return (
    <View role="list" class="gap-2">
      {props.item.snapshot.items.map((entry, index) => (
        <View testID={`finance-change-${index}`} class="gap-0.5 border-b border-border pb-2">
          <View class="flex-row items-center gap-3">
            <View class="min-w-0 flex-1">
              <Text class="text-sm font-medium text-foreground">{entry.code}</Text>
              <Text class="text-xs text-muted-foreground truncate">{entry.name}</Text>
            </View>
            {/* The slot keeps its width without a sparkline, so the changes stay aligned. */}
            <View class="h-6 w-20 shrink-0">
              {entry.series.length === 0 ? null : <Sparkline values={entry.series} testID={`finance-sparkline-${index}`} />}
            </View>
            <DeltaText
              delta={formatPercentChange(entry.changePercent)}
              locale={props.locale}
              convention={props.convention}
              class="w-24 shrink-0 text-right text-sm"
            />
          </View>
          <Text class="text-xs text-muted-foreground">{entry.note}</Text>
        </View>
      ))}
    </View>
  );
}

/** One tile per KPI in the data tool's order: its label, its value, and its change with what it compares with. */
export function KpiStripCard(props: CardProps<"kpi_strip">) {
  const labels = () => LABELS[props.locale];
  return (
    <View class="gap-2">
      <If when={props.item.snapshot.currency !== undefined}>
        <Text class="text-xs text-muted-foreground">{props.item.snapshot.currency}</Text>
      </If>
      <View role="list" class="gap-2">
        {kpiRows(props.item.snapshot.items.length).map(([start, end]) => (
          <View class="flex-row gap-2">
            {props.item.snapshot.items.slice(start, end).map((kpi, offset) => {
              const figure = formatFigure(kpiFigure(kpi, props.item.snapshot.unit), props.locale);
              const change = kpiChange(kpi, props.item.snapshot.unit, props.locale);
              return (
                <Card testID={`finance-kpi-${start + offset}`} size="xs" variant="muted" class="flex-1 basis-0 items-start gap-1">
                  <Text class="self-stretch text-xs text-muted-foreground truncate">{kpi.label}</Text>
                  {/* Stretched, so a blank value keeps a line that a screen reader reaches. */}
                  <Text accessibilityLabel={noValueLabel(figure)} class="self-stretch text-lg font-semibold text-foreground tabular-nums">
                    {figure}
                  </Text>
                  {change === null ? null : <DeltaText delta={change} locale={props.locale} convention={props.convention} class="text-xs" />}
                  {kpi.change?.vs === undefined ? null : (
                    <Text class="self-stretch text-xs text-muted-foreground truncate">{labels().comparedWith(kpi.change.vs)}</Text>
                  )}
                </Card>
              );
            })}
          </View>
        ))}
      </View>
    </View>
  );
}

/** The KPIs in at most two rows of at most three, the first row the fuller: 4 is 2 + 2, 5 is 3 + 2 (D2's fixed height). */
function kpiRows(count: number): readonly (readonly [number, number])[] {
  const perRow = count <= 3 ? count : Math.ceil(count / 2);
  return count <= perRow ? [[0, count]] : [[0, perRow], [perRow, count]];
}

/**
 * The grid of a valuation_sensitivity: the column assumption across, the row assumption down. A cell above the
 * reference reads as a price above it, in the price convention's color with its sign in the spoken label; the base case
 * has a border and bold text, and says so to a screen reader.
 */
export function ValuationSensitivityCard(props: CardProps<"valuation_sensitivity">) {
  const labels = () => LABELS[props.locale];
  const snapshot = () => props.item.snapshot;
  const heading = () => {
    const { metric, currency, reference } = snapshot();
    return [
      [metric.label, currency].filter(Boolean).join(" "),
      reference && labels().labelled(reference.label, cellText(snapshot(), reference.value, props.locale)),
    ].filter(Boolean).join(" · ");
  };
  const cellClass = (row: number, column: number) => {
    const change = referenceChange(snapshot().values[row]?.[column] ?? null, snapshot().reference);
    const color = change?.direction ? priceClass(change.direction, props.locale, props.convention) : "text-foreground";
    return isBaseCell(snapshot(), row, column) ? cn(color, "font-semibold") : color;
  };
  const cellLabel = (row: number, column: number, text: string) => {
    const { rows, columns } = snapshot();
    const at = labels().at(
      `${rows.label} ${axisText(rows, rows.values[row]!, props.locale)}`,
      `${columns.label} ${axisText(columns, columns.values[column]!, props.locale)}`,
    );
    const change = referenceChange(snapshot().values[row]?.[column] ?? null, snapshot().reference);
    const value = [noValueLabel(text) ?? text, change && change.direction !== null && labels().against(change.text, snapshot().reference!.label)]
      .filter(Boolean).join(", ");
    return [at, value, isBaseCell(snapshot(), row, column) && labels().baseCase].filter(Boolean).join(": ");
  };
  return (
    <View class="gap-2">
      <Text class="text-xs text-muted-foreground tabular-nums">{heading()}</Text>
      <View class="flex-row items-center gap-1">
        <Text class="w-20 shrink-0 text-xs text-muted-foreground truncate">{snapshot().rows.label}</Text>
        <Text class="flex-1 text-center text-xs text-muted-foreground truncate">{snapshot().columns.label}</Text>
      </View>
      <View role="table" class="gap-0.5">
        <View class="flex-row items-center gap-1 border-b border-border pb-1">
          <View class="w-20 shrink-0" />
          {snapshot().columns.values.map((value) => (
            <Text class="flex-1 text-right text-xs font-medium text-muted-foreground tabular-nums">
              {axisText(snapshot().columns, value, props.locale)}
            </Text>
          ))}
        </View>
        {snapshot().rows.values.map((rowValue, row) => (
          <View testID={`finance-sensitivity-row-${row}`} class="flex-row items-center gap-1">
            <Text class="w-20 shrink-0 text-xs font-medium text-muted-foreground tabular-nums">
              {axisText(snapshot().rows, rowValue, props.locale)}
            </Text>
            {snapshot().columns.values.map((_, column) => {
              const text = cellText(snapshot(), snapshot().values[row]?.[column] ?? null, props.locale);
              return (
                <View
                  testID={isBaseCell(snapshot(), row, column) ? "finance-sensitivity-base" : undefined}
                  class={cn(
                    "flex-1 rounded-sm px-1 py-0.5",
                    isBaseCell(snapshot(), row, column) ? "border border-foreground bg-muted" : "border border-transparent",
                  )}
                >
                  <Text accessibilityLabel={cellLabel(row, column, text)} class={cn("text-right text-xs tabular-nums", cellClass(row, column))}>
                    {text}
                  </Text>
                </View>
              );
            })}
          </View>
        ))}
      </View>
    </View>
  );
}
