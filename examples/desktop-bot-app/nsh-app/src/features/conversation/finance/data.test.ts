import { financeMissingValues, financeTables } from "fin-ui";
import { expect, test } from "nsh/test";
import type { RoleLocale } from "../../../../../src/host/conversation/catalog.ts";
import { ADDED, GOLDEN, LIVE_UPDATES } from "../../../../../src/widgets/fixtures.ts";
import type { FinanceItem } from "../../../../../src/widgets/types.ts";

const LOCALES = ["en", "zh-Hans", "zh-Hant"] as const satisfies readonly RoleLocale[];
const FINANCE_ITEMS = [...GOLDEN, ...LIVE_UPDATES, ...ADDED]
  .map(({ item }) => item)
  .filter((item): item is FinanceItem => item.snapshot !== null);

test("every finance fixture has Data tables and gap counts from fin-ui in each locale", () => {
  for (const item of FINANCE_ITEMS) {
    expect(financeMissingValues(item) > 0).toBe(item.state === "degraded");
    for (const locale of LOCALES) {
      const tables = financeTables(item, locale);
      expect(tables.length > 0).toBe(true);
      for (const { header, rows } of tables) {
        for (const cells of rows) expect(cells.length).toBe(header.length);
      }
    }
  }
});
