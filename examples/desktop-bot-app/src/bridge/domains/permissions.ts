import type { BridgeDomain } from '../domain.ts';
import type { PermissionMutationResult, PermissionRulesView, RequestOrigin, UpdateOriginPermissionsParams } from '../../host/permissions/types.ts';

export type { LockedToolsetView, PermissionMutationResult, PermissionRulesView, RequestOrigin } from '../../host/permissions/types.ts';

export interface PermissionsMethods {
  'permissions.view': { params: undefined; result: PermissionRulesView };
  'permissions.updateOrigin': { params: UpdateOriginPermissionsParams; result: PermissionMutationResult };
  'permissions.resetOrigin': { params: { origin: RequestOrigin; expectedRevision: number }; result: PermissionMutationResult };
}

export const PERMISSIONS_DOMAIN = {
  renderer: ['permissions.view', 'permissions.updateOrigin', 'permissions.resetOrigin'], main: [], shellToHost: [],
} as const satisfies BridgeDomain<PermissionsMethods>;
