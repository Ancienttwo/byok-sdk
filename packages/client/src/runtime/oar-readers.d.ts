import type { RuntimeModelCatalog } from './runtime-reader-types.js';
import type { DshReaderLaunch, ModelReader, UsageReader, ReaderInstallation, OwnedReaderOptions } from './oar-reader-contract.js';

export declare const codexListModels: ModelReader;
export declare const codexAccountUsage: UsageReader;
export declare const claudeListModels: ModelReader;
export declare const claudeAccountUsage: UsageReader;
export declare function dshListModels(installation: ReaderInstallation, options: OwnedReaderOptions, launch: DshReaderLaunch): Promise<RuntimeModelCatalog>;
export declare const opencodeListModels: ModelReader;
export declare const antigravityAccountUsage: UsageReader;
export interface AntigravityAuthStatus {
  readonly kind: 'logged_in' | 'logged_out' | 'unknown';
  readonly source?: string;
  readonly detail?: string;
}
export declare function readAntigravityAuthStatus(installation: ReaderInstallation, options: OwnedReaderOptions): Promise<AntigravityAuthStatus>;
