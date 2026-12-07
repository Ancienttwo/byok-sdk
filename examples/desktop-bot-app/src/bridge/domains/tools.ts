import type { BridgeDomain } from '../domain.ts';
import type { ToolsImportParams, ToolsImportResult, ToolsScanView } from '../../host/tools/types.ts';

export type { FoundTool, FoundToolSource, ImportOutcome, ToolsImportParams, ToolsImportResult, ToolsScanView } from '../../host/tools/types.ts';

/**
 * Settings › Tools (#2896): what the person's own Claude and Codex already have, and a one-button import into this app.
 */
export interface ToolsMethods {
  'tools.scan': { params: undefined; result: ToolsScanView };
  'tools.import': { params: ToolsImportParams; result: ToolsImportResult };
}

export const TOOLS_DOMAIN = {
  renderer: ['tools.scan', 'tools.import'],
  main: [],
  shellToHost: [],
} as const satisfies BridgeDomain<ToolsMethods>;
