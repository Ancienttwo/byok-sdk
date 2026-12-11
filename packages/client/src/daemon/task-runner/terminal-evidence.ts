// `TaskRunner` members for terminal payloads, the staged result and Agent
// terminal evidence (see ./support.ts for how a member
// module runs).
import type { ResultReplyFailure } from '../result-reply-failure.js';
import { claimedExecutorFor } from '../terminal-identity.js';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { validateResultOutcome, RESIDENT_MEMORY_MAX_BYTES, TERMINAL_INFERENCE_USAGE_MAX_DURATION_MS, type TerminalInferenceUsage, type TerminalPreparedObservation, type TerminalAgentHomeProjection, type TerminalAgentHomeMemoryChange, type TerminalResidentMemoryOverLimit, type ClaimedExecutor } from '@byok-sdk/protocol';
import type { AgentRef } from '../../agent-home.js';
import { compareAgentHomeMemory, digestAgentHomeMemory } from '../../agent-home-readers.js';
import type { AgentTerminalCause } from '../agent-session-handoff-store.js';
import { AGENT_RESULT_TOOL_NAME } from '../../sdk-reserved-mcp.js';
import type { AgentResultRecord } from '../agent-result-store.js';
import type { ActiveTask } from './support.js';
import { AGENT_TERMINAL_EVIDENCE_RETRY_DELAY_MS, isKnownRuntimeId, terminalUsageNumber, errorMessage, taskTearingDown, taskMessageSendAttempted } from './support.js';
import type { TaskRunner } from '../task-runner.js';
import { RESULT_NOT_SUBMITTED_REASON_PREFIX, RESULT_UNREADABLE_REASON_PREFIX } from './result-reason-prefixes.js';
import { AGENT_TERMINAL_EVIDENCE_MAX_ATTEMPTS } from './constants.js';

export function terminalInferenceUsagePayload(this: TaskRunner, active: ActiveTask): { usage?: TerminalInferenceUsage } {
  const release = this['deps'].localAgentRelease;
  const runtimeId = active.adapter.descriptor.id;
  if (!isKnownRuntimeId(runtimeId)) return {};
  const { usageSteps: steps, stepsTruncated } = active;
  if (release === undefined || steps === undefined) return {};
  const { model, inputTokens: promptTokens, outputTokens: completionTokens, cachedInputTokens, reasoningTokens } = active.lastUsage ?? {};

  const nowMs = Date.now();
  const durationMs = terminalUsageNumber(nowMs - active.startedAtMs, TERMINAL_INFERENCE_USAGE_MAX_DURATION_MS);

  return {
    usage: {
      runtime: runtimeId,
      clientVersion: release.version,
      reportedAt: new Date(nowMs).toISOString(),
      ...(promptTokens === undefined ? {} : { promptTokens }),
      ...(completionTokens === undefined ? {} : { completionTokens }),
      ...(cachedInputTokens === undefined ? {} : { cachedInputTokens }),
      ...(reasoningTokens === undefined ? {} : { reasoningTokens }),
      ...(model === undefined ? {} : { model }),
      ...(durationMs === undefined ? {} : { durationMs }),
      stepGranularity: runtimeId === 'pi' ? 'step' : 'turn_aggregate',
      steps,
      ...(stepsTruncated === undefined ? {} : { stepsTruncated }),
    },
  };
}

export function preparedObservationPayload(this: TaskRunner, active: ActiveTask): { preparedObservation?: TerminalPreparedObservation } {
  const observed = active.prepared;
  if (observed?.initialPromptTokens === undefined || observed.maxPromptTokens === undefined) return {};
  return {
    preparedObservation: {
      requestDigest: observed.requestDigest,
      initialPromptTokens: observed.initialPromptTokens,
      maxPromptTokens: observed.maxPromptTokens,
    },
  };
}

