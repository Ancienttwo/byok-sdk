/**
 * The `byok-cloudflare-custody` role (ADR-058 D5, D7; ADR-059 D5, D6): the Host executable re-entered under this argv
 * command reads one request on stdin, runs one Cloudflare or Worker admin operation with the credentials it reads from
 * the OS credential store, and prints one receipt line. No request carries a secret, and no receipt has a field that can
 * hold one: the Host passes only ids, URLs, hashes and versions, and gets back script names, URLs, digests, numbers and
 * times. Main imports nothing from here; the Host imports types only.
 */
import type { WatchAdminPut, WatchGenerationState } from '@byok-sdk/protocol/watch';

/** The argv command under which the Host executable re-enters as the Cloudflare custody role. */
export const CLOUDFLARE_CUSTODY_COMMAND = 'byok-cloudflare-custody';

/** The OS credential store namespace of every watch credential: the keys custody child writes it, the role reads it. */
export const WATCH_CREDENTIAL_NAMESPACE = 'cloudflare-watch';

/**
 * A credential the owner enters (ADR-058 D7) through the keys flow: the one-time account Admin token, the resident
 * per-Worker Editor token, or a data-source secret by its catalog name.
 */
export type WatchCredential = 'cloudflare_admin_token' | 'cloudflare_editor_token' | `source:${string}`;

const SOURCE_SECRET = /^[A-Z][A-Z0-9_]{0,63}$/;

/** The OS store entry of an owner credential. Entry names are `[a-z0-9_-]` (`@byok-sdk/keys` `SECRET_NAME_PATTERN`). */
export function credentialEntry(credential: WatchCredential): string {
  if (credential === 'cloudflare_admin_token') return 'cloudflare-admin-token';
  if (credential === 'cloudflare_editor_token') return 'cloudflare-editor-token';
  const name = credential.slice('source:'.length);
  if (!credential.startsWith('source:') || !SOURCE_SECRET.test(name)) throw new TypeError('A source credential is source:<CATALOG_SECRET_NAME>');
  return `source-${name.toLowerCase()}`;
}
/** The OS store entry of the Worker admin key, which the role generates at connect and never hands out. */
export const ADMIN_KEY_ENTRY = 'watch-admin-key';

/** Cloudflare account ids are 32 hex characters. */
export const ACCOUNT_ID = /^[0-9a-f]{32}$/;

/** Where the role finds the account and the Worker of the Host's binding. */
export interface BindingRef { readonly accountId: string; readonly bindingId: string }

export type CloudflareCustodyRequest =
  /** Which credentials the store holds, by presence only. */
  | { readonly op: 'status'; readonly sources: readonly string[] }
  /** `cloudflare_connect`: deploys with the Admin token, keeps the admin key, deletes the Admin token. */
  | ({ readonly op: 'connect'; readonly inboxKeyHash: string } & BindingRef)
  /** Proves the Editor token reaches this one Worker. */
  | ({ readonly op: 'verify_editor' } & BindingRef)
  /** `cloudflare_put_secret`: a data secret from the store straight into the Worker. */
  | ({ readonly op: 'put_secret'; readonly name: string } & BindingRef)
  /** `cloudflare_delete_secret`: removes a retired data or push-rotation secret from the Worker and local store (ADR-063 D2.3). */
  | ({ readonly op: 'delete_secret'; readonly name: string } & BindingRef)
  /** `cloudflare_rotate_inbox_key`: the new inbox key's hash replaces the old one. */
  | ({ readonly op: 'rotate_inbox_key'; readonly inboxKeyHash: string } & BindingRef)
  /** A watch card: the Worker copy of the ledger's `(watchId, version)` (ADR-059 D1). */
  | { readonly op: 'write_watch'; readonly url: string; readonly watchId: string; readonly put: WatchAdminPut }
  | { readonly op: 'remove_watch'; readonly url: string; readonly watchId: string }
  /** ADR-059 D5 step 1: the old generation's hub stops checking; its answer's `latestSeq` is final. */
  | { readonly op: 'seal_generation'; readonly url: string; readonly generation: number }
  /** D5 step 3, with the Editor token: deploys the embedded template as `generation` once the previous one is drained. */
  | ({ readonly op: 'upgrade_template'; readonly url: string; readonly generation: number } & BindingRef)
  /** A switch that did not happen: the sealed generation checks again. */
  | { readonly op: 'resume_generation'; readonly url: string; readonly generation: number }
  /** `cloudflare_disconnect`: deletes both tokens and the admin key; the data secrets stay the owner's. */
  | { readonly op: 'disconnect' };

export type CloudflareCustodyOp = CloudflareCustodyRequest['op'];

export interface CredentialPresence {
  readonly adminToken: boolean;
  readonly editorToken: boolean;
  readonly adminKey: boolean;
  /** By catalog secret name: whether custody holds a value. */
  readonly sources: Readonly<Record<string, boolean>>;
}

/** What each op answers. Every field is an id, a URL, a digest, a number, a time or a flag. */
export interface CloudflareCustodyResults {
  status: CredentialPresence;
  connect: { scriptName: string; url: string; templateDigest: string; generation: number; deployedAt: string };
  verify_editor: { scriptName: string; ok: true };
  put_secret: { scriptName: string; name: string; writtenAt: string };
  delete_secret: { scriptName: string; name: string; deletedAt: string };
  rotate_inbox_key: { scriptName: string; rotatedAt: string };
  write_watch: { watchId: string; version: number; state: string };
  remove_watch: { watchId: string; removed: true };
  seal_generation: WatchGenerationState;
  upgrade_template: { scriptName: string; templateDigest: string; generation: number; deployedAt: string };
  resume_generation: WatchGenerationState;
  disconnect: { deleted: readonly string[] };
}

export type CloudflareCustodyReceipt =
  | { readonly ok: true; readonly result: CloudflareCustodyResults[CloudflareCustodyOp] }
  | { readonly ok: false; readonly code: string; readonly message: string };

/** A refusal of the role, with a code the Host shows. */
export class CloudflareCustodyError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'CloudflareCustodyError';
    this.code = code;
  }
}
