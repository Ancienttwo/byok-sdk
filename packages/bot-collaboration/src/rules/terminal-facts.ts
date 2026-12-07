import { readTaskFailure, type Envelope } from '@byok-sdk/protocol';
import type { Delegation } from './delegation.js';
import { inactive } from './team.js';
import type { ExecutionUsageFact } from './sync.js';
import type { Thread } from './threads.js';
import type { Rejection, Turn, TurnFailure } from './turn.js';

type TerminalEnvelope = Extract<Envelope, { type: 'task.complete' | 'task.fail' | 'task.cancelled' | 'task.decline' }>;
type AttemptTimes = { readonly claimedAt?: string; readonly terminalAt?: string };
type SessionState = { readonly threads: Readonly<Record<string, Thread>> };
type ResumeState = SessionState & {
  readonly team: { readonly bots: Readonly<Record<string, Parameters<typeof inactive>[0]>> };
  readonly delegations: Readonly<Record<string, Pick<Delegation, 'cancel'>>>;
  readonly rejected: readonly Rejection[];
};

function parseIsoMs(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

/** The evidence that an execution started, independent of its usage or conclusion. */
export function executionStartedAt(attempt: AttemptTimes | undefined): number | undefined {
  return parseIsoMs(attempt?.claimedAt);
}

/** The structured failure and display reason carried by a validated terminal. */
export function failureOfTerminal(envelope: TerminalEnvelope | undefined): TurnFailure | undefined {
  if (envelope?.type !== 'task.fail') return undefined;
  const { payload } = envelope;
  const reason = payload.sealed === undefined ? payload.reason : undefined;
  if (!payload.failure) return reason ? { class: 'unknown', reason } : undefined;
  const reading = readTaskFailure(payload.failure);
  return {
    class: reading.class,
    ...(reason ? { reason } : {}),
    ...(reading.class === 'quota' ? {
      ...(reading.resetsAt === undefined ? {} : { resetsAt: reading.resetsAt }),
      ...(reading.scope === undefined ? {} : { scope: reading.scope }),
    } : {}),
  };
}

function runPayload(envelope: TerminalEnvelope | undefined) {
  return envelope?.type === 'task.complete' || envelope?.type === 'task.fail' || envelope?.type === 'task.cancelled'
    ? envelope.payload : undefined;
}

/** Audit paths attributed to the reader by the device. */
export function memoryWarningOfTerminal(envelope: TerminalEnvelope | undefined): readonly string[] | undefined {
  const change = runPayload(envelope)?.agentHomeMemoryChange;
  return change?.outcome === 'reader-attributed' ? change.paths : undefined;
}

/** Budget evidence for one execution generation (ADR-041 §6.2). */
export function usageOfExecution(taskId: string, started: boolean, attempt: AttemptTimes | undefined,
  envelope: TerminalEnvelope | undefined): ExecutionUsageFact | undefined {
  const payload = runPayload(envelope);
  if (!started && !payload) return undefined;
  const startedAt = executionStartedAt(attempt), endedAt = parseIsoMs(attempt?.terminalAt);
  const durationMs = payload?.usage?.durationMs
    ?? (startedAt !== undefined && endedAt !== undefined ? Math.max(0, endedAt - startedAt) : undefined);
  return {
    taskId,
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(startedAt === undefined ? {} : { startedAt }),
    ...(endedAt === undefined ? {} : { endedAt }),
  };
}

/** ADR-057 D4: the declined offer never ran, so its inputs and rejected actions belong to the fresh attempt. */
export function retryDeclinedResume(state: ResumeState, turn: Turn, conclusion: string | undefined,
  sessionMode: string | undefined, envelope: TerminalEnvelope | undefined): boolean {
  if (turn.conclusion || turn.sessionReset === 'resume_failed' || turn.source === 'routine' || conclusion !== 'declined'
    || sessionMode !== 'resume' || envelope?.type !== 'task.decline' || envelope.payload.code !== 'reader_session_unavailable') return false;
  const bot = state.team.bots[turn.botId];
  const thread = turn.threadId === undefined ? undefined : state.threads[turn.threadId];
  const delegation = turn.delegationId === undefined ? undefined : state.delegations[turn.delegationId];
  if (!bot || inactive(bot) || thread?.state !== 'open' || delegation?.cancel) return false;
  for (const rejection of state.rejected) if (rejection.consumedBy === turn.id) delete rejection.consumedBy;
  turn.sessionReset = 'resume_failed';
  turn.status = 'queued';
  delete thread.session;
  return true;
}

/**
 * ADR-066 D4 (owner 2026-12-07): an executor Turn whose account ran out of quota moves to another account of the same
 * AI. The Turn is resubmitted under its next derived intent key; the thread's session starts fresh with its digest
 * (`account_changed`). Only when no account of that AI can take work does the failure end the Turn.
 */
export function retryOnAnotherAccount(state: ResumeState, turn: Turn, conclusion: string | undefined,
  failure: TurnFailure | undefined, anotherAccount: ((turn: Turn) => boolean) | undefined): boolean {
  if (turn.conclusion || turn.source === 'routine' || turn.source === 'room_slot' || turn.threadId === undefined
    || conclusion !== 'failed' || failure?.class !== 'quota' || !anotherAccount) return false;
  const bot = state.team.bots[turn.botId];
  const thread = state.threads[turn.threadId];
  const delegation = turn.delegationId === undefined ? undefined : state.delegations[turn.delegationId];
  if (!bot || inactive(bot) || thread?.state !== 'open' || thread.origin === 'main' || thread.origin === 'routine'
    || delegation?.cancel || !anotherAccount(turn)) return false;
  for (const rejection of state.rejected) if (rejection.consumedBy === turn.id) delete rejection.consumedBy;
  turn.accountRetries = (turn.accountRetries ?? 0) + 1;
  turn.status = 'queued';
  return true;
}

/** Clear the old pin when a fresh reader offer is frozen, even if the offer later fails. */
export function clearFreshReaderSession(state: SessionState, turn: Turn,
  offer: { readonly payload: { readonly homeAccess?: string; readonly session?: { readonly mode: string } } } | undefined): void {
  if (offer?.payload.homeAccess !== 'memory-reader' || offer.payload.session?.mode !== 'fresh' || turn.threadId === undefined) return;
  const thread = state.threads[turn.threadId];
  if (thread) delete thread.session;
}
