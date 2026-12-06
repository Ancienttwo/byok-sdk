import type { ReportRead } from "../../../../../src/host/store/types.ts";
import { t } from "../../../i18n.ts";
import type { DataCell, DataTableModel } from "../widgets/data.ts";
import { blockTables, blockTitle, blockView } from "./model.ts";

/**
 * A report's Data tab as one CSV file (ADR-056 D17): each block's tables in the report's block order, each table its
 * title row, its header and its rows, with a blank line between tables. A block without tables is one row that says why.
 * A cell that shows one figure holds its unscaled number, so a spreadsheet can compute with it; any other cell holds the
 * text the Data tab shows. RFC 4180 quoting and CRLF line ends, with a byte order mark so that Excel reads it as UTF-8.
 */
export function reportCsv(title: string, read: ReportRead): string {
  const records: (readonly string[])[] = [[safe(title)]];
  for (const block of read.payload.spec.blocks) {
    const view = blockView(read, block.blockId);
    if (view === null) continue;
    records.push([]);
    if (view.state !== "ready") {
      const reason = view.state === "upgrade" ? "report.block.unknown" : `report.block.${view.state}`;
      records.push([safe(blockTitle(view)), safe(t(reason))]);
      continue;
    }
    blockTables(view.item).forEach((table, index) => {
      if (index > 0) records.push([]);
      records.push(...tableRecords(table));
    });
  }
  return "﻿" + records.map((record) => record.map(field).join(",")).join("\r\n") + "\r\n";
}

function tableRecords(table: DataTableModel): (readonly string[])[] {
  return [[safe(table.title)], table.header.map((cell) => safe(cell.text)), ...table.rows.map((row) => row.map(cellField))];
}

/** A number as JavaScript prints it in full, which every spreadsheet reads: no grouping, a dot for decimals. */
const cellField = (cell: DataCell) => (cell.value === undefined ? safe(cell.text) : String(cell.value));

/**
 * Text that a spreadsheet would run as a formula starts with an apostrophe instead (OWASP CSV injection): a model or a
 * data tool writes these texts, and opening the file must not run them. A number field is never text.
 */
const safe = (text: string) => (/^[=+\-@\t\r]/.test(text) ? `'${text}` : text);

/** A field is quoted when it holds a comma, a quote or a line break, and a quote inside is doubled (RFC 4180). */
const field = (text: string) => (/[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);

/** A file name from the report title: the characters a file system refuses become `-`, at most 80 of them. */
export function csvFileName(title: string): string {
  const base = title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-").replace(/^[.\s]+|[.\s]+$/g, "").slice(0, 80);
  return `${base === "" ? "report" : base}.csv`;
}
