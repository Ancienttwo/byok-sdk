import type { RoleLocale } from "../../../../../src/host/conversation/catalog.ts";
import type { FinanceComponent } from "../../../../../src/widgets/spec.ts";
import type { FinanceItem } from "../../../../../src/widgets/types.ts";
import type { PriceConvention } from "../../../components/price.ts";
import {
  ChangeListCard, EventTimelineCard, KpiStripCard, MetricCompareCard, MetricTableCard, ShareholdingCard, ValuationSensitivityCard,
} from "./cards.tsx";
import {
  FinancialTrendChart, PeerComparisonChart, PriceChart, PriceTrendChart, RelativeTrendChart, StatementChart,
} from "./charts.tsx";
import { LABELS } from "./labels.ts";

/**
 * One body height per finance component for every state and rev: the List moves the rows below a visible card whose
 * height changes (ADR-053 D2). Longer content scrolls inside the body.
 */
export const FINANCE_BODY_HEIGHTS: Readonly<Record<FinanceComponent, string>> = {
  metric_compare: "h-36",
  statement_chart: "h-64",
  price_chart: "h-56",
  price_trend: "h-96",
  relative_trend: "h-60",
  financial_trend: "h-56",
  shareholding: "h-48",
  peer_comparison: "h-72",
  metric_table: "h-56",
  event_timeline: "h-72",
  change_list: "h-56",
  kpi_strip: "h-72",
  valuation_sensitivity: "h-72",
};

export interface FinanceBodyProps {
  item: FinanceItem;
  locale: RoleLocale;
  /** The user's override of the locale's up and down colors (ADR-053 D1). */
  priceConvention?: PriceConvention;
  allowedOrigins: readonly string[];
  /** Opens the Expand panel on its Data tab, for the events that the card leaves out (Q18). */
  onExpand: () => void;
}

/** The drawing of one finance item. The component never changes while it is mounted, so the branch is chosen once. */
export function FinanceBody(props: FinanceBodyProps) {
  const label = () => props.item.props.title || LABELS[props.locale].components[props.item.component];
  switch (props.item.component) {
    case "metric_compare":
      return <MetricCompareCard item={props.item} locale={props.locale} convention={props.priceConvention} />;
    case "statement_chart":
      return <StatementChart snapshot={props.item.snapshot} label={label()} locale={props.locale} />;
    case "price_chart":
      return <PriceChart snapshot={props.item.snapshot} label={label()} locale={props.locale} />;
    case "price_trend":
      return (
        <PriceTrendChart
          snapshot={props.item.snapshot}
          overlay={props.item.props.overlay}
          indicator={props.item.props.indicator}
          label={label()}
          locale={props.locale}
          convention={props.priceConvention}
        />
      );
    case "relative_trend":
      return (
        <RelativeTrendChart snapshot={props.item.snapshot} label={label()} locale={props.locale} convention={props.priceConvention} />
      );
    case "financial_trend":
      return <FinancialTrendChart snapshot={props.item.snapshot} label={label()} locale={props.locale} />;
    case "shareholding":
      return <ShareholdingCard item={props.item} locale={props.locale} />;
    case "peer_comparison":
      return <PeerComparisonChart snapshot={props.item.snapshot} label={label()} locale={props.locale} />;
    case "metric_table":
      return <MetricTableCard item={props.item} locale={props.locale} />;
    case "event_timeline":
      return (
        <EventTimelineCard
          item={props.item}
          locale={props.locale}
          allowedOrigins={props.allowedOrigins}
          onExpand={props.onExpand}
        />
      );
    case "change_list":
      return <ChangeListCard item={props.item} locale={props.locale} convention={props.priceConvention} />;
    case "kpi_strip":
      return <KpiStripCard item={props.item} locale={props.locale} convention={props.priceConvention} />;
    case "valuation_sensitivity":
      return <ValuationSensitivityCard item={props.item} locale={props.locale} convention={props.priceConvention} />;
  }
}
