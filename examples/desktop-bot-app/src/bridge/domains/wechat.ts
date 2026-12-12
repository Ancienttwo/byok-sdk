import type { BridgeDomain } from '../domain.ts';

export type WechatConnectionState = 'none' | 'signing_in' | 'waiting_hello' | 'connected' | 'expired';

export type WechatAuth =
  | { readonly state: 'challenge'; readonly qrUrl: string }
  | { readonly state: 'scanned' }
  | { readonly state: 'succeeded' }
  | { readonly state: 'failed'; readonly code: 'sign_in_expired' | 'sign_in_failed' };

export interface WechatView {
  readonly state: WechatConnectionState;
  readonly auth?: WechatAuth;
}

export interface WechatAuthEvent {
  readonly event: 'wechat.auth';
  readonly auth: WechatAuth;
}

export interface WechatMethods {
  'wechat.view': { params: undefined; result: WechatView };
  'wechat.connect': { params: undefined; result: WechatView };
  'wechat.cancel': { params: undefined; result: WechatView };
  'wechat.disconnect': { params: undefined; result: WechatView };
  'wechat.sendToSelf': { params: { text: string }; result: null };
}

export const WECHAT_DOMAIN = {
  renderer: ['wechat.view', 'wechat.connect', 'wechat.cancel', 'wechat.disconnect', 'wechat.sendToSelf'],
  main: [],
  shellToHost: [],
} as const satisfies BridgeDomain<WechatMethods>;
