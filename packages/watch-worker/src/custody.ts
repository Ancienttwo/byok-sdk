/**
 * Cloudflare operations of the `byok-cloudflare-custody` role process
 * (ADR-058 D5, D7; ADR-059 D5, D6). Pure functions: the role reads the token
 * from the OS credential store and passes it in; nothing here stores anything.
 *
 * Invariants (ADR-058 D7):
 * - Tokens, the admin key and data-source secret values exist only in the role.
 *   Every function returns a receipt whose type has no field able to carry a
 *   secret: script names, URLs, digests, numbers, ISO times.
 * - Errors are {@link WatchCustodyError}s built from status codes, Cloudflare's
 *   numeric error codes and scrubbed messages, never from a request.
 * - Two tokens. `connectWatchWorker` runs with the account-level Workers Admin
 *   token, which the role deletes right after; every later operation runs with
 *   the resident "Individual Workers › Editor" token scoped to this one Worker,
 *   proven by {@link verifyWatchEditorToken} right after connect.
 * - The Host's inbox key reaches this module only as its SHA-256; the admin key
 *   is generated here, its SHA-256 is written as the Worker secret, and the key
 *   itself stays in the role.
 *
 * Cloudflare API sources, read 2026-12-04:
 * - Upload Worker (`PUT /accounts/{account_id}/workers/scripts/{script_name}`, multipart with a
 *   JSON `metadata` part, `application/javascript+module` parts):
 *   https://developers.cloudflare.com/api/resources/workers/subresources/scripts/methods/update/
 * - Metadata fields (`main_module`, `compatibility_date`, `plain_text` / `secret_text` /
 *   `durable_object_namespace` bindings): https://developers.cloudflare.com/workers/configuration/multipart-upload-metadata/
 * - `keep_bindings` ("binding types to keep from previous_upload") and `migrations`
 *   (`new_tag`, `old_tag`, `new_sqlite_classes`): https://developers.cloudflare.com/api/terraform/resources/workers/subresources/scripts
 * - Durable Object `migrations` are the legacy flow beside the declarative `exports`, which
 *   applies only through `wrangler deploy`; the REST upload still takes `migrations`:
 *   https://developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/ and
 *   https://developers.cloudflare.com/durable-objects/reference/durable-object-class-migrations-legacy/
 * - Script secret (`PUT .../scripts/{script_name}/secrets`, `{ name, text, type: 'secret_text' }`):
 *   https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/secrets/methods/update
 * - Delete script secret (`DELETE .../scripts/{script_name}/secrets/{secret_name}`):
 *   https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/secrets/methods/delete/
 * - workers.dev route (`POST .../scripts/{script_name}/subdomain`, `{ enabled, previews_enabled }`):
 *   https://developers.cloudflare.com/api/typescript/resources/workers/subresources/scripts/subresources/subdomain/methods/create/
 * - Account subdomain (`GET /accounts/{account_id}/workers/subdomain` → `result.subdomain`):
 *   https://developers.cloudflare.com/workers/platform/claim-deployments/
 * - Script settings (`GET .../scripts/{script_name}/script-settings`):
 *   https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/settings/methods/get/
 * - Per-Worker roles (Editor reads, updates and deploys existing Workers; cannot create or delete):
 *   https://developers.cloudflare.com/workers/authorization/workers/
 * - User API tokens page: https://developers.cloudflare.com/fundamentals/api/get-started/create-token/
 */
import {
  isWatchId,
  isWatchSecretName,
  parseWatchGenerationState,
  WATCH_DIGEST,
  WATCH_RESERVED_SECRET_PREFIX,
  WATCH_ROUTES,
  WatchWireError,
  type WatchAdminPut,
  type WatchGenerationState,
  type WatchRunState,
} from '@byok-sdk/protocol/watch';
import { WATCH_SECRETS, watchScriptName } from './env.js';
import { cloudflareCall, cloudflareRequest, scriptUploadForm, type CloudflareCall } from './custody/cloudflare-api.js';
import { scrub, WatchCustodyError } from './custody/errors.js';
import { KEY_SHAPE, randomKey, sha256Hex, workerOrigin } from './host/keys.js';

