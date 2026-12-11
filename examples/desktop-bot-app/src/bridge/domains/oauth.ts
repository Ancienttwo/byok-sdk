import type { RoleLocale } from '../../host/conversation/catalog.ts';

export type OAuthLoginMode = 'browser' | 'device-code';
export type OAuthState = 'unavailable' | 'none' | 'signing_in' | 'connected' | 'expired';

export type OAuthLogin =
  | { readonly mode: 'browser' }
  | { readonly mode: 'device-code'; readonly verificationUrl: string; readonly userCode: string };

export interface OAuthView<Service extends string> {
  readonly state: OAuthState;
  readonly email: string | null;
  readonly services: Readonly<Record<Service, boolean>>;
  readonly login: OAuthLogin | null;
}

export type OAuthLoginEvent =
  | { readonly state: 'starting' }
  | { readonly state: 'challenge'; readonly verificationUrl: string; readonly userCode: string }
  | { readonly state: 'succeeded'; readonly email: string }
  | { readonly state: 'cancelled' }
  | { readonly state: 'failed'; readonly code: string; readonly message: string };

export interface OAuthConnect<Service extends string> {
  readonly mode?: OAuthLoginMode;
  readonly services: readonly Service[];
  readonly locale?: RoleLocale;
}
