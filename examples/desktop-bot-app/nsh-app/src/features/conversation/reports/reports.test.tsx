import { buildReportEnvelope, REPORT_LAYOUT_SCHEMA_VERSION, reportPayload, validateReportLayout } from "@byok-sdk/protocol/report-layout";
import { describe, expect, open, test, type App } from "nsh/test";
import type { BotView, ConversationItem } from "../../../../../src/host/conversation/view.ts";
import type { ReportRead } from "../../../../../src/host/store/types.ts";
import { GOLDEN } from "../../../../../src/widgets/fixtures.ts";
import type { FinanceItem } from "../../../../../src/widgets/types.ts";
import { RESOLVED_TOKENS } from "../../../ui/resolved-tokens.fixture.ts";
import { markdownHtml, PRINT_SCRIPT, PRINT_SCRIPT_HASH, reportPrintHtml } from "./print.ts";
import { chartHtml, escapeHtml } from "./print-charts.ts";
import { BLANKS, CARD_STATES, FAILED, NEWER_KIND, READY, REPORTS, SPEC, SUBJECTS, TEXT, UNAVAILABLE, readOf } from "./fixtures.ts";
import { mainThread } from "../../threads/testkit.ts";

type Call = {
  readonly method: string;
  readonly params: {
    readonly botId?: string;
    readonly itemKey?: string;
    readonly blockId?: string;
    readonly name?: string;
    readonly text?: string;
    readonly html?: string;
  };
};

/**
 * The shell the fixture's store calls: `thread.report` answers the report at the rev the Host holds, and a retry of r2
 * moves that rev on, as the Host's accepted retry does.
 */
function reportShell(calls: Call[]) {
  const hostRev = new Map<string, number>([["r2", 1]]);
  const latest = (itemKey: string) => Math.max(...REPORTS.filter((fixture) => fixture.item.key === itemKey).map((fixture) => fixture.item.rev));
  return {
    "byok-nsh-adapter": {
      "ByokShell.call": (method: string, params: Call["params"]) => {
        calls.push({ method, params });
        if (method === "thread.report") {
          const read = readOf(params.itemKey!, hostRev.get(params.itemKey!) ?? latest(params.itemKey!));
          if (read === undefined) throw Object.assign(new Error("no such report"), { code: "invalid_params" });
          return read;
        }
        if (method === "shell.saveFile") return { path: `/Users/reader/Downloads/${params.name}` };
        if (method === "shell.print") return { path: `/Users/reader/Library/Application Support/BYOK Bots/print/${params.name}` };
        if (method === "thread.retryReportBlock") {
          hostRev.set(params.itemKey!, (hostRev.get(params.itemKey!) ?? 1) + 1);
          return { rev: hostRev.get(params.itemKey!) };
        }
        return null;
      },
    },
  };
}

/** At 1200 pt the full view opens in the inspector column; below 1100 pt in a Sheet (#2702 D11, ADR-056 D8). */
async function launch(options: { width?: number; calls?: Call[]; locale?: string; colorScheme?: "light" | "dark" } = {}): Promise<App> {
  return open("./reports.fixture.tsx", {
    platform: "macos",
    width: options.width ?? 1200,
    height: 900,
    locale: options.locale ?? "en-US",
    colorScheme: options.colorScheme ?? "light",
    modules: reportShell(options.calls ?? []),
  });
}

async function show(app: App, name: string): Promise<void> {
  await app.press(`id:show-${name}`);
}

/** Opens report `key` from its card and waits for its view in the inspector column. */
async function openReport(app: App, key: string): Promise<void> {
  await app.press(`id:report-${key}-open`);
  await app.waitFor("id:inspector >> id:widget-inspector-details");
}

/** What a view shows: its texts, or its label when it has one. */
const shown = (app: App, id: string) => app.accessibility(`id:${id}`)?.name ?? null;
/** Whether the card's body shows `text` (the counts line's label is the counts in words). */
const cardShows = (app: App, key: string, text: string) => app.shows(`id:report-${key}-body >> text:${text}`);

const reads = (calls: Call[], itemKey: string) => calls.filter((call) => call.method === "thread.report" && call.params.itemKey === itemKey).length;

/** A theme color as `viewStyle` reports it. */
const token = (scheme: "light" | "dark", name: string) => RESOLVED_TOKENS[scheme][name];

describe("the report fixtures are reports that L1 accepts", () => {
  test("each spec but the newer node's validates, each payload parses, and each envelope is the one L1 builds", async () => {
    expect(validateReportLayout(SPEC, { evidence: () => [], subjectCodes: SUBJECTS }).ok).toBe(true);
    for (const fixture of [READY, ...FAILED, UNAVAILABLE, NEWER_KIND, BLANKS]) {
      const read = fixture.read!;
      expect(validateReportLayout(read.payload.spec, { evidence: () => [], subjectCodes: SUBJECTS }).ok).toBe(true);
      expect(reportPayload.safeParse(read.payload).success).toBe(true);
      const built = await buildReportEnvelope(read.payload, SUBJECTS);
      expect({ ...built, digest: fixture.item.envelope!.digest }).toEqual(fixture.item.envelope);
      expect(fixture.item.schemaVersion).toBe(REPORT_LAYOUT_SCHEMA_VERSION);
    }
  });
});

