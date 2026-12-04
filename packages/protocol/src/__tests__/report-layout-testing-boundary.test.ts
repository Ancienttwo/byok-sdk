import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// `@byok-sdk/protocol/report-layout/testing` is test-only (docs/spec.md, ADR-056 D2): no runtime source in any
// workspace package may import it, so it never reaches a runtime bundle. Test files and the entry itself are exempt.
const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));
const TESTING_IMPORT = /report-layout-testing|report-layout\/testing/;
const SKIP_DIRS = new Set(['node_modules', 'dist', '__tests__', 'golden', 'fixtures']);

function runtimeSources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) runtimeSources(path, out);
    else if (/\.(ts|tsx|mts|js|mjs)$/.test(name) && !/\.test\.|\.spec\./.test(name)) out.push(path);
  }
  return out;
}

describe('report-layout testing entry boundary', () => {
  it('no runtime source imports the testing entry', () => {
    const offenders: string[] = [];
    for (const pkg of readdirSync(join(repoRoot, 'packages'))) {
      const src = join(repoRoot, 'packages', pkg, 'src');
      if (!statSync(join(repoRoot, 'packages', pkg)).isDirectory()) continue;
      let files: string[];
      try {
        files = runtimeSources(src);
      } catch {
        continue;
      }
      for (const file of files) {
        if (file.endsWith(join('protocol', 'src', 'report-layout-testing.ts'))) continue;
        if (TESTING_IMPORT.test(readFileSync(file, 'utf8'))) offenders.push(relative(repoRoot, file));
      }
    }
    expect(offenders).toEqual([]);
  });
});
