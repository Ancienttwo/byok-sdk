import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { PermissionsMethods } from '../../bridge/domains/permissions.ts';
import { BridgeError } from '../../bridge/protocol.ts';
import type { HostContext, HostDomain } from '../domains.ts';
import { writeJsonAtomically } from '../settings/atomic-json.ts';
import { hostToolCatalog, TOOL_DECISIONS, toolKey } from './tool-rules.ts';
import type { PermissionMutationResult, PermissionRulesView, SetToolDecisionParams } from './types.ts';

const expectedRevision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER - 1);
const decision = z.enum(TOOL_DECISIONS);
const toolName = z.string().min(1).max(128);
const tools = z.record(z.string().min(3).max(257), decision);
const SCHEMA_VERSION = 2;
const disk = z.strictObject({ schemaVersion: z.literal(SCHEMA_VERSION), revision: expectedRevision, tools: tools.optional() });
const setTool = z.strictObject({ expectedRevision, server: toolName, tool: toolName, decision: decision.nullable() });
export type PermissionsFile = z.infer<typeof disk>;

export function permissionsStore(initial: PermissionsFile) {
  let current = initial;
  return {
    current: () => current,
    replace: (next: PermissionsFile) => { current = next; },
  };
}
export type PermissionsStore = ReturnType<typeof permissionsStore>;

export const permissionsFile = (root: string): string => path.join(root, 'host', 'permissions.json');

export class PermissionsDamagedError extends Error {}

export async function readPermissions(file: string): Promise<PermissionsFile> {
  let text: string;
  try { text = await readFile(file, 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { schemaVersion: SCHEMA_VERSION, revision: 0 };
    }
    throw error;
  }
  try { return disk.parse(JSON.parse(text)); }
  catch { throw new PermissionsDamagedError(`Permissions file ${file} is damaged or uses an unsupported format`); }
}

function params<T>(schema: z.ZodType<T>, raw: unknown): T {
  const result = schema.safeParse(raw);
  if (!result.success) throw new BridgeError('invalid_params', 'Invalid permission rules parameters');
  return result.data;
}

export async function createPermissionsDomain(context: HostContext): Promise<HostDomain<PermissionsMethods>> {
  const permissions = context.permissions;
  let pending = Promise.resolve();
  const view = (): PermissionRulesView => ({
    revision: permissions.current().revision,
    productToolsets: context.productToolsets.rows,
    tools: hostToolCatalog(context.productToolsets, context.toolDecisions.current()),
  });
  const setToolDecision = (input: SetToolDecisionParams): Promise<PermissionMutationResult> => {
    const work = pending.then(async (): Promise<PermissionMutationResult> => {
      const current = permissions.current();
      if (input.expectedRevision !== current.revision) {
        return { ok: false, code: 'permission_revision_conflict', message: 'Permission rules changed. Reload them and try again.' };
      }
      const known = hostToolCatalog(context.productToolsets, {}).some(row => row.server === input.server && row.tool === input.tool);
      if (!known) return { ok: false, code: 'permission_tool_unknown', message: 'This app has no such tool' };
      const key = toolKey(input.server, input.tool);
      const { [key]: _old, ...rest } = current.tools ?? {};
      const nextTools = input.decision === null ? rest : { ...rest, [key]: input.decision };
      const { tools: _tools, ...base } = current;
      const next: PermissionsFile = Object.keys(nextTools).length === 0
        ? { ...base, revision: current.revision + 1 } : { ...base, revision: current.revision + 1, tools: nextTools };
      try { await writeJsonAtomically(permissionsFile(context.hostStorageRoot), next); }
      catch { return { ok: false, code: 'permission_store_failed', message: 'Permission rules could not be saved' }; }
      permissions.replace(next);
      context.toolDecisions.replace(next.tools ?? {});
      context.changed();
      return { ok: true, view: view() };
    });
    pending = work.then(() => {}, () => {});
    return work;
  };
  return {
    handlers: {
      'permissions.view': view,
      'permissions.setToolDecision': raw => setToolDecision(params(setTool, raw)),
    },
  };
}
