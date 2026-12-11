import type { RoleLocale } from '../../host/conversation/catalog.ts';
import type { BridgeDomain } from '../domain.ts';

export const GOOGLE_SERVICE_SCOPES = { drive: 'https://www.googleapis.com/auth/drive.file' } as const;
export type GoogleService = keyof typeof GOOGLE_SERVICE_SCOPES;
export type GoogleLoginMode = 'browser' | 'device-code';
export type GoogleState = 'unavailable' | 'none' | 'signing_in' | 'connected' | 'expired';

export type GoogleLogin =
  | { readonly mode: 'browser' }
  | { readonly mode: 'device-code'; readonly verificationUrl: string; readonly userCode: string };

export interface GoogleView {
  readonly state: GoogleState;
  readonly email: string | null;
  readonly services: Readonly<Record<GoogleService, boolean>>;
  readonly login: GoogleLogin | null;
}

export type GoogleLoginEvent =
  | { readonly state: 'starting' }
  | { readonly state: 'challenge'; readonly verificationUrl: string; readonly userCode: string }
  | { readonly state: 'succeeded'; readonly email: string }
  | { readonly state: 'cancelled' }
  | { readonly state: 'failed'; readonly code: string; readonly message: string };

export interface GoogleConnect {
  readonly mode?: GoogleLoginMode;
  readonly services: readonly GoogleService[];
  readonly locale?: RoleLocale;
}

export interface GoogleMethods {
  'google.view': { params: undefined; result: GoogleView };
  'google.connect': { params: GoogleConnect; result: GoogleView };
  'google.cancel': { params: undefined; result: GoogleView };
  'google.disconnect': { params: undefined; result: GoogleView };
}

export const GOOGLE_DOMAIN = {
  renderer: ['google.view', 'google.connect', 'google.cancel', 'google.disconnect'],
  main: [],
  shellToHost: [],
} as const satisfies BridgeDomain<GoogleMethods>;
