import type { BridgeDomain } from '../domain.ts';
import type {
  PermissionMutationResult, PermissionRulesView, SetToolDecisionParams,
} from '../../host/permissions/types.ts';

export type {
  HostToolView, LockedToolsetView, PermissionMutationResult, PermissionRulesView, SetToolDecisionParams, ToolDecision,
} from '../../host/permissions/types.ts';

export interface PermissionsMethods {
  'permissions.view': { params: undefined; result: PermissionRulesView };
  'permissions.setToolDecision': { params: SetToolDecisionParams; result: PermissionMutationResult };
}

export const PERMISSIONS_DOMAIN = {
  renderer: ['permissions.view', 'permissions.setToolDecision'], main: [], shellToHost: [],
} as const satisfies BridgeDomain<PermissionsMethods>;
