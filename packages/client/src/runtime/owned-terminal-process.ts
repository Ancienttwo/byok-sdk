import { adoptOwnedProcessTree, requestOwnedProcessTreeTermination } from '../adapters/process-tree.js';
import { assertNoNulSpawnInput, spawnStartError } from '@byok-sdk/core/system-tool';
import { withoutProviderCredentials } from '../adapters/provider-credential-environment.js';
import { startOwnedChild, type OwnedSpawnDependencies } from './owned-line-process.js';

const LABEL = 'acp terminal';

/** Spawn an ACP `terminal/create` command inside the SDK's owned-process-tree boundary. */
export function createOwnedTerminalSpawn(deps: OwnedSpawnDependencies = {}) {
  return (command: string, args: readonly string[], options: { readonly cwd: string; readonly env: Readonly<Record<string, string>>; readonly shell: boolean }) => {
    if (options.env === undefined) throw new Error('owned terminal process requires an explicit environment');
    const validationEnv: Record<string, string | undefined> = Object.create(null);
    for (const name in options.env) {
      if (name && !name.includes('=')) validationEnv[name] = options.env[name];
    }
    assertNoNulSpawnInput(command, args, validationEnv, options.cwd);
    const { child, tree, markClosed, cleanup } = startOwnedChild(deps, command, args, {
      cwd: options.cwd, env: withoutProviderCredentials(options.env), shell: options.shell, stdio: ['ignore', 'pipe', 'pipe'],
    }, LABEL);
    child.once('close', markClosed);
    const spawned = new Promise<void>((resolve, reject) => {
      child.once('error', (error: NodeJS.ErrnoException) => reject(spawnStartError(error)));
      child.once('spawn', () => {
        adoptOwnedProcessTree({ child, label: LABEL, platform: deps.platform, jobObject: deps.jobObject, nativeAssetRoot: deps.nativeAssetRoot, boundOutputPipes: true })
          .then(resolve, (error: unknown) => { void cleanup().catch(() => {}); reject(error); });
      });
    });
    void spawned.catch(() => {});
    return { child, spawned, terminate(): void { void requestOwnedProcessTreeTermination(tree).catch(() => {}); }, dispose: cleanup };
  };
}

export const spawnOwnedTerminalProcess = createOwnedTerminalSpawn();