export { WatchCustodyError, type CloudflareErrorDetail, type WatchCustodyErrorCode } from './custody/errors.js';
/** The script name a binding id deploys as: the name the owner finds in the dashboard. */
export { watchScriptName } from './env.js';

/** Lowercase hex SHA-256 of the template bytes: the `templateDigest` a Host ships and `/v1/status` reports (ADR-059 D5). */
export function watchTemplateDigest(bytes: Uint8Array): Promise<string> {
  return sha256Hex(bytes);
}

/** A Cloudflare account and the token the role read for this one operation. */
export interface CloudflareAccess {
  readonly accountId: string;
  readonly apiToken: string;
  readonly fetch?: typeof fetch;
  /** Defaults to `https://api.cloudflare.com/client/v4`. */
  readonly apiBase?: string;
}

/** The bundled Worker module the Host ships. */
export interface WatchTemplate {
  readonly bytes: Uint8Array;
  readonly compatibilityDate: string;
  /** The module's part name; defaults to `worker.js`. */
  readonly mainModule?: string;
}

/** What an upload changed. No field can carry a secret. */
export interface WatchDeployReceipt {
  readonly scriptName: string;
  readonly templateDigest: string;
  readonly generation: number;
  readonly deployedAt: string;
}

/** {@link WatchDeployReceipt} of the first upload, with the workers.dev origin the Host's binding record keeps. */
export interface WatchConnectReceipt extends WatchDeployReceipt {
  readonly url: string;
}

const COMPATIBILITY_DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAIN_MODULE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}\.m?js$/;
const HOSTNAME_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function scriptOf(bindingId: string): string {
  try { return watchScriptName(bindingId); } catch (error) { throw new WatchCustodyError('input_invalid', (error as Error).message); }
}

function templateOf(template: WatchTemplate): { bytes: Uint8Array; mainModule: string; compatibilityDate: string } {
  const mainModule = template.mainModule ?? 'worker.js';
  if (!MAIN_MODULE.test(mainModule)) throw new WatchCustodyError('input_invalid', 'mainModule must be a .js or .mjs file name');
  if (!COMPATIBILITY_DATE.test(template.compatibilityDate)) throw new WatchCustodyError('input_invalid', 'compatibilityDate must be YYYY-MM-DD');
  if (!(template.bytes instanceof Uint8Array) || template.bytes.byteLength === 0) throw new WatchCustodyError('input_invalid', 'template bytes are empty');
  return { bytes: template.bytes, mainModule, compatibilityDate: template.compatibilityDate };
}

function digestOf(value: string, what: string): string {
  if (!WATCH_DIGEST.test(value)) throw new WatchCustodyError('input_invalid', `${what} must be lowercase hex SHA-256`);
  return value;
}

/**
 * `cloudflare_connect`, with the one-time account-level Workers Admin token
 * (ADR-058 D7). In one script upload: the template, the first and only
 * migration (`new_sqlite_classes: [WatchHub]`), the vars (binding id,
 * generation 1, template digest) and both secrets (the Host's inbox key hash
 * and the hash of an admin key generated here), so the Worker never runs
 * without its credentials. It reads the account's workers.dev subdomain first,
 * then uploads, then enables the workers.dev route.
 *
 * `bindingId` must be fresh: a reconnect is a new binding and a new generation
 * (ADR-059 D5), and the upload of an existing script fails on its migration tag.
 *
 * Any other error means nothing was created: it came before the upload, or
 * Cloudflare refused the upload with a 4xx. A failure whose upload may have
 * landed (no answer, a 5xx, an unreadable 2xx, or any step after it) is
 * `connect_incomplete`, naming the script, so the caller keeps the binding id
 * for the owner to find that Worker.
 *
 * The returned `adminKey` stays in the role, which stores it in the OS
 * credential store; it is never forwarded. After this resolves, the role
 * deletes the Admin token and proves the resident Editor token with
 * {@link verifyWatchEditorToken}.
 */
