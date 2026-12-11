/**
 * Importing sign-ins from the person's everyday browser into the shared profile (ADR-0073 D6).
 * The Host lists sites from cookie domains alone; decrypting values runs in a short-lived
 * `byok-effects-runner import-cookies` child, which hands back only the chosen sites' cookies.
 */
import { copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';

export const IMPORT_COOKIES_SUBCOMMAND = 'import-cookies';

export const COOKIE_SOURCES = ['chrome', 'edge', 'brave', 'chromium', 'firefox'] as const;
export type CookieSourceId = (typeof COOKIE_SOURCES)[number];
export const COOKIE_SOURCE_NAMES: Readonly<Record<CookieSourceId, string>> = {
  chrome: 'Chrome', edge: 'Edge', brave: 'Brave', chromium: 'Chromium', firefox: 'Firefox',
};

/** The keychain service (macOS) and libsecret application (Linux) each Chromium browser keeps its cookie key under. */
const CHROMIUM = {
  chrome: { mac: 'Google/Chrome', linux: 'google-chrome', keychain: 'Chrome Safe Storage', secret: 'chrome' },
  edge: { mac: 'Microsoft Edge', linux: 'microsoft-edge', keychain: 'Microsoft Edge Safe Storage', secret: 'microsoft-edge' },
  brave: { mac: 'BraveSoftware/Brave-Browser', linux: 'BraveSoftware/Brave-Browser', keychain: 'Brave Safe Storage', secret: 'brave' },
  chromium: { mac: 'Chromium', linux: 'chromium', keychain: 'Chromium Safe Storage', secret: 'chromium' },
} as const;

export type CookieStore =
  | { readonly kind: 'chromium'; readonly file: string; readonly keychain: string; readonly secret: string }
  | { readonly kind: 'firefox'; readonly file: string };

export interface CookieEnv {
  readonly platform: NodeJS.Platform;
  readonly home: string;
  /** `%APPDATA%` on Windows. */
  readonly appData?: string;
}

function firefoxProfiles(env: CookieEnv): string | undefined {
  if (env.platform === 'darwin') return path.join(env.home, 'Library/Application Support/Firefox/Profiles');
  if (env.platform === 'linux') return path.join(env.home, '.mozilla/firefox');
  if (env.platform === 'win32' && env.appData) return path.join(env.appData, 'Mozilla/Firefox/Profiles');
  return undefined;
}

/** The cookie database of a source's default profile, when it exists on this computer. */
export function cookieStore(source: CookieSourceId, env: CookieEnv): CookieStore | undefined {
  if (source === 'firefox') {
    const profiles = firefoxProfiles(env);
    if (!profiles || !existsSync(profiles)) return undefined;
    const profile = readdirSync(profiles).find(name => name.endsWith('.default-release'));
    const file = profile && path.join(profiles, profile, 'cookies.sqlite');
    return file && existsSync(file) ? { kind: 'firefox', file } : undefined;
  }
  // Windows Chrome 127+ binds the cookie key to the browser app (app-bound encryption): no other program can read it.
  if (env.platform !== 'darwin' && env.platform !== 'linux') return undefined;
  const browser = CHROMIUM[source];
  const base = env.platform === 'darwin'
    ? path.join(env.home, 'Library/Application Support', browser.mac)
    : path.join(env.home, '.config', browser.linux);
  const file = path.join(base, 'Default/Network/Cookies');
  return existsSync(file) ? { kind: 'chromium', file, keychain: browser.keychain, secret: browser.secret } : undefined;
}

/**
 * Two-label public suffixes common for the sites people sign in to. A subset of the Public Suffix List: it groups
 * cookies into sites for the import card; an unlisted suffix groups by its last two labels.
 */
const TWO_LABEL_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'com.hk', 'org.hk', 'gov.hk', 'edu.hk', 'com.cn', 'net.cn', 'org.cn', 'gov.cn',
  'edu.cn', 'co.jp', 'ne.jp', 'or.jp', 'com.au', 'net.au', 'org.au', 'com.sg', 'com.tw', 'com.br', 'co.kr', 'co.nz', 'co.in',
]);

/** `.mail.google.com` -> `google.com`; `www.bbc.co.uk` -> `bbc.co.uk`. */
export function registrableDomain(host: string): string {
  const labels = host.replace(/^\./u, '').toLowerCase().split('.').filter(Boolean);
  const take = labels.length > 2 && TWO_LABEL_SUFFIXES.has(labels.slice(-2).join('.')) ? 3 : 2;
  return labels.slice(-take).join('.');
}

/** A sign-in in the source browser's own format, decrypted; the Host writes it with CDP `Storage.setCookies`. */
export const importedCookieSchema = z.strictObject({
  name: z.string(),
  value: z.string(),
  domain: z.string().min(1),
  path: z.string(),
  secure: z.boolean(),
  httpOnly: z.boolean(),
  sameSite: z.enum(['Strict', 'Lax', 'None']).optional(),
  /** Seconds since the epoch; absent for a session cookie. */
  expires: z.number().optional(),
});
export type ImportedCookie = z.infer<typeof importedCookieSchema>;

export const cookieImportRequestSchema = z.strictObject({
  store: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('chromium'), file: z.string().min(1), keychain: z.string().min(1), secret: z.string().min(1) }),
    z.strictObject({ kind: z.literal('firefox'), file: z.string().min(1) }),
  ]),
  domains: z.array(z.string().min(1).max(253)).min(1).max(5_000),
});
export type CookieImportRequest = z.infer<typeof cookieImportRequestSchema>;

export const cookieImportResultSchema = z.union([
  z.strictObject({ cookies: z.array(importedCookieSchema) }),
  z.strictObject({ refused: z.literal(true) }),
]);
export type CookieImportResult = z.infer<typeof cookieImportResultSchema>;

export function withCopy<T>(file: string, read: (db: DatabaseSync) => T): T {
  const dir = mkdtempSync(path.join(tmpdir(), 'byok-cookies-'));
  try {
    const copy = path.join(dir, 'cookies.sqlite');
    copyFileSync(file, copy);
    // A running browser keeps recent writes in its WAL; copy it so they are read too.
    if (existsSync(`${file}-wal`)) copyFileSync(`${file}-wal`, `${copy}-wal`);
    const db = new DatabaseSync(copy);
    try { return read(db); } finally { db.close(); }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Every host a cookie database holds sign-ins for; reads no values. */
export function cookieHosts(store: CookieImportRequest['store']): string[] {
  return withCopy(store.file, db => (db.prepare(store.kind === 'chromium'
    ? 'SELECT DISTINCT host_key AS host FROM cookies' : 'SELECT DISTINCT host FROM moz_cookies').all() as { host: string }[])
    .map(row => row.host));
}
