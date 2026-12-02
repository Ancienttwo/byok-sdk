import { describe, expect, open, test, type App } from "nsh/test";
import config from "../../../../nsh.json";

const launch = () => open("./widgets.fixture.tsx", { platform: "macos", width: 1200, height: 900 });

/** A light theme color as `spanStyle` reports it. */
const color = (name: "price-up" | "price-down") => `${config.theme.cssVars.light[name].toLowerCase()}ff`;

async function show(app: App, name: string): Promise<void> {
  await app.press(`id:show-${name}`);
}

/** Throws when there is nothing to measure, so that two missing views never have equal heights. */
function height(app: App, id: string): number {
  const measured = app.layout(`id:${id}`)?.height;
  if (!measured) throw new Error(`${id} has no height`);
  return measured;
}

const notice = (app: App, id: string, text: string) => app.shows(`id:${id}-notice >> text:${text}`);

describe("read-only widget cards (ADR-053)", () => {
  test("each component draws its content, its as-of line and its audit footer", async () => {
    const app = await launch();
    const cases: readonly [name: string, ...texts: string[]][] = [
      ["w25", "Alert defaults", "Quiet hours", "22:00–08:00 HKT", "✓ Active", "w25 · revision 1"],
      ["w26", "Tool-call log", "Latency (ms)"],
      ["populated list", "As of 2026-11-27", "HBLH above 50", "16:02 HKT", "✓", "Sent", "KWNE below 20"],
      ["w16", "Quotes delayed 15 min", "!", "Watchlist synced", "✓"],
      ["w17", "✓ findata server reachable", "Last check 2026-11-27 16:10 HKT"],
      ["w22", "Backfilling five years of daily bars", "35%", "Step 2 of 4"],
      ["w24", "Tool calls", "14", "▲ +3", "▼ −12%", "vs last week"],
    ];
    for (const [name, ...texts] of cases) {
      await show(app, name);
      for (const text of texts) expect(app.texts()).toContain(text);
    }
    await show(app, "ready table");
    expect(app.count("id:widget-w26 >> role:table")).toBe(1);
    expect(app.count("id:widget-w26 >> role:columnheader")).toBe(1);
    expect(app.count("id:widget-w26 >> role:cell")).toBe(1);
  });

  test("text shows HTML as text and an image as its alt text", async () => {
    const app = await launch();
    await show(app, "untrusted text");
    const shown = app.texts().join("\n");
    expect(shown).toContain("Raw <b>tag</b>");
    expect(shown).toContain("chart alt");
  });

  test("tabs switch their blocks, and a block type they may not hold is named, not drawn", async () => {
    const app = await launch();
    await show(app, "tabs within the depth limit");
    expect(app.shows("text:✓ In-app card, 2 sections")).toBe(true);
    expect(app.shows("text:In progress")).toBe(true);
    const before = height(app, "widget-w32");
    await app.press("role:tab[Notes]");
    expect(app.accessibility("role:tab[Notes]")?.selected).toBe(true);
    expect(app.shows("text:The report reuses the widgets in this chat.")).toBe(true);
    expect(app.shows("text:In progress")).toBe(false);
    expect(height(app, "widget-w32")).toBe(before);

    await show(app, "foreign block");
    expect(app.shows("text:Unsupported block: choice")).toBe(true);
    expect(app.shows("text:✓ Kept")).toBe(true);
  });

  test("a refused URL is plain text, and an allowed one opens through links.ts", async () => {
    const app = await launch();
    await show(app, "w12");
    expect(app.count("role:link")).toBe(0);
    expect(app.shows("text:https://www.hkexnews.hk/index.htm")).toBe(true);

    await show(app, "links allowed");
    expect(app.count("role:link")).toBe(2);
    for (const url of ["https://ir.harbourline.example/results", "http://www.hkexnews.hk/notice", "javascript:alert(1)"]) {
      expect(app.shows(`text:${url}`)).toBe(true);
    }
    await app.press("role:link[HKEXnews: listed company announcements]");
    expect(app.openedUrls()).toEqual(["https://www.hkexnews.hk/index.htm"]);
  });

  test("ready, partial and empty differ only inside one card height", async () => {
    const app = await launch();
    await show(app, "ready table");
    const card = height(app, "widget-w26");
    const line = height(app, "widget-w26-notice");
    expect(card ?? 0).toBeGreaterThan(0);
    expect(line ?? 0).toBeGreaterThan(0);

    await show(app, "w26");
    expect(notice(app, "widget-w26", "Showing 12 of 1,284")).toBe(true);
    expect(height(app, "widget-w26")).toBe(card);
    expect(height(app, "widget-w26-notice")).toBe(line);

    await show(app, "partial wins over empty");
    expect(notice(app, "widget-w33", "Showing 0 of 51")).toBe(true);
    expect(height(app, "widget-w33")).toBe(card);

    await show(app, "a table without rows");
    expect(notice(app, "widget-w34", "There are no entries.")).toBe(true);
    expect(app.shows("text:Nothing to show")).toBe(true);
    expect(height(app, "widget-w34")).toBe(card);
  });

  test("a degraded finance card is drawn, counts the gaps in its snapshot and shows its source", async () => {
    const app = await launch();
    await show(app, "w06");
    expect(app.shows("text:Unsupported widget: relative_trend (spec version 1)")).toBe(false);
    expect(notice(app, "widget-w6", "Missing values: 3")).toBe(true);
    expect(app.texts()).toContain("HBLH · As of 2026-11-27");
    expect(app.texts()).toContain("findata · get_relative_performance · w6 · revision 1");

    // A moving average's warm-up nulls are not gaps (F2).
    await show(app, "price without volume");
    expect(notice(app, "widget-w40", "Missing values: 1")).toBe(true);
  });

  test("a finance drawing that fails shows its Data table at the card's height", async () => {
    const app = await launch();
    await show(app, "w14");
    const card = height(app, "widget-w14");
    await show(app, "broken change_list");
    expect(notice(app, "widget-w96", "This card could not be drawn.")).toBe(true);
    expect(app.count("id:widget-w96 >> role:table")).toBe(1);
    expect(height(app, "widget-w96")).toBe(card);
  });

  test("the user's price colors replace the locale's on a finance card", async () => {
    const app = await launch();
    const up = "id:finance-change-0 >> text:▲ +2.31%";
    await show(app, "w14");
    expect(app.spanStyle(up).color).toBe(color("price-up"));
    await app.press("id:set-red_up");
    expect(app.spanStyle(up).color).toBe(color("price-down"));
  });

  test("a failed drawing shows the Data table at the same height, and a newer rev draws again", async () => {
    const app = await launch();
    await show(app, "failed drawing");
    expect(notice(app, "widget-w90", "This card could not be drawn.")).toBe(true);
    expect(app.count("id:widget-w90 >> role:table")).toBe(1);
    expect(app.shows("text:Quiet hours")).toBe(true);
    const failed = height(app, "widget-w90");

    await app.press("id:next-rev");
    expect(app.shows("text:Drawn again")).toBe(true);
    expect(notice(app, "widget-w90", "This card could not be drawn.")).toBe(false);
    expect(height(app, "widget-w90")).toBe(failed);
  });

  test("another widget at the same rev draws after a failed drawing in the same card", async () => {
    const app = await launch();
    await show(app, "failed then replaced");
    expect(notice(app, "widget-w90", "This card could not be drawn.")).toBe(true);
    await app.press("id:next-item");
    expect(app.shows("id:widget-w97 >> text:Other widget drawn")).toBe(true);
    expect(notice(app, "widget-w97", "This card could not be drawn.")).toBe(false);
  });

  test("when the Data table fails too, the card keeps a message", async () => {
    const app = await launch();
    await show(app, "failed data");
    expect(notice(app, "widget-w90", "This card could not be drawn.")).toBe(true);
    expect(app.shows("text:This data cannot be shown.")).toBe(true);
  });

  test("a newer rev replaces the content in place", async () => {
    const app = await launch();
    await show(app, "live progress");
    expect(app.shows("text:35%")).toBe(true);
    const before = height(app, "widget-w22");
    await app.press("id:next-rev");
    expect(app.shows("text:60%")).toBe(true);
    expect(app.shows("text:w22 · revision 2")).toBe(true);
    expect(height(app, "widget-w22")).toBe(before);
  });

  test("a component that is not drawn or a newer spec version has no control", async () => {
    const app = await launch();
    const cases = [
      ["unknown component", "w99", "hologram", 1],
      ["newer spec", "w92", "key_value", 2],
      ["newer choice", "w95", "choice", 2],
    ] as const;
    for (const [name, id, component, version] of cases) {
      await show(app, name);
      expect(app.shows(`text:Unsupported widget: ${component} (spec version ${version})`)).toBe(true);
      expect(notice(app, `widget-${id}`, "Update the app to see this widget.")).toBe(true);
      expect(app.count(`id:widget-${id} >> role:button`)).toBe(0);
    }
  });

  test("Expand opens a panel with the Data table, and Escape closes it", async () => {
    const app = await launch();
    await show(app, "w17");
    await app.press("label:Expand Data connection");
    expect(app.shows("role:tab[Data]")).toBe(true);
    expect(app.shows("role:tab[Chart]")).toBe(false);
    expect(app.shows("role:table[Data connection]")).toBe(true);
    await app.keyboard.press("escape");
    expect(app.shows("role:tab[Data]")).toBe(false);
  });

  test("Expand on a finance card opens its Chart tab, and the Data tab holds its table", async () => {
    const app = await launch();
    const table = "role:table[Close, moving averages and volume · HKD]";
    await show(app, "w04");
    await app.press("label:Expand Close, moving averages and volume");
    expect(app.accessibility("role:tab[Chart]")?.selected).toBe(true);
    expect(app.shows(table)).toBe(false);
    await app.press("role:tab[Data]");
    expect(app.accessibility("role:tab[Data]")?.selected).toBe(true);
    expect(app.shows(table)).toBe(true);
  });

  test("+N more on the event card opens the panel on its Data tab", async () => {
    const app = await launch();
    await show(app, "w11");
    await app.press("id:finance-more");
    expect(app.accessibility("role:tab[Data]")?.selected).toBe(true);
    expect(app.shows("role:table[Corporate actions, 2026]")).toBe(true);
  });
});