export async function connectWatchWorker(
  access: CloudflareAccess,
  input: { bindingId: string; template: WatchTemplate; inboxKeyHash: string },
): Promise<{ receipt: WatchConnectReceipt; adminKey: string }> {
  const call = cloudflareCall(access);
  const scriptName = scriptOf(input.bindingId);
  const template = templateOf(input.template);
  const inboxKeyHash = digestOf(input.inboxKeyHash, 'inboxKeyHash');
  const adminKey = randomKey();
  const adminKeyHash = await sha256Hex(adminKey);
  const templateDigest = await watchTemplateDigest(template.bytes);
  const generation = 1;
  // Read before the upload, so an account without a workers.dev subdomain is refused with nothing created.
  const subdomain = await accountSubdomain(call);
  const form = scriptUploadForm({
    bindingId: input.bindingId, generation, templateDigest, ...template,
    secrets: { [WATCH_SECRETS.inboxKeyHash]: inboxKeyHash, [WATCH_SECRETS.adminKeyHash]: adminKeyHash },
  });
  try {
    await cloudflareRequest(call, 'PUT', `/workers/scripts/${scriptName}`, form, [adminKey]);
  } catch (error) {
    if (error instanceof WatchCustodyError && error.status !== undefined && error.status >= 400 && error.status < 500) throw error;
    throw incomplete(scriptName, error);
  }
  try {
    const deployedAt = new Date().toISOString();
    await cloudflareRequest(call, 'POST', `/workers/scripts/${scriptName}/subdomain`, { enabled: true, previews_enabled: false });
    const url = `https://${scriptName}.${subdomain}.workers.dev`;
    return { receipt: { scriptName, url, templateDigest, generation, deployedAt }, adminKey };
  } catch (error) {
    throw incomplete(scriptName, error);
  }
}

function incomplete(scriptName: string, cause: unknown): WatchCustodyError {
  const detail = cause instanceof WatchCustodyError ? cause : undefined;
  return new WatchCustodyError('connect_incomplete',
    `Worker ${scriptName} may exist in the account: ${detail ? `${detail.code}: ${detail.message}` : 'the connect stopped after its upload'}`,
    { ...(detail?.status === undefined ? {} : { status: detail.status }), cloudflareErrors: detail?.cloudflareErrors ?? [] });
}

async function accountSubdomain(call: CloudflareCall): Promise<string> {
  let result: unknown;
  try {
    result = await cloudflareRequest(call, 'GET', '/workers/subdomain', undefined);
  } catch (error) {
    if (error instanceof WatchCustodyError && error.status === 404) throw new WatchCustodyError('cloudflare_subdomain_missing', 'the account has no workers.dev subdomain', { status: 404, cloudflareErrors: error.cloudflareErrors });
    throw error;
  }
  const subdomain = typeof result === 'object' && result !== null ? (result as Record<string, unknown>).subdomain : undefined;
  if (typeof subdomain !== 'string' || subdomain === '') throw new WatchCustodyError('cloudflare_subdomain_missing', 'the account has no workers.dev subdomain');
  if (!HOSTNAME_LABEL.test(subdomain)) throw new WatchCustodyError('cloudflare_api_error', 'GET /accounts/:account/workers/subdomain returned a malformed subdomain');
  return subdomain;
}

