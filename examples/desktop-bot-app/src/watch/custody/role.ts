/**
 * The `byok-cloudflare-custody` role (ADR-058 D5, D7). Only this process reads the Cloudflare tokens, the Worker admin
 * key and the data-source secrets from the OS credential store; the operations themselves are the pure functions of
 * `@byok-sdk/watch-worker/custody`. One request in, one receipt out, then the process exits.
 */
import type { Readable } from 'node:stream';
import { z } from 'zod';
import type { SecretStore } from '@byok-sdk/keys';
import {
  connectWatchWorker, deleteWatchSecret, putWatchSecret, removeWatch, resumeWatchGeneration, rotateWatchInboxKey, sealWatchGeneration, upgradeWatchTemplate,
  verifyWatchEditorToken, WatchCustodyError, writeWatch, type CloudflareAccess, type WatchTemplate, type WatchWorkerAdmin,
} from '@byok-sdk/watch-worker/custody';
import {
  ACCOUNT_ID, ADMIN_KEY_ENTRY, CloudflareCustodyError, credentialEntry,
  type BindingRef, type CloudflareCustodyReceipt, type CloudflareCustodyRequest, type CloudflareCustodyResults,
} from './protocol.ts';

const REQUEST_MAX_BYTES = 64 * 1024;
const HASH = z.string().regex(/^[0-9a-f]{64}$/);
const binding = { accountId: z.string().regex(ACCOUNT_ID), bindingId: z.string().min(1).max(64) };
const requestSchema = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('status'), sources: z.array(z.string().max(64)).max(32) }),
  z.strictObject({ op: z.literal('connect'), ...binding, inboxKeyHash: HASH }),
  z.strictObject({ op: z.literal('verify_editor'), ...binding }),
  z.strictObject({ op: z.literal('put_secret'), ...binding, name: z.string().max(64) }),
  z.strictObject({ op: z.literal('delete_secret'), ...binding, name: z.string().max(64) }),
  z.strictObject({ op: z.literal('rotate_inbox_key'), ...binding, inboxKeyHash: HASH }),
  z.strictObject({ op: z.literal('write_watch'), url: z.string().max(256), watchId: z.string().max(128),
    put: z.strictObject({ version: z.number().int().min(1), config: z.record(z.string(), z.unknown()), state: z.enum(['active', 'paused']) }) }),
  z.strictObject({ op: z.literal('remove_watch'), url: z.string().max(256), watchId: z.string().max(128) }),
  z.strictObject({ op: z.literal('seal_generation'), url: z.string().max(256), generation: z.number().int().min(1) }),
  z.strictObject({ op: z.literal('upgrade_template'), ...binding, url: z.string().max(256), generation: z.number().int().min(2) }),
  z.strictObject({ op: z.literal('resume_generation'), url: z.string().max(256), generation: z.number().int().min(1) }),
  z.strictObject({ op: z.literal('disconnect') }),
]);

export function parseCloudflareCustodyRequest(value: unknown): CloudflareCustodyRequest {
  const parsed = requestSchema.safeParse(value);
  if (!parsed.success) throw new CloudflareCustodyError('custody_request_invalid', `Request is not a Cloudflare custody request: ${parsed.error.issues[0]?.message ?? 'invalid'}`);
  return parsed.data as CloudflareCustodyRequest;
}

export interface CloudflareCustodyDeps {
  /** The OS credential store, already scoped to `WATCH_CREDENTIAL_NAMESPACE`. */
  readonly secrets: SecretStore<string>;
  /** The template this Host executable embeds; connect refuses without one. */
  readonly template: WatchTemplate | undefined;
  /** The catalog's data-source secret names: `put_secret` writes no other. */
  readonly sourceSecrets: readonly string[];
  /** Injected by the tests for the Cloudflare API and the Worker. */
  readonly fetch?: typeof fetch;
  readonly apiBase?: string;
}

async function required(secrets: SecretStore<string>, entry: string, code: string, message: string): Promise<string> {
  const value = await secrets.get(entry);
  if (value === undefined || value === '') throw new CloudflareCustodyError(code, message);
  return value;
}

function access(deps: CloudflareCustodyDeps, ref: BindingRef, apiToken: string): CloudflareAccess {
  return { accountId: ref.accountId, apiToken, ...(deps.fetch ? { fetch: deps.fetch } : {}), ...(deps.apiBase ? { apiBase: deps.apiBase } : {}) };
}

const editorToken = (deps: CloudflareCustodyDeps) => required(deps.secrets, credentialEntry('cloudflare_editor_token'), 'cloudflare_editor_token_missing',
  'Add the Editor token for this Worker in Settings first');
const adminKey = (deps: CloudflareCustodyDeps) => required(deps.secrets, ADMIN_KEY_ENTRY, 'watch_admin_key_missing',
  'This device holds no admin key for the Worker; disconnect Cloudflare and connect again');

/** The deployed Worker's admin routes, with the admin key only this role reads. */
async function worker(deps: CloudflareCustodyDeps, url: string): Promise<WatchWorkerAdmin> {
  return { url, adminKey: await adminKey(deps), ...(deps.fetch ? { fetch: deps.fetch } : {}) };
}

