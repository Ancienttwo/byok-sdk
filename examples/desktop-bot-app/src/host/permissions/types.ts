import type { HostReservedToolsetConfig } from '@byok-sdk/client';

/** Slice 2 owns the shared origin carried by a frozen K8 Turn. */
export type RequestOrigin = 'local' | 'cloud';

export interface ProductReservedToolsetSpec {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly config: HostReservedToolsetConfig;
  readonly attachment: 'all_bots' | 'selectable';
  readonly allowWithoutAsking?: boolean;
  readonly allowedOrigins?: readonly RequestOrigin[];
}

export interface LockedToolsetView {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly source: 'product';
  readonly locked: true;
  readonly readOnly: true;
  readonly attachment: ProductReservedToolsetSpec['attachment'];
  readonly servers: readonly { name: string; transport: 'stdio' | 'http'; approveTools: readonly string[] }[];
  readonly allowedOrigins: readonly RequestOrigin[];
}

export interface CloudPermissions {
  readonly userToolsets: readonly string[];
  readonly workspaceAccess: 'read_only' | 'disabled';
  readonly effectTools: 'refuse';
  readonly confirmationMode: 'refuse_typed';
  readonly routineMutations: 'refuse';
  readonly memoryMode: 'read_only';
}

export interface PermissionRulesView {
  readonly revision: number;
  readonly productToolsets: readonly LockedToolsetView[];
  readonly userToolsets: readonly { id: string; botAdmitted: boolean }[];
  readonly effects: { browser: boolean; desktop: boolean; cloudflare: boolean; watch: boolean };
  readonly rules: {
    readonly local: {
      readonly userToolsets: 'bot_selection';
      readonly workspaceAccess: 'bot_resources';
      readonly effectTools: 'allow';
      readonly confirmationMode: 'prompt';
      readonly routineMutations: 'allow';
      readonly memoryMode: 'inherit';
    };
    readonly cloud: CloudPermissions;
  };
}

export interface UpdateOriginPermissionsParams {
  readonly origin: RequestOrigin;
  readonly expectedRevision: number;
  readonly userToolsets?: readonly string[];
  readonly workspaceAccess?: CloudPermissions['workspaceAccess'];
  readonly effectTools?: 'allow' | 'refuse';
  readonly confirmationMode?: 'prompt' | 'refuse_typed';
}

export type PermissionMutationResult =
  | { readonly ok: true; readonly view: PermissionRulesView }
  | { readonly ok: false; readonly code: 'permission_toolset_locked' | 'permission_origin_invariant'
    | 'permission_revision_conflict' | 'permission_toolset_not_admitted' | 'permission_store_failed'; readonly message: string };
