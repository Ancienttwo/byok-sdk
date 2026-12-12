import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { expect, it, vi } from 'vitest';

it('uses the transport supplied by a non-native app', async () => {
  // Native Node TypeScript loading does not need the desktop CLI's generated .nsh/tsconfig.json.
  const { bindBridge, bridge, createBridge } = createRequire(import.meta.url)('../../nsh-app/src/bridge.ts') as
    typeof import('../../nsh-app/src/bridge.ts');
  await expect(bridge.call('status', undefined)).rejects.toMatchObject({ code: 'host_exited' });
  const status = { state: 'running', pid: 1, activeWork: 0 };
  const invoke = vi.fn(async () => status);
  bindBridge(createBridge(invoke));
  await expect(bridge.call('status', undefined)).resolves.toEqual(status);
  expect(invoke).toHaveBeenCalledExactlyOnceWith('status', null);
  expect(() => bindBridge(createBridge(invoke))).toThrow(/already bound/);
});

it('bundles every Host store domain without the native shell, including transitive imports', async () => {
  const dir = fileURLToPath(new URL('../../nsh-app/src/store/', import.meta.url));
  const domains = readdirSync(dir).filter(name => name.endsWith('.ts') && name !== 'shell.ts');
  expect(domains).toContain('board.ts');
  const result = await build({
    entryPoints: domains.map(name => join(dir, name)),
    tsconfigRaw: {},
    bundle: true,
    write: false,
    outdir: 'out',
    metafile: true,
    format: 'esm',
    platform: 'neutral',
    external: ['nsh'],
  });
  const inputs = Object.keys(result.metafile.inputs);
  expect(inputs.some(input => input.endsWith('/store/shell.ts'))).toBe(false);
  const imports = Object.values(result.metafile.inputs).flatMap(input => input.imports.map(entry => entry.path));
  expect(imports).not.toContain('byok-nsh-adapter');
  expect(imports).not.toContain('nsh/desktop');
});
