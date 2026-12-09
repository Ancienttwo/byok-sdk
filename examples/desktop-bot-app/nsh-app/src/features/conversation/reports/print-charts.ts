import { renderChartSvg, type ChartPaletteInput } from "fin-ui";
import { appLocale, priceConventionOverride } from "../../../i18n.ts";
import { paperColor } from "../../../ui/index.ts";
import { isFinance } from "../widgets/catalog.ts";
import type { BlockItem } from "./model.ts";

/** The finance components fin-ui draws for paper; every other block prints its Data tables only. */
const CHARTS: ReadonlySet<string> = new Set(["price_chart", "price_trend", "relative_trend", "financial_trend", "statement_chart", "peer_comparison"]);

/** The paper's light tokens as literal colors: fin-ui writes them into SVG attributes, which cannot read `var(--…)`. */
const palette = (): ChartPaletteInput => ({
  foreground: paperColor("foreground"),
  mutedForeground: paperColor("muted-foreground"),
  border: paperColor("border"),
  chart: ["chart-1", "chart-2", "chart-3", "chart-4", "chart-5"].map(paperColor),
  priceUp: paperColor("price-up"),
  priceDown: paperColor("price-down"),
});

/**
 * The chart of a ready block as static inline SVG for the print document (ADR-056 D18), or blank for a block that is
 * not a chart. NSH cannot capture the screen's drawing, so fin-ui renders the same chart as SVG from the snapshot, in
 * the reader's locale and price convention; it escapes every text it writes.
 */
export function chartHtml(item: BlockItem, label: string): string {
  if (!isFinance(item) || !CHARTS.has(item.component)) return "";
  const convention = priceConventionOverride();
  const svg = renderChartSvg(item, {
    locale: appLocale(),
    palette: palette(),
    fontFamily: "inherit",
    label,
    ...(convention === undefined ? {} : { convention }),
  });
  return `<div class="chart">${svg}</div>`;
}
