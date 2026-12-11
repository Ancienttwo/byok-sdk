// ADR-066 D4: an offer's `target.account` runs in that account's configuration directory, and an account this device
// does not hold is refused rather than replaced by another sign-in.
import { describe, expect, it, vi } from 'vitest';
import { createEnvelope, type Envelope, type ExecutionTarget } from '@byok-sdk/protocol';
import { TaskRunner } from '../daemon/task-runner';
import type { TaskRunnerDeps } from '../daemon/task-runner/deps';
import { ApprovalRegistry } from '../daemon/approvals';
import { forgetHost } from '../daemon/task-runner/host';
import { FRESH_OFFER, freshOfferRunnerDeps } from './fixtures/fresh-offer';
import { freshTestAgentRef, testAgentHomeDeps } from './fixtures/test-agent';
import { testScratchOwner } from './fixtures/execution-scratch';
import { testHarnesses, testIngressBudget, acceptClaimSettlement } from './fixtures/activity-ingress';
import { StubRuntimeAdapter, StubSession } from './fixtures/stub-adapter';
import type { BlobResolver } from '../daemon/blob-client';
import type { PreparedRuntimeOperation, RuntimeAdapter } from '../types';

const ACCOUNT = '6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b';
const unusedBlobClient: BlobResolver = {
  resolveInstruction: async () => { throw new Error('not used in this test'); },
  uploadArtifact: async () => { throw new Error('not used in this test'); },
};

function setup(options: { accounts: boolean; configDir?: string }) {
  const sent: Envelope[] = [];
  const stub = new StubRuntimeAdapter('codex');
  const start = vi.fn<PreparedRuntimeOperation['start']>(async () => {
    const session = new StubSession('stub-session-account');
    session.emit({ type: 'turn_end' });
    return session;
  });
  const adapter: RuntimeAdapter = {
    descriptor: options.accounts ? { ...stub.descriptor, accounts: { configDirEnv: 'CODEX_HOME' } } : stub.descriptor,
    detect: () => stub.detect(),
    runtimeEnvironment: async () => ({ ...(await stub.runtimeEnvironment()), env: { ...(await stub.runtimeEnvironment()).env, CODEX_HOME: '/home/person/.codex' } }),
    prepare: async () => ({ kind: 'prepared', operation: { start } }),
  };
  const accountConfigDir = vi.fn<NonNullable<TaskRunnerDeps['accountConfigDir']>>(() => options.configDir);
  const runner = new TaskRunner({ advertisedHarnesses() { return testHarnesses(this.adapters); },
    ...freshOfferRunnerDeps(),
    getIngressBudget: testIngressBudget, awaitClaimSettlement: acceptClaimSettlement,
    scratchRoot: testScratchOwner(),
    adapters: [adapter],
    accountConfigDir,
    ...testAgentHomeDeps(),
    deviceId: 'device-1',
    send: envelope => { sent.push(envelope); },
    blobClient: unusedBlobClient,
    storeDir: 'unused-store-dir',
    productId: 'unused-product-id',
    approvalRegistry: new ApprovalRegistry(),
  });
  const offer = (target: ExecutionTarget) => runner.handleEnvelope(createEnvelope(
    'task.offer',
    { target, agentRef: freshTestAgentRef(), instruction: 'x', ...FRESH_OFFER },
    { taskId: 'task-account', seq: 1 },
  ));
  return { sent, start, runner, offer, accountConfigDir };
}

describe('offer target.account (ADR-066)', () => {
  it('runs the named account from its configuration directory', async () => {
    const { sent, start, runner, offer, accountConfigDir } = setup({ accounts: true, configDir: '/store/accounts/codex/a/home' });
    await offer({ lane: 'harness', harnessId: 'codex', selection: { mode: 'device-default' }, account: ACCOUNT });
    expect(accountConfigDir).toHaveBeenCalledWith('codex', ACCOUNT);
    expect(start).toHaveBeenCalledTimes(1);
    expect(start.mock.calls[0]![0].env.CODEX_HOME).toBe('/store/accounts/codex/a/home');
    expect(sent.some(envelope => envelope.type === 'task.claim')).toBe(true);
    await runner.shutdownActiveTasks('test complete');
    forgetHost(runner);
  });

  it('runs the default sign-in when the offer names no account', async () => {
    const { start, runner, offer, accountConfigDir } = setup({ accounts: true, configDir: '/unused' });
    await offer({ lane: 'harness', harnessId: 'codex', selection: { mode: 'device-default' } });
    expect(accountConfigDir).not.toHaveBeenCalled();
    expect(start.mock.calls[0]![0].env.CODEX_HOME).toBe('/home/person/.codex');
    await runner.shutdownActiveTasks('test complete');
    forgetHost(runner);
  });

  it('refuses an account this device does not hold', async () => {
    const { sent, start, runner, offer } = setup({ accounts: true });
    await offer({ lane: 'harness', harnessId: 'codex', selection: { mode: 'device-default' }, account: ACCOUNT });
    expect(start).not.toHaveBeenCalled();
    expect(sent.find(envelope => envelope.type === 'task.decline')?.payload).toMatchObject({
      reason: expect.stringContaining('account_unavailable'), retryable: false,
    });
    forgetHost(runner);
  });

  it('refuses an account on a runtime that runs one account only', async () => {
    const { sent, start, runner, offer, accountConfigDir } = setup({ accounts: false, configDir: '/unused' });
    await offer({ lane: 'harness', harnessId: 'codex', selection: { mode: 'device-default' }, account: ACCOUNT });
    expect(start).not.toHaveBeenCalled();
    expect(accountConfigDir).not.toHaveBeenCalled();
    expect(sent.some(envelope => envelope.type === 'task.decline')).toBe(true);
    forgetHost(runner);
  });
});
