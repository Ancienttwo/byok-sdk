import { visibleReportElements, type ReportFilterSelection, type ReportLayoutElement } from "@byok-sdk/protocol/report-layout";
import brand from "../../../../../brand.config.ts";
import type { ReportRead } from "../../../../../src/host/store/types.ts";
import { appLocale, t } from "../../../i18n.ts";
import { AI_NARRATIVE_PRINT_CSS } from "../../../components/index.ts";
import { paperTokensCss } from "../../../ui/index.ts";
import type { DataCell, DataTableModel } from "../widgets/data.ts";
import { blockSource, blockTables, blockTitle, blockView, citedTitles, elementIndex } from "./model.ts";
import { chartHtml, escapeHtml } from "./print-charts.ts";

/** What the print document shows above the report: its title, subtitle and report-level Data as of. */
export interface PrintHeader {
  readonly title: string;
  readonly subtitle?: string;
  /** The report-level "Data as of" line, or blank. */
  readonly asOf: string;
}

/**
 * The one script of the print document: it opens the browser's print dialog once the page has loaded, and the
 * screen-only Print button opens it again. The document's Content-Security-Policy allows only this script, by its hash.
 */
export const PRINT_SCRIPT =
  'addEventListener("load",()=>{document.getElementById("print").addEventListener("click",()=>print());print()});';

/** `sha256-` of `PRINT_SCRIPT` in base64; `reports.test.tsx` computes it again, so the two cannot drift. */
export const PRINT_SCRIPT_HASH = "sha256-xP95DFigFMw2VNxhwGhNsbPCBegBd1jig1xe76yZ8tY=";

/**
 * A report as one self-contained HTML document to print (ADR-056 D18): the Report tab's layout on paper. The filters
 * stand at the reader's values, and the document says which; every panel of a `tabs` node is printed under its label,
 * since paper cannot switch tabs; a grid is one column, as in the inspector. A data block prints its chart as inline
 * SVG (`chartHtml`), its Data tables (the same `blockTables` as the Data tab and CSV) and its source with its own Data
 * as of. Model text is escaped, Markdown
 * keeps no HTML, images or links (ADR-053 D8), and the policy lets the page load nothing and run only `PRINT_SCRIPT`.
 */
export function reportPrintHtml(header: PrintHeader, read: ReportRead, filters: ReportFilterSelection): string {
  const spec = read.payload.spec;
  const elements = elementIndex(read.payload);
  const visible = visibleReportElements(spec, filters);
  const root = elements.get(spec.root);
  const node = (id: string): string => {
    const element = elements.get(id);
    return element === undefined || !visible.has(id) ? "" : printElement(element);
  };
  const children = (ids: readonly string[]) => ids.map(node).join("");
  const printElement = (element: ReportLayoutElement): string => {
    switch (element.type) {
      case "section":
        return `<section><h2>${escapeHtml(element.props.heading)}</h2>${
          element.props.description ? `<p class="muted">${escapeHtml(element.props.description)}</p>` : ""
        }${children(element.children)}</section>`;
      case "grid":
        return `<div class="stack">${children(element.children)}</div>`;
      case "tabs":
        return element.children
          .flatMap((id) => {
            const panel = elements.get(id);
            return panel?.type === "tab_panel" ? [`<div class="panel"><h3>${escapeHtml(panel.props.label)}</h3>${children(panel.children)}</div>`] : [];
          })
          .join("");
      case "narrative":
        return narrative(markdownHtml(element.props.markdown), citedTitles(read, element.props.citations));
      case "callout": {
        const symbol = element.props.tone === "info" ? "ⓘ " : element.props.tone === "caution" ? "▲ " : "";
        const title = element.props.title ? `<h4>${escapeHtml(symbol + element.props.title)}</h4>` : "";
        return narrative(title + markdownHtml(element.props.body), citedTitles(read, element.props.citations));
      }
      case "data_block":
        return dataBlock(read, element.props.blockId);
      case "filter_bar":
        return filterLine(element, filters);
      case "report_root":
      case "tab_panel":
        return "";
    }
  };
  const lang = escapeHtml(appLocale());
  return [
    "<!DOCTYPE html>",
    `<html lang="${lang}"><head><meta charset="utf-8">`,
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src '${PRINT_SCRIPT_HASH}'">`,
    `<meta name="viewport" content="width=device-width, initial-scale=1">`,
    `<title>${escapeHtml(header.title)}</title><style>${PRINT_CSS}</style></head><body>`,
    `<div class="toolbar"><button id="print" type="button">${escapeHtml(t("report.print"))}</button></div>`,
    `<header><h1>${escapeHtml(header.title)}</h1>`,
    header.subtitle ? `<p class="muted">${escapeHtml(header.subtitle)}</p>` : "",
    header.asOf !== "" ? `<p class="muted">${escapeHtml(header.asOf)}</p>` : "",
    "</header><main>",
    root?.type === "report_root" ? children(root.children) : "",
    `</main><footer>${escapeHtml(t("report.printedFrom", { app: brand.productName }))}</footer>`,
    `<script>${PRINT_SCRIPT}</script></body></html>`,
  ].join("");
}

