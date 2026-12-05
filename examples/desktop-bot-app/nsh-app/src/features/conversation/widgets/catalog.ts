import { addTranslations } from "nsh/i18n";
import type { BasePropsMap, Block, BlockComponent, FinanceComponent, Variant } from "../../../../../src/widgets/spec.ts";
import type { FinanceItem, HostItem } from "../../../../../src/widgets/types.ts";
import { appLocale, formatNumber, t } from "../../../i18n.ts";
import type { BadgeVariant } from "../../../ui/index.ts";
import { financeMissingValues } from "../finance/data.ts";
import { FINANCE_BODY_HEIGHTS } from "../finance/FinanceBody.tsx";
import { LABELS } from "../finance/labels.ts";
import { translations } from "./translations.ts";

/** The newest spec version this renderer draws. */
const SPEC_VERSION: number = 1;

/** The components that submit an action. A widget has at most one, its own top-level component (ADR-053 D7.3). */
export type ActionComponent = "choice" | "form" | "confirm_action";
/** The base components this renderer draws. The finance components have their own body and tables (`isFinance`). */
export type DrawnComponent = BlockComponent | "tabs" | ActionComponent;
export type DrawnItem = Extract<HostItem, { component: DrawnComponent }>;
export type ActionItem = Extract<HostItem, { component: ActionComponent }>;
export type ActionContent = { [K in ActionComponent]: { component: K; props: BasePropsMap[K] } }[ActionComponent];
/** What a read-only drawing reads: a whole item, or one block of a `tabs` item. */
export type ReadOnlyContent = Block | { component: "tabs"; props: BasePropsMap["tabs"] };
/** What a Data table reads. */
export type Content = ReadOnlyContent | ActionContent;

/**
 * The components this renderer draws, each with one body height for every state and rev: the List moves the rows
 * below a visible card whose height changes (ADR-053 D2). Longer content scrolls inside the body. The shortest still
 * holds the `upgrade_required` line and its Check for updates button.
 */
const BODY_HEIGHTS: Readonly<Record<DrawnComponent, string>> = {
  text: "h-32",
  key_value: "h-32",
  table: "h-48",
  list: "h-40",
  badge: "h-16",
  status: "h-16",
  progress: "h-16",
  metric_tiles: "h-36",
  link: "h-32",
  tabs: "h-56",
  choice: "h-48",
  form: "h-56",
  confirm_action: "h-16",
};

const ACTION_COMPONENTS: readonly string[] = ["choice", "form", "confirm_action"] satisfies ActionComponent[];

const isDrawnComponent = (component: string): component is DrawnComponent => Object.hasOwn(BODY_HEIGHTS, component);

const isFinanceComponent = (component: string): component is FinanceComponent => Object.hasOwn(FINANCE_BODY_HEIGHTS, component);

export function bodyHeight(component: string): string {
  if (isDrawnComponent(component)) return BODY_HEIGHTS[component];
  if (isFinanceComponent(component)) return FINANCE_BODY_HEIGHTS[component];
  return "h-20";
}

export const isDrawn = (item: HostItem): item is DrawnItem =>
  item.specVersion <= SPEC_VERSION && isDrawnComponent(item.component);

export const isFinance = (item: HostItem): item is FinanceItem =>
  item.specVersion <= SPEC_VERSION && isFinanceComponent(item.component);

/**
 * The tabs of the detail panel. Every widget has Data (ADR-053 D1); only a finance widget has a chart. A report has
 * Report and Data (ADR-056 D8).
 */
export type PanelTab = "chart" | "data" | "report";

export const panelTabs = (item: HostItem): readonly PanelTab[] => (isFinance(item) ? ["chart", "data"] : ["data"]);

/** Also true for an item that this renderer does not draw: its card keeps the height of the Submit row (ADR-053 D2). */
export const isActionComponent = (component: string) => ACTION_COMPONENTS.includes(component);

export const isAction = (item: DrawnItem): item is ActionItem => isActionComponent(item.component);

/** The block types that `tabs` may hold: no nested `tabs`, and nothing that acts (ADR-053 D7.3). */
export const isBlock = (component: string) =>
  isDrawnComponent(component) && component !== "tabs" && !isActionComponent(component);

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
  default: { badge: "secondary", text: "text-foreground" },
  muted: { badge: "outline", symbol: "○", text: "text-muted-foreground" },
  positive: { badge: "success", symbol: "✓", text: "text-success" },
  negative: { badge: "destructive", symbol: "✕", text: "text-destructive" },
  warning: { badge: "warning", symbol: "!", text: "text-warning" },
};

/** The text with its tone's symbol, if it has one. */
export const toned = (text: string, variant: Variant) => [TONES[variant].symbol, text].filter(Boolean).join(" ");

/** A finance component's name is the one its Data table title uses. */
export function componentName(component: string): string {
  if (isFinanceComponent(component)) return LABELS[appLocale()].components[component];
  return isDrawnComponent(component) ? t(`widget.component.${component}`) : component;
}

/** An ISO date stays as written: `formatDate` adds a time and can move the day. */
export const metaText = (props: { code?: string; asOf?: string }) =>
  [props.code, props.asOf && t("widget.asOf", { date: props.asOf })].filter(Boolean).join(" · ");

const WIDTHS = { sm: "max-w-sm", md: "max-w-xl", lg: "max-w-3xl" } as const;

/** True when this renderer draws the item; otherwise its card is `upgrade_required` (ADR-053 D7.2). */
export const isSupported = (item: HostItem): boolean => isDrawn(item) || isFinance(item);

/**
 * The card's frame. The footer names only the data source (#2694 D12); the widget id and rev are in Technical details.
 * Props of a newer spec version have an unknown shape, so only the item's envelope is read then, and an unknown
 * component is named generically: its id is in Technical details.
 */
export function frameOf(item: HostItem): { title: string; meta: string; source: string; width: string } {
  if (!isSupported(item)) {
    const known = isDrawnComponent(item.component) || isFinanceComponent(item.component);
    return { title: known ? componentName(item.component) : t("widget.component.unknown"), meta: "", source: "", width: WIDTHS.md };
  }
  const { title, code, size, layout } = item.props;
  const asOf = item.snapshot === null ? item.props.asOf : item.source.asOf;
  return {
    title: title || componentName(item.component),
    meta: metaText({ code, asOf }),
    source: item.snapshot === null ? "" : item.source.label,
    width: layout === "full" ? "" : WIDTHS[size ?? "md"],
  };
}

/**
 * The Technical details lines of the detail panel (#2694 D12): the widget id and rev, then the component id, its spec
 * version and the Host state, or `upgrade_required` for an item that this renderer does not draw.
 */
export function technicalDetails(item: HostItem): readonly string[] {
  return [
    t("widget.revision", { id: item.id, rev: formatNumber(item.rev) }),
    t("widget.technical.spec", {
      component: item.component,
      version: String(item.specVersion),
      state: isSupported(item) ? item.state : "upgrade_required",
    }),
  ];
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
      return t("widget.notice.degraded", { count: formatNumber(financeMissingValues(item)) });
  }
}
