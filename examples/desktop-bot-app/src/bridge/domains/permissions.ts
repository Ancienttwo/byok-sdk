import type { BridgeDomain } from '../domain.ts';
import type {
  PermissionMutationResult, PermissionRulesView, RequestOrigin, SetToolDecisionParams, UpdateOriginPermissionsParams,
} from '../../host/permissions/types.ts';

export type {
  HostToolView, LockedToolsetView, PermissionMutationResult, PermissionRulesView, RequestOrigin, SetToolDecisionParams, ToolDecision,
} from '../../host/permissions/types.ts';

export interface PermissionsMethods {
  'permissions.view': { params: undefined; result: PermissionRulesView };
  'permissions.updateOrigin': { params: UpdateOriginPermissionsParams; result: PermissionMutationResult };
  'permissions.resetOrigin': { params: { origin: RequestOrigin; expectedRevision: number }; result: PermissionMutationResult };
  'permissions.setToolDecision': { params: SetToolDecisionParams; result: PermissionMutationResult };
}

export const PERMISSIONS_DOMAIN = {
  renderer: ['permissions.view', 'permissions.updateOrigin', 'permissions.resetOrigin', 'permissions.setToolDecision'], main: [], shellToHost: [],
} as const satisfies BridgeDomain<PermissionsMethods>;
