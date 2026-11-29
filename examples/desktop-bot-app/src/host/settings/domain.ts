/** The Host side of the settings bridge domain (`src/bridge/domains/settings.ts`). Owned by A5 #1809. */
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  McpToolsetDefinitionRevisionConflictError, McpToolsetRevisionConflictError, McpToolsetValidationError,
  type Daemon, type McpToolsetRegistryStatus, type McpToolsetReloadReceipt,
} from '@byok-sdk/client';
import { BridgeError } from '../../bridge/protocol.ts';
import type { BotToolsetRefusal } from '../../bridge/domains/k8.ts';
import { collidingMcpServerName, type DeviceParams, type RemoveToolsetParams, type SaveToolsetParams,
  type SettingsMethods, type ToolsetMutationResult, type ToolsetRegistryView,
} from '../../bridge/domains/settings.ts';
import type { HostDomain, HostContext } from '../domains.ts';
import { deviceSettings, exportDiagnostics } from './device.ts';
import { daemonToolsets, isRecord, McpToolsetsDamagedError, mcpToolsetsStore } from './mcp-store.ts';
import type { McpToolsetsFile, ToolsetBot } from './types.ts';
import { settingsFile, settingsStore, type DreamingSetting } from './store.ts';

/** Validates optional `settings.device` params once at the Host boundary (`null` arrives from FFI when omitted). */
function deviceParams(params: unknown): DeviceParams {
  if (params === undefined || params === null) return {};
  if (typeof params !== 'object' || Array.isArray(params)) {
    throw new BridgeError('invalid_params', 'settings.device takes optional { checkAuth?: boolean }');
  }
  const value = params as Record<string, unknown>;
  const keys = Object.keys(value);
  if (keys.some(key => key !== 'checkAuth') || (value.checkAuth !== undefined && typeof value.checkAuth !== 'boolean')) {
    throw new BridgeError('invalid_params', 'settings.device takes optional { checkAuth?: boolean }');
  }
  return value.checkAuth === undefined ? {} : { checkAuth: value.checkAuth };
}

/** The renderer's params are the untrusted boundary: validate once here and pass the typed value on. */
function dreamingParams(params: unknown): DreamingSetting {
  const value = params as { enabled?: unknown; models?: unknown } | null;
  if (typeof value?.enabled !== 'boolean' || !Array.isArray(value.models)
    || value.models.some(model => typeof model !== 'string' || model === '')
    || new Set(value.models).size !== value.models.length) {
    throw new BridgeError('invalid_params', 'settings.setDreaming needs { enabled: boolean, models: unique non-empty strings }');
  }
  return { enabled: value.enabled, models: value.models as string[] };
}

function removeToolsetParams(params: unknown): RemoveToolsetParams {
  if (!isRecord(params) || typeof params.id !== 'string' || typeof params.expectedRevision !== 'string') {
    throw new BridgeError('invalid_params', 'Toolset mutations need { id: string, expectedRevision: string }');
  }
  return { id: params.id, expectedRevision: params.expectedRevision };
}

function saveToolsetParams(params: unknown): SaveToolsetParams {
  const envelope = removeToolsetParams(params);
  const { config, botAdmitted } = params as Record<string, unknown>;
  if (!isRecord(config) || (botAdmitted !== undefined && typeof botAdmitted !== 'boolean')) {
    throw new BridgeError('invalid_params', 'settings.saveToolset needs an object config and optional boolean botAdmitted');
  }
  // SAFETY: The bridge owns the envelope. The daemon validates the config before it can be persisted or used.
  return { ...envelope, config: config as unknown as SaveToolsetParams['config'], ...(botAdmitted === undefined ? {} : { botAdmitted }) };
}

const errorMessage = (error: unknown): string => error instanceof Error ? error.message : String(error);
const methodFailed = (error: unknown): BridgeError => new BridgeError('method_failed', errorMessage(error));

interface ToolsetUsePolicy {
  bots(): readonly (ToolsetBot & { readonly archived: boolean; readonly toolsets?: readonly string[] })[];
  active(): readonly { readonly botId: string; readonly toolsets: readonly string[] }[];
  setReadOnlyToolsets(ids: readonly string[]): Promise<void>;
}

class ToolsetInUseError extends Error {
  constructor(readonly bots: readonly ToolsetBot[]) {
    super(`MCP toolsets are in use by ${bots.map(({ name }) => name).join(', ')}`);
    this.name = 'ToolsetInUseError';
  }
}

const admittedIds = ({ toolsets }: McpToolsetsFile): string[] => Object.keys(toolsets).filter(id => toolsets[id]!.botAdmitted).sort();

/** Owns the Host registry file and serializes registry and roster mutations. */
export class McpToolsetsController {
  private pending: Promise<void> = Promise.resolve();
  private committedStatus: McpToolsetRegistryStatus;
  private policy?: ToolsetUsePolicy;

