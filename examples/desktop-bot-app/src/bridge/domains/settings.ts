/**
 * The settings bridge domain: device status, settings and diagnostics export. Owned by A5 #1809.
 * Methods are named `settings.<verb>`; the Host handlers live in `src/host/settings/domain.ts`.
 */
import type { BridgeDomain } from '../domain.ts';
import type {
  SkillFolderParams, DeviceParams, DeviceView, DreamingSetting, HostSettings, RemoveSkillParams, RemoveToolsetParams,
  SaveToolsetParams, SkillsLibraryView, SkillsMutationResult, ToolsetMutationResult, ToolsetRegistryView,
} from '../../host/settings/types.ts';

export type {
  SkillFolderParams, DesktopMcpToolsetRefusalCode, DeviceParams, RemoveSkillParams, RemoveToolsetParams, SaveToolsetParams,
  SkillsLibraryView, SkillsMutationResult,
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
  'settings.skills': { params: undefined; result: SkillsLibraryView };
  'settings.addSkillFolder': { params: SkillFolderParams; result: SkillsMutationResult };
  /**
   * #2704: points a saved skill at another folder, after its folder moved. The id, and so every Bot that uses it, stays;
   * a folder that does not verify is refused and the saved one is kept.
   */
  'settings.locateSkill': { params: SkillFolderParams; result: SkillsMutationResult };
  'settings.removeSkill': { params: RemoveSkillParams; result: SkillsMutationResult };
  'settings.reloadSkills': { params: undefined; result: SkillsMutationResult };
  /** Main only: the OS's login item setting is the authority, read on every call. */
  'settings.loginItem': { params: undefined; result: LoginItemView };
  /** Main only: applies the switch through the OS and returns what the OS then reports; refused on Linux. */
  'settings.setLoginItem': { params: { enabled: boolean }; result: LoginItemView };
}

export const SETTINGS_DOMAIN = {
  renderer: [
    'settings.device', 'settings.get', 'settings.setDreaming', 'settings.exportDiagnostics',
    'settings.toolsets', 'settings.saveToolset', 'settings.removeToolset', 'settings.reloadToolsets',
    'settings.skills', 'settings.addSkillFolder', 'settings.locateSkill', 'settings.removeSkill', 'settings.reloadSkills',
  ],
  main: ['settings.loginItem', 'settings.setLoginItem'],
  shellToHost: [],
} as const satisfies BridgeDomain<SettingsMethods>;
