import { Keychain } from "byok-keychain";

/** Machine-readable error codes thrown by the native `byok-keychain` module. */
export const KEYCHAIN_ERROR_CODES = {
  KEY_INVALID: "KEYCHAIN_KEY_INVALID",
  VALUE_INVALID: "KEYCHAIN_VALUE_INVALID",
  VALUE_TOO_LARGE: "KEYCHAIN_VALUE_TOO_LARGE",
  UNAVAILABLE: "KEYCHAIN_UNAVAILABLE",
  READ_FAILED: "KEYCHAIN_READ_FAILED",
  WRITE_FAILED: "KEYCHAIN_WRITE_FAILED",
  DELETE_FAILED: "KEYCHAIN_DELETE_FAILED",
  CORRUPTED: "KEYCHAIN_CORRUPTED",
} as const;

export type KeychainErrorCode =
  (typeof KEYCHAIN_ERROR_CODES)[keyof typeof KEYCHAIN_ERROR_CODES];

export interface KeychainError extends Error {
  readonly code: KeychainErrorCode;
}

const VALID_CODES = new Set<string>(Object.values(KEYCHAIN_ERROR_CODES));

/** Narrows an unknown rejection from `byok-keychain` to a typed {@link KeychainError}. */
export function isKeychainError(error: unknown): error is KeychainError {
  if (!(error instanceof Error)) return false;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && VALID_CODES.has(code);
}

/** Narrow device-only opaque key-blob storage contract consumed by mobile screens and transport. */
export interface MobileKeychain {
  /** Reads the opaque blob stored under `key`, or `null` when absent. */
  get(key: string): Promise<Uint8Array | null>;
  /** Stores `value` as an opaque device-only blob under `key`, replacing any existing entry. */
  set(key: string, value: Uint8Array): Promise<void>;
  /** Deletes `key`; resolves `true` when an entry was removed or `false` when already absent. */
  delete(key: string): Promise<boolean>;
}

/** Default mobile keychain backed by the native `byok-keychain` Rust `nshm`. */
export const mobileKeychain: MobileKeychain = {
  get(key: string): Promise<Uint8Array | null> {
    return Keychain.get(key);
  },
  set(key: string, value: Uint8Array): Promise<void> {
    return Keychain.set(key, value);
  },
  delete(key: string): Promise<boolean> {
    return Keychain.delete(key);
  },
};
