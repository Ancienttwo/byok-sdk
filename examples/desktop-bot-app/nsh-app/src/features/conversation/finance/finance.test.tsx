import { describe, expect, open, test, type App } from "nsh/test";
import { RESOLVED_TOKENS } from "../../../ui/resolved-tokens.fixture.ts";
import { FINANCE_FIXTURES } from "./goldens.ts";

const launch = () => open("./finance.fixture.tsx", { platform: "macos", width: 1200, height: 900 });

const show = (app: App, name: string) => app.press(`id:show-${name}`);

/** A theme color as `spanStyle` reports it. */
const color = (scheme: "light" | "dark", name: "price-up" | "price-down") => RESOLVED_TOKENS[scheme][name];

describe("finance widget bodies (ADR-053 D1, D7.4, D7.7)", () => {
  test("every finance fixture draws in each locale, light and dark", async () => {
    const app = await launch();
    for (const scheme of ["light", "dark"] as const) {
      await app.setColorScheme(scheme);
      for (const locale of ["en", "zh-Hans", "zh-Hant"]) {
        await app.press(`id:locale-${locale}`);
        for (const name of FINANCE_FIXTURES) {
          await show(app, name);
          expect(app.shows("id:finance-body")).toBe(true);
          expect(app.shows("id:finance-failed")).toBe(false);
        }
      }
    }
  }, 300000);

  test("a metric label stays as the data tool wrote it, and only the metrics that the props pick are shown", async () => {
    const app = await launch();
    for (const locale of ["en", "zh-Hans", "zh-Hant"]) {
      await app.press(`id:locale-${locale}`);
      await show(app, "w01");
      for (const label of ["Revenue", "Net income attributable to parents", "Gross margin"]) {
        expect(app.shows(`id:finance-body >> text:${label}`)).toBe(true);
      }
      expect(app.shows("id:finance-body >> text:Operating cash flow")).toBe(false);
    }
  });

  test("a metric tile shows its earlier value after the earlier period's label, and a blank one as the label alone", async () => {
    const app = await launch();
    const earlier = [
      ["en", "FY 2024-12-31: 37.93%", "Previous:"],
      ["zh-Hans", "财年 2024-12-31：37.93%", "上期："],
      ["zh-Hant", "財年 2024-12-31：37.93%", "上期："],
    ] as const;
    for (const [locale, shown, blank] of earlier) {
      await app.press(`id:locale-${locale}`);
      await show(app, "w01");
      expect(app.shows(`id:finance-body >> text:${shown}`)).toBe(true);
      // ADR-056 O7: a missing value shows nothing after its label.
      await show(app, "new metrics in a single period");
      expect(app.count(`id:finance-body >> text:${blank}`)).toBe(2);
    }
    // A screen reader hears the label, then No value (in the app's language, which this entry leaves in English).
    await app.press("id:locale-en");
    await show(app, "new metrics in a single period");
    expect(app.count("id:finance-body >> label:Previous: No value")).toBe(2);
  });

  test("each delta has its symbol and sign, and its color follows the locale or the user's override", async () => {
    const app = await launch();
    const up = "id:finance-change-0 >> text:▲ +2.31%";
    const down = "id:finance-change-1 >> text:▼ −1.84%";
    await show(app, "w14");
    expect(app.spanStyle(up).color).toBe(color("light", "price-up"));
    expect(app.spanStyle(down).color).toBe(color("light", "price-down"));

    // Red is up in zh-Hans: the up move takes the color that holds red.
    await app.press("id:locale-zh-Hans");
    expect(app.spanStyle(up).color).toBe(color("light", "price-down"));
    await app.press("id:convention-green_up");
    expect(app.spanStyle(up).color).toBe(color("light", "price-up"));

    await app.press("id:locale-en");
    await app.press("id:convention-red_up");
    expect(app.spanStyle(up).color).toBe(color("light", "price-down"));
    await app.setColorScheme("dark");
    expect(app.spanStyle(up).color).toBe(color("dark", "price-down"));
    await app.press("id:convention-locale");
    expect(app.spanStyle(up).color).toBe(color("dark", "price-up"));
  });

  test("a watchlist row without a series has no sparkline", async () => {
    const app = await launch();
    await show(app, "w14");
    for (const row of [0, 1, 2]) expect(app.shows(`id:finance-sparkline-${row}`)).toBe(true);
    // The last rows are below the fixed-height body.
    await app.scroll("id:finance-body", 400);
    for (const row of [3, 4]) expect(app.shows(`id:finance-sparkline-${row}`)).toBe(true);
    await show(app, "watchlist row without a sparkline");
    expect(app.shows("id:finance-change-0")).toBe(true);
    expect(app.shows("id:finance-sparkline-0")).toBe(false);
  });

  test("the event card shows three events, and +N more opens the Data tab", async () => {
    const app = await launch();
    await show(app, "w11");
    for (const row of [0, 1, 2]) expect(app.shows(`id:finance-event-${row}`)).toBe(true);
    expect(app.shows("id:finance-event-3")).toBe(false);
    await app.press("id:finance-more");
    expect(app.texts()).toContain("expanded 1");

    await show(app, "new event types and optional terms");
    expect(app.shows("id:finance-event-2")).toBe(true);
    expect(app.shows("id:finance-more")).toBe(false);
  });

  test("an event link is plain text unless links.ts allows its URL", async () => {
    const app = await launch();
    await show(app, "w11");
    expect(app.count("id:finance-body >> role:link")).toBe(0);
    expect(app.shows("id:finance-body >> text:https://www.hkexnews.hk/index.htm")).toBe(true);

    await app.press("id:links-allowed");
    expect(app.count("id:finance-body >> role:link")).toBe(1);
    await app.press("role:link[Announcement on HKEXnews]");
    expect(app.openedUrls()).toEqual(["https://www.hkexnews.hk/index.htm"]);
  });

  test("the K-line menu starts at the Bot's indicators and switches the main chart and the lower pane (ADR-061)", async () => {
    const app = await launch();
    await show(app, "price_trend with bollinger and macd");
    expect(app.shows("label:Indicators: BOLL · MACD")).toBe(true);
    await app.press("id:kline-indicators-button");
    expect(app.accessibility("id:kline-overlay-boll")?.checked).toBe("true");
    await app.press("id:kline-pane-none");
    expect(app.shows("label:Indicators: BOLL")).toBe(true);
    await app.press("id:kline-indicators-button");
    await app.press("id:kline-overlay-none");
    expect(app.shows("label:Indicators: None")).toBe(true);
    expect(app.shows("id:kline-indicators-button >> text:Indicators")).toBe(true);
    // The default card: MA over the candles and no lower pane, in the reader's language.
    await app.press("id:locale-zh-Hans");
    await show(app, "w04");
    expect(app.shows("label:指标: MA")).toBe(true);
  });
});
