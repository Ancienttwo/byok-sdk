import { defineConfig } from 'tsup';

// One neutral-platform build for all three public entries:
//
// - The root entry is the Worker itself (`createWatchWorker`, `WatchHub`). It
//   runs in workerd inside the end user's own Cloudflare account (ADR-059 D5),
//   so no node builtin may enter its graph.
// - `./inbox` is the Host's outbound reader of `watch-inbox.v1` and `./custody`
//   the Cloudflare API operations the custody role process runs. Both only
//   speak HTTP through `fetch`, so they need no node builtin either, and the
//   same rule keeps them loadable in any Host runtime.
//
// On the neutral platform no node builtin is external, which makes the esbuild
// pass fail the build the moment any entry's graph reaches one. That failure is
// the point: the alternative is a Worker that breaks at deploy time.
//
// The config does not clean: the `build` and `dev` scripts remove `dist/` once,
// before tsup starts, as packages/cloud-dataplane does.
export default defineConfig({
  entry: { index: 'src/index.ts', inbox: 'src/inbox.ts', custody: 'src/custody.ts' },
  format: ['esm'],
  target: 'es2022',
  platform: 'neutral',
  dts: false,
  sourcemap: true,
  clean: false,
  splitting: false,
  treeshake: true,
  minifyWhitespace: true,
  esbuildOptions(options) {
    options.legalComments = 'inline';
  },
});
