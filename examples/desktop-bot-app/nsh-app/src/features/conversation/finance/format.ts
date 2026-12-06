import type { RoleLocale } from "../../../../../src/host/conversation/catalog.ts";
import type { AmountUnit } from "../../../../../src/widgets/spec.ts";
import { formatNumber } from "../../../i18n.ts";
import { NO_VALUE } from "../noValue.ts";
import type { PriceDirection } from "../../../components/price.ts";
import { LABELS } from "./labels.ts";

type FigureValue = number | null | undefined;

/** The kind that a data tool declared. Only an amount has a unit. */
export type Measure =
  | { readonly kind: "amount"; readonly unit: AmountUnit }
  | { readonly kind: "per_share" | "percent" | "ratio" | "count" | "days"; readonly unit?: never };

export type Figure = Measure & { readonly value: FigureValue };

/** Two values of one kind and, for an amount, one unit. */
export type Comparison = Measure & { readonly current: FigureValue; readonly previous: FigureValue };

export interface Delta {
  /** `null` when the value is missing, which is not a flat move. */
  readonly direction: PriceDirection | null;
  readonly text: string;
}

const UNIT_SIZES: Readonly<Record<AmountUnit, number>> = {
  one: 1,
  thousand: 1e3,
  ten_thousand: 1e4,
  million: 1e6,
  hundred_million: 1e8,
};

/** Keeps every digit, so a small nonzero price never shows as 0: 17 significant digits are enough for any number. */
const digits = (magnitude: number) => formatNumber(magnitude, { maximumSignificantDigits: 17 });

const percent = (magnitude: number) => `${digits(magnitude)}%`;

function scaled(magnitude: number, locale: RoleLocale): string {
  let text = digits(magnitude);
  // The shown value picks the next unit, because rounding can reach it: 999,999 is 1M, not 1,000K.
  let shown = magnitude;
  for (const [size, suffix] of LABELS[locale].scales) {
    if (shown < size) break;
    const rounded = Number((magnitude / size).toFixed(2));
    text = digits(rounded) + suffix;
    shown = rounded * size;
  }
  return text;
}

/** Reads the kind before the value, so an unknown kind is refused even when its value is missing. */
function magnitudeFormat(measure: Measure, locale: RoleLocale): (magnitude: number) => string {
  switch (measure.kind) {
    case "amount": {
      const size = UNIT_SIZES[measure.unit];
      // 15 significant digits remove the binary noise of the product: 1.005 thousand is 1,005, not 1,004.9999999999999.
      return (magnitude) => scaled(Number((magnitude * size).toPrecision(15)), locale);
    }
    case "count":
      return (magnitude) => scaled(magnitude, locale);
    case "per_share":
      return digits;
    case "percent":
      return percent;
    case "ratio":
      return (magnitude) => `${digits(magnitude)}×`;
    case "days":
      return (magnitude) => digits(magnitude) + LABELS[locale].days;
    default: {
      const unknown: never = measure;
      throw new Error(`Unknown metric kind: ${String((unknown as Measure).kind)}`);
    }
  }
}

/** A figure's number unscaled, as a CSV holds it: 1.5 hundred_million is 150,000,000. Missing is undefined. */
export function figureValue(figure: Figure): number | undefined {
  const { value } = figure;
  if (value === null || value === undefined) return undefined;
  return figure.kind === "amount" ? Number((value * UNIT_SIZES[figure.unit]).toPrecision(15)) : value;
}

export function formatFigure(figure: Figure, locale: RoleLocale): string {
  const format = magnitudeFormat(figure, locale);
  const { value } = figure;
  if (value === null || value === undefined) return NO_VALUE;
  return (value < 0 ? "−" : "") + format(Math.abs(value));
}

const DIRECTION_MARKS: Readonly<Record<PriceDirection, string>> = { up: "▲ +", down: "▼ −", flat: "• ±" };

function delta(value: FigureValue, format: (magnitude: number) => string): Delta {
  if (value === null || value === undefined) return { direction: null, text: NO_VALUE };
  const direction = value > 0 ? "up" : value < 0 ? "down" : "flat";
  return { direction, text: DIRECTION_MARKS[direction] + format(Math.abs(value)) };
}

/** Counts the decimals as JavaScript prints the number, which can be with an exponent: 1.5e-7 has 8. */
function decimals(value: number): number {
  const [mantissa = "", exponent = "0"] = String(value).split("e");
  return Math.max(0, (mantissa.split(".")[1] ?? "").length - Number(exponent));
}

/**
 * An exact decimal difference has no more decimals than its inputs, so this rounding removes only binary noise.
 * `toFixed` throws above 100 decimals, so such a difference is not rounded.
 */
function subtract(current: number, previous: number): number {
  const difference = current - previous;
  const places = Math.max(decimals(current), decimals(previous));
  return places > 100 ? difference : Number(difference.toFixed(places));
}

/** Two percent figures differ by percentage points; a relative change goes to `formatPercentChange`. */
export function formatDifference(comparison: Comparison, locale: RoleLocale): Delta {
  const format = magnitudeFormat(comparison, locale);
  const { kind, current, previous } = comparison;
  return delta(
    typeof current === "number" && typeof previous === "number" ? subtract(current, previous) : null,
    kind === "percent" ? (magnitude) => digits(magnitude) + LABELS[locale].points : format,
  );
}

/** A relative change that is already a percentage: 1.23 is 1.23% (ADR-053 Q11). */
export const formatPercentChange = (value: FigureValue): Delta => delta(value, percent);

/** How the data tool gave a change: a percent change, percentage points of a percent figure, or a difference in the figure's own kind. */
export type ChangeUnit = "percent" | "pp" | "abs";

/** A change that the data tool gave as one number (kpi_strip). */
export function formatChange(measure: Measure, value: FigureValue, unit: ChangeUnit, locale: RoleLocale): Delta {
  if (unit === "percent") return formatPercentChange(value);
  return delta(value, unit === "pp" ? (magnitude) => digits(magnitude) + LABELS[locale].points : magnitudeFormat(measure, locale));
}
