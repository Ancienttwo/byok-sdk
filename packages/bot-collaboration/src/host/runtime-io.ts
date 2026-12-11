import type { ByokServer } from '@byok-sdk/server';
import { HostExecutionCore, HostLedger, WakeDispatchError, hash, project, type ApplicationRows, type ExecutionServer, type Json, type LedgerState } from '@byok-sdk/server/execution-core';
import { turnForIntent } from '../rules/turn.js';
import { intentFor, intentKeyFor, stateOf, type CollaborationState, type Thread } from '../model.js';
import { BOT_ACTIVE_THREADS_MAX, threadStatus, type ThreadRuntimeFacts } from '../rules/threads.js';
import { threadFacts } from '../thread-status.js';
import { intentRows, observeDevices, type DelegationTimers, type RootBudgetPolicy } from '../delegation.js';
import { turnCancelAnswer, type TurnCancelResult } from '../rules/delegation.js';
import { checkReply, replyCheckDue, type KeylessCommand, type ReplyCheck } from '../rules/commands.js';
import type { CommitResult } from '../commit.js';
import { botRoutines } from '../routines.js';
import type { HomeServer } from '../home-projections.js';
import { deviceRefusal } from '../topology.js';
import type { WatchOptions } from '../watches.js';
import { dueQuotaReads, recordQuotaRead, type BotExecutionTemplate, type BotRuntimeAccess } from '../providers.js';
import type { MessageServer } from '../host.js';

export type HostServer = ExecutionServer & HomeServer & MessageServer & Partial<Pick<ByokServer, 'machines'>>;

export interface HostRuntimeIoContext {
  server: HostServer;
  ledger: HostLedger;
  core: HostExecutionCore;
  runtime: BotRuntimeAccess | undefined;
  watch: WatchOptions | undefined;
  ownerId: string;
  timers: DelegationTimers;
  pendingTurnCancels: Set<string>;
  sessionPins: Map<string, string>;
  now: () => number;
  models: () => Record<string, BotExecutionTemplate>;
  rootBudget: () => RootBudgetPolicy;
  snapshot: () => CollaborationState;
  write: <T>(apply: (state: LedgerState, rows: ApplicationRows) => T) => T;
  commitKeyless: (command: KeylessCommand) => CommitResult;
  valueOf: <T>(result: CommitResult) => T;
  settleChain: (result: CommitResult) => Promise<void>;
  process: () => Promise<void>;
  schedulerFacts: (ledger: LedgerState, thread: Thread) => ThreadRuntimeFacts;
  setApprovals: (approvals: Map<string, NonNullable<ThreadRuntimeFacts['toolApproval']>>) => void;
}

/**
 * Deliver each committed delegation cancel to its frozen target. A crash before
 * `delivered` leaves the fact for the next pass. Each fact is tried independently;
 * the first error is rethrown.
 */
export async function deliverPendingDelegationCancels(
  ctx: Pick<HostRuntimeIoContext, 'ledger' | 'core' | 'snapshot' | 'write'>,
): Promise<void> {
  let failure: { error: unknown } | undefined;
  for (const d of Object.values(ctx.snapshot().delegations)) {
    if (!d.cancel || d.cancel.delivered) continue;
    try {
      const target = intentFor(ctx.ledger.snapshot(), d.cancel.targetTurnId);
      const result = target && !target.conclusion ? await ctx.core.cancel(target.key) : {};
      ctx.write(s => { stateOf(s.application).delegations[d.id]!.cancel!.delivered = true; });
      if ('drainError' in result) throw result.drainError;
    } catch (error) { failure ??= { error }; }
  }
  if (failure) throw failure.error;
}

export async function deliverPendingTurnCancels(
  ctx: Pick<HostRuntimeIoContext, 'ledger' | 'core' | 'pendingTurnCancels'>,
): Promise<void> {
  for (const key of [...ctx.pendingTurnCancels]) {
    const target = intentFor(ctx.ledger.snapshot(), key);
    if (target && !target.conclusion) await ctx.core.cancel(target.key);
    ctx.pendingTurnCancels.delete(key);
  }
}

