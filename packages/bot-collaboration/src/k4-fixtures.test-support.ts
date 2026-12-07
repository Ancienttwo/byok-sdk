import type { BotOptions } from './host.js';
import type { AgentEgressPolicy } from '@byok-sdk/client';
import type { ExecutionTemplate } from '@byok-sdk/server/execution-core';
import { botStubDescriptor } from '../../../examples/basic/bot-stub-descriptor.test-support.js';

/**
 * #1845 S1: the K4 data used by K8's vectors. The values match `examples/host-execution-core/src/test-support.ts`
 * so the daemon admits the same egress policy revision and the vectors see the same template.
 */
export const policy: AgentEgressPolicy = {
  policyRevision: 'k4-v1', activity: { delivery: 'latest-value', maxCoalesceMs: 250, maxEventBytes: 262144 },
  reliable: { maxPendingEventsPerAgent: 16, maxPendingBytesPerAgent: 4096, maxPendingBytesPerTenant: 16384 },
  transfers: { workspace: 'disabled', transcript: 'disabled', artifact: 'disabled' },
};

export function template(deviceId: string, agentId = 'main'): ExecutionTemplate {
  return { deviceId, payload: { target: { lane: 'harness', harnessId: 'pi', selection: { mode: 'device-default' } }, session: { mode: 'fresh' }, instruction: 'Return the test result through submit_result.',
    agentRef: { agentId, profileRevision: '1' }, egressPolicy: policy,
    terminalProjection: { mode: 'result-document', contract: 'host-core-test-v1', schema: {
      type: 'object', additionalProperties: false, required: ['text'], properties: { text: { type: 'string' } },
    } },
  } };
}

/** A qualified local mock runtime, with test-only model classification supplied by the owner. */
export function testProviderOptions(coordinator = 'default', keys = [coordinator]): Pick<BotOptions, 'providers' | 'runtime'> {
  return {
    providers: {
      coordinator,
      overlays: Object.fromEntries(keys.map(key => [key, { classification: { tier: 'fast', capabilities: ['coding'] } }])),
    },
    runtime: {
      turnAdmitted: ({ payload: { target } }) => target.lane === 'harness' && target.harnessId === botStubDescriptor.id,
      describe: (_device, runtimeId) => runtimeId === botStubDescriptor.id ? botStubDescriptor : undefined,
    },
  };
}