  constructor(
    private readonly daemon: Pick<Daemon, 'status' | 'reloadMcpToolsets'>,
    private readonly store: ReturnType<typeof mcpToolsetsStore>,
    private current: McpToolsetsFile,
    private readonly changed: () => void,
  ) {
    this.committedStatus = daemon.status().toolsets;
  }

  admittedToolsets(): readonly string[] {
    return admittedIds(this.current);
  }

  bindPolicy(policy: ToolsetUsePolicy): void {
    if (this.policy) throw new Error('MCP toolset policy is already bound');
    this.policy = policy;
  }

  private usePolicy(): ToolsetUsePolicy {
    if (!this.policy) throw new Error('MCP toolset policy is not bound');
    return this.policy;
  }

  /** Keep the registry fixed while a Bot selection is admitted and its roster is committed. */
  exclusive<T>(run: () => T | Promise<T>): Promise<T> {
    const result = this.pending.then(run);
    this.pending = result.then(() => {}, () => {});
    return result;
  }

  private registryRevision(): string {
    const { toolsets } = this.current;
    const admission = Object.keys(toolsets).sort().map(id => [id, toolsets[id]!.botAdmitted]);
    const snapshot = JSON.stringify([this.committedStatus.revision, admission]);
    return `sha256:${createHash('sha256').update(snapshot).digest('hex')}`;
  }

  private revisionConflict(expectedRevision: string, sdkRevision: string): BotToolsetRefusal | undefined {
    if (expectedRevision === this.registryRevision() && sdkRevision === this.committedStatus.revision) return undefined;
    return { ok: false, code: 'mcp_toolset_revision_conflict', message: 'The MCP toolset registry changed. Reload it and try again.' };
  }

  /** Called under the registry mutex before a changed Bot selection can reach the store and K8. */
  checkBotToolsets(ids: readonly string[], expectedRevision: string): BotToolsetRefusal | undefined {
    const conflict = this.revisionConflict(expectedRevision, this.daemon.status().toolsets.revision);
    if (conflict) return conflict;
    const serverNames = ids.map(id => {
      const entry = this.current.toolsets[id];
      if (!entry?.botAdmitted) throw new Error(`MCP toolset ${id} is not admitted for Bots`);
      return Object.keys(entry.config.mcpServers);
    });
    const collision = collidingMcpServerName(serverNames);
    if (collision !== undefined) {
      return { ok: false, code: 'mcp_toolset_server_name_collision', message: `Selected toolsets share server name ${JSON.stringify(collision)}` };
    }
    return undefined;
  }

  private assertUnused(next: McpToolsetsFile): void {
    const withdrawn = new Set(Object.entries(this.current.toolsets)
      .filter(([id, entry]) => !Object.hasOwn(next.toolsets, id) || (entry.botAdmitted && !next.toolsets[id]!.botAdmitted))
      .map(([id]) => id));
    if (withdrawn.size === 0) return;
    const policy = this.usePolicy();
    const bots = policy.bots();
    const usesWithdrawn = (ids: readonly string[]) => ids.some(id => withdrawn.has(id));
    const users = new Set(bots.filter(bot => !bot.archived && usesWithdrawn(bot.toolsets ?? [])).map(bot => bot.id));
    for (const { botId, toolsets } of policy.active()) {
      if (usesWithdrawn(toolsets)) users.add(botId);
    }
    if (users.size > 0) {
      const names = new Map(bots.map(({ id, name }) => [id, name]));
      throw new ToolsetInUseError([...users].map(id => ({ id, name: names.get(id) ?? id })));
    }
  }

  private view(): ToolsetRegistryView {
    const bots = this.usePolicy().bots().filter(bot => !bot.archived);
    const live = this.daemon.status().toolsets;
    // Mirror live observations only while the daemon is on the committed definitions.
    if (live.revision === this.committedStatus.revision) this.committedStatus = live;
    return {
      revision: this.registryRevision(),
      toolsets: this.committedStatus.toolsets.map(({ id, definitionRevision, observation }) => {
        const { config, botAdmitted } = this.current.toolsets[id]!;
        const { state, ...details } = observation ?? { state: 'unobserved' as const };
        return {
          id, definitionRevision, lifecycle: state, ...details, botAdmitted,
          exposure: config.exposure ?? 'direct',
          servers: Object.entries(config.mcpServers).map(([name, { command, args = [], approveTools = [] }]) => ({ name, command, args, approveTools })),
          observedTools: null,
          usedByBots: bots.filter(bot => bot.toolsets?.includes(id)).map(({ id, name }) => ({ id, name })),
        };
      }),
    };
  }

  private publish(next: McpToolsetsFile, receipt: McpToolsetReloadReceipt): ToolsetRegistryView {
    const changed = receipt.changed || !isDeepStrictEqual(this.current, next);
    this.current = next;
    this.committedStatus = { revision: receipt.revision, toolsets: receipt.toolsets };
    if (changed) this.changed();
    return this.view();
  }

