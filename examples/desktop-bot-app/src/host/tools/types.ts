/** Where a found tool lives: the person's own Claude or Codex set-up (#2896). */
export type FoundToolSource = 'claude' | 'codex';

/**
 * One skill folder or MCP server found in the person's own AIs.
 * - `importable`: one button adds it to this app.
 * - `added`: this app already has it (same folder, or same id with the same program).
 * - `needs_key`: a local program that reads keys from its environment; the app cannot pass keys to a tool yet.
 * - `remote`: a server on the internet (HTTP); the app cannot connect to one yet.
 * - `unsupported`: anything else (no usable name, switched off, unreadable entry).
 */
export interface FoundTool {
  readonly key: string;
  readonly kind: 'skill' | 'mcp';
  readonly source: FoundToolSource;
  readonly name: string;
  readonly description?: string;
  /** The id it would be saved under; absent when the name has no letters or digits to make one from. */
  readonly id?: string;
  readonly status: 'importable' | 'added' | 'needs_key' | 'remote' | 'unsupported';
  /** Skill folder (Host-side only use; the renderer never shows it in main views). */
  readonly path?: string;
  readonly server?: { readonly command: string; readonly args: readonly string[] };
}

export interface ToolsScanView {
  readonly found: readonly FoundTool[];
}

export type ImportOutcome =
  | { readonly key: string; readonly ok: true; readonly id: string }
  | { readonly key: string; readonly ok: false; readonly code: string; readonly message: string };

export interface ToolsImportParams {
  /** The `key`s to import, from the last `tools.scan`; at most 128. */
  readonly keys: readonly string[];
}

export interface ToolsImportResult {
  readonly results: readonly ImportOutcome[];
  readonly found: readonly FoundTool[];
}
