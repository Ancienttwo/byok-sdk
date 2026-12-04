/**
 * Key material and digests shared by the Host's inbox reader (`./inbox`) and
 * the custody operations (`./custody`). Web Crypto only: both entries build for
 * the neutral platform, so no node builtin may enter this graph.
 */

/** Lowercase hex SHA-256 of `input` (UTF-8 for strings). */
export async function sha256Hex(input: Uint8Array | string): Promise<string> {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  let hex = '';
  for (const byte of digest) hex += byte.toString(16).padStart(2, '0');
  return hex;
}

/** 32 bytes (256 bits) from the platform CSPRNG, base64url without padding: 43 characters. */
export function randomKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

/** The shape {@link randomKey} produces. A key of any other shape was not made here. */
export const KEY_SHAPE = /^[A-Za-z0-9_-]{43}$/;

/** Replaces every occurrence of each secret in `text`; empty secrets are ignored. */
export function redact(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) if (secret) out = out.split(secret).join('[redacted]');
  return out;
}

/** An `https:` origin with nothing after it: the only form a bound Worker URL takes. */
export function workerOrigin(url: string): string {
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new RangeError('worker url must be an https origin'); }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new RangeError('worker url must be an https origin');
  }
  return parsed.origin;
}
