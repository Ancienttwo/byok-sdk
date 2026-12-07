/**
 * Errors from Watch Worker admin operations. Route failures can include the
 * HTTP status, the Worker's route error code and its scrubbed message.
 */

export type WatchCustodyErrorCode =
  /** The deployed Worker's admin route answered non-2xx; `routeError` holds its code. */
  | 'worker_route_error'
  /** No response from the deployed Worker. */
  | 'worker_unreachable'
  /** The Worker serves another generation than the one the operation names (ADR-059 D5 handoff). */
  | 'generation_mismatch'
  /** An argument failed validation before any request was sent. */
  | 'input_invalid';

export class WatchCustodyError extends Error {
  readonly code: WatchCustodyErrorCode;
  readonly status: number | undefined;
  /** The Worker's `WatchRouteError.error` for `worker_route_error`. */
  readonly routeError: string | undefined;
  constructor(code: WatchCustodyErrorCode, message: string, detail: { status?: number; routeError?: string } = {}) {
    super(message);
    this.name = 'WatchCustodyError';
    this.code = code;
    this.status = detail.status;
    this.routeError = detail.routeError;
  }
}

const MESSAGE_MAX = 200;
/** Runs long enough to be a token, key, hash or account id. */
const TOKEN_LIKE = /[A-Za-z0-9_\-+/=.]{24,}/g;

/** Removes the known secrets, then every token-like run, then truncates. */
export function scrub(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) if (secret) out = out.split(secret).join('[redacted]');
  return out.replace(TOKEN_LIKE, '[redacted]').slice(0, MESSAGE_MAX);
}