export function agentTerminalPayload(
  this: TaskRunner,
  active: ActiveTask,
): {
  executor: ClaimedExecutor;
  agentRef?: AgentRef;
  agentHomeProjection?: TerminalAgentHomeProjection;
  agentHomeMemoryChange?: TerminalAgentHomeMemoryChange;
  residentMemoryOverLimit?: TerminalResidentMemoryOverLimit;
} {
  // An active task was claimed, so its terminal always echoes the executor.
  return {
    executor: claimedExecutorFor(active.adapter.descriptor.id),
    ...(active.agentRef === undefined ? {} : { agentRef: active.agentRef }),
    ...(active.appliedAgentHomeProjection === undefined ? {} : { agentHomeProjection: active.appliedAgentHomeProjection }),
    ...(active.agentHomeMemoryChange === undefined ? {} : { agentHomeMemoryChange: active.agentHomeMemoryChange }),
    ...(active.residentMemoryOverLimit === undefined ? {} : { residentMemoryOverLimit: active.residentMemoryOverLimit }),
  };
}

export async function resolveStagedResult(
  this: TaskRunner,
  active: ActiveTask,
): Promise<{ deliver: true; document?: unknown; failure?: ResultReplyFailure } | { deliver: false }> {
  const selection = active.terminalProjection;
  if (selection?.mode !== 'result-document') return { deliver: true };
  const submitAttempted = this['resultContextByTask'].get(active.taskId)?.submitAttempted === true;
  this['revokeAgentResultContext'](active.taskId);
  let record: AgentResultRecord | undefined;
  try {
    if (active.resultStore === undefined) throw new Error('the task has no Agent result store');
    record = await active.resultStore.get(active.taskId);
  } catch (err) {
    if (this['tasks'].get(active.taskId) !== active || taskTearingDown(this, active.taskId)) return { deliver: false };
    if (active.messageRequirement !== undefined) return { deliver: true, failure: 'required-reply-result-unreadable' };
    await this['fail'](active.taskId, `${RESULT_UNREADABLE_REASON_PREFIX}: the staged result for contract ${selection.contract} could not be read: ${errorMessage(err)}`, false);
    return { deliver: false };
  }
  if (this['tasks'].get(active.taskId) !== active || taskTearingDown(this, active.taskId)) return { deliver: false };
  if (record === undefined) {
    // An unsubmitted outcome is the empty one when the frozen schema admits `{}` and the Agent never called
    // submit_result: it had nothing to record (a Bot Turn that only replied dispatches nothing). An attempt that staged
    // nothing (rejected, or failed before the store wrote it) and was not retried, or a schema that requires content,
    // fails the task.
    const empty = submitAttempted ? undefined : validateResultOutcome({ contract: selection.contract, schema: selection.schema }, {});
    if (empty?.ok === true) return { deliver: true, document: empty.canonical };
    if (active.messageRequirement !== undefined) return { deliver: true, failure: 'required-reply-result-missing' };
    await this['fail'](
      active.taskId,
      `${RESULT_NOT_SUBMITTED_REASON_PREFIX}: the offer requires result contract ${selection.contract}, but the runtime ended its turn without a staged ${AGENT_RESULT_TOOL_NAME} outcome`,
      false,
    );
    return { deliver: false };
  }
  if (record.contract !== selection.contract || record.tenantId !== this['deps'].tenantId
    || record.agentRef.agentId !== active.agentRef.agentId
    || record.agentRef.profileRevision !== active.agentRef.profileRevision) {
    if (active.messageRequirement !== undefined) return { deliver: true, failure: 'required-reply-result-unreadable' };
    await this['fail'](active.taskId, `${RESULT_UNREADABLE_REASON_PREFIX}: the staged result does not belong to this task's contract and Agent`, false);
    return { deliver: false };
  }
  return { deliver: true, document: record.outcome };
}