export async function cancelOneTurnInHost(
  ctx: Pick<HostRuntimeIoContext, 'ledger' | 'core' | 'commitKeyless' | 'valueOf' | 'settleChain' | 'process'>,
  id: string,
): Promise<TurnCancelResult & { wakePending?: true; drainError?: unknown }> {
  // The read and the commit run in one synchronous step, so no K4 transaction lands between them.
  const snapshot = ctx.ledger.snapshot(), settled = turnCancelAnswer(stateOf(snapshot.application), intentRows(snapshot), id);
  if (settled) return { turnId: id, ...settled };
  const result = ctx.commitKeyless({ kind: 'cancel_turn', turnId: id });
  const value = ctx.valueOf<{ deliver: boolean } | { target: string; admitted: boolean }>(result);
  const dispatch = 'target' in value && value.admitted ? await ctx.core.cancel(intentKeyFor(snapshot, value.target)) : {};
  try {
    if ('deliver' in value) await ctx.settleChain(result);
    else await ctx.process();
  } catch (error) {
    if (error instanceof WakeDispatchError) dispatch.wakePending = true;
    else if (!('drainError' in dispatch)) dispatch.drainError = error;
  }
  return { turnId: id, result: 'cancelled', ...dispatch };
}

/** Reconcile loop for delegation reply readbacks; K4 arms no scan after a settled intent. */
export async function flushDelegationReplies(
  ctx: Pick<HostRuntimeIoContext, 'server' | 'ledger' | 'snapshot' | 'now' | 'write' | 'timers' | 'rootBudget'>,
): Promise<void> {
  for (const d of Object.values(ctx.snapshot().delegations)) {
    if (!replyCheckDue(d, ctx.now())) continue;
    // A compacted chain intent has no readback evidence and takes the failed readback path.
    const intent = intentFor(ctx.ledger.snapshot(), d.chainTurnIds.at(-1)!);
    let check: ReplyCheck = { failed: true };
    if (intent) try {
      if (!ctx.server.tasks.agentMessage) throw new Error('Agent message readback API required');
      check = {
        taskId: intent.taskId,
        failed: false,
        readback: await ctx.server.tasks.agentMessage(intent.taskId, intent.execution.deviceId, intent.execution.payload.agentRef),
      };
    } catch { check = { taskId: intent.taskId, failed: true }; }
    ctx.write(s => {
      const state = stateOf(s.application);
      checkReply(state, state.delegations[d.id]!, check, ctx.now(), (key: string, value: Json) => project(s, key, value), ctx.timers.uncertainAfterMs, ctx.rootBudget());
    });
  }
}

export async function refreshInflightApprovals(
  ctx: Pick<HostRuntimeIoContext, 'server' | 'ledger' | 'setApprovals'>,
): Promise<void> {
  if (!ctx.server.tasks.get) return;
  const ledger = ctx.ledger.snapshot(), state = stateOf(ledger.application);
  const open = Object.values(ledger.intents).filter(intent => intent.phase === 'inflight'
    && intent.execution.payload.homeAccess === 'memory-reader' && turnForIntent(state.turns, intent.key) !== undefined);
  const observed = await Promise.all(open.map(async intent => {
    const task = await ctx.server.tasks.get!(intent.taskId).catch(() => undefined);
    return { intent, approvalId: task?.pendingApprovalId };
  }));
  ctx.setApprovals(new Map(observed.flatMap(({ intent, approvalId }) => approvalId === undefined
    ? [] : [[turnForIntent(state.turns, intent.key)!.id, { taskId: intent.taskId, approvalId }]])));
}

