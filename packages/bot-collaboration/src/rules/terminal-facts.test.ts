import { createEnvelope } from '@byok-sdk/protocol';
import { expect, it } from 'vitest';
import { failureOfTerminal, memoryWarningOfTerminal, usageOfExecution } from './terminal-facts.js';

const taskId = 'task', claimedAt = '2026-12-01T00:00:00.000Z', terminalAt = '2026-12-01T00:00:03.000Z';

it('reads quota evidence and normalizes an unrecognized failure class through the protocol', () => {
  const quota = createEnvelope('task.fail', { reason: 'Rate limited', failure: { class: 'quota', resetsAt: terminalAt, scope: 'account' } }, { taskId });
  const unknown = createEnvelope('task.fail', { reason: 'Runtime failed', failure: { class: 'new_runtime_failure' } }, { taskId });
  expect(failureOfTerminal(quota)).toEqual({ class: 'quota', reason: 'Rate limited', resetsAt: terminalAt, scope: 'account' });
  expect(failureOfTerminal(unknown)).toEqual({ class: 'unknown', reason: 'Runtime failed' });
});

it('reports reader-attributed memory paths and uses reported duration ahead of attempt timing', () => {
  const terminal = createEnvelope('task.fail', {
    reason: 'Runtime failed',
    agentHomeMemoryChange: { outcome: 'reader-attributed', paths: ['MEMORY.md'] },
    usage: { runtime: 'pi', clientVersion: '1.0.0', reportedAt: terminalAt, durationMs: 2000 },
  }, { taskId });
  expect(memoryWarningOfTerminal(terminal)).toEqual(['MEMORY.md']);
  expect(usageOfExecution(taskId, true, { claimedAt, terminalAt }, terminal)).toEqual({
    taskId, startedAt: Date.parse(claimedAt), endedAt: Date.parse(terminalAt), durationMs: 2000,
  });
});

it('uses attempt timing when a run lacks reported duration and omits a decline before claim', () => {
  const decline = createEnvelope('task.decline', { code: 'reader_session_unavailable', reason: 'Session missing', retryable: false }, { taskId });
  const attempt = { claimedAt, terminalAt };
  expect(usageOfExecution(taskId, true, attempt, undefined)).toEqual({
    taskId, startedAt: Date.parse(claimedAt), endedAt: Date.parse(terminalAt), durationMs: 3000,
  });
  expect(usageOfExecution(taskId, false, { terminalAt }, decline)).toBeUndefined();
});
