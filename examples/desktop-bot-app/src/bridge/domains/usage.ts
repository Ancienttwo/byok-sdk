import type { BridgeDomain } from '../domain.ts';
import type { UsageView } from '../../host/usage/types.ts';

export type { ProductMeterRow, ProductMeterView, RuntimeQuotaView, UsageView } from '../../host/usage/types.ts';

export interface UsageMethods {
  'usage.view': { params: { refresh?: boolean } | undefined; result: UsageView };
  'usage.refresh': { params: { target?: 'all' | 'runtimes' | 'productMeter' } | undefined; result: UsageView };
}

export const USAGE_DOMAIN = {
  renderer: ['usage.view', 'usage.refresh'], main: [], shellToHost: [],
} as const satisfies BridgeDomain<UsageMethods>;