/** Model-written text, set apart and labelled as on screen (ADR-056 D8 invariant 1), with the titles it cites. */
function narrative(body: string, sources: readonly string[]): string {
  const cited = sources.length > 0 ? `<p class="sources">${escapeHtml(t("report.sources", { blocks: sources.join(t("report.listSeparator")) }))}</p>` : "";
  return `<aside class="ai"><p class="ai-label"><span class="ai-mark">✦</span> ${escapeHtml(t("report.aiLabel"))}</p>${body}${cited}</aside>`;
}

/** The filters at the values this print shows, so the paper says what it leaves out. */
function filterLine(element: Extract<ReportLayoutElement, { type: "filter_bar" }>, filters: ReportFilterSelection): string {
  const parts = element.props.filters.map((filter) => {
    const value = filters[filter.id] ?? filter.defaultValue;
    const label = filter.options.find((option) => option.value === value)?.label ?? value;
    return `${filter.label}: ${label}`;
  });
  return `<p class="filters"><strong>${escapeHtml(t("report.filters"))}</strong> ${escapeHtml(parts.join(" · "))}</p>`;
}

/** A data block: its title, its chart, its Data tables and its source line, or why it has none (as the Data tab says it). */
function dataBlock(read: ReportRead, blockId: string): string {
  const view = blockView(read, blockId);
  if (view === null) return "";
  const title = `<h4>${escapeHtml(blockTitle(view))}</h4>`;
  switch (view.state) {
    case "ready":
      return `<div class="block">${title}${chartHtml(view.item, blockTitle(view))}${blockTables(view.item).map(table).join("")}<p class="muted small">${escapeHtml(blockSource(view))}</p></div>`;
    case "upgrade":
      return `<div class="block">${title}<p class="muted">${escapeHtml(t("report.upgrade.block", { app: brand.productName }))}</p></div>`;
    case "failed":
      return `<div class="block">${title}<p class="muted">✕ ${escapeHtml(t("report.block.failed"))}</p></div>`;
    case "unavailable":
      return `<div class="block">${title}<p class="muted">○ ${escapeHtml(t("report.block.unavailable"))}</p></div>`;
  }
}

const cellHtml = (tag: "th" | "td", cell: DataCell) => `<${tag}${cell.numeric ? ' class="num"' : ""}>${escapeHtml(cell.text)}</${tag}>`;

function table(model: DataTableModel): string {
  return [
    "<table>",
    model.title === "" ? "" : `<caption>${escapeHtml(model.title)}</caption>`,
    `<thead><tr>${model.header.map((cell) => cellHtml("th", cell)).join("")}</tr></thead>`,
    `<tbody>${model.rows.map((row) => `<tr>${row.map((cell) => cellHtml("td", cell)).join("")}</tr>`).join("")}</tbody>`,
    "</table>",
  ].join("");
}

/**
 * The Markdown that `MarkdownView` draws in a narrative, as HTML, with the same limits (ADR-053 D8 `text`): no HTML
 * (it shows as text), no images (their alt text stays) and no links (their text stays). Paragraphs, headings, lists,
 * quotes, tables, code, bold and italic.
 */
export function markdownHtml(markdown: string): string {
  const blocks: string[] = [];
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  let at = 0;
  const take = (test: (line: string) => boolean): string[] => {
    const taken: string[] = [];
    while (at < lines.length && test(lines[at]!)) taken.push(lines[at++]!);
    return taken;
  };
  while (at < lines.length) {
    const line = lines[at]!;
    if (line.trim() === "") {
      at++;
    } else if (/^\s*```/.test(line)) {
      at++;
      const code = take((each) => !/^\s*```/.test(each));
      at++;
      blocks.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
    } else if (/^#{1,6}\s/.test(line)) {
      at++;
      blocks.push(`<p class="md-heading">${inline(line.replace(/^#{1,6}\s+/, "").replace(/\s+#+\s*$/, ""))}</p>`);
    } else if (/^\s*[-*+]\s/.test(line)) {
      const items = take((each) => /^\s*[-*+]\s/.test(each));
      blocks.push(`<ul>${items.map((item) => `<li>${inline(item.replace(/^\s*[-*+]\s+/, ""))}</li>`).join("")}</ul>`);
    } else if (/^\s*\d+[.)]\s/.test(line)) {
      const items = take((each) => /^\s*\d+[.)]\s/.test(each));
      blocks.push(`<ol>${items.map((item) => `<li>${inline(item.replace(/^\s*\d+[.)]\s+/, ""))}</li>`).join("")}</ol>`);
    } else if (/^\s*>/.test(line)) {
      const quoted = take((each) => /^\s*>/.test(each)).map((each) => each.replace(/^\s*>\s?/, ""));
      blocks.push(`<blockquote>${markdownHtml(quoted.join("\n"))}</blockquote>`);
    } else if (/^\s*\|/.test(line)) {
      blocks.push(markdownTable(take((each) => /^\s*\|/.test(each))));
    } else {
      const paragraph = take((each) => each.trim() !== "" && !/^(\s*([-*+>|]|\d+[.)])\s|#{1,6}\s|\s*```)/.test(each));
      blocks.push(`<p>${(paragraph.length > 0 ? paragraph : [lines[at++]!]).map(inline).join("<br>")}</p>`);
    }
  }
  return blocks.join("");
}

