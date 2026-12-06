import { ADDED, GOLDEN, LIVE_UPDATES } from "../../../../../src/widgets/fixtures.ts";
import type { FinanceItem } from "../../../../../src/widgets/types.ts";

/**
 * The finance fixtures of ADR-053 D7.8 that the Host accepts, by name, for the tests. The Host refuses w10, and the
 * change_list golden is w14. `fixtures.ts` has only type imports, so this brings no zod or validator code in.
 */
export const FINANCE_FIXTURES = [
  "w01", "w02", "w03", "w04", "w05", "w06", "w07", "w08", "w09", "w11", "w14", "w05 rev 2",
  "shareholding without rows", "event_timeline without rows", "change_list without rows", "financial_trend with a gap",
  "price without open", "price without high", "price without low", "price without volume",
  "new metrics in a single period", "peers without currency", "per-share values without a unit", "mixed currencies in a table",
  "six relative series", "new event types and optional terms", "watchlist row without a sparkline",
  "same date with distinct period types", "price_trend with bollinger and macd",
  "key figures", "valuation sensitivity", "two key figures without a currency", "a sensitivity grid without a base or reference",
] as const;

export function financeFixture(name: string): FinanceItem {
  const item = [...GOLDEN, ...LIVE_UPDATES, ...ADDED].find((fixture) => fixture.name === name)?.item;
  if (item === undefined || item.snapshot === null) throw new Error(`No finance fixture is named ${name}`);
  return item;
}
