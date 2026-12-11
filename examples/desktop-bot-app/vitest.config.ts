import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // One short per-run TMPDIR, removed in teardown; see scripts/vitest/tmp-root.mjs.
    globalSetup: ['../../scripts/vitest/tmp-root.mjs'],
    setupFiles: ['./src/test/setup-runtime-environment.mjs'],
    exclude: [...configDefaults.exclude, 'native/**', 'nsh-app/**', 'scripts/nsh.test.mjs', 'src/pages/shell.browser.test.mjs'],
  },
});