export async function persistAgentTerminalEvidence(
  this: TaskRunner,
  active: ActiveTask,
  cause: AgentTerminalCause,
  reason?: string,
): Promise<boolean> {
  // Cancellation revokes publication. Ordinary failure preserves a message that
  // may already be in transport, including its existing admission recovery gate.
  // For unsent messages, join activation and revoke before terminal truth.
  if (cause === 'cancelled' || (cause === 'failed' && !taskMessageSendAttempted(this, active.taskId))) {
    await active.messageOutbox?.revoke(active.taskId);
  }
  await this['measureReaderMemoryChange'](active);
  await measureResidentMemorySize(active);
  const agentRef = active.agentRef;
  const handoff = active.agentHandoff;
  const result = await this['retryAgentTerminalEvidence'](() =>
    this['deps'].agentSessionHandoffs!.recordTerminal(
      {
        agentRef,
        sessionRef: handoff.sessionRef,
        runtimeId: handoff.runtimeId,
        home: handoff.home,
        cwd: handoff.cwd,
        ...(handoff.homeAccess === undefined ? {} : { homeAccess: handoff.homeAccess }),
      },
      cause,
      reason,
    ),
  );
  if (result.ok) {
    active.agentTerminalPersisted = true;
    return true;
  }
  console.warn(
    `[byok/client] Agent terminal evidence for ${active.taskId} remained unavailable after ` +
      `${AGENT_TERMINAL_EVIDENCE_MAX_ATTEMPTS} attempts; publishing the exact terminal and retrying during cleanup: ${errorMessage(result.error)}`,
  );
  return false;
}

export async function measureReaderMemoryChange(this: TaskRunner, active: ActiveTask): Promise<void> {
  if (active.readerMemoryBaseline === undefined || active.agentHomeMemoryChange !== undefined) return;
  const after = await digestAgentHomeMemory(active.agentBinding.resolution.canonicalHome);
  active.agentHomeMemoryChange ??= compareAgentHomeMemory(
    active.readerMemoryBaseline.digest,
    after,
    active.agentBinding.lease.writerOverlapped(),
  );
}

/**
 * A writer Attempt's `MEMORY.md` over `RESIDENT_MEMORY_MAX_BYTES` (#1439):
 * one `lstat` of the canonical home's file, a regular file only, its size from
 * the stat as `digestAgentHomeMemory` does. Content is not read, truncated or
 * repaired. A failed `lstat` leaves the evidence absent.
 */
async function measureResidentMemorySize(active: ActiveTask): Promise<void> {
  if (active.agentHandoff.homeAccess !== undefined) return;
  const stat = await fs.lstat(path.join(active.agentBinding.resolution.canonicalHome, 'MEMORY.md')).catch(() => undefined);
  active.residentMemoryOverLimit = stat?.isFile() === true && stat.size > RESIDENT_MEMORY_MAX_BYTES ? { byteCount: stat.size } : undefined;
}

export async function retryAgentTerminalEvidence(
  this: TaskRunner,
  write: () => Promise<unknown>,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly error: unknown }> {
  let lastError: unknown = new Error('Agent terminal evidence write did not run');
  for (let attempt = 1; attempt <= AGENT_TERMINAL_EVIDENCE_MAX_ATTEMPTS; attempt++) {
    try {
      await write();
      return { ok: true };
    } catch (error) {
      lastError = error;
      if (attempt < AGENT_TERMINAL_EVIDENCE_MAX_ATTEMPTS) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, AGENT_TERMINAL_EVIDENCE_RETRY_DELAY_MS);
          timer.unref?.();
        });
      }
    }
  }
  return { ok: false, error: lastError };
}

export function reportAgentTerminalEvidenceFailure(this: TaskRunner, input: {
  taskId: string;
  agentRef: AgentRef;
  runtimeId: string;
  cwd: string;
  cause: AgentTerminalCause;
  reason?: string;
  error: unknown;
}): void {
  const error = errorMessage(input.error);
  console.error(
    `[byok/client] Agent terminal evidence permanently unavailable for ${input.taskId} after ` +
      `${AGENT_TERMINAL_EVIDENCE_MAX_ATTEMPTS} attempts; terminal publication continued to avoid a stuck cloud task: ${error}`,
  );
  this['deps'].onAgentTerminalEvidenceFailure?.({
    taskId: input.taskId,
    agentRef: input.agentRef,
    runtimeId: input.runtimeId,
    cwd: input.cwd,
    cause: input.cause,
    ...(input.reason === undefined ? {} : { reason: input.reason }),
    attempts: AGENT_TERMINAL_EVIDENCE_MAX_ATTEMPTS,
    error,
  });
}
