/**
 * `byok-effects-runner import-cookies`: reads one {@link CookieImportRequest} line on stdin, decrypts the chosen
 * sites' cookies from a copy of the source browser's database, and prints one {@link CookieImportResult} line.
 * Values never reach a log or a file other than the private temporary copy, which is removed before exit.
 */
import { execFile } from 'node:child_process';
import { createDecipheriv, createHash, pbkdf2Sync } from 'node:crypto';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import {
  cookieImportRequestSchema, registrableDomain, withCopy, type CookieImportRequest, type CookieImportResult, type ImportedCookie,
} from '../cookie-import.ts';

const exec = promisify(execFile);
/** Chromium stores times as microseconds since 1601-01-01. */
const WINDOWS_EPOCH_OFFSET_S = 11_644_473_600;
const SAME_SITE = { 0: 'None', 1: 'Lax', 2: 'Strict' } as const;

class KeyRefused extends Error {}

/** The Chromium "Safe Storage" password: macOS asks the person once on the keychain prompt; Deny refuses. */
async function chromiumPassword(store: Extract<CookieImportRequest['store'], { kind: 'chromium' }>, platform: NodeJS.Platform): Promise<string | undefined> {
  try {
    if (platform === 'darwin') {
      return (await exec('security', ['find-generic-password', '-w', '-s', store.keychain])).stdout.trim();
    }
    return (await exec('secret-tool', ['lookup', 'application', store.secret])).stdout.trim() || undefined;
  } catch {
    if (platform === 'darwin') throw new KeyRefused();
    // No libsecret entry: Chromium on Linux then encrypts with the fixed v10 password only.
    return undefined;
  }
}

/** Chromium cookie decryption: `v10` (macOS, Linux basic) and `v11` (Linux libsecret), AES-128-CBC with a space IV. */
export function decryptChromiumValue(
  encrypted: Uint8Array, host: string, platform: NodeJS.Platform, password: string | undefined, metaVersion: number,
): string | undefined {
  const prefix = Buffer.from(encrypted.subarray(0, 3)).toString('latin1');
  let secret: string;
  let iterations: number;
  if (platform === 'darwin' && prefix === 'v10' && password !== undefined) { secret = password; iterations = 1003; }
  else if (platform === 'linux' && prefix === 'v11' && password !== undefined) { secret = password; iterations = 1; }
  else if (platform === 'linux' && prefix === 'v10') { secret = 'peanuts'; iterations = 1; }
  else return undefined;
  const key = pbkdf2Sync(secret, 'saltysalt', iterations, 16, 'sha1');
  const decipher = createDecipheriv('aes-128-cbc', key, Buffer.alloc(16, ' '));
  let plain = Buffer.concat([decipher.update(encrypted.subarray(3)), decipher.final()]);
  // From meta version 24 Chromium prefixes the plaintext with SHA-256 of the cookie's host, binding value to domain.
  if (metaVersion >= 24) {
    if (!plain.subarray(0, 32).equals(createHash('sha256').update(host).digest())) return undefined;
    plain = plain.subarray(32);
  }
  return plain.toString('utf8');
}

interface ChromiumRow {
  host_key: string; name: string; value: string; encrypted_value: Uint8Array; path: string; expires_utc: number | bigint;
  is_secure: number; is_httponly: number; samesite: number; has_expires: number;
}
interface FirefoxRow { host: string; name: string; value: string; path: string; expiry: number | bigint; isSecure: number; isHttpOnly: number; sameSite: number }

export async function importCookies(request: CookieImportRequest, platform: NodeJS.Platform): Promise<CookieImportResult> {
  const wanted = new Set(request.domains);
  const { store } = request;
  if (store.kind === 'firefox') {
    const rows = withCopy(store.file, db => db.prepare('SELECT host, name, value, path, expiry, isSecure, isHttpOnly, sameSite FROM moz_cookies').all() as unknown as FirefoxRow[]);
    return {
      cookies: rows.filter(row => wanted.has(registrableDomain(row.host))).map(row => {
        const expiry = Number(row.expiry);
        return {
          name: row.name, value: row.value, domain: row.host, path: row.path,
          secure: row.isSecure === 1, httpOnly: row.isHttpOnly === 1,
          ...(row.sameSite in SAME_SITE ? { sameSite: SAME_SITE[row.sameSite as 0 | 1 | 2] } : {}),
          // Firefox 136+ stores expiry in milliseconds; earlier releases in seconds.
          ...(expiry > 0 ? { expires: expiry > 1e11 ? Math.floor(expiry / 1000) : expiry } : {}),
        };
      }),
    };
  }
  let password: string | undefined;
  try { password = await chromiumPassword(store, platform); }
  catch (error) { if (error instanceof KeyRefused) return { refused: true }; throw error; }
  const { rows, metaVersion } = withCopy(store.file, db => ({
    rows: db.prepare('SELECT host_key, name, value, encrypted_value, path, expires_utc, is_secure, is_httponly, samesite, has_expires FROM cookies').all() as unknown as ChromiumRow[],
    metaVersion: Number((db.prepare("SELECT value FROM meta WHERE key = 'version'").get() as { value: string }).value),
  }));
  const cookies: ImportedCookie[] = [];
  for (const row of rows) {
    if (!wanted.has(registrableDomain(row.host_key))) continue;
    const value = row.value !== '' ? row.value
      : decryptChromiumValue(row.encrypted_value, row.host_key, platform, password, metaVersion);
    if (value === undefined) continue;
    const expiresUtc = Number(row.expires_utc);
    cookies.push({
      name: row.name, value, domain: row.host_key, path: row.path,
      secure: row.is_secure === 1, httpOnly: row.is_httponly === 1,
      ...(row.samesite in SAME_SITE ? { sameSite: SAME_SITE[row.samesite as 0 | 1 | 2] } : {}),
      ...(row.has_expires === 1 && expiresUtc > 0 ? { expires: Math.floor(expiresUtc / 1e6) - WINDOWS_EPOCH_OFFSET_S } : {}),
    });
  }
  return { cookies };
}

export async function runImportCookies(platform: NodeJS.Platform = process.platform): Promise<number> {
  const line = await createInterface({ input: process.stdin, crlfDelay: Infinity })[Symbol.asyncIterator]().next();
  const request = cookieImportRequestSchema.parse(JSON.parse(line.done ? '' : line.value));
  process.stdout.write(`${JSON.stringify(await importCookies(request, platform))}\n`);
  return 0;
}
