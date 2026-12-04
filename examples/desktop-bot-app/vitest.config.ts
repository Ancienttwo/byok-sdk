import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    setupFiles: ['./src/test/setup-runtime-environment.mjs'],
    exclude: [...configDefaults.exclude, 'native/**', 'nsh-app/**', 'scripts/nsh.test.mjs', 'src/renderer/**'],
  },
});
