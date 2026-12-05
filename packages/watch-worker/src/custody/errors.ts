/**
 * The custody operations' one error type. Every message is composed here from
 * route names, status codes, Cloudflare's numeric error codes and scrubbed
 * Cloudflare messages, never from a request: no header, body or token can
 * reach it (ADR-058 D7).
 */

export type WatchCustodyErrorCode =
  /** Cloudflare refused the token: 401, 403, or its authentication error 10000. */
  | 'cloudflare_unauthorized'
  /** Any other Cloudflare API failure, including a response that is not its JSON envelope. */
  | 'cloudflare_api_error'
  /** No response from the Cloudflare API. */
  | 'cloudflare_unreachable'
  /** The account has no workers.dev subdomain yet; the owner creates one in the dashboard. */
  | 'cloudflare_subdomain_missing'
  /**
   * A connect failed after its upload may have created the script: the Worker may exist in the account under the
   * message's script name. The binding id is spent; the owner deletes that Worker before connecting again.
   */
  | 'connect_incomplete'
  /** The deployed Worker's admin route answered non-2xx; `routeError` holds its code. */
  | 'worker_route_error'
  /** No response from the deployed Worker. */
  | 'worker_unreachable'
  /** The Worker serves another generation than the one the operation names (ADR-059 D5 handoff). */
  | 'generation_mismatch'
  /** The generation an upgrade leaves still holds unacknowledged hits: the Host drains and acks it first (ADR-059 D5 handoff). */
  | 'generation_not_drained'
  /** Data-source secrets may not use the template's `BYOK_WATCH_` prefix. */
  | 'secret_name_reserved'
  /** An argument failed validation before any request was sent. */
  | 'input_invalid';

/** One Cloudflare API error, scrubbed of anything token-like. */
export interface CloudflareErrorDetail { readonly code: number; readonly message: string }

export class WatchCustodyError extends Error {
  readonly code: WatchCustodyErrorCode;
  readonly status: number | undefined;
  readonly cloudflareErrors: readonly CloudflareErrorDetail[];
  /** The Worker's `WatchRouteError.error` for `worker_route_error`. */
  readonly routeError: string | undefined;
  constructor(code: WatchCustodyErrorCode, message: string, detail: { status?: number; cloudflareErrors?: readonly CloudflareErrorDetail[]; routeError?: string } = {}) {
    super(message);
    this.name = 'WatchCustodyError';
    this.code = code;
    this.status = detail.status;
    this.cloudflareErrors = detail.cloudflareErrors ?? [];
    this.routeError = detail.routeError;
  }
}

const MESSAGE_MAX = 200;
/** Runs long enough to be a token, key, hash or account id. Cloudflare's prose never needs them. */
const TOKEN_LIKE = /[A-Za-z0-9_\-+/=.]{24,}/g;

/** Removes the known secrets, then every token-like run, then truncates. */
export function scrub(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) if (secret) out = out.split(secret).join('[redacted]');
  return out.replace(TOKEN_LIKE, '[redacted]').slice(0, MESSAGE_MAX);
}
