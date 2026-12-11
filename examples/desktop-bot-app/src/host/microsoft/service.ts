import {
  MICROSOFT_SERVICE_SCOPES, type MicrosoftService, type MicrosoftView,
} from '../../bridge/domains/microsoft.ts';
import { OAuthConnection, type ConnectionOptions } from '../oauth/connection.ts';
import type { HostStore } from '../store/store.ts';

export const MICROSOFT_UNAVAILABLE: MicrosoftView = {
  state: 'unavailable', email: null, services: { onedrive: false, outlook: false }, login: null,
};

export class MicrosoftConnection extends OAuthConnection<MicrosoftService> {
  constructor({ store, ...options }: ConnectionOptions & { readonly store: HostStore }) {
    super({
      name: 'Microsoft', failure: 'microsoft_failed', expired: 'microsoft_expired',
      baseScopes: ['openid', 'email', 'offline_access', 'User.Read'], serviceScopes: MICROSOFT_SERVICE_SCOPES,
    }, store.oauthAccounts('microsoft'), options);
  }
}
