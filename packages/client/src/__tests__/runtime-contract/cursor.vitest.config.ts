import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { defineConfig, mergeConfig } from 'vitest/config';
import base from '../../../vitest.config';
import { readCursorLiveBudgetLimit } from './cursor-live-budget';

/**
 * Budgeted live Cursor Agent CLI contract (#2579).
 * Deliberately NOT named `*.contract.ts`, so it never runs in `bun run test` or
 * `bun run test:runtime-contract`.
 *
 * Run against a logged-in Cursor CLI (macOS `/usr/bin/sandbox-exec` required for
 * complete Gate 0-4 coverage; non-darwin reports Gate 4a unverified without
 * launching CLI unconfined):
 *   BYOK_CURSOR_LIVE_CONTRACT=1 BYOK_CURSOR_TURN_BUDGET=10 \
 *     bun run --filter @byok-sdk/client exec vitest run --config src/__tests__/runtime-contract/cursor.vitest.config.ts
 */
readCursorLiveBudgetLimit();

// Read before the shared globalSetup points TMPDIR at /tmp; see createSandbox.
process.env.BYOK_RUNTIME_CONTRACT_TMP ??= os.tmpdir();

export default mergeConfig(base, defineConfig({
  root: fileURLToPath(new URL('../../..', import.meta.url)),
  test: {
    include: ['src/__tests__/runtime-contract/cursor-live.ts'],
    fileParallelism: false,
    maxWorkers: 1,
    testTimeout: 180_000,
    hookTimeout: 900_000,
    reporters: ['verbose'],
  },
}));