export async function refreshProviderQuota(
  ctx: Pick<HostRuntimeIoContext, 'runtime' | 'now' | 'snapshot' | 'models' | 'write'>,
): Promise<void> {
  const runtime = ctx.runtime;
  if (!runtime?.accountUsage) return;
  const now = ctx.now(), state = ctx.snapshot();
  const requests = [...dueQuotaReads(state, ctx.models(), runtime, now)].filter(([, target]) => deviceRefusal(state, target.deviceId) === undefined);
  const readings = await Promise.all(requests.map(async ([id, { deviceId, runtimeId, account }]) => ({
    id, usage: await runtime.accountUsage!(deviceId, runtimeId, account).catch(() => undefined),
  })));
  if (readings.length) ctx.write(s => {
    const state = stateOf(s.application);
    for (const { id, usage } of readings) recordQuotaRead(state, id, usage, now);
  });
}

export function pinBotThreadSessions(
  ctx: Pick<HostRuntimeIoContext, 'runtime' | 'ledger' | 'ownerId' | 'watch' | 'sessionPins' | 'schedulerFacts'>,
): void {
  const runtime = ctx.runtime;
  if (!runtime?.pinReaderSessions) return;
  const ledger = ctx.ledger.snapshot(), state = stateOf(ledger.application);
  const routines = botRoutines(Object.values(ledger.routines));
  for (const bot of Object.values(state.team.bots)) {
    const threads = Object.values(state.threads).filter(thread => thread.botId === bot.id && thread.origin !== 'main');
    const sessions = threads.flatMap(thread => {
      if (!thread.session || thread.state !== 'open') return [];
      const facts = threadFacts(ledger, thread.id, ctx.ownerId, routines, ctx.watch?.facts(), ctx.schedulerFacts(ledger, thread));
      const status = threadStatus(thread, facts).status;
      const open = status === 'working' || status === 'needs_you' || status === 'waiting';
      const recent = facts.turns.reduce((last, turn) => Math.max(last, turn.endedAt ?? 0), thread.createdAt);
      return [{ ref: thread.session.sessionRef, open, recent }];
    });
    // A closed thread keeps its previous pin until its last running Turn settles.
    for (const cleanup of Object.values(state.threadCleanups ?? {})) {
      if (cleanup.botId === bot.id && cleanup.status === 'waiting_turn' && cleanup.session) {
        sessions.push({ ref: cleanup.session.sessionRef, open: true, recent: cleanup.closedAt });
      }
    }
    sessions.sort((a, b) => Number(b.open) - Number(a.open) || b.recent - a.recent);
    const refs = [...new Set(sessions.map(session => session.ref))].slice(0, BOT_ACTIVE_THREADS_MAX);
    const agent = bot.execution.payload.agentRef;
    const digest = hash([agent, threads.map(thread => [thread.id, thread.state, thread.session?.sessionRef ?? null]), refs]);
    if (ctx.sessionPins.get(bot.id) === digest) continue;
    runtime.pinReaderSessions(bot.execution.deviceId, agent, refs);
    ctx.sessionPins.set(bot.id, digest);
  }
}

export async function refreshDelegationDevices(
  ctx: Pick<HostRuntimeIoContext, 'server' | 'snapshot' | 'write'>,
): Promise<void> {
  if (!ctx.server.machines) return;
  if (!Object.values(ctx.snapshot().delegations).some(d => !d.verdict && !d.cancel && (d.status === 'queued' || d.status === 'waiting_device'))) return;
  // A discovery failure must not block execution or invent an offline fact.
  let devices: Awaited<ReturnType<ByokServer['machines']['list']>>;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    devices = await Promise.race([
      ctx.server.machines.list(),
      new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('Device discovery timed out')), 1000); }),
    ]);
  } catch { return; } finally { clearTimeout(timer); }
  ctx.write(s => observeDevices(s, stateOf(s.application), new Map(devices.map(d => [d.deviceId, d.connected])),
    (key, value) => project(s, key, value)));
}