describe("the report summary card (ADR-056 D8)", () => {
  test("it shows the title, kind and subjects, counts in symbols and words, and the report's Data as of, and no narrative", async () => {
    const app = await launch();
    await show(app, "ready");
    expect(app.shows(`id:report-r1 >> text:${TEXT.title}`)).toBe(true);
    expect(app.shows("id:report-r1 >> text:Report · HBLH")).toBe(true);
    expect(cardShows(app, "r1", "▤ 3 blocks · ✓ 3 ready")).toBe(true);
    expect(app.accessibility("id:report-r1-counts")?.label).toBe("3 blocks, 3 ready");
    expect(shown(app, "report-r1-as-of")).toBe(`Data as of ${READY.item.envelope!.summary.asOf}`);
    expect(shown(app, "report-r1-notice")).toBe("");
    expect(app.shows(`text:${TEXT.reading}`)).toBe(false);
    expect(app.count("id:report-r1 >> role:image")).toBe(0);
    expect(app.shows("role:button[Open report Harbourline results review]")).toBe(true);
  });

  test("ADR-053 D2: in a real List, a new rev in any state keeps the card's height and the next row's Y", async () => {
    const app = await launch();
    await show(app, "states in a list");
    const states: readonly (() => boolean)[] = [
      () => cardShows(app, "r8", "▤ 3 blocks · ✓ 3 ready") && shown(app, "report-r8-notice") === "",
      () => cardShows(app, "r8", "▤ 3 blocks · ✓ 2 ready · ○ 1 not loaded") && shown(app, "report-r8-notice") === "Some blocks could not be loaded.",
      () => cardShows(app, "r8", "▤ 3 blocks · ✓ 3 ready") && shown(app, "report-r8-notice") === "Some data may be out of date.",
      () => app.shows("id:report-r8-check-updates") && shown(app, "report-r8-notice") === "Update the app to see this report.",
      () => app.shows("id:report-r8-unavailable") && shown(app, "report-r8-notice") === "",
    ];
    await app.press("id:state-0");
    expect(states[0]!()).toBe(true);
    const card = app.layout("id:report-r8");
    const next = app.layout("id:state-next");
    expect(card === null || next === null).toBe(false);
    for (let index = 1; index < states.length; index += 1) {
      await app.press(`id:state-${index}`);
      expect(states[index]!()).toBe(true);
      expect(app.layout("id:report-r8")?.height).toBe(card!.height);
      expect(app.layout("id:report-r8")?.y).toBe(card!.y);
      expect(app.layout("id:state-next")?.y).toBe(next!.y);
    }
  });
});

describe("a report the Host placed without an envelope (ADR-056 D5)", () => {
  test("its card keeps the frame, says in muted text that it can't be shown, cannot be opened, and reads no payload", async () => {
    for (const [locale, body, title] of [
      ["en-US", "This report can’t be shown.", "Report"],
      ["zh-Hans-CN", "此研报无法显示。", "研报"],
      ["zh-Hant-TW", "此研報無法顯示。", "研報"],
    ] as const) {
      const calls: Call[] = [];
      const app = await launch({ calls, locale });
      // The muted text color: the ready card's Data as of line.
      await show(app, "ready");
      const muted = app.spanStyle(`id:report-r1-as-of >> text:${shown(app, "report-r1-as-of")}`).color;
      await show(app, "no envelope");
      expect(app.shows(`id:report-r10 >> role:header[${title}]`)).toBe(true);
      expect(shown(app, "report-r10-unavailable")).toBe(body);
      expect(app.spanStyle(`id:report-r10-unavailable >> text:${body}`).color).toBe(muted);
      expect(muted).not.toBe(token("light", "destructive"));
      expect(app.shows("id:report-r10-counts")).toBe(false);
      expect(app.shows("id:report-r10-check-updates")).toBe(false);
      expect(shown(app, "report-r10-notice")).toBe("");
      expect(app.accessibility("id:report-r10-open")?.disabled).toBe(true);
      expect(app.shows("id:widget-inspector-details")).toBe(false);
      expect(reads(calls, "r10")).toBe(0);
    }
  });
});

