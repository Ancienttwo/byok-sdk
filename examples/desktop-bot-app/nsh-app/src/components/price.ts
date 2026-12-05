import type { RoleLocale } from "../../../src/host/conversation/catalog.ts";

export type PriceDirection = "up" | "down" | "flat";
export type PriceConvention = "green_up" | "red_up";

const LOCALE_CONVENTIONS: Readonly<Record<RoleLocale, PriceConvention>> = {
  en: "green_up",
  "zh-Hans": "red_up",
  "zh-Hant": "green_up",
};

/**
 * A theme color has one value per appearance and cannot follow the locale. The two price colors hold the green-up
 * convention, so red-up swaps them. Take the class from `priceClass`, never from a price color directly.
 */
const CLASSES: Readonly<Record<PriceConvention, Readonly<Record<PriceDirection, string>>>> = {
  green_up: { up: "text-price-up", down: "text-price-down", flat: "text-foreground" },
  red_up: { up: "text-price-down", down: "text-price-up", flat: "text-foreground" },
};

/** The text class for a price move. The caller owns the user's `override`, which replaces the locale's convention. */
export function priceClass(direction: PriceDirection, locale: RoleLocale, override?: PriceConvention): string {
  return CLASSES[override ?? LOCALE_CONVENTIONS[locale]][direction];
}

/** The fill and stroke classes of a price move, for drawn marks such as candles. Same convention as `priceClass`. */
export function priceMarkClass(direction: PriceDirection, locale: RoleLocale, override?: PriceConvention): string {
  const color = priceClass(direction, locale, override).replace(/^text-/, "");
  return `fill-${color} stroke-${color}`;
}