/**
 * `cloudflare_upgrade_template`, with the resident Editor token and the admin
 * key. It switches the Worker from `generation - 1` to `generation` only from a
 * sealed, drained old generation (ADR-059 D5):
 *
 * 1. the role seals the old generation with {@link sealWatchGeneration}: it
 *    starts no check and writes no hit, and the seal returns only after the
 *    checks already in flight have committed;
 * 2. the Host drains the old inbox under `watch-inbox.v1`, committing each page
 *    to K8 before it acks it;
 * 3. this function seals once more (idempotent) and refuses with
 *    `generation_not_drained` while the old generation holds any unacked hit;
 *    then it re-uploads the template with the new `generation` and digest
 *    vars, no migration, and `keep_bindings: ['secret_text']`, so the inbox
 *    and admin key hashes and every data-source secret stay. The workers.dev
 *    route is a script setting the upload does not touch;
 * 4. on its receipt the Host writes `generation` into its binding record, the
 *    role rewrites every non-removed watch from the K8 ledger with
 *    {@link writeWatch}, and the role calls {@link resumeWatchGeneration} to
 *    enable evaluations. The Host reads the new generation from cursor 0.
 *
 * Retry and recovery. When the Worker already serves `generation`, an earlier
 * attempt's upload landed although its answer was lost: the upload is sent
 * again, which changes no Durable Object state. When the upload fails, the
 * Worker still serves the sealed old generation with nothing lost: retry this
 * function, or give up and {@link resumeWatchGeneration} the old generation.
 */
export async function upgradeWatchTemplate(
  access: CloudflareAccess,
  worker: WatchWorkerAdmin,
  input: { bindingId: string; template: WatchTemplate; generation: number },
): Promise<WatchDeployReceipt> {
  const call = cloudflareCall(access);
  const scriptName = scriptOf(input.bindingId);
  const template = templateOf(input.template);
  if (!Number.isSafeInteger(input.generation) || input.generation < 2) throw new WatchCustodyError('input_invalid', 'an upgrade generation is an integer of at least 2');
  const previous = input.generation - 1;
  const state = await generationRequest(worker, 'seal', previous);
  if (state.generation === previous) {
    if (!state.sealed || state.pending > 0) {
      throw new WatchCustodyError('generation_not_drained', `generation ${previous} still holds ${state.pending} unacknowledged hits through seq ${state.latestSeq}; the Host drains and acks them first`);
    }
  } else if (state.generation !== input.generation) {
    throw new WatchCustodyError('generation_mismatch', `the Worker serves generation ${state.generation}, not ${previous} or ${input.generation}`);
  }
  const templateDigest = await watchTemplateDigest(template.bytes);
  await cloudflareRequest(call, 'PUT', `/workers/scripts/${scriptName}`, scriptUploadForm({
    bindingId: input.bindingId, generation: input.generation, templateDigest, ...template,
  }));
  return { scriptName, templateDigest, generation: input.generation, deployedAt: new Date().toISOString() };
}

/**
 * `POST /v1/generation/seal`: the handoff's first step (ADR-059 D5). The
 * generation starts no check and writes no hit; the answer comes after the
 * checks in flight committed, so its `latestSeq` is final and the Host's next
 * drain is the last. Idempotent. `generation_mismatch` when the Worker serves
 * another generation, which is then left as it is.
 */
export async function sealWatchGeneration(worker: WatchWorkerAdmin, input: { generation: number }): Promise<WatchGenerationState> {
  return expectGeneration(await generationRequest(worker, 'seal', input.generation), input.generation);
}

/**
 * `POST /v1/generation/resume`: enables evaluations after all watches are
 * restored into a new generation, or undoes the seal on an abandoned switch.
 * Pull checks run from the watches' due times.
 * Idempotent. `generation_mismatch` when the Worker serves another generation:
 * an upload the caller thought failed has landed, and the upgrade is finished
 * with {@link upgradeWatchTemplate} instead.
 */
export async function resumeWatchGeneration(worker: WatchWorkerAdmin, input: { generation: number }): Promise<WatchGenerationState> {
  return expectGeneration(await generationRequest(worker, 'resume', input.generation), input.generation);
}

function expectGeneration(state: WatchGenerationState, generation: number): WatchGenerationState {
  if (state.generation !== generation) throw new WatchCustodyError('generation_mismatch', `the Worker serves generation ${state.generation}, not ${generation}`);
  return state;
}