describe("the report's full view (ADR-056 D8)", () => {
  test("at 1200 pt Open report shows the report in the inspector column, and Close gives the focus back to Open report", async () => {
    const app = await launch({ width: 1200 });
    await show(app, "ready");
    await openReport(app, "r1");
    expect(app.shows("id:inspector >> role:header[Report]")).toBe(true);
    expect(app.shows(`id:inspector >> role:header[${TEXT.title}]`)).toBe(true);
    expect(app.shows("id:widget-sheet-details")).toBe(false);
    await app.press("role:button[Close report]");
    expect(app.shows("id:inspector")).toBe(false);
    // The focus is back on Open report, so Return presses it.
    await app.keyboard.press("enter");
    await app.waitFor("id:inspector >> id:widget-inspector-details");
  });

  test("at 1024 pt Open report shows the report in a Sheet, and Escape gives the focus back to Open report", async () => {
    const app = await launch({ width: 1024 });
    await show(app, "ready");
    await app.press("id:report-r1-open");
    await app.waitFor(`id:widget-sheet-details >> role:header[${TEXT.title}]`);
    expect(app.shows("id:inspector")).toBe(false);
    await app.keyboard.press("escape");
    await app.waitFor("id:widget-sheet-details", { state: "gone" });
    await app.keyboard.press("enter");
    await app.waitFor(`id:widget-sheet-details >> role:header[${TEXT.title}]`);
  });

  test("an open report moves between the inspector and the Sheet as the window crosses 1100 pt, on the same tabs", async () => {
    const app = await launch({ width: 1200 });
    await show(app, "ready");
    await openReport(app, "r1");
    await app.press("id:inspector >> role:tab[Notes]");
    await app.setViewport(1024, 900);
    await app.waitFor("id:widget-sheet-details");
    await app.waitFor("id:inspector", { state: "gone" });
    expect(app.accessibility("id:widget-sheet-details >> role:tab[Notes]")?.selected).toBe(true);
    await app.press("id:widget-sheet-details >> role:tab[Data]");
    await app.setViewport(1200, 900);
    await app.waitFor("id:inspector >> id:widget-inspector-details");
    await app.waitFor("id:widget-sheet-details", { state: "gone" });
    expect(app.accessibility("id:widget-inspector-details >> role:tab[Data]")?.selected).toBe(true);
  });

  test("ADR-056 D16: the filter bar shows each filter at its default, and a value shows only what it selects", async () => {
    const app = await launch();
    await show(app, "filtered");
    await openReport(app, "r11");
    for (const heading of ["Key figures", "Valuation"]) expect(app.shows(`id:inspector >> role:header[${heading}]`)).toBe(true);
    expect(app.shows("id:report-node-fy_note")).toBe(true);
    expect(app.accessibility("id:report-filter-view-all")?.name).toBe("View: All");

    await app.press("id:report-filter-view-figures");
    expect(app.shows("id:inspector >> role:header[Valuation]")).toBe(false);
    expect(app.shows("id:report-block-b_kpis")).toBe(true);
    await app.press("id:report-filter-view-valuation");
    expect(app.shows("id:inspector >> role:header[Key figures]")).toBe(false);
    expect(app.shows("id:report-block-b_grid")).toBe(true);

    // Four options are a Select; Half year hides the note that only FY and TTM show.
    await app.press("id:report-filter-view-all");
    await app.press("id:report-filter-period");
    await app.press("text:Half year");
    expect(app.shows("id:report-node-fy_note")).toBe(false);
    expect(app.shows("id:report-block-b_kpis")).toBe(true);

    // The values stay with the open report as it moves to the Sheet, like its tabs.
    await app.setViewport(1024, 900);
    await app.waitFor("id:widget-sheet-details");
    expect(app.shows("id:widget-sheet-details >> id:report-block-b_kpis")).toBe(true);
    expect(app.shows("id:widget-sheet-details >> id:report-node-fy_note")).toBe(false);
  });

  test("ADR-056 D17: Export CSV saves the Data tab's tables, a figure as its unscaled number and text that could run quoted", async () => {
    const calls: Call[] = [];
    const app = await launch({ calls });
    await show(app, "filtered");
    await openReport(app, "r11");
    await app.press("id:widget-inspector-details >> role:tab[Data]");
    // The labels' colors follow the selection.
    expect(app.spanStyle("id:widget-inspector-details >> role:tab[Data] >> text:Data").color).toBe(token("light", "foreground"));
    expect(app.spanStyle("id:widget-inspector-details >> role:tab[Report] >> text:Report").color).toBe(token("light", "muted-foreground"));
    await app.press("id:report-export-csv");
    await app.waitFor("id:report-export-status");
    const saved = calls.find((call) => call.method === "shell.saveFile")!;
    expect(saved.params.name).toBe("HBLH dashboard.csv");
    const lines = saved.params.text!.split("\r\n");
    expect(lines[0]).toBe("\uFEFFHBLH dashboard");
    expect(lines).toContain("HBLH at a glance · HKD");
    expect(lines).toContain("Metric,Value,Change,Compared with");
    // 1,245.6 hundred million is 124,560,000,000; the change stays as shown; a missing value is blank.
    expect(lines).toContain("Market cap,124560000000,▼ −1.24B,2026-10-31");
    expect(lines).toContain("ROE,,,");
    expect(lines).toContain("8,43.2,45.5 (Base case),48.3,51.6");
    expect(saved.params.text!.endsWith("\r\n")).toBe(true);
    expect(shown(app, "report-export-status")).toBe("Saved to /Users/reader/Downloads/HBLH dashboard.csv");
  });

  test("ADR-056 D18: Print opens the Report tab as a print document: every tab panel, each block's tables, AI text labelled", async () => {
    const calls: Call[] = [];
    const app = await launch({ calls });
    await show(app, "ready");
    await openReport(app, "r1");
    await app.press("id:report-print");
    await app.waitFor("id:report-print-status");
    const printed = calls.find((call) => call.method === "shell.print")!;
    expect(printed.params.name).toBe(`${TEXT.title}.html`);
    const html = printed.params.html!;
    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(html).toContain(`<title>${TEXT.title}</title>`);
    expect(html).toContain(`<h1>${TEXT.title}</h1>`);
    expect(html).toContain(`<p class="muted">${TEXT.subtitle}</p>`);
    expect(html).toContain("<h2>Results</h2>");
    // Both panels of the tabs node, each under its label: paper cannot switch tabs.
    expect(html).toContain("<h3>Moves</h3>");
    expect(html).toContain("<h3>Notes</h3>");
    expect(html).toContain(TEXT.notes);
    // Model text is set apart and labelled, with the blocks it cites; a callout keeps its tone symbol.
    expect(html).toContain(`<p class="ai-label"><span class="ai-mark">✦</span> AI interpretation</p><p>${TEXT.reading}</p>`);
    expect(html).toContain("Based on: FY2025 vs FY2024, Statement lines, FY2025 vs FY2024");
    expect(html).toContain(`<h4>▲ ${TEXT.cautionTitle}</h4>`);
    // Each block: its title, its Data tables and its source with its own Data as of.
    for (const title of ["FY2025 vs FY2024", "Statement lines, FY2025 vs FY2024", "Watchlist, 2026-11-27"]) expect(html).toContain(`<h4>${title}</h4>`);
    expect(html.match(/<table>/g)!.length).toBeGreaterThanOrEqual(3);
    expect(html).toContain("Data as of ");
    // The page loads nothing and runs only its own print script.
    expect(html).toContain(`content="default-src 'none'; style-src 'unsafe-inline'; script-src '${PRINT_SCRIPT_HASH}'"`);
    expect(html).toContain(`<script>${PRINT_SCRIPT}</script>`);
    expect(html.match(/<script>/g)!.length).toBe(1);
    // Paper reads the theme's light tokens, and AI text the ai-narrative ones.
    expect(html).toContain("--ai-narrative:#f6eee6");
    expect(html).toContain("background:var(--ai-narrative)");
    expect(shown(app, "report-print-status")).toBe("Opened in your browser to print or save as PDF.");
  });

  test("ADR-056 D18: Print prints what the filters show now, and says which values they stand at", async () => {
    const calls: Call[] = [];
    const app = await launch({ calls });
    await show(app, "filtered");
    await openReport(app, "r11");
    await app.press("id:report-filter-view-figures");
    await app.press("id:report-print");
    await app.waitFor("id:report-print-status");
    const html = calls.find((call) => call.method === "shell.print")!.params.html!;
    expect(html).toContain("<strong>Report filters</strong> View: Figures · Period: Full year");
    expect(html).toContain("<h2>Key figures</h2>");
    expect(html).not.toContain("<h2>Valuation</h2>");
  });

  test("ADR-056 D18: the print script's policy hash is the hash of the script", async () => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(PRINT_SCRIPT));
    expect(PRINT_SCRIPT_HASH).toBe(`sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}`);
  });

  test("ADR-056 D18: print Markdown keeps no HTML, images or links, as the narrative on screen", async () => {
    expect(escapeHtml(`<b a="x">&'`)).toBe("&lt;b a=&quot;x&quot;&gt;&amp;&#39;");
    expect(markdownHtml("<script>alert(1)</script>")).toBe("<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>");
    expect(markdownHtml("See [the filing](https://example.com) and ![chart](https://example.com/c.png).")).toBe("<p>See the filing and chart.</p>");
    expect(markdownHtml("**Revenue** rose, *margin* held; `a<b`")).toBe("<p><strong>Revenue</strong> rose, <em>margin</em> held; <code>a&lt;b</code></p>");
    expect(markdownHtml("## Drivers\n- one\n- two\n\n1. first\n2. second")).toBe(
      '<p class="md-heading">Drivers</p><ul><li>one</li><li>two</li></ul><ol><li>first</li><li>second</li></ol>',
    );
    expect(markdownHtml("| Year | Margin |\n| --- | ---: |\n| 2025 | 31% |")).toBe(
      "<table><thead><tr><th>Year</th><th>Margin</th></tr></thead><tbody><tr><td>2025</td><td>31%</td></tr></tbody></table>",
    );
    expect(markdownHtml("> quoted\n> line two")).toBe("<blockquote><p>quoted<br>line two</p></blockquote>");
  });

  test("the Report tab maps every node, and the Data tab holds each block's table", async () => {
    const app = await launch();
    await show(app, "ready");
    await openReport(app, "r1");
    expect(app.shows("id:inspector >> text:Results and the watchlist")).toBe(true);
    expect(app.shows("id:inspector >> role:header[Results]")).toBe(true);
    for (const title of ["FY2025 vs FY2024", "Statement lines, FY2025 vs FY2024", "Watchlist, 2026-11-27"]) {
      expect(app.shows(`id:inspector >> role:header[${title}]`)).toBe(true);
    }
    // The cited blocks' titles follow the text.
    expect(app.shows("id:report-node-reading >> text:Based on: FY2025 vs FY2024, Statement lines, FY2025 vs FY2024")).toBe(true);
    expect(app.shows("id:report-node-caution >> text:▲")).toBe(true);
    expect(app.accessibility("id:report-node-caution >> label:Caution")).not.toBeNull();
    // A data block has no Expand footer: the view is the expanded one.
    expect(app.count("id:inspector >> role:button[Expand FY2025 vs FY2024]")).toBe(0);
    // Root-level tabs show their default panel, and switch.
    expect(app.shows("id:inspector >> text:Harbourline Holdings")).toBe(true);
    await app.press("id:inspector >> role:tab[Notes]");
    expect(app.shows("id:inspector >> text:Harbourline Holdings")).toBe(false);
    expect(app.shows(`id:report-node-notes_callout >> text:${TEXT.notes}`)).toBe(true);
    expect(app.shows("id:report-node-notes_callout >> text:ⓘ")).toBe(true);
    expect(app.accessibility("id:report-node-notes_callout >> label:Note")).not.toBeNull();

    await app.press("id:inspector >> role:tab[Data]");
    expect(app.count("id:inspector >> role:table")).toBeGreaterThanOrEqual(3);
    expect(app.shows(`text:${TEXT.reading}`)).toBe(false);
  });

  test("a data block is as tall as its content: its source line sits under all of it, primary or compact", async () => {
    const app = await launch({ width: 1024 });
    await show(app, "ready");
    await app.press("id:report-r1-open");
    await app.waitFor("id:widget-sheet-details");
    const bodies = [
      ["b_compare", "text:FY 2024-12-31: 6.11B"],
      ["b_statement", "role:image[Statement lines, FY2025 vs FY2024]"],
      ["b_statement", "text:Operating cash flow"],
    ] as const;
    for (const [block, content] of bodies) {
      const shown = app.layout(`id:report-block-${block} >> ${content}`)!;
      const source = app.layout(`id:report-block-${block}-source`)!;
      expect(shown.y + shown.height).toBeLessThanOrEqual(source.y);
    }
  });

  test("a grid keeps its two columns where they fit and is one column where they do not", async () => {
    const app = await launch();
    await show(app, "wide");
    const compare = app.layout("id:report-block-b_compare")!;
    const statement = app.layout("id:report-block-b_statement")!;
    expect(statement.y).toBe(compare.y);
    expect(statement.x).toBeGreaterThan(compare.x);
    await show(app, "narrow");
    const one = app.layout("id:report-block-b_compare")!;
    const two = app.layout("id:report-block-b_statement")!;
    expect(two.x).toBe(one.x);
    expect(two.y).toBeGreaterThan(one.y);
    // The inspector column is always one.
    await show(app, "ready");
    await openReport(app, "r1");
    expect(app.layout("id:report-block-b_statement")!.y).toBeGreaterThan(app.layout("id:report-block-b_compare")!.y);
  });

  test("Technical details is a closed disclosure that names the report, rev, schema, and each block's widget and attempts", async () => {
    const app = await launch();
    await show(app, "unavailable");
    await openReport(app, "r3");
    expect(app.accessibility("id:report-technical")?.expanded).toBe(false);
    expect(app.shows("text:r3 · revision 4")).toBe(false);
    await app.press("id:report-technical");
    for (const line of [
      "r3 · revision 4",
      "dynamic_report.v1",
      "b_compare · metric_compare · w1 · 1 attempt",
      "b_statement · statement_chart · w2 · 1 attempt",
      "b_watch · change_list · 4 attempts · NO_DATA",
    ]) {
      expect(app.texts()).toContain(line);
    }
  });

  test("the payload is read once for each (itemKey, rev), and again when a retry moves the rev", async () => {
    const calls: Call[] = [];
    const app = await launch({ calls });
    await show(app, "failed");
    await openReport(app, "r2");
    expect(app.shows("id:report-block-b_statement >> text:✕ This block could not be loaded.")).toBe(true);
    expect(reads(calls, "r2")).toBe(1);
    // Closing and opening again at the same rev reads nothing.
    await app.press("id:widget-inspector-close");
    await openReport(app, "r2");
    expect(reads(calls, "r2")).toBe(1);

    await app.press("id:report-block-b_statement-retry");
    await app.waitUntil(() => calls.some((call) => call.method === "thread.retryReportBlock"));
    expect(calls.filter((call) => call.method === "thread.retryReportBlock").map((call) => call.params)).toEqual([
      { botId: "fixture", itemKey: "r2", blockId: "b_statement" },
    ]);
    // The conversation reads the view again and the Host's item has rev 2: the view reads that rev's payload.
    await app.press("id:next-rev");
    await app.waitFor("id:report-block-b_statement-source");
    expect(reads(calls, "r2")).toBe(2);
    expect(app.shows("id:report-block-b_statement-retry")).toBe(false);
    expect(app.shows("text:✕ This block could not be loaded.")).toBe(false);
  });

  test("a block at its attempt limit offers no retry (L1 canRetryReportBlock), and a ready block none either", async () => {
    const app = await launch();
    await show(app, "unavailable");
    await openReport(app, "r3");
    expect(app.shows("id:report-block-b_watch >> text:○ No data for this block.")).toBe(true);
    expect(app.count("role:button[Try again]")).toBe(0);
    await show(app, "ready");
    await openReport(app, "r1");
    expect(app.count("role:button[Try again]")).toBe(0);
  });
});

