/** Importing sign-ins from the person's everyday browser into the shared profile (ADR-0073 D6). */
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import {
  COOKIE_SOURCES, COOKIE_SOURCE_NAMES, IMPORT_COOKIES_SUBCOMMAND, cookieHosts, cookieImportResultSchema, cookieStore,
  registrableDomain, type CookieEnv, type CookieImportResult, type CookieSourceId, type ImportedCookie,
} from '../../effects/cookie-import.ts';
import { runnerEnvironment, type RunnerCommand } from '../effects/runner-process.ts';
import { siteCategory } from './site-categories.ts';
import type { BrowserImportResult, BrowserImportSite, BrowserImportSource } from './types.ts';

export function cookieEnv(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): CookieEnv {
  return { platform, home: homedir(), ...(env.APPDATA ? { appData: env.APPDATA } : {}) };
}

export function importSources(env: CookieEnv): BrowserImportSource[] {
  return COOKIE_SOURCES.map(id => ({ id, name: COOKIE_SOURCE_NAMES[id], available: cookieStore(id, env) !== undefined }));
}

function storeOf(source: CookieSourceId, env: CookieEnv) {
  const store = cookieStore(source, env);
  if (!store) throw new Error(`${COOKIE_SOURCE_NAMES[source]} is not on this computer`);
  return store;
}

/** The sites a source holds sign-ins for, by registrable domain. Reads cookie domains only: no keychain prompt. */
export function importSites(source: CookieSourceId, env: CookieEnv): BrowserImportSite[] {
  const domains = [...new Set(cookieHosts(storeOf(source, env)).map(registrableDomain))].filter(Boolean).sort();
  return domains.map(domain => ({ domain, ...siteCategory(domain) }));
}

/** Decrypts in a one-shot runner child so the Host process never opens the person's whole cookie store. */
async function decrypt(runner: RunnerCommand, request: unknown, env: NodeJS.ProcessEnv): Promise<CookieImportResult> {
  const child = spawn(runner.command, [...runner.args, IMPORT_COOKIES_SUBCOMMAND], { env, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  const chunks: Buffer[] = [];
  child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
  const exited = new Promise<number | null>((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
  child.stdin.end(`${JSON.stringify(request)}\n`);
  if (await exited !== 0) throw new Error('Could not read sign-ins from the browser');
  return cookieImportResultSchema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
}

export async function importSignIns(
  input: { readonly source: CookieSourceId; readonly domains: readonly string[] },
  runner: RunnerCommand, env: CookieEnv, write: (cookies: readonly ImportedCookie[]) => Promise<void>,
): Promise<BrowserImportResult> {
  const result = await decrypt(runner, { store: storeOf(input.source, env), domains: input.domains }, runnerEnvironment(process.env, env.platform));
  if ('refused' in result) {
    return { imported: 0, refused: `Your Mac did not allow reading ${COOKIE_SOURCE_NAMES[input.source]}'s sign-ins. Choose Allow on the prompt to import them.` };
  }
  await write(result.cookies);
  return { imported: new Set(result.cookies.map(cookie => registrableDomain(cookie.domain))).size, refused: null };
}
