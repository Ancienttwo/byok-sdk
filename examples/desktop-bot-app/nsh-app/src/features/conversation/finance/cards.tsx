import { Canvas, Text, token, View } from "nsh";
import type { RoleLocale } from "../../../../../src/host/conversation/catalog.ts";
import type { FinanceSnapshotMap, LinkValue } from "../../../../../src/widgets/spec.ts";
import type { FinanceItem } from "../../../../../src/widgets/types.ts";
import { formatNumber } from "../../../i18n.ts";
import { openAllowedExternalUrl, parseAllowedExternalUrl } from "../../../links.ts";
import { Badge, Button, cx, LinkText, Surface } from "../../../ui/index.ts";
import { priceClass, type PriceConvention } from "../../../ui/price.ts";
import { DataTable } from "../widgets/DataTable.tsx";
import { countText, metricFigure, metricTableModel, percentText, periodText } from "./data.ts";
import { formatDifference, formatFigure, formatPercentChange, type Delta } from "./format.ts";
import { LABELS } from "./labels.ts";

type CardProps<K extends keyof FinanceSnapshotMap> = {
  item: Extract<FinanceItem, { component: K }>;
  locale: RoleLocale;
  convention?: PriceConvention;
};

/** A delta's color follows the price convention; its symbol and sign say the same without color. */
function DeltaText(props: { delta: Delta; locale: RoleLocale; convention?: PriceConvention; class?: string }) {
  const color = () => (props.delta.direction ? priceClass(props.delta.direction, props.locale, props.convention) : "text-muted-foreground");
  return <Text class={cx("tabular-nums", color(), props.class)}>{props.delta.text}</Text>;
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
          return (
            <Surface tone="muted" class="min-w-32 flex-1 items-start gap-1 p-3">
              <Text class="text-xs text-muted-foreground">{metric.label}</Text>
              <Text class="text-lg font-semibold text-foreground tabular-nums">
                {formatFigure(metricFigure(metric, unit, current), props.locale)}
              </Text>
              <Text class="text-xs text-muted-foreground tabular-nums">
                {labels().qualified(earlier, previous ? periodText(previous, props.locale) : labels().columns.previous)}
              </Text>
              <DeltaText delta={delta} locale={props.locale} convention={props.convention} class="text-xs" />
            </Surface>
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
            <Text class="w-20 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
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

/** A link control only for a URL that `links.ts` allows. A refused URL is plain text (ADR-053 D8). */
function EventLink(props: { link: LinkValue; allowedOrigins: readonly string[] }) {
  return (
    <If
      when={parseAllowedExternalUrl(props.link.url, props.allowedOrigins)}
      else={
        <View>
          <Text class="text-xs text-foreground">{props.link.label}</Text>
          <Text class="text-xs text-muted-foreground truncate">{props.link.url}</Text>
        </View>
      }
    >
      {(href) => (
        <View class="items-start">
          <LinkText
            label={props.link.label}
            href={href()}
            onOpen={(target) => void openAllowedExternalUrl(target, props.allowedOrigins)}
          />
        </View>
      )}
    </If>
  );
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
              <Badge label={labels().events[event.type]} />
            </View>
            <Text class="text-sm font-medium text-foreground">{event.title}</Text>
            {event.terms === undefined ? null : <Text class="text-xs text-muted-foreground">{event.terms}</Text>}
            {event.link === undefined ? null : <EventLink link={event.link} allowedOrigins={props.allowedOrigins} />}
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
