import type { McpAuthorizationEvent, McpRemoteConnectionState } from '@byok-sdk/client';
import type { BridgeDomain } from '../domain.ts';

export const NOTION_ORIGINS = ['https://mcp.notion.com', 'https://www.notion.so', 'https://notion.so'] as const;
export const NOTION_ARTIFACT_KINDS = ['report', 'page'] as const;
export type NotionArtifactKind = (typeof NOTION_ARTIFACT_KINDS)[number];

export interface NotionArtifactRef {
  readonly botId: string;
  readonly artifactKey: string;
  readonly kind: NotionArtifactKind;
}

export interface NotionSaved {
  readonly artifactKey: string;
  readonly kind: NotionArtifactKind;
  readonly pageId: string;
  readonly url: string;
  readonly savedAt: number;
}

export interface NotionView {
  readonly state: McpRemoteConnectionState | 'signing_in';
}

export interface NotionAuthEvent {
  readonly event: 'notion.auth';
  readonly auth: McpAuthorizationEvent;
}

export interface NotionMethods {
  'notion.view': { params: undefined; result: NotionView };
  'notion.connect': { params: { mode?: 'browser' | 'link' } | undefined; result: NotionView };
  'notion.cancel': { params: undefined; result: NotionView };
  'notion.disconnect': { params: undefined; result: NotionView };
  'notion.save': { params: NotionArtifactRef & { locale?: 'en' | 'zh' }; result: NotionSaved };
  'notion.saved': { params: { botId: string }; result: readonly NotionSaved[] };
}

export const NOTION_DOMAIN = {
  renderer: ['notion.view', 'notion.connect', 'notion.cancel', 'notion.disconnect', 'notion.save', 'notion.saved'],
  main: [],
  shellToHost: [],
} as const satisfies BridgeDomain<NotionMethods>;