describe("action widget cards (ADR-053 D7.5)", () => {
  const sent = (app: App, ...submissions: object[]) => app.texts().includes(`sent ${JSON.stringify(submissions)}`);
  const FREQUENCY = "role:combobox[How often should the report arrive?]";

  async function choose(app: App, combobox: string, option: string): Promise<void> {
    await app.press(combobox);
    await app.waitFor(`role:option[${option}]`);
    await app.press(`role:option[${option}]`);
    await app.waitUntil(() => !app.shows("role:option"));
  }

  test("a single choice sends its one option, and nothing before there is one", async () => {
    const app = await launch();
    await show(app, "w20");
    expect(app.enabled("id:widget-w20-submit")).toBe(false);
    await choose(app, FREQUENCY, "Monthly, first trading day");
    await app.press("id:widget-w20-submit");
    expect(sent(app, { action: "report.frequency", values: { choice: "monthly" } })).toBe(true);
  });

  test("a multi choice names its range, and sends its options in option order", async () => {
    const app = await launch();
    await show(app, "w21");
    expect(app.shows("text:Choose 1 to 3")).toBe(true);
    expect(app.enabled("id:widget-w21-submit")).toBe(false);
    for (const label of ["Shareholding", "Price trend", "Peer comparison", "Watchlist changes"]) {
      await app.press(`role:checkbox[${label}]`);
    }
    expect(app.enabled("id:widget-w21-submit")).toBe(false);
    await app.press("role:checkbox[Peer comparison]");
    await app.press("role:checkbox[Watchlist changes]");
    expect(app.accessibility("role:checkbox[Price trend]")?.checked).toBe("true");
    await app.press("id:widget-w21-submit");
    expect(sent(app, { action: "report.sections", values: { choices: ["price", "holders"] } })).toBe(true);
  });

  test("a form starts from its defaults and waits for its required select", async () => {
    const app = await launch();
    await show(app, "w19");
    expect(app.enabled("id:widget-w19-submit")).toBe(false);
    await choose(app, "role:combobox[Condition]", "Daily move beyond ±5%");
    await app.press("role:switch[Include weekend digests]");
    await app.press("id:widget-w19-submit");
    const values = { instrument: "HBLH", condition: "move_5pct", channel: "in_app", weekends: true };
    expect(sent(app, { action: "alert.create", values })).toBe(true);
  });

  test("a destructive form leaves out a cleared select and asks first, with the default text", async () => {
    const app = await launch();
    await show(app, "clean up");
    await choose(app, "role:combobox[Folder]", "No selection");
    await app.press("id:widget-w94-submit");
    await app.waitFor("id:widget-confirmation");
    expect(app.shows("text:Confirm this action")).toBe(true);
    expect(app.shows("text:This sends the action “Clean up” to the Bot.")).toBe(true);
    await app.press("id:widget-confirmation-submit");
    await app.waitUntil(() => !app.shows("id:widget-confirmation"));
    expect(sent(app, { action: "clean", values: { notify: true } })).toBe(true);
  });

  test("confirm_action sends only from the confirm button of its alert dialog", async () => {
    const app = await launch();
    await show(app, "w18");
    const closed = () => app.waitUntil(() => !app.shows("id:widget-confirmation"));
    const ask = async () => {
      await app.press("id:widget-w18-submit");
      await app.waitFor("id:widget-confirmation");
    };
    await ask();
    expect(app.accessibility("id:widget-confirmation")?.role).toBe("alertdialog");
    expect(app.shows("text:Remove HBLH from your watchlist?")).toBe(true);
    expect(app.shows("id:widget-confirmation-cancel >> text:Keep")).toBe(true);
    await app.press("id:widget-confirmation-cancel");
    await closed();
    await ask();
    await app.keyboard.press("escape");
    await closed();
    expect(sent(app)).toBe(true);

    const staysClosed = () => {
      expect(app.texts()).toContain("asked null");
      expect(app.shows("id:widget-confirmation")).toBe(false);
      expect(sent(app)).toBe(true);
    };
    // Another widget with the same rev and action, then the first widget again.
    await ask();
    await app.keyboard.press("mod+3");
    await closed();
    expect(app.shows("text:w89 · revision 1")).toBe(true);
    staysClosed();
    await app.keyboard.press("mod+3");
    expect(app.shows("text:w18 · revision 1")).toBe(true);
    staysClosed();

    // A call that starts, then fails.
    await ask();
    await app.keyboard.press("mod+1");
    await closed();
    expect(notice(app, "widget-w18", "Submitting…")).toBe(true);
    staysClosed();
    await app.keyboard.press("mod+2");
    expect(notice(app, "widget-w18", "✕ The operation failed.")).toBe(true);
    expect(app.enabled("id:widget-w18-submit")).toBe(true);
    staysClosed();

    await ask();
    await app.press("id:widget-confirmation-submit");
    await closed();
    expect(sent(app, { action: "watchlist.remove", values: {} })).toBe(true);
  });

  test("a confirmation asked for an older rev is not open", async () => {
    const app = await launch();
    await show(app, "w18");
    await app.press("id:next-rev");
    await app.press("id:set-ask rev 1");
    expect(app.shows("id:widget-confirmation")).toBe(false);
    await app.press("id:widget-w18-submit");
    await app.waitFor("id:widget-confirmation");
  });

  test("a call disables the controls, a failure does not, and only acceptedActions locks them, at one height", async () => {
    const app = await launch();
    await show(app, "w20");
    const card = height(app, "widget-w20");
    expect(card ?? 0).toBeGreaterThan(0);
    await choose(app, FREQUENCY, "Monthly, first trading day");
    const expectState = (line: string, enabled: boolean) => {
      expect(notice(app, "widget-w20", line)).toBe(true);
      expect(app.enabled(FREQUENCY)).toBe(enabled);
      expect(app.enabled("id:widget-w20-submit")).toBe(enabled);
      expect(app.shows("text:Monthly, first trading day")).toBe(true);
      expect(height(app, "widget-w20")).toBe(card);
    };
    await app.press("id:set-running");
    expectState("Submitting…", false);
    await app.press("id:set-failed");
    expectState("✕ The operation failed.", true);
    await app.press("id:set-accepted");
    expectState("✓ Submitted · ✕ The operation failed.", false);
    await app.press("id:set-idle");
    expectState("✓ Submitted", false);
    await app.press("id:next-rev");
    expect(app.shows("text:w20 · revision 2")).toBe(true);
    expectState("✓ Submitted", false);
  });

  test("a newer rev keeps the draft and does not lock the controls", async () => {
    const app = await launch();
    await show(app, "w20");
    await choose(app, FREQUENCY, "Monthly, first trading day");
    await app.press("id:next-rev");
    expect(app.shows("text:w20 · revision 2")).toBe(true);
    expect(app.shows("text:Monthly, first trading day")).toBe(true);
    expect(app.enabled(FREQUENCY)).toBe(true);
    expect(app.enabled("id:widget-w20-submit")).toBe(true);
  });

  test("a failed drawing keeps the height, and shows the Data table without Submit", async () => {
    const app = await launch();
    await show(app, "w20");
    const card = height(app, "widget-w20");
    await show(app, "failed choice");
    expect(app.count("id:widget-w20 >> role:table")).toBe(1);
    expect(app.shows("text:Send anyway")).toBe(false);
    expect(height(app, "widget-w20")).toBe(card);
  });
});

