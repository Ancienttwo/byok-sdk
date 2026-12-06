import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RuntimeExecutionFailure } from '../../runtime-failure.js';
import { createPrivateTempDir, ensureSecureDir } from '../../util/secure-dir.js';
import { linkAgentStoreEntry } from '../owned-runtime-home.js';
import { withoutProviderCredentials } from '../provider-credential-environment.js';

const CURSOR_CONFIG_DIR_NAME = 'cursor-config';
const CURSOR_DATA_DIR_NAME = 'cursor-data';
const CURSOR_ACP_SESSIONS_NAME = 'acp-sessions';
const CURSOR_ISOLATED_ENV_NAMES = new Set(['CURSOR_CONFIG_DIR', 'CURSOR_DATA_DIR']);
// cursor-agent 2026.11.22-e9042b2 paths.js d(t) checks path.length <= 83 on POSIX and silently falls back to /tmp/.cursor/<cwd-slug> if longer.
const CURSOR_DATA_DIR_MAX_LENGTH = 83;
const CURSOR_READER_TEMP_PREFIX = 'byok-cr-';
const CURSOR_READER_PROBE_DIR_NAME = `${CURSOR_READER_TEMP_PREFIX}000000`;

const startFailure = (reason: string, cause?: unknown) =>
  new RuntimeExecutionFailure({ phase: 'start', retry: 'non-retryable', reason }, cause === undefined ? undefined : { cause });

/** Refuse CURSOR_DATA_DIR paths exceeding cursor-agent's 83-character POSIX guard before creating directories. */
export function assertCursorDataDirLength(dataDir: string, platform: NodeJS.Platform = process.platform): void {
  if (platform === 'win32') return;
  if (dataDir.length > CURSOR_DATA_DIR_MAX_LENGTH) {
    throw startFailure(
      `Cursor CURSOR_DATA_DIR exceeds the ${CURSOR_DATA_DIR_MAX_LENGTH}-character POSIX limit (${dataDir.length} characters); configure a shorter DaemonConfig.storage.scratchRoot`,
    );
  }
}

/** Strip provider credentials and ambient Cursor directory overrides (case-insensitive). */
export function sanitizeCursorExecutionEnv(env: Readonly<Record<string, string>>): Record<string, string> {
  const sanitized = withoutProviderCredentials(env);
  for (const name of Object.keys(sanitized)) {
    if (CURSOR_ISOLATED_ENV_NAMES.has(name.toUpperCase())) delete sanitized[name];
  }
  return sanitized;
}

async function allocateCursorDirs(root: string, platform: NodeJS.Platform): Promise<{ readonly configDir: string; readonly dataDir: string }> {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const configDir = paths.join(root, CURSOR_CONFIG_DIR_NAME);
  const dataDir = paths.join(root, CURSOR_DATA_DIR_NAME);
  assertCursorDataDirLength(dataDir, platform);
  await fs.mkdir(configDir, { mode: 0o700 });
  await fs.mkdir(dataDir, { mode: 0o700 });
  return { configDir, dataDir };
}

function validateCursorSessionRef(sessionRef: string, platform: NodeJS.Platform): void {
  if (
    sessionRef.length === 0 ||
    sessionRef === '.' ||
    sessionRef === '..' ||
    /[/\\\u0000-\u001f\u007f]/u.test(sessionRef) ||
    (platform === 'win32' && (/[<>:"|?*]/u.test(sessionRef) || /[. ]$/u.test(sessionRef)))
  ) {
    throw startFailure('Cursor sessionRef must be a single safe path segment');
  }
}

async function assertCanonicalExistingSessionDir(sessionDir: string, sessionRef: string): Promise<void> {
  const stat = await fs.lstat(sessionDir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (stat === undefined) {
    throw startFailure(`Cursor session ${sessionRef} does not exist in the Agent home session store`);
  }
  if (!stat.isDirectory() || stat.isSymbolicLink() || await fs.realpath(sessionDir) !== sessionDir) {
    throw startFailure('Cursor session directory is not a real directory inside the Agent home');
  }
}

/**
 * Single authority for isolated Cursor execution roots.
 * Every Cursor session gets private 0o700 CURSOR_CONFIG_DIR and CURSOR_DATA_DIR
 * directories inside `sdkDir`, and Agent tasks symlink `acp-sessions` into
 * `<canonicalHome>/.byok/cursor/acp-sessions` so `session/load` persists across runs.
 */
export async function prepareCursorExecutionEnvironment(input: {
  readonly env: Readonly<Record<string, string>>;
  readonly sdkDir: string;
  readonly canonicalHome: string | undefined;
  readonly sessionRef: string | undefined;
}, platform: NodeJS.Platform = process.platform): Promise<Readonly<Record<string, string>>> {
  const { env, sdkDir, canonicalHome, sessionRef } = input;
  const paths = platform === 'win32' ? path.win32 : path.posix;
  const hasHome = canonicalHome !== undefined && canonicalHome !== '';
  if (sessionRef !== undefined) {
    if (!hasHome) throw startFailure('Cursor session resume requires a sealed canonical Agent home');
    validateCursorSessionRef(sessionRef, platform);
  }
  const { configDir, dataDir } = await allocateCursorDirs(sdkDir, platform);
  if (hasHome) {
    const storeDir = await linkAgentStoreEntry({
      agentHome: canonicalHome,
      root: paths.join('.byok', 'cursor'),
      entry: CURSOR_ACP_SESSIONS_NAME,
      label: 'Cursor session store',
      targetDir: configDir,
      refuse: startFailure,
      platform,
    });
    if (sessionRef !== undefined) {
      await assertCanonicalExistingSessionDir(paths.join(storeDir, sessionRef), sessionRef);
    }
  }
  return Object.freeze({
    ...sanitizeCursorExecutionEnv(env),
    CURSOR_CONFIG_DIR: configDir,
    CURSOR_DATA_DIR: dataDir,
  });
}

/** Ephemeral 0o700 config/data environment for `CursorAdapter.listModels()`, cleaned up on close. */
export async function createCursorReaderEnvironment(baseEnv: Readonly<Record<string, string>>): Promise<{
  readonly env: Readonly<Record<string, string>>;
  readonly close: () => Promise<void>;
}> {
  const realTmpdir = await fs.realpath(os.tmpdir());
  const probeDataDir = path.join(realTmpdir, CURSOR_READER_PROBE_DIR_NAME, CURSOR_DATA_DIR_NAME);
  const parentDir = process.platform !== 'win32' && probeDataDir.length > CURSOR_DATA_DIR_MAX_LENGTH
    ? await fs.realpath(process.platform === 'darwin' ? '/private/tmp' : '/tmp')
    : realTmpdir;
  const root = await createPrivateTempDir(parentDir, CURSOR_READER_TEMP_PREFIX);
  try {
    await ensureSecureDir(root);
    const { configDir, dataDir } = await allocateCursorDirs(root, process.platform);
    return {
      env: Object.freeze({
        ...sanitizeCursorExecutionEnv(baseEnv),
        CURSOR_CONFIG_DIR: configDir,
        CURSOR_DATA_DIR: dataDir,
      }),
      close: () => fs.rm(root, { recursive: true, force: true }),
    };
  } catch (error) {
    await fs.rm(root, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}
