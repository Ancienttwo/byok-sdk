// The report checks of ADR-056 D14.4: full Turns on a real Host with a real engine,
// over the canned fixture data. docs/researches/2026-12-04-d13-real-model-checks.md
// has the method and what each engine needs.
//
//   bun run build      # once: the workspace packages the Host imports
//   node scripts/report-checks/run.mjs --engine pi                      # compose the Host, check the engine, stop
//   node scripts/report-checks/run.mjs --engine claude --execute --out <dir> [--locale zh-Hans] [--scenario <id>]
//   node scripts/report-checks/run.mjs --mode surface --engine all --locale en --locale zh-Hans --rounds 2 --execute --out <dir>
//
// Node 24 or later. The Host sources have parameter properties, which type
// stripping cannot erase, so this loader transforms .ts files with esbuild, as
// the client's lifecycle tests do (Node 26 has no --experimental-transform-types).
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.startsWith('file:') || !url.endsWith('.ts')) return nextLoad(url, context);
    const source = readFileSync(fileURLToPath(url), 'utf8');
    return { format: 'module', source: transformSync(source, { loader: 'ts', format: 'esm', target: 'node24', sourcefile: fileURLToPath(url) }).code, shortCircuit: true };
  },
});

const { main } = await import('./cli.ts');
process.exitCode = await main(process.argv.slice(2));
