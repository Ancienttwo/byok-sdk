import { GOOGLE_SERVICE_SCOPES, type GoogleService, type GoogleView } from '../../bridge/domains/google.ts';
import { OAuthConnection, type ConnectionOptions } from '../oauth/connection.ts';
import type { HostStore } from '../store/store.ts';

export const GOOGLE_UNAVAILABLE: GoogleView = {
  state: 'unavailable', email: null, services: { drive: false }, login: null,
};

export class GoogleConnection extends OAuthConnection<GoogleService> {
  constructor({ store, ...options }: ConnectionOptions & { readonly store: HostStore }) {
    super({
      name: 'Google', failure: 'google_failed', expired: 'google_expired',
      baseScopes: ['openid', 'email'], serviceScopes: { drive: [GOOGLE_SERVICE_SCOPES.drive] },
    }, { ...store.oauthAccounts('google'), read: () => store.googleAccount(), set: account => store.setGoogleAccount(account) }, options);
  }
}
