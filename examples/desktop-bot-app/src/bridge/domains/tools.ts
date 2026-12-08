import type { BridgeDomain } from '../domain.ts';
import type {
  ToolsAddParams, ToolsAddResult, ToolsCatalogView, ToolsImportParams, ToolsImportResult, ToolsScanView,
} from '../../host/tools/types.ts';

export type {
  CatalogCategory, CatalogEntryView, CatalogMissing, CatalogProgram, CatalogPublisher, FoundTool, FoundToolSource, ImportOutcome, ToolsAddParams, ToolsAddResult,
  ToolsCatalogView, ToolsImportParams, ToolsImportResult, ToolsScanView,
} from '../../host/tools/types.ts';

/**
 * Settings › Tools (#2896): what the person's own Claude and Codex already have, and a one-button import into this app;
 * and the catalog this repository maintains, each entry added with one button.
 */
export interface ToolsMethods {
  'tools.scan': { params: undefined; result: ToolsScanView };
  'tools.import': { params: ToolsImportParams; result: ToolsImportResult };
  'tools.catalog': { params: undefined; result: ToolsCatalogView };
  'tools.add': { params: ToolsAddParams; result: ToolsAddResult };
}

export const TOOLS_DOMAIN = {
  renderer: ['tools.scan', 'tools.import', 'tools.catalog', 'tools.add'],
  main: [],
  shellToHost: [],
} as const satisfies BridgeDomain<ToolsMethods>;
