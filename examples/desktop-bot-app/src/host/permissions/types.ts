import type { HostReservedToolsetConfig } from '@byok-sdk/client';

export type { RequestOrigin } from '@byok-sdk/protocol';
import type { RequestOrigin } from '@byok-sdk/protocol';

/** The owner's per-tool decision (ADR-058 D1 as revised by #2856): run, ask each time, or never. */
export type ToolDecision = 'allow' | 'ask' | 'deny';

/** One Host-known MCP tool on Settings › Permissions: what it touches, its default, and the decision in force. */
export interface HostToolView {
  readonly server: string;
  readonly tool: string;
  /** `browser` / `desktop` are the effects drivers; `product` a product toolset (`toolsetId` names it). */
  readonly family: 'browser' | 'desktop' | 'product';
  readonly toolsetId: string;
  readonly access: 'read' | 'write' | 'high-risk';
  /** From the tool's classification: effects tools run (their runner owns first-use grants), product reads per spec. */
  readonly defaultDecision: ToolDecision;
  readonly decision: ToolDecision;
}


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
  /**
   * Every Host-known MCP tool (browser, computer and product toolsets) with its default and the owner's decision. Local
   * offers follow it; a cloud-origin offer stays read-only whatever it says.
   */
  readonly tools: readonly HostToolView[];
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

/** Sets one tool's decision; `null` puts it back to its default. */
export interface SetToolDecisionParams {
  readonly expectedRevision: number;
  readonly server: string;
  readonly tool: string;
  readonly decision: ToolDecision | null;
}

export type PermissionMutationResult =
  | { readonly ok: true; readonly view: PermissionRulesView }
  | { readonly ok: false; readonly code: 'permission_toolset_locked' | 'permission_origin_invariant'
    | 'permission_revision_conflict' | 'permission_toolset_not_admitted' | 'permission_store_failed' | 'permission_tool_unknown';
    readonly message: string };