/** Runs one request. Throws a coded error; never puts a credential in a result or a message. */
export async function runCloudflareCustody(request: CloudflareCustodyRequest, deps: CloudflareCustodyDeps): Promise<CloudflareCustodyResults[CloudflareCustodyRequest['op']]> {
  const { secrets } = deps;
  switch (request.op) {
    case 'status': {
      const has = (entry: string) => secrets.has(entry);
      const sources: Record<string, boolean> = {};
      for (const name of request.sources) sources[name] = await has(credentialEntry(`source:${name}`));
      return {
        adminToken: await has(credentialEntry('cloudflare_admin_token')), editorToken: await has(credentialEntry('cloudflare_editor_token')),
        adminKey: await has(ADMIN_KEY_ENTRY), sources,
      };
    }
    case 'connect': {
      if (!deps.template) throw new CloudflareCustodyError('watch_template_missing', 'This app build carries no watch Worker template');
      const token = await required(secrets, credentialEntry('cloudflare_admin_token'), 'cloudflare_admin_token_missing',
        'Add the one-time Admin token in Settings first');
      const { receipt, adminKey: key } = await connectWatchWorker(access(deps, request, token),
        { bindingId: request.bindingId, template: deps.template, inboxKeyHash: request.inboxKeyHash });
      try {
        await secrets.set(ADMIN_KEY_ENTRY, key);
        // ADR-058 D7: the account-level Admin token is used once and never stays.
        await secrets.delete(credentialEntry('cloudflare_admin_token'));
      } catch (error) {
        // The Worker exists; without its admin key on this device it cannot be used, so the owner deletes it.
        throw new CloudflareCustodyError('connect_incomplete',
          `Worker ${receipt.scriptName} was created, but this device could not keep its key: ${error instanceof Error ? error.message : String(error)}`);
      }
      return receipt;
    }
    case 'verify_editor':
      return verifyWatchEditorToken(access(deps, request, await editorToken(deps)), { bindingId: request.bindingId });
    case 'put_secret': {
      if (!deps.sourceSecrets.includes(request.name)) throw new CloudflareCustodyError('custody_request_invalid', `${request.name} is not a data-source secret of this app`);
      const value = await required(secrets, credentialEntry(`source:${request.name}`), 'watch_secret_missing', `Add ${request.name} in Settings first`);
      return putWatchSecret(access(deps, request, await editorToken(deps)), { bindingId: request.bindingId, name: request.name, value });
    }
    case 'delete_secret': {
      if (!deps.sourceSecrets.includes(request.name)) throw new CloudflareCustodyError('custody_request_invalid', `${request.name} is not a data-source secret of this app`);
      const receipt = await deleteWatchSecret(access(deps, request, await editorToken(deps)), { bindingId: request.bindingId, name: request.name });
      await secrets.delete(credentialEntry(`source:${request.name}`));
      return receipt;
    }
    case 'rotate_inbox_key':
      return rotateWatchInboxKey(access(deps, request, await editorToken(deps)), { bindingId: request.bindingId, inboxKeyHash: request.inboxKeyHash });
    case 'write_watch':
      return writeWatch(await worker(deps, request.url), request.watchId, request.put as Parameters<typeof writeWatch>[2]);
    case 'remove_watch':
      return removeWatch(await worker(deps, request.url), request.watchId);
    case 'seal_generation':
      return sealWatchGeneration(await worker(deps, request.url), { generation: request.generation });
    case 'upgrade_template': {
      if (!deps.template) throw new CloudflareCustodyError('watch_template_missing', 'This app build carries no watch Worker template');
      return upgradeWatchTemplate(access(deps, request, await editorToken(deps)), await worker(deps, request.url),
        { bindingId: request.bindingId, template: deps.template, generation: request.generation });
    }
    case 'resume_generation':
      return resumeWatchGeneration(await worker(deps, request.url), { generation: request.generation });
    case 'disconnect': {
      const deleted: string[] = [];
      for (const entry of [credentialEntry('cloudflare_admin_token'), credentialEntry('cloudflare_editor_token'), ADMIN_KEY_ENTRY]) {
        if (await secrets.delete(entry)) deleted.push(entry);
      }
      return { deleted };
    }
  }
}

/** A refusal receipt: the error's code and its scrubbed message, never the request. */
export function cloudflareRefusal(error: unknown): CloudflareCustodyReceipt {
  if (error instanceof CloudflareCustodyError || error instanceof WatchCustodyError) return { ok: false, code: error.code, message: error.message };
  const coded = error as { code?: unknown; message?: unknown } | null;
  if (typeof coded?.code === 'string' && typeof coded.message === 'string') return { ok: false, code: coded.code, message: coded.message };
  return { ok: false, code: 'custody_failed', message: error instanceof Error ? error.message : String(error) };
}

async function readRequest(input: Readable): Promise<CloudflareCustodyRequest> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of input) {
    size += (chunk as Buffer).length;
    if (size > REQUEST_MAX_BYTES) throw new CloudflareCustodyError('custody_request_invalid', `Request exceeds ${REQUEST_MAX_BYTES} bytes`);
    chunks.push(chunk as Buffer);
  }
  let value: unknown;
  try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new CloudflareCustodyError('custody_request_invalid', 'Request is not JSON'); }
  return parseCloudflareCustodyRequest(value);
}

/** One request from `input`, one receipt line on `output`. Resolves to the exit code: 0 only for a result. */
export async function runCloudflareCustodyCommand(input: Readable, output: NodeJS.WritableStream, deps: () => CloudflareCustodyDeps): Promise<number> {
  let receipt: CloudflareCustodyReceipt;
  try {
    receipt = { ok: true, result: await runCloudflareCustody(await readRequest(input), deps()) };
  } catch (error) {
    receipt = cloudflareRefusal(error);
  }
  await new Promise<void>((resolve, reject) => output.write(`${JSON.stringify(receipt)}\n`, error => (error ? reject(error) : resolve())));
  return receipt.ok ? 0 : 1;
}
