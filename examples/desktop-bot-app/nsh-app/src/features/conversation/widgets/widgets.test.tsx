import { describe, expect, open, test, type App } from "nsh/test";

const launch = () => open("./widgets.fixture.tsx", { platform: "macos", width: 1200, height: 900 });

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

  test("degraded counts the gaps in the snapshot and shows its source", async () => {
    const app = await launch();
    await show(app, "degraded");
    expect(notice(app, "widget-w6", "Missing values: 3")).toBe(true);
    expect(app.texts()).toContain("HBLH · As of 2026-11-27");
    expect(app.texts()).toContain("findata · get_relative_performance · w6 · revision 1");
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

  test("an unknown component, an action component or a newer spec version has no control", async () => {
    const app = await launch();
    const cases = [
      ["w18", "w18", "confirm_action", 1],
      ["w19", "w19", "form", 1],
      ["w20", "w20", "choice", 1],
      ["w06", "w6", "relative_trend", 1],
      ["unknown component", "w99", "hologram", 1],
      ["newer spec", "w92", "key_value", 2],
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
    expect(app.shows("role:table[Data connection]")).toBe(true);
    await app.keyboard.press("escape");
    expect(app.shows("role:tab[Data]")).toBe(false);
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