/** One report with a block of each chart kind, from the golden widgets; the relative trend's first series has a name with markup. */
function chartsRead(): ReportRead {
  const golden = (name: string) => GOLDEN.find((fixture) => fixture.name === name)!.item as FinanceItem;
  const relative = golden("w06") as Extract<FinanceItem, { component: "relative_trend" }>;
  const items: readonly FinanceItem[] = [
    golden("w05"),
    golden("w04"),
    { ...relative, snapshot: { ...relative.snapshot, series: relative.snapshot.series.map((each, index) => (index === 0 ? { ...each, name: "<b>HBLH</b> & co" } : each)) } },
    golden("w03"),
    golden("w02"),
    golden("w08"),
  ];
  const blockId = (item: FinanceItem) => `b_${item.component}`;
  return {
    rev: 1,
    payload: {
      schemaVersion: REPORT_LAYOUT_SCHEMA_VERSION,
      reportId: "r20",
      spec: {
        schemaVersion: REPORT_LAYOUT_SCHEMA_VERSION,
        root: "root",
        elements: [
          { id: "root", type: "report_root", props: { title: "Charts", layout: "report" }, children: items.map((item) => item.component) },
          ...items.map((item) => ({ id: item.component, type: "data_block" as const, props: { blockId: blockId(item), emphasis: "primary" as const } })),
        ],
        blocks: items.map((item) => ({ blockId: blockId(item), kind: item.component, binding: { widgetId: item.id } })),
      },
      blocks: items.map((item) => ({
        blockId: blockId(item),
        attempts: [{ attemptId: "a1", status: "ready" as const, ref: item.id, snapshot: { ref: `${item.id}@${item.rev}`, digest: "d".repeat(64) }, asOf: item.source.asOf }],
      })),
    },
    items: items.map((item) => ({ ref: `${item.id}@${item.rev}`, item: item as unknown as ReportRead["items"][number]["item"] })),
  } as ReportRead;
}

