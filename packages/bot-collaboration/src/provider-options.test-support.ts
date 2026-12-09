import { stubRuntimeDescriptor } from '@byok-sdk/client/testing';
import type { BotOptions } from './host.js';

/** A qualified local mock runtime, with test-only model classification supplied by the owner. */
export function testProviderOptions(coordinator = 'default', keys = [coordinator]): Pick<BotOptions, 'providers' | 'runtime'> {
  return {
    providers: {
      coordinator,
      overlays: Object.fromEntries(keys.map(key => [key, { classification: { tier: 'fast', capabilities: ['coding'] } }])),
    },
    runtime: {
      turnAdmitted: ({ payload: { target } }) => target.lane === 'harness' && target.harnessId === stubRuntimeDescriptor.id,
      describe: (_device, runtimeId) => runtimeId === stubRuntimeDescriptor.id ? stubRuntimeDescriptor : undefined,
    },
  };
}