function markdownTable(rows: readonly string[]): string {
  const cells = (row: string) => row.trim().replace(/^\||\|$/g, "").split("|").map((cell) => inline(cell.trim()));
  const body = rows.filter((row) => !/^\s*\|?\s*:?-{2,}/.test(row));
  const [head, ...rest] = body;
  if (head === undefined) return "";
  return `<table><thead><tr>${cells(head).map((cell) => `<th>${cell}</th>`).join("")}</tr></thead><tbody>${rest
    .map((row) => `<tr>${cells(row).map((cell) => `<td>${cell}</td>`).join("")}</tr>`)
    .join("")}</tbody></table>`;
}

/** Inline Markdown on escaped text: code spans first, so that what they hold stays literal. */
function inline(text: string): string {
  return text
    .split(/(`[^`]+`)/)
    .map((part, index) =>
      index % 2 === 1
        ? `<code>${escapeHtml(part.slice(1, -1))}</code>`
        : escapeHtml(part)
            .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
            .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
            .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, "<strong>$2</strong>")
            .replace(/(^|[^*\w])\*(?=\S)(.+?)(?<=\S)\*(?!\*)/g, "$1<em>$2</em>"),
    )
    .join("");
}

/** A report on paper, A4 or Letter: the theme's light tokens (`paperTokensCss`), whatever the app's theme. */
const PRINT_CSS = [
  paperTokensCss(),
  AI_NARRATIVE_PRINT_CSS,
  "*{box-sizing:border-box}",
  'body{margin:0 auto;max-width:760px;padding:32px 24px;font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei UI","Noto Sans CJK SC",sans-serif;color:var(--foreground);background:var(--background)}',
  "h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;margin:24px 0 4px;padding-top:12px;border-top:1px solid var(--border)}",
  "section:first-child>h2{border-top:0;padding-top:0}h3{font-size:14px;margin:16px 0 6px}h4{font-size:13px;margin:0 0 6px}",
  "h1,h2,h3,h4{break-after:avoid}p{margin:0 0 6px}.muted{color:var(--muted-foreground)}.small{font-size:11px}header{margin-bottom:16px}",
  ".filters{font-size:12px;margin:0 0 12px}.block{margin:12px 0}.stack>*+*{margin-top:12px}",
  ".ai .sources{font-size:11px;margin:6px 0 0}.md-heading{font-weight:600}",
  ".ai ul,.ai ol{margin:0 0 6px;padding-left:20px}blockquote{margin:0 0 6px;padding-left:10px;border-left:2px solid var(--border)}",
  "code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px}pre{white-space:pre-wrap;margin:0 0 6px}",
  "table{width:100%;border-collapse:collapse;margin:0 0 8px;font-size:12px;font-variant-numeric:tabular-nums;break-inside:auto}",
  "caption{text-align:left;color:var(--muted-foreground);font-size:11px;padding:0 0 4px}th,td{text-align:left;padding:4px 6px;border-bottom:1px solid var(--border);vertical-align:top}",
  "th{color:var(--muted-foreground);font-weight:500}.num{text-align:right;white-space:nowrap}tr{break-inside:avoid}thead{display:table-header-group}",
  "footer{margin-top:24px;padding-top:8px;border-top:1px solid var(--border);color:var(--muted-foreground);font-size:11px}",
  ".chart{margin:0 0 8px;break-inside:avoid}.chart svg[role=img]{display:block;width:100%;height:auto;overflow:visible}",
  ".chart text{font-size:10px;fill:var(--muted-foreground);font-variant-numeric:tabular-nums}",
  ".chart-caption,.chart-legend{font-size:11px;color:var(--muted-foreground);margin:0 0 4px}.chart-heading{font-size:11px;font-weight:500;margin:8px 0 0}",
  ".chart-legend>span{display:inline-flex;align-items:center;gap:4px;margin-right:12px}",
  ".toolbar{display:flex;justify-content:flex-end;margin-bottom:8px}",
  "button{font:inherit;font-weight:500;padding:6px 12px;border:1px solid var(--border);border-radius:8px;background:var(--background);color:var(--foreground);cursor:pointer}",
  "@page{margin:16mm}@media print{body{max-width:none;padding:0}.toolbar{display:none}}",
].join("");
