import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { PermissionsMethods } from '../../bridge/domains/permissions.ts';
import { BridgeError } from '../../bridge/protocol.ts';
import type { HostContext, HostDomain } from '../domains.ts';
import { writeJsonAtomically } from '../settings/atomic-json.ts';
import type { CloudPermissions, PermissionMutationResult, PermissionRulesView, UpdateOriginPermissionsParams } from './types.ts';

const origin = z.enum(['local', 'cloud']);
const expectedRevision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER - 1);
const userToolsets = z.array(z.string().min(1).max(64)).max(64);
const workspaceAccess = z.enum(['read_only', 'disabled']);
const editableCloud = z.strictObject({ userToolsets, workspaceAccess });
const disk = z.strictObject({ schemaVersion: z.literal(1), revision: expectedRevision, cloud: editableCloud });
const reset = z.strictObject({ origin, expectedRevision });
const update = reset.extend({
  userToolsets: userToolsets.optional(), workspaceAccess: workspaceAccess.optional(),
  effectTools: z.enum(['allow', 'refuse']).optional(), confirmationMode: z.enum(['prompt', 'refuse_typed']).optional(),
});
const defaults = { userToolsets: [], workspaceAccess: 'read_only' } as const;
const locks = { effectTools: 'refuse', confirmationMode: 'refuse_typed', routineMutations: 'refuse', memoryMode: 'read_only' } as const;
const local = {
  userToolsets: 'bot_selection', workspaceAccess: 'bot_resources', effectTools: 'allow',
  confirmationMode: 'prompt', routineMutations: 'allow', memoryMode: 'inherit',
} as const;

export type PermissionsFile = z.infer<typeof disk>;

export const permissionsFile = (root: string): string => path.join(root, 'host', 'permissions.json');

export class PermissionsDamagedError extends Error {}

export async function readPermissions(file: string): Promise<PermissionsFile> {
  let text: string;
  try { text = await readFile(file, 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { schemaVersion: 1, revision: 0, cloud: { ...defaults, userToolsets: [] } };
    }
    throw error;
  }
  try { return disk.parse(JSON.parse(text)); }
  catch { throw new PermissionsDamagedError(`Permissions file ${file} is damaged`); }
}

function params<T>(schema: z.ZodType<T>, raw: unknown): T {
  const result = schema.safeParse(raw);
  if (!result.success) throw new BridgeError('invalid_params', 'Invalid permission rules parameters');
  return result.data;
}

export async function createPermissionsDomain(context: HostContext): Promise<HostDomain<PermissionsMethods>> {
  let current = context.permissions;
  let pending = Promise.resolve();
  const view = async (): Promise<PermissionRulesView> => {
    const registry = await context.mcpToolsets.toolsets();
    const settings = context.effects.view().settings;
    const cloud: CloudPermissions = { ...current.cloud, ...locks };
    return {
      revision: current.revision, productToolsets: context.productToolsets.rows,
      userToolsets: registry.toolsets.map(({ id, botAdmitted }) => ({ id, botAdmitted })),
      effects: { browser: settings.browser !== undefined, desktop: settings.desktop !== undefined,
        cloudflare: context.watches?.connected() === true, watch: context.watches?.connected() === true },
      rules: { local, cloud },
    };
  };
  const invariant = (): PermissionMutationResult => ({
    ok: false, code: 'permission_origin_invariant', message: 'Cloud effects and confirmations are locked and local rules follow Bot settings',
  });
  const mutate = (input: UpdateOriginPermissionsParams, resetCloud = false): Promise<PermissionMutationResult> => {
    const work = pending.then(async (): Promise<PermissionMutationResult> => {
      if (input.expectedRevision !== current.revision) {
        return { ok: false, code: 'permission_revision_conflict', message: 'Permission rules changed. Reload them and try again.' };
      }
      if (input.userToolsets?.some(id => context.productToolsets.names.includes(id))) {
        return { ok: false, code: 'permission_toolset_locked', message: 'Product toolset permissions are locked' };
      }
      if (input.origin === 'local') {
        return resetCloud ? { ok: true, view: await view() } : invariant();
      }
      if ((input.effectTools !== undefined && input.effectTools !== locks.effectTools) ||
        (input.confirmationMode !== undefined && input.confirmationMode !== locks.confirmationMode)) return invariant();
      const cloud = resetCloud ? { ...defaults, userToolsets: [] } : {
        userToolsets: [...new Set(input.userToolsets ?? current.cloud.userToolsets)].sort(),
        workspaceAccess: input.workspaceAccess ?? current.cloud.workspaceAccess,
      };
      if (input.userToolsets) {
        const registry = await context.mcpToolsets.toolsets();
        const admitted = new Set(registry.toolsets.filter(row => row.botAdmitted).map(row => row.id));
        if (cloud.userToolsets.some(id => !admitted.has(id))) {
          return { ok: false, code: 'permission_toolset_not_admitted', message: 'Only Bot-admitted user toolsets may be selected' };
        }
      }
      const next: PermissionsFile = { schemaVersion: 1, revision: current.revision + 1, cloud };
      try { await writeJsonAtomically(permissionsFile(context.hostStorageRoot), next); }
      catch { return { ok: false, code: 'permission_store_failed', message: 'Permission rules could not be saved' }; }
      current = next;
      context.changed();
      return { ok: true, view: await view() };
    });
    pending = work.then(() => {}, () => {});
    return work;
  };
  return {
    handlers: {
      'permissions.view': () => view(),
      'permissions.updateOrigin': raw => mutate(params(update, raw)),
      'permissions.resetOrigin': raw => mutate(params(reset, raw), true),
    },
  };
}
