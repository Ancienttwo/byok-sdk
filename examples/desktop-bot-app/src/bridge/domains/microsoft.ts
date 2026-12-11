import type { BridgeDomain } from '../domain.ts';
import type { OAuthConnect, OAuthView } from './oauth.ts';

export const MICROSOFT_SERVICE_SCOPES = {
  onedrive: ['Files.ReadWrite.AppFolder'],
  outlook: ['Mail.ReadWrite', 'Calendars.Read'],
} as const;
export type MicrosoftService = keyof typeof MICROSOFT_SERVICE_SCOPES;
export type MicrosoftConnect = OAuthConnect<MicrosoftService>;
export type MicrosoftView = OAuthView<MicrosoftService>;

export const MICROSOFT_LINK_ORIGINS = [
  'https://microsoft.com', 'https://www.microsoft.com', 'https://login.microsoftonline.com',
  'https://onedrive.live.com', 'https://1drv.ms', 'https://outlook.live.com', 'https://outlook.office.com',
  'https://outlook.office365.com', 'https://account.live.com', 'https://myapps.microsoft.com',
] as const;

export interface MicrosoftMethods {
  'microsoft.view': { params: undefined; result: MicrosoftView };
  'microsoft.connect': { params: MicrosoftConnect; result: MicrosoftView };
  'microsoft.cancel': { params: undefined; result: MicrosoftView };
  'microsoft.disconnect': { params: undefined; result: MicrosoftView };
}

export const MICROSOFT_DOMAIN = {
  renderer: ['microsoft.view', 'microsoft.connect', 'microsoft.cancel', 'microsoft.disconnect'],
  main: [],
  shellToHost: [],
} as const satisfies BridgeDomain<MicrosoftMethods>;
