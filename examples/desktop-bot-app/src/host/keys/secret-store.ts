import { loadSdkKoffiAsset } from '@byok-sdk/client/packaging';
import {
  ByokKeysError, LinuxSecretServiceSecretStore, MacOsKeychainSecretStore, WindowsCredentialManagerSecretStore,
  type ModelProviderSecretName, type SecretStore,
} from '@byok-sdk/keys';

export interface PlatformSecretStoreOptions {
  readonly secretServicePrefix?: string;
  readonly macosKeychainPath?: string;
  readonly nativeAssetRoot?: string;
}

/**
 * The OS credential store that custody writes and the Pi launcher reads; both
 * must name the same entries, so both build it here. There is no plaintext
 * fallback: Linux without `secret-tool` fails at the first operation with the
 * store's own message.
 */
export function platformSecretStore<TName extends string = ModelProviderSecretName>(options: PlatformSecretStoreOptions = {}): SecretStore<TName> {
  const servicePrefix = options.secretServicePrefix;
  switch (process.platform) {
    case 'darwin':
      return new MacOsKeychainSecretStore<TName>({ keychainPath: options.macosKeychainPath, servicePrefix });
    case 'linux':
      return new LinuxSecretServiceSecretStore<TName>({ servicePrefix });
    case 'win32': {
      // Packaged CJS and SEA Host processes pass nativeAssetRoot explicitly; workspace tests use node_modules.
      const koffi = options.nativeAssetRoot === undefined ? undefined : loadSdkKoffiAsset(options.nativeAssetRoot);
      return new WindowsCredentialManagerSecretStore<TName>({ servicePrefix, ...(koffi === undefined ? {} : { koffi }) });
    }
    default:
      throw new ByokKeysError('KEYCHAIN_UNAVAILABLE', `No OS credential store on ${process.platform}`);
  }
}