async function generationRequest(worker: WatchWorkerAdmin, route: 'seal' | 'resume', generation: number): Promise<WatchGenerationState> {
  if (!Number.isSafeInteger(generation) || generation < 1) throw new WatchCustodyError('input_invalid', 'generation must be a positive integer');
  const body = await adminRequest(worker, 'POST', WATCH_ROUTES[route], { generation });
  try {
    return parseWatchGenerationState(body);
  } catch (error) {
    if (error instanceof WatchWireError) throw new WatchCustodyError('worker_route_error', `POST ${WATCH_ROUTES[route]} answered a malformed generation state`);
    throw error;
  }
}

/**
 * `cloudflare_put_secret`, with the resident Editor token: writes a data-source
 * secret the role read from the credential store straight into the Worker
 * (ADR-058 D7). Names under `BYOK_WATCH_` belong to the template and are refused.
 */
export async function putWatchSecret(
  access: CloudflareAccess,
  input: { bindingId: string; name: string; value: string },
): Promise<{ scriptName: string; name: string; writtenAt: string }> {
  const call = cloudflareCall(access);
  const scriptName = scriptOf(input.bindingId);
  checkSourceSecretName(input.name);
  if (typeof input.value !== 'string' || input.value.length === 0) throw new WatchCustodyError('input_invalid', 'secret value is empty');
  await writeSecret(call, scriptName, input.name, input.value);
  return { scriptName, name: input.name, writtenAt: new Date().toISOString() };
}

/** Removes a data-source secret using the resident Editor token (ADR-063 D4). */
export async function deleteWatchSecret(
  access: CloudflareAccess,
  input: { bindingId: string; name: string },
): Promise<{ scriptName: string; name: string; deletedAt: string }> {
  const call = cloudflareCall(access);
  const scriptName = scriptOf(input.bindingId);
  checkSourceSecretName(input.name);
  await cloudflareRequest(call, 'DELETE', `/workers/scripts/${scriptName}/secrets/${input.name}`, undefined);
  return { scriptName, name: input.name, deletedAt: new Date().toISOString() };
}

function checkSourceSecretName(name: unknown): void {
  if (typeof name === 'string' && name.startsWith(WATCH_RESERVED_SECRET_PREFIX)) throw new WatchCustodyError('secret_name_reserved', `secret names starting with ${WATCH_RESERVED_SECRET_PREFIX} belong to the template`);
  if (!isWatchSecretName(name)) throw new WatchCustodyError('input_invalid', 'secret name must be an upper-case catalog secret name');
}

/**
 * `cloudflare_rotate_inbox_key`, with the resident Editor token: replaces the
 * inbox key hash. The old key stops working at once; the Host reconnects with
 * the new one (ADR-059 D6).
 */
export async function rotateWatchInboxKey(
  access: CloudflareAccess,
  input: { bindingId: string; inboxKeyHash: string },
): Promise<{ scriptName: string; rotatedAt: string }> {
  const call = cloudflareCall(access);
  const scriptName = scriptOf(input.bindingId);
  await writeSecret(call, scriptName, WATCH_SECRETS.inboxKeyHash, digestOf(input.inboxKeyHash, 'inboxKeyHash'));
  return { scriptName, rotatedAt: new Date().toISOString() };
}

function writeSecret(call: CloudflareCall, scriptName: string, name: string, text: string): Promise<unknown> {
  return cloudflareRequest(call, 'PUT', `/workers/scripts/${scriptName}/secrets`, { name, text, type: 'secret_text' }, [text]);
}

/**
 * Proves the resident Editor token reaches this script by reading its script
 * settings. The role runs it right after {@link connectWatchWorker}, before it
 * stores the token as resident.
 */
export async function verifyWatchEditorToken(
  access: CloudflareAccess,
  input: { bindingId: string },
): Promise<{ scriptName: string; ok: true }> {
  const call = cloudflareCall(access);
  const scriptName = scriptOf(input.bindingId);
  await cloudflareRequest(call, 'GET', `/workers/scripts/${scriptName}/script-settings`, undefined);
  return { scriptName, ok: true };
}

