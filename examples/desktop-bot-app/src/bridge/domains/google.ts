import type { OAuthConnect, OAuthView } from './oauth.ts';
import type { BridgeDomain } from '../domain.ts';

export const GOOGLE_SERVICE_SCOPES = { drive: 'https://www.googleapis.com/auth/drive.file' } as const;
export type GoogleService = keyof typeof GOOGLE_SERVICE_SCOPES;
export type { OAuthLoginEvent as GoogleLoginEvent } from './oauth.ts';
export type GoogleView = OAuthView<GoogleService>;
export type GoogleConnect = OAuthConnect<GoogleService>;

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
