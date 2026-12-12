import type { BridgeDomain } from '../domain.ts';

export const CLI_CONNECTORS = ['feishu', 'dingtalk'] as const;
export type CliConnectorId = (typeof CLI_CONNECTORS)[number];
export type CliConnectionState = 'none' | 'signing_in' | 'connected' | 'needs_admin' | 'expired';
export type CliLoginMode = 'device-code' | 'browser';
export type CliLoginStep = 'create_app' | 'authorize';

/** The pages each CLI's sign-in may send the owner to; the app opens only these. */
export const CLI_LINK_ORIGINS: Readonly<Record<CliConnectorId, readonly string[]>> = {
  feishu: ['https://open.feishu.cn', 'https://accounts.feishu.cn', 'https://www.feishu.cn', 'https://open.larksuite.com', 'https://accounts.larksuite.com'],
  dingtalk: ['https://login.dingtalk.com', 'https://open.dingtalk.com', 'https://www.dingtalk.com', 'https://oapi.dingtalk.com'],
};

export type CliAuthProgress = { readonly step: CliLoginStep } & (
  | { readonly state: 'starting'; readonly mode: CliLoginMode }
  | { readonly state: 'challenge'; readonly mode: CliLoginMode; readonly verificationUrl: string; readonly userCode?: string }
  | { readonly state: 'needs_admin' | 'succeeded' | 'cancelled' }
  | { readonly state: 'failed'; readonly code: 'sign_in_failed' | 'sign_in_expired' }
);

export interface CliConnectorView {
  readonly state: CliConnectionState;
  readonly auth?: CliAuthProgress;
}

export const CLI_ARTIFACT_FORMATS = ['markdown', 'html', 'pdf'] as const;

/** The owner-selected export. PDF content is base64. The artifact id is stable across revisions. */
export interface CliSaveParams {
  readonly artifactId: string;
  readonly format: (typeof CLI_ARTIFACT_FORMATS)[number];
  readonly title: string;
  readonly content: string;
  /** The artifact revision that this save holds. */
  readonly rev: number;
}

export interface CliSavedArtifact {
  readonly url: string | null;
  /** The artifact revision that the saved remote copy holds. */
  readonly rev: number;
}

interface CliConnectorCalls {
  view: { params: undefined; result: CliConnectorView };
  connect: { params: { mode?: CliLoginMode } | undefined; result: CliConnectorView };
  cancel: { params: undefined; result: CliConnectorView };
  disconnect: { params: undefined; result: CliConnectorView };
  save: { params: CliSaveParams; result: CliSavedArtifact };
  saved: { params: Pick<CliSaveParams, 'artifactId' | 'format'>; result: CliSavedArtifact | null };
  sendToSelf: { params: { text: string }; result: null };
}

export type CliConnectorMethods<Id extends CliConnectorId = CliConnectorId> = {
  [Verb in keyof CliConnectorCalls as `${Id}.${Verb}`]: CliConnectorCalls[Verb];
};

const domain = <Id extends CliConnectorId>(id: Id) => ({
  renderer: [`${id}.view`, `${id}.connect`, `${id}.cancel`, `${id}.disconnect`, `${id}.save`, `${id}.saved`, `${id}.sendToSelf`],
  main: [],
  shellToHost: [],
} as const);

export const FEISHU_DOMAIN = domain('feishu') satisfies BridgeDomain<CliConnectorMethods<'feishu'>>;
export const DINGTALK_DOMAIN = domain('dingtalk') satisfies BridgeDomain<CliConnectorMethods<'dingtalk'>>;