  toolsets(): Promise<ToolsetRegistryView> {
    // A read cannot observe an SDK revision whose file commit is still in flight.
    return this.exclusive(() => this.view());
  }

  saveToolset({ id, config, botAdmitted, expectedRevision }: SaveToolsetParams): Promise<ToolsetMutationResult> {
    return this.exclusive(() => {
      const admitted = botAdmitted ?? (Object.hasOwn(this.current.toolsets, id) && this.current.toolsets[id]!.botAdmitted);
      const toolsets = { ...this.current.toolsets, [id]: { config, botAdmitted: admitted } };
      return this.commit({ schemaVersion: 1, toolsets }, expectedRevision);
    });
  }

  removeToolset({ id, expectedRevision }: RemoveToolsetParams): Promise<ToolsetMutationResult> {
    return this.exclusive(() => {
      const toolsets = { ...this.current.toolsets };
      delete toolsets[id];
      return this.commit({ schemaVersion: 1, toolsets }, expectedRevision);
    });
  }

  private async commit(next: McpToolsetsFile, expectedRevision: string): Promise<ToolsetMutationResult> {
    const sdkRevision = this.daemon.status().toolsets.revision;
    const conflict = this.revisionConflict(expectedRevision, sdkRevision);
    if (conflict) return conflict;
    try {
      return { ok: true, registry: await this.install(next, sdkRevision, true) };
    } catch (error) {
      if (error instanceof ToolsetInUseError) {
        return { ok: false, code: 'mcp_toolset_in_use', message: error.message, bots: error.bots };
      }
      if (error instanceof McpToolsetValidationError || error instanceof McpToolsetRevisionConflictError
        || error instanceof McpToolsetDefinitionRevisionConflictError) {
        return { ok: false, code: error.code, message: error.message };
      }
      throw methodFailed(error);
    }
  }

  private async install(next: McpToolsetsFile, sdkRevision: string, persist: boolean): Promise<ToolsetRegistryView> {
    this.assertUnused(next);
    const policy = this.usePolicy();
    const previous = this.admittedToolsets();
    const admitted = admittedIds(next);
    const receipt = this.daemon.reloadMcpToolsets(daemonToolsets(next), sdkRevision);
    let policyUpdated = false;
    try {
      if (!isDeepStrictEqual(previous, admitted)) {
        await policy.setReadOnlyToolsets(admitted);
        policyUpdated = true;
      }
      if (persist) await this.store.write(next);
    } catch (error) {
      const rollback = await Promise.allSettled([
        Promise.resolve().then(() => this.daemon.reloadMcpToolsets(daemonToolsets(this.current), receipt.revision)),
        ...(policyUpdated ? [policy.setReadOnlyToolsets(previous)] : []),
      ]);
      const failures = rollback.flatMap(result => result.status === 'rejected' ? [errorMessage(result.reason)] : []);
      if (failures.length > 0) {
        throw methodFailed(`MCP toolsets commit failed: ${errorMessage(error)}. Rollback failed: ${failures.join(', ')}`);
      }
      throw error;
    }
    return this.publish(next, receipt);
  }

  reloadToolsets(): Promise<ToolsetRegistryView> {
    return this.exclusive(async () => {
      try {
        const next = await this.store.read();
        return await this.install(next, this.daemon.status().toolsets.revision, false);
      } catch (error) {
        if (error instanceof McpToolsetValidationError) {
          throw methodFailed(new McpToolsetsDamagedError(this.store.file, error.message, error));
        }
        throw methodFailed(error);
      }
    });
  }
}

export async function createSettingsDomain(context: HostContext): Promise<HostDomain<SettingsMethods>> {
  const store = settingsStore(settingsFile(context.hostStorageRoot));
  // A damaged settings file stops the Host at start, not at the first read.
  await store.read();
  const device = deviceSettings(context.daemon, context.daemonConfig, context.adapters, {
    ...(context.shutdownSignal === undefined ? {} : { shutdownSignal: context.shutdownSignal }),
  });
  return {
    handlers: {
      'settings.device': async params => device.device(deviceParams(params)),
      'settings.get': () => store.read(),
      'settings.setDreaming': async params => store.setDreaming(dreamingParams(params)),
      'settings.exportDiagnostics': () => exportDiagnostics(context.hostStorageRoot, context.daemonConfig),
      'settings.toolsets': () => context.mcpToolsets.toolsets(),
      'settings.saveToolset': async params => context.mcpToolsets.saveToolset(saveToolsetParams(params)),
      'settings.removeToolset': async params => context.mcpToolsets.removeToolset(removeToolsetParams(params)),
      'settings.reloadToolsets': () => context.mcpToolsets.reloadToolsets(),
    },
  };
}
