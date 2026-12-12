export interface ToolsConnectParams {
  /** Opaque lookup key and reviewed revision, never a credential. */
  readonly key: string;
  readonly revision: string;
}

export interface ToolConnection extends ToolsConnectParams {
  readonly kind: 'oauth' | 'key';
  /** The approved endpoint or local program shown for review. */
  readonly target: string;
  readonly connected?: boolean;
}

export type ToolsConnectResult =
  | { readonly ok: true; readonly id: string }
  | { readonly ok: false; readonly code: string };

/** Where a found tool lives: the person's own Claude or Codex set-up (#2896). */
export type FoundToolSource = 'claude' | 'codex';

/**
 * One skill folder or MCP server found in the person's own AIs.
 * - `importable`: one button adds it to this app.
 * - `added`: this app already has it (same folder, or same id with the same program).
 * - `needs_key`: a local program needing a key. Only a reviewed connection can be added.
 * - `remote`: an HTTP server. Only a reviewed connection can be added.
 * - `needs_program`: a local server whose program (`npx`, `uvx`, …) is not on this computer's `PATH`.
 * - `unsupported`: anything else (no usable name, switched off, unreadable entry).
 */
export interface FoundTool {
  readonly connection?: ToolConnection;
  readonly key: string;
  readonly kind: 'skill' | 'mcp';
  readonly source: FoundToolSource;
  readonly name: string;
  readonly description?: string;
  /** The id it would be saved under; absent when the name has no letters or digits to make one from. */
  readonly id?: string;
  readonly status: 'importable' | 'added' | 'needs_key' | 'remote' | 'needs_program' | 'unsupported';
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

/** The shelves of the Tools catalog (#2896), shown as category chips. */
export type CatalogCategory = 'docs' | 'data' | 'design' | 'web' | 'finance' | 'writing' | 'calendar' | 'chat' | 'code';

/** Who made a catalog entry: Anthropic's open skills, or this app's own. */
export type CatalogPublisher = 'anthropic' | 'app';

/** A program a catalog skill runs from `PATH`; the renderer names each one. */
export type CatalogProgram = 'python3' | 'node' | 'soffice' | 'pandoc' | 'pdftoppm';

/** Something a catalog skill needs that this computer does not have: a program, or a Python package by install name. */
export type CatalogMissing =
  | { readonly kind: 'program'; readonly name: CatalogProgram }
  | { readonly kind: 'python'; readonly name: string };

export type CatalogInstallKind = 'files' | 'libreoffice';

export interface CatalogInstallItem {
  readonly kind: CatalogInstallKind;
  readonly bytes: number;
}

export interface CatalogInstallPlan {
  readonly items: readonly CatalogInstallItem[];
  readonly supported: boolean;
}

export type CatalogInstallErrorCode = 'network' | 'checksum' | 'disk_full' | 'unsupported_platform' | 'cancelled' | 'install_failed';

export interface CatalogInstallProgress {
  readonly state: 'queued' | 'downloading' | 'installing' | 'failed';
  /** What the running step installs; absent while queued and while the skill itself is being added. */
  readonly kind?: CatalogInstallKind;
  readonly step: number;
  readonly steps: number;
  readonly fraction?: number;
  readonly error?: CatalogInstallErrorCode;
}

/**
 * One entry of the Tools catalog that this repository maintains (`src/host/tools/catalog.ts`). Titles and descriptions
 * live in the renderer's locale files under `tools.catalog.item.<id>.*`.
 * - `added`: this app has the skill from this entry.
 * - `addable`: one button downloads it (checked against the catalog) and adds it.
 * - `needs_program`: this computer lacks something the skill runs (`missing`); `install` describes what the Host can do.
 */
export interface CatalogEntryView {
  /** The previously approved program changed or disappeared. Remove its toolset before installing a replacement. */
  readonly connectionChanged?: boolean;
  readonly connection?: ToolConnection;
  readonly id: string;
  readonly kind: 'skill' | 'mcp';
  readonly category: CatalogCategory;
  readonly publisher: CatalogPublisher;
  /** Its publisher is who it says: an official source this repository pins by content. */
  readonly verified: boolean;
  /** On the 精选 shelf. */
  readonly featured: boolean;
  /** When the catalog took it in (YYYY-MM-DD); 新上架 lists the ones from the last 30 days. */
  readonly addedOn: string;
  readonly status: 'added' | 'addable' | 'needs_program' | 'remote' | 'needs_key';
  /** What this computer still lacks for the skill; empty unless `needs_program`. */
  readonly missing: readonly CatalogMissing[];
  readonly install?: CatalogInstallPlan;
  readonly progress?: CatalogInstallProgress;
}

export interface ToolsCatalogView {
  readonly entries: readonly CatalogEntryView[];
}

export interface ToolsAddParams {
  /** A catalog entry's `id`. */
  readonly id: string;
}

export type ToolsAddResult =
  | { readonly ok: true; readonly id: string; readonly entries: readonly CatalogEntryView[] }
  | { readonly ok: false; readonly code: string; readonly message: string; readonly entries: readonly CatalogEntryView[] };
