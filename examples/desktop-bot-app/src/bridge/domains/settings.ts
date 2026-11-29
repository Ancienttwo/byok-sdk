/**
 * The settings bridge domain: device status, settings and diagnostics export. Owned by A5 #1809.
 * Methods are named `settings.<verb>`; the Host handlers live in `src/host/settings/domain.ts`.
 */
import type { BridgeDomain } from '../domain.ts';
import type {
  DeviceParams, DeviceView, DreamingSetting, HostSettings, RemoveToolsetParams,
  SaveToolsetParams, ToolsetMutationResult, ToolsetRegistryView,
} from '../../host/settings/types.ts';

export type {
  DesktopMcpToolsetRefusalCode, DeviceParams, RemoveToolsetParams, SaveToolsetParams,
  ToolsetMutationRefusal, ToolsetMutationResult, ToolsetRegistryView, ToolsetView,
} from '../../host/settings/types.ts';

/** Whether the app opens at login, as the OS reports it. Linux has no login item: `supported` is false there. */
export interface LoginItemView {
  readonly supported: boolean;
  readonly enabled: boolean;
}

export interface SettingsMethods {
  'settings.device': { params: DeviceParams | undefined; result: DeviceView };
  'settings.get': { params: undefined; result: HostSettings };
  /** Persists the switch and model list; K8 reads them when the Host next starts. */
  'settings.setDreaming': { params: DreamingSetting; result: HostSettings };
  /** Writes the SDK support bundle to a new file under the Host's diagnostics directory and returns its path; the renderer never names the path. */
  'settings.exportDiagnostics': { params: undefined; result: { path: string } };
  'settings.toolsets': { params: undefined; result: ToolsetRegistryView };
  'settings.saveToolset': { params: SaveToolsetParams; result: ToolsetMutationResult };
  'settings.removeToolset': { params: RemoveToolsetParams; result: ToolsetMutationResult };
  'settings.reloadToolsets': { params: undefined; result: ToolsetRegistryView };
  /** Main only: opens a native single-file picker. */
  'settings.pickExecutable': { params: undefined; result: { path: string } | null };
  /** Main only: the OS's login item setting is the authority, read on every call. */
  'settings.loginItem': { params: undefined; result: LoginItemView };
  /** Main only: applies the switch through the OS and returns what the OS then reports; refused on Linux. */
  'settings.setLoginItem': { params: { enabled: boolean }; result: LoginItemView };
}

/** The first ambiguous stdio server name across the chosen toolsets. */
export function collidingMcpServerName(serverNamesByToolset: Iterable<readonly string[]>): string | undefined {
  const seen = new Set<string>();
  for (const names of serverNamesByToolset) {
    for (const name of names) {
      if (seen.has(name)) return name;
      seen.add(name);
    }
  }
  return undefined;
}

export const SETTINGS_DOMAIN = {
  renderer: [
    'settings.device', 'settings.get', 'settings.setDreaming', 'settings.exportDiagnostics',
    'settings.toolsets', 'settings.saveToolset', 'settings.removeToolset', 'settings.reloadToolsets',
  ],
  main: ['settings.loginItem', 'settings.setLoginItem', 'settings.pickExecutable'],
  shellToHost: [],
} as const satisfies BridgeDomain<SettingsMethods>;
