/** The Host side of the settings bridge domain (`src/bridge/domains/settings.ts`). Owned by A5 #1809. */
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  McpToolsetDefinitionRevisionConflictError, McpToolsetRevisionConflictError, McpToolsetValidationError,
  type Daemon, type McpToolsetRegistryStatus, type McpToolsetReloadReceipt,
} from '@byok-sdk/client';
import { BridgeError } from '../../bridge/protocol.ts';
import type {
  DeviceParams, RemoveToolsetParams, SaveToolsetParams, SettingsMethods, ToolsetMutationResult, ToolsetRegistryView,
} from '../../bridge/domains/settings.ts';
import type { HostDomain, HostContext } from '../domains.ts';
import { deviceSettings, exportDiagnostics } from './device.ts';
import { daemonToolsets, isRecord, McpToolsetsDamagedError, mcpToolsetsStore } from './mcp-store.ts';
import type { McpToolsetsFile } from './types.ts';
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

/** Owns the Host registry file and serializes settings reloads and disk commits. */
export class McpToolsetsController {
  private pending: Promise<void> = Promise.resolve();
  private committedStatus: McpToolsetRegistryStatus;

  constructor(
    private readonly daemon: Pick<Daemon, 'status' | 'reloadMcpToolsets'>,
    private readonly store: ReturnType<typeof mcpToolsetsStore>,
    private current: McpToolsetsFile,
    private readonly changed: () => void,
  ) {
    this.committedStatus = daemon.status().toolsets;
  }

  private serialize<T>(run: () => T | Promise<T>): Promise<T> {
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

  private view(): ToolsetRegistryView {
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
          usedByBots: [],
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
    return this.serialize(() => this.view());
  }

  saveToolset({ id, config, botAdmitted, expectedRevision }: SaveToolsetParams): Promise<ToolsetMutationResult> {
    return this.serialize(() => {
      const admitted = botAdmitted ?? (Object.hasOwn(this.current.toolsets, id) && this.current.toolsets[id]!.botAdmitted);
      const toolsets = { ...this.current.toolsets, [id]: { config, botAdmitted: admitted } };
      return this.commit({ schemaVersion: 1, toolsets }, expectedRevision);
    });
  }

  removeToolset({ id, expectedRevision }: RemoveToolsetParams): Promise<ToolsetMutationResult> {
    return this.serialize(() => {
      const toolsets = { ...this.current.toolsets };
      delete toolsets[id];
      return this.commit({ schemaVersion: 1, toolsets }, expectedRevision);
    });
  }

  private async commit(next: McpToolsetsFile, expectedRevision: string): Promise<ToolsetMutationResult> {
    const sdkRevision = this.daemon.status().toolsets.revision;
    if (expectedRevision !== this.registryRevision() || sdkRevision !== this.committedStatus.revision) {
      return {
        ok: false,
        code: 'mcp_toolset_revision_conflict',
        message: 'The MCP toolset registry changed. Reload it before saving or removing a toolset.',
      };
    }
    let receipt: McpToolsetReloadReceipt;
    try {
      receipt = this.daemon.reloadMcpToolsets(daemonToolsets(next), sdkRevision);
    } catch (error) {
      if (error instanceof McpToolsetValidationError || error instanceof McpToolsetRevisionConflictError
        || error instanceof McpToolsetDefinitionRevisionConflictError) {
        return { ok: false, code: error.code, message: error.message };
      }
      throw methodFailed(error);
    }
    try {
      await this.store.write(next);
    } catch (error) {
      try {
        this.daemon.reloadMcpToolsets(daemonToolsets(this.current), receipt.revision);
      } catch (rollbackError) {
        throw methodFailed(`MCP toolsets write failed: ${errorMessage(error)}. Daemon rollback failed: ${errorMessage(rollbackError)}`);
      }
      throw methodFailed(error);
    }
    return { ok: true, registry: this.publish(next, receipt) };
  }

  reloadToolsets(): Promise<ToolsetRegistryView> {
    return this.serialize(async () => {
      try {
        const next = await this.store.read();
        let receipt: McpToolsetReloadReceipt;
        try {
          receipt = this.daemon.reloadMcpToolsets(daemonToolsets(next), this.daemon.status().toolsets.revision);
        } catch (error) {
          if (error instanceof McpToolsetValidationError) throw new McpToolsetsDamagedError(this.store.file, error.message, error);
          throw error;
        }
        return this.publish(next, receipt);
      } catch (error) {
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
