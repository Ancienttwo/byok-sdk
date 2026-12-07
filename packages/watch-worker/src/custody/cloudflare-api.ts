/**
 * The Cloudflare REST API v4 calls the custody operations make, and the
 * reduction of its responses to {@link WatchCustodyError}s that cannot echo a
 * token (ADR-058 D7). Sources are listed at the top of `../custody.ts`.
 */
import { WATCH_HUB_BINDING, WATCH_HUB_CLASS, WATCH_HUB_MIGRATION_TAG, WATCH_VARS } from '../env.js';
import { scrub, WatchCustodyError, type CloudflareErrorDetail } from './errors.js';

export const CLOUDFLARE_API_BASE = 'https://api.cloudflare.com/client/v4';
/** Cloudflare's "Authentication error" API code. */
const CLOUDFLARE_AUTH_ERROR = 10_000;
const ACCOUNT_ID = /^[0-9a-f]{32}$/;

export interface CloudflareCall {
  readonly accountId: string;
  readonly apiToken: string;
  readonly fetch: typeof fetch;
  readonly apiBase: string;
}

export function cloudflareCall(access: { accountId: string; apiToken: string; fetch?: typeof fetch; apiBase?: string }): CloudflareCall {
  if (!ACCOUNT_ID.test(access.accountId)) throw new WatchCustodyError('input_invalid', 'accountId must be 32 lowercase hex characters');
  if (typeof access.apiToken !== 'string' || access.apiToken.length === 0) throw new WatchCustodyError('input_invalid', 'apiToken is empty');
  return { accountId: access.accountId, apiToken: access.apiToken, fetch: access.fetch ?? globalThis.fetch, apiBase: (access.apiBase ?? CLOUDFLARE_API_BASE).replace(/\/+$/, '') };
}

/**
 * One Cloudflare API request under `/accounts/{account_id}`. Returns the
 * envelope's `result`. `extraSecrets` are scrubbed from error messages beside
 * the token (the admin key, secret values).
 */
export async function cloudflareRequest(
  call: CloudflareCall,
  method: 'GET' | 'PUT' | 'POST' | 'DELETE',
  path: string,
  body: FormData | Record<string, unknown> | undefined,
  extraSecrets: readonly string[] = [],
): Promise<unknown> {
  const route = `${method} /accounts/:account${path}`;
  const headers: Record<string, string> = { authorization: `Bearer ${call.apiToken}`, accept: 'application/json' };
  let payload: FormData | string | undefined;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  let response: Response;
  try {
    response = await call.fetch(`${call.apiBase}/accounts/${call.accountId}${path}`, { method, headers, body: payload });
  } catch {
    // The cause is dropped on purpose: a custom fetch may describe its request, headers included.
    throw new WatchCustodyError('cloudflare_unreachable', `${route} is unreachable`);
  }
  let json: unknown;
  try { json = await response.json(); } catch { json = undefined; }
  const envelope = typeof json === 'object' && json !== null ? json as Record<string, unknown> : undefined;
  const errors = cloudflareErrors(envelope?.errors, [call.apiToken, ...extraSecrets]);
  if (!response.ok || envelope?.success !== true) {
    const unauthorized = response.status === 401 || response.status === 403 || errors.some((e) => e.code === CLOUDFLARE_AUTH_ERROR);
    const summary = errors.map((e) => `${e.code} ${e.message}`).join('; ');
    throw new WatchCustodyError(
      unauthorized ? 'cloudflare_unauthorized' : 'cloudflare_api_error',
      `${route} failed with ${response.status}${summary ? `: ${summary}` : ''}`,
      { status: response.status, cloudflareErrors: errors },
    );
  }
  return envelope.result;
}

function cloudflareErrors(value: unknown, secrets: readonly string[]): CloudflareErrorDetail[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 5).flatMap((entry: unknown) => {
    if (typeof entry !== 'object' || entry === null) return [];
    const { code, message } = entry as Record<string, unknown>;
    return Number.isSafeInteger(code) ? [{ code: code as number, message: typeof message === 'string' ? scrub(message, secrets) : '' }] : [];
  });
}

export interface ScriptUpload {
  readonly bindingId: string;
  readonly generation: number;
  readonly templateDigest: string;
  readonly bytes: Uint8Array;
  readonly mainModule: string;
  readonly compatibilityDate: string;
  /** Present only on the first upload: the secrets written with the script, so it never runs without them. */
  readonly secrets?: Readonly<Record<string, string>>;
}

/**
 * The multipart body of `PUT /workers/scripts/{script_name}`. The first upload
 * (with `secrets`) applies the one migration that creates the `WatchHub` SQLite
 * namespace; every later upload sends no migration and keeps the
 * `secret_text` bindings it did not resend (ADR-059 D5).
 */
export function scriptUploadForm(upload: ScriptUpload): FormData {
  const vars = [
    { type: 'plain_text', name: WATCH_VARS.bindingId, text: upload.bindingId },
    { type: 'plain_text', name: WATCH_VARS.generation, text: String(upload.generation) },
    { type: 'plain_text', name: WATCH_VARS.templateDigest, text: upload.templateDigest },
  ];
  const bindings: Record<string, string>[] = [
    { type: 'durable_object_namespace', name: WATCH_HUB_BINDING, class_name: WATCH_HUB_CLASS },
    ...vars,
  ];
  const metadata: Record<string, unknown> = { main_module: upload.mainModule, compatibility_date: upload.compatibilityDate, bindings };
  if (upload.secrets) {
    for (const [name, text] of Object.entries(upload.secrets)) bindings.push({ type: 'secret_text', name, text });
    metadata.migrations = { new_tag: WATCH_HUB_MIGRATION_TAG, new_sqlite_classes: [WATCH_HUB_CLASS] };
  } else {
    metadata.keep_bindings = ['secret_text'];
  }
  const form = new FormData();
  form.append('metadata', JSON.stringify(metadata));
  form.append(upload.mainModule, new Blob([new Uint8Array(upload.bytes)], { type: 'application/javascript+module' }), upload.mainModule);
  return form;
}
