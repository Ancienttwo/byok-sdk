import { addTranslations } from "nsh/i18n";
import type { BasePropsMap, Block, BlockComponent, Variant } from "../../../../../src/widgets/spec.ts";
import type { HostItem } from "../../../../../src/widgets/types.ts";
import { formatNumber, t } from "../../../i18n.ts";
import type { BadgeVariant } from "../../../ui/index.ts";
import { translations } from "./translations.ts";

/** The newest spec version this renderer draws. */
const SPEC_VERSION: number = 1;

export type DrawnComponent = BlockComponent | "tabs";
export type DrawnItem = Extract<HostItem, { component: DrawnComponent }>;
/** What a drawing and its Data table read: a whole item, or one block of a `tabs` item. */
export type Content = Block | { component: "tabs"; props: BasePropsMap["tabs"] };

/**
 * The components this renderer draws, each with one body height for every state and rev: the List moves the rows
 * below a visible card whose height changes (ADR-053 D2). Longer content scrolls inside the body.
 */
const BODY_HEIGHTS: Readonly<Record<DrawnComponent, string>> = {
  text: "h-32",
  key_value: "h-32",
  table: "h-48",
  list: "h-40",
  badge: "h-12",
  status: "h-12",
  progress: "h-16",
  metric_tiles: "h-36",
  link: "h-32",
  tabs: "h-56",
};

const isDrawnComponent = (component: string): component is DrawnComponent => Object.hasOwn(BODY_HEIGHTS, component);

export const bodyHeight = (component: string) => (isDrawnComponent(component) ? BODY_HEIGHTS[component] : "h-12");

export const isDrawn = (item: HostItem): item is DrawnItem =>
  item.specVersion <= SPEC_VERSION && isDrawnComponent(item.component);

/** The block types that `tabs` may hold: no nested `tabs`, and nothing that acts (ADR-053 D7.3). */
export const isBlock = (component: string) => isDrawnComponent(component) && component !== "tabs";

export function loadWidgetTranslations(): void {
  addTranslations(translations);
}

export interface Tone {
  readonly badge: BadgeVariant;
  /** Shown with the color, so a tone never depends on color alone. */
  readonly symbol?: string;
  readonly text: string;
}

export const TONES: Readonly<Record<Variant, Tone>> = {
  default: { badge: "neutral", text: "text-foreground" },
  muted: { badge: "neutral", symbol: "○", text: "text-muted-foreground" },
  positive: { badge: "success", symbol: "✓", text: "text-success" },
  negative: { badge: "danger", symbol: "✕", text: "text-destructive" },
  warning: { badge: "warning", symbol: "!", text: "text-warning" },
};

export const componentName = (component: string) =>
  isDrawnComponent(component) ? t(`widget.component.${component}`) : component;

/** An ISO date stays as written: `formatDate` adds a time and can move the day. */
export const metaText = (props: { code?: string; asOf?: string }) =>
  [props.code, props.asOf && t("widget.asOf", { date: props.asOf })].filter(Boolean).join(" · ");

const WIDTHS = { sm: "max-w-sm", md: "max-w-xl", lg: "max-w-3xl" } as const;

/** The card's frame. Props of a newer spec version have an unknown shape, so only the item's envelope is read then. */
export function frameOf(item: HostItem): { title: string; meta: string; audit: string; width: string } {
  const revision = t("widget.revision", { id: item.id, rev: formatNumber(item.rev) });
  if (item.specVersion > SPEC_VERSION) return { title: item.component, meta: "", audit: revision, width: WIDTHS.md };
  const { title, code, size, layout } = item.props;
  const asOf = item.snapshot === null ? item.props.asOf : item.source.asOf;
  return {
    title: title || componentName(item.component),
    meta: metaText({ code, asOf }),
    audit: item.snapshot === null ? revision : `${item.source.label} · ${revision}`,
    width: layout === "full" ? "" : WIDTHS[size ?? "md"],
  };
}

function missingValues(item: HostItem): number {
  switch (item.component) {
    case "relative_trend":
      return item.snapshot.series.flatMap((series) => series.values).filter((value) => value === null).length;
    case "financial_trend":
      return item.snapshot.periods
        .flatMap((period) => [period.revenue, period.parentNetIncome])
        .filter((value) => value === null).length;
    default:
      return 0;
  }
}

/** The notice line for a state from the Host. The card adds the two states that only a renderer knows (ADR-053 D7.2). */
export function stateNotice(item: HostItem): string {
  switch (item.state) {
    case "ready":
      return "";
    case "partial":
      return item.page === undefined
        ? ""
        : t("widget.notice.partial", { shown: formatNumber(item.page.shown), total: formatNumber(item.page.total) });
    case "empty":
      return t("widget.notice.empty");
    case "degraded":
      return t("widget.notice.degraded", { count: formatNumber(missingValues(item)) });
  }
}
