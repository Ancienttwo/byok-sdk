import type { RoleLocale } from "../../../../../src/host/conversation/catalog.ts";

interface FinanceLabels {
  /** The units of a large number, from small to large. */
  readonly scales: readonly (readonly [size: number, suffix: string])[];
  readonly days: string;
  readonly points: string;
}

export const LABELS: Readonly<Record<RoleLocale, FinanceLabels>> = {
  en: { scales: [[1e3, "K"], [1e6, "M"], [1e9, "B"], [1e12, "T"]], days: " d", points: " pp" },
  "zh-Hans": { scales: [[1e4, "万"], [1e8, "亿"]], days: " 天", points: " 个百分点" },
  "zh-Hant": { scales: [[1e4, "萬"], [1e8, "億"]], days: " 天", points: " 個百分點" },
};
