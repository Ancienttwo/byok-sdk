import { createCipheriv, createHash, pbkdf2Sync } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it } from 'vitest';
import { registrableDomain } from '../cookie-import.ts';
import { siteCategory } from '../../host/browser/site-categories.ts';
import { decryptChromiumValue, importCookies } from './import-cookies.ts';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function encrypt(plain: Buffer, password: string, iterations: number): Buffer {
  const cipher = createCipheriv('aes-128-cbc', pbkdf2Sync(password, 'saltysalt', iterations, 16, 'sha1'), Buffer.alloc(16, ' '));
  return Buffer.concat([Buffer.from('v10'), cipher.update(plain), cipher.final()]);
}

it('decrypts Chromium v10 values with the keychain password and checks the host binding', () => {
  const host = '.github.com';
  const bound = Buffer.concat([createHash('sha256').update(host).digest(), Buffer.from('session-value')]);
  const value = encrypt(bound, 'keychain-password', 1003);
  expect(decryptChromiumValue(value, host, 'darwin', 'keychain-password', 24)).toBe('session-value');
  expect(decryptChromiumValue(value, '.evil.test', 'darwin', 'keychain-password', 24)).toBeUndefined();
  expect(decryptChromiumValue(encrypt(Buffer.from('plain'), 'peanuts', 1), host, 'linux', undefined, 23)).toBe('plain');
});

it('imports only the chosen sites from a Firefox profile', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'byok-ff-'));
  dirs.push(dir);
  const file = path.join(dir, 'cookies.sqlite');
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE moz_cookies (host TEXT, name TEXT, value TEXT, path TEXT, expiry INTEGER, isSecure INTEGER, isHttpOnly INTEGER, sameSite INTEGER)');
  const insert = db.prepare('INSERT INTO moz_cookies VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  insert.run('.www.bbc.co.uk', 'sid', 'a', '/', 1_900_000_000_000, 1, 1, 1);
  insert.run('.example.test', 'sid', 'b', '/', 0, 0, 0, 0);
  db.close();
  expect(await importCookies({ store: { kind: 'firefox', file }, domains: ['bbc.co.uk'] }, 'darwin')).toEqual({ cookies: [
    { name: 'sid', value: 'a', domain: '.www.bbc.co.uk', path: '/', secure: true, httpOnly: true, sameSite: 'Lax', expires: 1_900_000_000 },
  ] });
});

it('groups cookie hosts into sites and names the sensitive ones', () => {
  expect(['.mail.google.com', 'www.bbc.co.uk', 'github.com'].map(registrableDomain)).toEqual(['google.com', 'bbc.co.uk', 'github.com']);
  expect(siteCategory('cmbchina.com')).toEqual({ category: 'bank', name: '招商银行' });
  expect(siteCategory('example.test')).toEqual({ category: null, name: 'example.test' });
});