describe("print charts: each chart kind prints as inline SVG above its tables (ADR-056 D18, #2819)", () => {
  const html = () => reportPrintHtml({ title: "Charts", asOf: "" }, chartsRead(), {});
  /** The chart of the printed block `title`: what comes between its title and its first table. */
  const block = (title: string) => {
    const found = html().split('<div class="block">').find((part) => part.startsWith(`<h4>${escapeHtml(title)}</h4>`))!;
    const chart = found.slice(0, found.indexOf("<table>"));
    expect(chart).toContain('<div class="chart">');
    expect(chart).toContain(`<svg role="img" aria-label="${escapeHtml(title)}`);
    return chart;
  };
  const count = (text: string, pattern: RegExp) => text.match(pattern)?.length ?? 0;
  /** The legend's names, in order. */
  const legend = (chart: string) => [...chart.matchAll(/<span><svg [^]*?<\/svg> ([^<]*)/g)].map((match) => match[1]!.trim());

  test("price_chart: one close line in the first chart color, named, with its first and last date", () => {
    const chart = block("Daily close, nine months");
    expect(legend(chart)).toEqual(["Close"]);
    expect(count(chart, /<path /g)).toBe(1);
    expect(chart).toContain("stroke:var(--chart-1)");
    expect(count(chart, />\d{4}-\d{2}-\d{2}<\/text>/g)).toBe(2);
  });

  test("price_trend: a candle and a volume bar per session in the up and down colors, without the indicator lines", () => {
    const chart = block("Close, moving averages and volume");
    expect(count(chart, /<rect /g)).toBe(2 * 120);
    expect(chart).toContain("fill:var(--price-up)");
    expect(chart).toContain("fill:var(--price-down)");
    expect(count(chart, /<path /g)).toBe(0);
  });

  test("relative_trend: each series by name, the benchmark dashed with a gap at each missing value, model text escaped", () => {
    const chart = block("Change since day 0, 120 sessions");
    expect(legend(chart)).toEqual(["&lt;b&gt;HBLH&lt;/b&gt; &amp; co", "KWNE", "Sample HK Composite (Benchmark)"]);
    expect(chart).not.toContain("<b>");
    // The benchmark misses rows 41, 42 and 77: three dashed runs, beside one line per subject.
    expect(count(chart, /<path [^>]*stroke-dasharray/g)).toBe(3);
    expect(count(chart, /<path /g)).toBe(2 + 3);
  });

  test("financial_trend: revenue and net income side by side per period, named, with the first and last period", () => {
    const chart = block("Revenue and net income, five years");
    expect(legend(chart)).toEqual(["Revenue", "Net income to parent"]);
    expect(count(chart, /<rect /g)).toBe(2 * 5);
    expect(chart).toContain(">2021-12-31</text>");
    expect(chart).toContain(">2025-12-31</text>");
  });

  test("statement_chart: a bar per period on each statement line, the periods in the legend", () => {
    const chart = block("Statement lines, FY2025 vs FY2024");
    expect(legend(chart)).toEqual(["FY 2025-12-31", "FY 2024-12-31"]);
    expect(count(chart, /<rect /g)).toBe(5 * 2);
    expect(chart).toContain(">Net income attributable to parents</text>");
  });

  test("peer_comparison: one bar chart per metric, the subject starred, a missing value without a bar", () => {
    const chart = block("Peers: returns, valuation and yield");
    expect(count(chart, /<svg role="img"/g)).toBe(3);
    expect(count(chart, />★ HBLH<\/text>/g)).toBe(3);
    expect(count(chart, /<rect /g)).toBe(3 * 5 - 1);
  });

  const golden = <K extends FinanceItem["component"]>(name: string) => GOLDEN.find((fixture) => fixture.name === name)!.item as Extract<FinanceItem, { component: K }>;

  test("price_trend: a session missing open, high or low prints its close only, without a wick or a direction", () => {
    const item = golden<"price_trend">("w04");
    const bars = [
      { date: "2026-11-24", open: 10, high: 12, low: 9, close: 11, volume: 100 },
      { date: "2026-11-25", open: 11, high: null, low: 8, close: 9, volume: 100 },
      { date: "2026-11-26", open: null, high: 13, low: 8, close: 12, volume: 100 },
    ];
    const chart = chartHtml({ ...item, snapshot: { ...item.snapshot, bars } }, "Incomplete sessions");
    // The one complete session has the only wick; the grid lines are horizontal.
    expect(count(chart, /<line x1="([\d.]+)" y1="[\d.]+" x2="\1"/g)).toBe(1);
    expect(chart).toContain("fill:var(--price-up)");
    expect(chart).not.toContain("fill:var(--price-down)");
    // Each incomplete session's close mark and volume bar are in the flat color.
    expect(count(chart, /fill:var\(--foreground\)/g)).toBe(2 * 2);
  });

  test("value scales stay finite and distinct for nearly equal and for very large values", () => {
    const item = golden<"price_chart">("w05");
    for (const closes of [[100.000000000001, 100.000000000002], [1, 1.79769e306], [-1.7e308, 1.7e308]]) {
      const points = closes.map((close, index) => [`2026-11-2${index + 1}`, close] as [string, number]);
      const chart = chartHtml({ ...item, snapshot: { ...item.snapshot, points } }, "Scale");
      expect(chart).not.toMatch(/NaN|Infinity/);
      const ys = [...chart.matchAll(/[ML][\d.]+ (-?[\d.]+)/g)].map((match) => Number(match[1]));
      expect(ys.length).toBe(2);
      expect(ys[0]).not.toBe(ys[1]);
    }
  });

  test("peer_comparison: a negative value's label stays above the plot's bottom, clear of the company codes", () => {
    const item = golden<"peer_comparison">("w08");
    const metric = item.snapshot.metrics[0]!.id;
    const values = { ...item.snapshot.values, [metric]: Object.fromEntries(item.snapshot.companies.map(({ code }, index) => [code, index === 0 ? -4 : 0])) };
    const chart = chartHtml({ ...item, snapshot: { ...item.snapshot, values } }, "Peers");
    const first = chart.slice(chart.indexOf("<svg"), chart.indexOf("</svg>"));
    const labels = [...first.matchAll(/<text x="[\d.]+" y="([\d.]+)" text-anchor="middle"[^>]*>([^<]*)<\/text>/g)];
    const codes = new Set(item.snapshot.companies.map(({ code }) => code));
    const isCode = (content: string) => codes.has(content.replace(/^★ /, ""));
    const codeTop = Math.min(...labels.filter(([, , content]) => isCode(content!)).map(([, y]) => Number(y))) - 10;
    const valueBottoms = labels.filter(([, , content]) => !isCode(content!)).map(([, y]) => Number(y));
    expect(valueBottoms.length).toBe(codes.size);
    // A label's baseline is its bottom; the 10px code line starts 10 units above its baseline.
    expect(Math.max(...valueBottoms)).toBeLessThan(codeTop);
  });

  test("the charts load nothing and run nothing: the print policy and its one script are unchanged", () => {
    const printed = html();
    expect(printed).toContain(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src '${PRINT_SCRIPT_HASH}'">`);
    expect(count(printed, /<script/g)).toBe(1);
    expect(printed).not.toMatch(/<image|<img|href=|url\(|<foreignObject/);
  });
});

describe("upgrade_required (ADR-056 D10)", () => {
  test("an envelope of an unknown schemaVersion keeps the card's frame, says what to do, and reads no payload", async () => {
    const calls: Call[] = [];
    const app = await launch({ calls });
    await show(app, "newer schema");
    expect(app.texts().some((text) => /^Update .+ to see this report\.$/.test(text))).toBe(true);
    expect(shown(app, "report-r7-notice")).toBe("Update the app to see this report.");
    expect(app.shows("id:report-r7-counts")).toBe(false);
    await openReport(app, "r7");
    expect(app.shows("id:report-upgrade")).toBe(true);
    expect(reads(calls, "r7")).toBe(0);
    await app.press("id:report-technical");
    expect(app.texts()).toContain("dynamic_report.v2 · upgrade_required");
    expect(app.texts().some((text) => text.includes("dynamic_report") && !text.startsWith("dynamic_report"))).toBe(false);
  });

  test("a payload with an unknown node type is upgrade_required in the full view, and draws nothing of it", async () => {
    const app = await launch();
    await show(app, "newer node");
    expect(cardShows(app, "r5", "▤ 3 blocks · ✓ 3 ready")).toBe(true);
    await openReport(app, "r5");
    expect(app.shows("id:report-upgrade")).toBe(true);
    expect(app.shows("id:report-block-b_compare")).toBe(false);
    await app.press("id:report-technical");
    expect(app.texts()).toContain("dynamic_report.v1 · upgrade_required");
  });

  test("an unknown block kind is upgrade_required for that block only", async () => {
    const app = await launch();
    await show(app, "newer kind");
    await openReport(app, "r6");
    expect(app.shows("id:report-block-b_flow-upgrade")).toBe(true);
    expect(app.texts().some((text) => /^Update .+ to see this part\.$/.test(text))).toBe(true);
    expect(app.shows("id:report-block-b_flow >> role:header[Data block]")).toBe(true);
    expect(app.shows("id:report-block-b_compare-source")).toBe(true);
    expect(app.shows("id:report-block-b_statement-source")).toBe(true);
    expect(app.shows("id:report-upgrade")).toBe(false);
  });
});

describe("the four visual invariants (ADR-056 D8), light and dark", () => {
  for (const scheme of ["light", "dark"] as const) {
    test(`1. model text is apart from the data, labelled AI interpretation in text and symbol (${scheme})`, async () => {
      const app = await launch({ colorScheme: scheme });
      await show(app, "ready");
      await openReport(app, "r1");
      expect(app.count("role:group[AI interpretation]")).toBe(2);
      for (const id of ["reading", "caution"]) {
        expect(app.viewStyle(`id:report-node-${id}`)?.backgroundColor).toBe(token(scheme, "ai-narrative"));
        expect(app.shows(`id:report-node-${id} >> text:✦`)).toBe(true);
        expect(app.shows(`id:report-node-${id} >> text:AI interpretation`)).toBe(true);
      }
      expect(app.spanStyle(`id:report-node-reading >> text:${TEXT.reading}`).color).toBe(token(scheme, "ai-narrative-foreground"));
      expect(app.spanStyle("id:report-node-reading >> text:✦").color).toBe(token(scheme, "ai-narrative-rule"));
      // The caution symbol has the warning color, and a data block never the narrative's background.
      expect(app.spanStyle("id:report-node-caution >> text:▲").color).toBe(token(scheme, "warning"));
      expect(app.viewStyle("id:report-block-b_compare")?.backgroundColor ?? null).not.toBe(token(scheme, "ai-narrative"));
    });

    // An undrawn block has no report fixture: fin-ui draws any snapshot that arrives (a malformed one only warns at its
    // prop boundary), and a read reaches the view as plain data, so no data makes it throw. The report keeps its drawing
    // boundary for a renderer that throws; the chat card's boundary is covered in widgets.test.tsx.
    test(`4. a failed or unavailable block is muted, never destructive (${scheme})`, async () => {
      const app = await launch({ colorScheme: scheme });
      const muted = () => app.spanStyle(`id:inspector >> text:${TEXT.subtitle}`).color;
      const cases = [
        ["failed", "r2", "b_statement", "✕ This block could not be loaded."],
        ["unavailable", "r3", "b_watch", "○ No data for this block."],
      ] as const;
      for (const [name, key, blockId, text] of cases) {
        await show(app, name);
        await openReport(app, key);
        expect(app.shows(`id:report-block-${blockId} >> text:${text}`)).toBe(true);
        const color = app.spanStyle(`id:report-block-${blockId} >> text:${text}`).color;
        expect(color).toBe(muted());
        expect(color).not.toBe(token(scheme, "destructive"));
        expect(app.viewStyle(`id:report-block-${blockId}`)?.backgroundColor ?? null).not.toBe(token(scheme, "destructive"));
      }
    });
  }

  test("1. the AI interpretation label is in each of the three languages", async () => {
    for (const [locale, label] of [["en-US", "AI interpretation"], ["zh-Hans-CN", "AI 解读"], ["zh-Hant-TW", "AI 解讀"]] as const) {
      const app = await launch({ locale });
      await show(app, "ready");
      await openReport(app, "r1");
      expect(app.count(`role:group[${label}]`)).toBe(2);
      expect(app.shows(`id:report-node-reading >> text:${label}`)).toBe(true);
    }
  });

  test("2. a missing value shows nothing, and a screen reader hears No value", async () => {
    const app = await launch();
    await show(app, "blanks");
    await openReport(app, "r9");
    // A single period has no earlier figures: each tile's earlier line is its label alone, and is read as no value.
    expect(app.count("id:report-block-b_compare >> text:Previous:")).toBe(2);
    expect(app.count("id:report-block-b_compare >> label:Previous: No value")).toBe(2);
    expect(app.texts().some((text) => text.includes("—"))).toBe(false);
  });

  test("3. the report and each block show their Data as of, and stale data is shown, not hidden", async () => {
    const app = await launch();
    await show(app, "ready");
    const asOf = `Data as of ${READY.item.envelope!.summary.asOf}`;
    expect(shown(app, "report-r1-as-of")).toBe(asOf);
    await openReport(app, "r1");
    expect(shown(app, "report-as-of")).toBe(asOf);
    for (const blockId of ["b_compare", "b_statement", "b_watch"]) {
      expect(app.accessibility(`id:report-block-${blockId}-source`)?.name).toMatch(/^findata · \S+ · Data as of \d{4}-\d{2}-\d{2}$/);
    }
    await show(app, "states in a list");
    await app.press("id:state-2");
    expect(shown(app, "report-r8-notice")).toBe("Some data may be out of date.");
    expect(shown(app, "report-r8-as-of")).toBe(`Data as of ${CARD_STATES[2]!.envelope!.summary.asOf}`);
  });
});

describe("keyboard and screen reader alone (ADR-056 D8)", () => {
  for (const width of [1200, 1024]) {
    test(`at ${width} pt the keyboard opens the report, switches its tabs, and gives the focus back on Escape or Close`, async () => {
      const app = await launch({ width });
      await show(app, "ready");
      const view = width === 1200 ? "id:widget-inspector-details" : "id:widget-sheet-details";
      // A press gives no control the focus: Shift-Tab reaches the window's last stop, Open report.
      await app.keyboard.press("shift+tab");
      await app.keyboard.press("enter");
      await app.waitFor(`${view} >> role:header[${TEXT.title}]`);
      // Close, then the panel's tab list: an arrow selects Data, and the other back. The Sheet gives its ✕ the focus as
      // it opens, so there one Tab reaches the tab list.
      if (width === 1200) await app.keyboard.press("tab");
      await app.keyboard.press("tab");
      await app.keyboard.press("right");
      expect(app.accessibility(`${view} >> role:tab[Data]`)?.selected).toBe(true);
      await app.keyboard.press("left");
      expect(app.accessibility(`${view} >> role:tab[Report]`)?.selected).toBe(true);
      // Then Print, then the report's own tab list.
      await app.keyboard.press("tab");
      await app.keyboard.press("tab");
      await app.keyboard.press("right");
      expect(app.accessibility(`${view} >> role:tab[Notes]`)?.selected).toBe(true);
      expect(app.shows(`${view} >> role:group[AI interpretation] >> role:header[${TEXT.notesTitle}]`)).toBe(true);
      if (width === 1024) {
        await app.keyboard.press("escape");
        await app.waitFor(view, { state: "gone" });
      } else {
        // Shift-Tab back past both tab lists and Print reaches Close.
        await app.keyboard.press("shift+tab");
        await app.keyboard.press("shift+tab");
        await app.keyboard.press("shift+tab");
        await app.keyboard.press("enter");
        await app.waitFor("id:inspector", { state: "gone" });
      }
      await app.keyboard.press("enter");
      await app.waitFor(`${view} >> role:header[${TEXT.title}]`);
    });
  }

  test("a screen reader finds Open report by name, the tabs, the AI interpretation groups, and each block's Data as of", async () => {
    const app = await launch();
    await show(app, "ready");
    expect(app.accessibility("id:report-r1-counts")?.label).toBe("3 blocks, 3 ready");
    await app.press(`role:button[Open report ${TEXT.title}]`);
    await app.waitFor("id:inspector >> id:widget-inspector-details");
    const panel = app.accessibility("id:widget-inspector-details")!;
    const flat = (node: typeof panel): (typeof panel)[] => [node, ...node.children.flatMap(flat)];
    const nodes = flat(panel);
    expect(nodes.filter((node) => node.role === "tablist").map((node) => node.name)).toEqual(["Report", "Report sections"]);
    expect(nodes.filter((node) => node.role === "group").map((node) => node.name)).toEqual(["AI interpretation", "AI interpretation"]);
    expect(nodes.filter((node) => node.role === "header" && node.level === 5).map((node) => node.name)).toEqual([
      "FY2025 vs FY2024",
      "Statement lines, FY2025 vs FY2024",
      "Watchlist, 2026-11-27",
    ]);
    for (const blockId of ["b_compare", "b_statement", "b_watch"]) {
      expect(app.accessibility(`id:report-block-${blockId}-source`)?.name).toContain("Data as of ");
    }
    await app.press("role:tab[Notes]");
    expect(app.count("role:group[AI interpretation]")).toBe(3);
  });
});

describe("a report in the app's transcript and inspector (#2702 D11, ADR-056 D8)", () => {
  const BOT: BotView = { id: "a", name: "Bot a", role: "Writes", persona: "Short.", model: "zai-chat", archived: false, state: "idle", pendingApprovals: 0, mainThreadId: "main:a" };
  const MODELS = [{ id: "zai-chat", label: "ZAI Chat", runtime: "pi", mcpToolsets: true, skills: true, keyProfile: false }];
  const row: ConversationItem = READY.item;

  /** A started shell whose Host runs and shows Bot a with the r1 report. */
  const shell = {
    "byok-nsh-adapter": {
      "ByokShell.start": { started: true, alreadyStarted: false, state: { state: "running", pid: 1, activeWork: 0 } },
      "ByokShell.call": (method: string, params: { botId?: string | null; itemKey?: string }) => {
        if (method === "keys.list") return [];
        if (method === "board.view") {
          const view = { bots: [BOT], roles: [{ id: "writer" }], models: MODELS, groups: [], needsYou: 0, busy: false };
          return params.botId === "a" ? { ...view, ...mainThread("a", [row]) } : view;
        }
        if (method === "thread.report") return readOf(params.itemKey!, 1);
        if (method === "activity.cards") return [];
        if (method === "bot.library") return { botId: params?.botId, threads: [] };
        if (method === "bot.memory") {
          return { resident: { byteCount: 100, limitBytes: 8192, overLimit: false, modifiedAt: "2026-12-07T10:00:00.000Z", text: "" }, notes: null, lastDream: null, nextDream: null };
        }
        return null;
      },
    },
  };

  async function openApp(width: number): Promise<App> {
    const app = await open("../../../../App.tsx", { platform: "macos", width, height: 900, modules: shell });
    await app.waitFor("id:conv-bot-a");
    await app.press("id:conv-bot-a");
    await app.waitFor("id:report-r1");
    return app;
  }

  test("at 1200 pt Open report takes the inspector, and closing gives the focus back to Open report", async () => {
    const app = await openApp(1200);
    await app.press(`role:button[Open report ${TEXT.title}]`);
    await app.waitFor(`id:inspector >> id:widget-inspector-panel >> role:header[${TEXT.title}]`);
    expect(app.shows("id:widget-sheet-details")).toBe(false);
    await app.press("id:widget-inspector-close");
    await app.waitFor("id:widget-inspector-panel", { state: "gone" });
    await app.keyboard.press("enter");
    await app.waitFor(`id:inspector >> id:widget-inspector-panel >> role:header[${TEXT.title}]`);
  });

  /** Open report, then the keyboard into the full view: Shift-Tab reaches the window's last stop, its Technical details. */
  async function focusInsideReport(app: App): Promise<void> {
    await app.press(`role:button[Open report ${TEXT.title}]`);
    await app.waitFor(`id:inspector >> id:widget-inspector-panel >> role:header[${TEXT.title}]`);
    await app.keyboard.press("shift+tab");
    await app.keyboard.press("space");
    expect(app.accessibility("id:report-technical")?.expanded).toBe(true);
  }

  test("at 1200 pt mod+alt+2 with the focus inside the report gives the focus to the Library tab", async () => {
    const app = await openApp(1200);
    await focusInsideReport(app);
    await app.keyboard.press("mod+alt+2");
    await app.waitFor("id:widget-inspector-panel", { state: "gone" });
    expect(app.accessibility("id:inspector-tab-library")?.selected).toBe(true);
    // The focus is on the newly selected tab (ARIA tabs pattern, DESIGN.md §22, §23), not on Open report.
    await app.keyboard.press("left");
    expect(app.accessibility("id:inspector-tab-threads")?.selected).toBe(true);
    expect(app.shows("id:widget-inspector-panel")).toBe(false);
  });

  test("at 1200 pt mod+alt+i with the focus inside the report gives the focus back to Open report", async () => {
    const app = await openApp(1200);
    await focusInsideReport(app);
    await app.keyboard.press("mod+alt+i");
    await app.waitFor("id:inspector", { state: "gone" });
    // The focus is back on Open report, so Return presses it.
    await app.keyboard.press("enter");
    await app.waitFor(`id:inspector >> id:widget-inspector-panel >> role:header[${TEXT.title}]`);
  });

  test("at 1024 pt Open report opens a Sheet, and Escape gives the focus back to Open report", async () => {
    const app = await openApp(1024);
    await app.press(`role:button[Open report ${TEXT.title}]`);
    await app.waitFor(`id:widget-sheet-details >> role:header[${TEXT.title}]`);
    expect(app.shows("id:inspector")).toBe(false);
    await app.keyboard.press("escape");
    await app.waitFor("id:widget-sheet-details", { state: "gone" });
    await app.keyboard.press("enter");
    await app.waitFor(`id:widget-sheet-details >> role:header[${TEXT.title}]`);
  });
});
