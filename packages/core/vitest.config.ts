import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, 'tests/nsh-quickjs/**', 'tests/rust-hpke-interop/**'],
  },
});