describe("the src/ui parts that widgets need", () => {
  // A link in text has no role here. Shift+Tab goes to the window's last keyboard stop, and Return presses it.
  async function pressLastStop(app: App): Promise<void> {
    await app.keyboard.press("shift+tab");
    await app.keyboard.press("enter");
  }

  test("by default, MarkdownView has an image and a link that the pointer and the keyboard press", async () => {
    const app = await launch();
    await show(app, "default markdown");
    expect(app.count("id:stage >> label:chart alt")).toBe(1);
    await app.press("id:stage >> text:docs");
    expect(app.shows("text:link https://www.sec.gov/docs")).toBe(true);
    await app.press("id:marker");
    expect(app.shows("text:link marker")).toBe(true);
    await pressLastStop(app);
    expect(app.shows("text:link https://www.sec.gov/docs")).toBe(true);
  });

  test("inert MarkdownView has no image, and no link to press or focus", async () => {
    const app = await launch();
    await show(app, "inert markdown");
    expect(app.texts().join("\n")).toContain("Raw <b>tag</b>");
    expect(app.count("id:stage >> label:chart alt")).toBe(0);
    await expect(app.press("id:stage >> text:docs")).rejects.toMatchObject({ code: "ERR_NSH_TEST_NOT_FOUND" });
    expect(app.shows("text:link none")).toBe(true);
    await pressLastStop(app);
    expect(app.shows("text:link marker")).toBe(true);
    expect(app.openedUrls()).toEqual([]);
  });

  test("Progress is a labelled progress bar with its value in words, with and without a value", async () => {
    const app = await launch();
    await show(app, "progress");
    expect(app.accessibility("id:determinate")?.role).toBe("progressbar");
    expect(app.accessibility("id:determinate")?.label).toBe("Upload");
    expect(app.accessibility("id:determinate")?.value).toBe("40%");
    expect(app.accessibility("id:indeterminate")?.role).toBe("progressbar");
    expect(app.accessibility("id:indeterminate")?.label).toBe("Connect");
    expect(app.accessibility("id:indeterminate")?.value).toBe("Waiting");
    expect(app.shows("text:40%")).toBe(true);
    expect(app.shows("text:Waiting")).toBe(true);
  });
});