/**
 * `cloudflare_disconnect` makes no API call: the role deletes the tokens and
 * the admin key from the credential store and the Host deletes its inbox key.
 * The owner deletes the Worker and revokes the tokens in the dashboard; the
 * card links these pages (ADR-058 D7).
 */
export const CLOUDFLARE_DISCONNECT_LINKS = Object.freeze({
  /** Workers & Pages of the account the owner picks, where the Worker is deleted. */
  workers: 'https://dash.cloudflare.com/?to=/:account/workers-and-pages',
  /** User API tokens. */
  userApiTokens: 'https://dash.cloudflare.com/profile/api-tokens',
  /** Account-owned API tokens of the account the owner picks. */
  accountApiTokens: 'https://dash.cloudflare.com/?to=/:account/api-tokens',
});

/** The deployed Worker's admin routes, as the role calls them with the admin key it holds. */
export interface WatchWorkerAdmin {
  /** The Worker's `https:` origin from the connect receipt. */
  readonly url: string;
  readonly adminKey: string;
  readonly fetch?: typeof fetch;
}

/**
 * `PUT /v1/watches/<watchId>`: writes the Host's ledger version and run state
 * as is (ADR-059 D1, D5). The Worker validates the config with the same
 * `checkWatchConfig`; a stale version or a full Worker comes back as
 * `worker_route_error` with the Worker's code.
 */
export async function writeWatch(worker: WatchWorkerAdmin, watchId: string, put: WatchAdminPut): Promise<{ watchId: string; version: number; state: WatchRunState }> {
  if (!Number.isSafeInteger(put.version) || put.version < 1) throw new WatchCustodyError('input_invalid', 'version must be a positive integer');
  if (put.state !== 'active' && put.state !== 'paused') throw new WatchCustodyError('input_invalid', 'state must be active or paused');
  await adminRequest(worker, 'PUT', watchPath(watchId), { version: put.version, config: put.config, state: put.state });
  return { watchId, version: put.version, state: put.state };
}

/** `DELETE /v1/watches/<watchId>`. */
export async function removeWatch(worker: WatchWorkerAdmin, watchId: string): Promise<{ watchId: string; removed: true }> {
  await adminRequest(worker, 'DELETE', watchPath(watchId), undefined);
  return { watchId, removed: true };
}

function watchPath(watchId: string): string {
  if (!isWatchId(watchId)) throw new WatchCustodyError('input_invalid', 'watchId is malformed');
  return `${WATCH_ROUTES.watches}/${watchId}`;
}

/** One admin-key request; the parsed JSON body of a 2xx answer, undefined when it has none. */
async function adminRequest(worker: WatchWorkerAdmin, method: 'PUT' | 'DELETE' | 'POST', path: string, body: unknown): Promise<unknown> {
  let origin: string;
  try { origin = workerOrigin(worker.url); } catch (error) { throw new WatchCustodyError('input_invalid', (error as Error).message); }
  if (!KEY_SHAPE.test(worker.adminKey)) throw new WatchCustodyError('input_invalid', 'admin key must be 43 base64url characters');
  const route = `${method} ${path}`;
  const headers: Record<string, string> = { authorization: `Bearer ${worker.adminKey}`, accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  let response: Response;
  try {
    response = await (worker.fetch ?? globalThis.fetch)(`${origin}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new WatchCustodyError('worker_unreachable', `${route} is unreachable`);
  }
  let json: unknown;
  try { json = await response.json(); } catch { json = undefined; }
  if (response.ok) return json;
  const v = typeof json === 'object' && json !== null ? json as Record<string, unknown> : {};
  const routeError = typeof v.error === 'string' && /^[a-z_]{1,64}$/.test(v.error) ? v.error : undefined;
  const message = typeof v.message === 'string' ? scrub(v.message, [worker.adminKey]) : '';
  throw new WatchCustodyError('worker_route_error', `${route} failed with ${response.status}${routeError ? ` ${routeError}` : ''}${message ? `: ${message}` : ''}`, { status: response.status, routeError });
}
