/**
 * The deployment contract between the custody operations (`./custody`), which
 * upload the template and write its bindings, and the Worker runtime (`.`),
 * which reads them. One list, so the two never drift (ADR-059 D5, D6;
 * ADR-058 D7).
 */

/** Durable Object namespace binding of the `WatchHub` class. */
export const WATCH_HUB_BINDING = 'BYOK_WATCH_HUB';
/** The exported Durable Object class name; the first upload migrates it as a SQLite class. */
export const WATCH_HUB_CLASS = 'WatchHub';
/** The migration tag of the first upload. Upgrades keep it; DO state is never migrated (D5). */
export const WATCH_HUB_MIGRATION_TAG = 'v1';

/** Plain-text vars written on every upload. */
export const WATCH_VARS = Object.freeze({
  bindingId: 'BYOK_WATCH_BINDING_ID',
  /** Decimal positive integer; the DO instance is named `<bindingId>:<generation>`. */
  generation: 'BYOK_WATCH_GENERATION',
  /** Lowercase hex SHA-256 of the uploaded template bytes, reported by `/v1/status`. */
  templateDigest: 'BYOK_WATCH_TEMPLATE_DIGEST',
});

/** Secrets the template owns. Data-source secrets use catalog names, which may not start with `BYOK_WATCH_`. */
export const WATCH_SECRETS = Object.freeze({
  /** Lowercase hex SHA-256 of the Host's inbox key; the key itself never leaves the Host. */
  inboxKeyHash: 'BYOK_WATCH_INBOX_KEY_SHA256',
  /** Lowercase hex SHA-256 of the admin key; the key itself stays in the custody role. */
  adminKeyHash: 'BYOK_WATCH_ADMIN_KEY_SHA256',
});

/** Binding ids are Host-generated; they also name the script, which Cloudflare limits to lowercase. */
export const WATCH_BINDING_ID = /^[a-z0-9]{8,32}$/;
/** The script name of a binding. */
export function watchScriptName(bindingId: string): string {
  if (!WATCH_BINDING_ID.test(bindingId)) throw new RangeError(`bindingId must match ${WATCH_BINDING_ID}`);
  return `byok-watch-${bindingId}`;
}
/** The Durable Object instance name of a binding generation. */
export function watchHubName(bindingId: string, generation: number): string {
  return `${bindingId}:${generation}`;
}
