import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AgentHomeResolutionError, ensureDirectoryNoSymlink } from '../../agent-home.js';
import { RuntimeExecutionFailure } from '../../runtime-failure.js';
import { withoutProviderCredentials } from '../provider-credential-environment.js';

const CURSOR_CONFIG_DIR_NAME = 'cursor-config';
const CURSOR_DATA_DIR_NAME = 'cursor-data';
const CURSOR_ACP_SESSIONS_NAME = 'acp-sessions';
const CURSOR_ISOLATED_ENV_NAMES = new Set(['CURSOR_CONFIG_DIR', 'CURSOR_DATA_DIR']);

const startFailure = (reason: string, cause?: unknown) =>
  new RuntimeExecutionFailure({ phase: 'start', retry: 'non-retryable', reason }, cause === undefined ? undefined : { cause });

/** Strip provider credentials and ambient Cursor directory overrides (case-insensitive). */
export function sanitizeCursorExecutionEnv(env: Readonly<Record<string, string>>): Record<string, string> {
  const sanitized = withoutProviderCredentials(env);
  for (const name of Object.keys(sanitized)) {
    if (CURSOR_ISOLATED_ENV_NAMES.has(name.toUpperCase())) delete sanitized[name];
  }
  return sanitized;
}

async function allocateCursorDirs(root: string): Promise<{ readonly configDir: string; readonly dataDir: string }> {
  const configDir = path.join(root, CURSOR_CONFIG_DIR_NAME);
  const dataDir = path.join(root, CURSOR_DATA_DIR_NAME);
  await fs.mkdir(configDir, { mode: 0o700 });
  await fs.mkdir(dataDir, { mode: 0o700 });
  return { configDir, dataDir };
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
}): Promise<Readonly<Record<string, string>>> {
  const { env, sdkDir, canonicalHome, sessionRef } = input;
  const hasHome = canonicalHome !== undefined && canonicalHome !== '';
  if (sessionRef !== undefined && !hasHome) {
    throw startFailure('Cursor session resume requires a sealed canonical Agent home');
  }
  const { configDir, dataDir } = await allocateCursorDirs(sdkDir);
  if (hasHome) {
    const storeDir = await ensureDirectoryNoSymlink(
      canonicalHome,
      path.join(canonicalHome, '.byok', 'cursor', CURSOR_ACP_SESSIONS_NAME),
    ).catch((error: unknown) => {
      if (error instanceof AgentHomeResolutionError) {
        throw startFailure('Cursor session store is not a real directory inside the Agent home', error);
      }
      throw error;
    });
    await fs.symlink(storeDir, path.join(configDir, CURSOR_ACP_SESSIONS_NAME), 'dir');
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
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'byok-cursor-reader-'));
  try {
    const { configDir, dataDir } = await allocateCursorDirs(root);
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
