/**
 * Format constants and hard bounds for web page artifacts (ADR-0070 D2, D3, D5).
 */

export const PAGE_MIME_TYPE = 'text/html;profile=mcp-app' as const;

export const MCP_APPS_PROTOCOL_VERSION = '2026-01-26' as const;

/** Exact CSP from ADR-0070 D5: inherited by the sandboxed srcdoc document, with no `'self'` so `file://` stays isolated. */
export const PAGE_SHELL_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'none'" as const;

export const PAGE_LIMITS = {
  /** Single version UTF-8 byte bound, leaving JSON-escaping headroom under the 1 MiB MCP stdio frame limit. */
  htmlMaxBytes: 512 * 1024,
  /** Single JSON-encoded HTML byte bound so every accepted page can be read back inside the 1 MiB MCP stdio frame. */
  htmlMaxJsonBytes: 1024 * 1024 - 16 * 1024,
  versionsPerPage: 50,
  pagesPerBot: 100,
  /** Total stored shell bytes per Bot so Host pre-update snapshots stay bounded. */
  botTotalBytes: 50 * 1024 * 1024,
  writesPerTurn: 4,
  titleMaxChars: 120,
  noteMaxChars: 240,
  editsMaxCount: 50,
} as const;
