import { createHash, randomUUID } from 'node:crypto';
import { PROVIDER_ENUM_MAX } from '@byok-sdk/protocol';
import { HostExecutionCore, HostLedger, canonical, hash, project, type ApplicationRows, type LedgerState } from '@byok-sdk/server/execution-core';
import type { DaemonConfig } from '@byok-sdk/client';
import { inactive } from '../rules/team.js';
import { turnForIntent } from '../rules/turn.js';
import { intentFor, intentKeyFor, stateOf, type CollaborationState } from '../model.js';
import { routineThreadId } from '../rules/threads.js';
import { outcomeSchema, type CheckedOffer } from '../schema.js';
import { intentRows, type RootBudgetPolicy } from '../delegation.js';
import { commandBots, type Command, type CommandPorts } from '../rules/commands.js';
import { recordAskUser } from '../rules/outcome.js';
import { CommitConflict, commitInLedger, type CommitResult } from '../commit.js';
import { botRoutines, type RoutineSummary } from '../routines.js';
import { executorTurn } from '../thread-scheduling.js';
import { applyModels, updateBot } from '../team.js';
import { admitBot } from '../topology.js';
import { admitUserInput, type CoalescePolicy } from '../coalesce.js';
import { enablePush, resendUnknown, revokePush } from '../delivery-routing.js';
import type { Watch } from '../rules/watches.js';
import { validateProviderConfiguration, type BotExecutionTemplate, type ProviderConfiguration } from '../providers.js';
import type { BotOptions } from '../host.js';

export function admitCommand(state: CollaborationState, command: Command): void {
  for (const botId of commandBots(state, command)) admitBot(state, botId);
}

export function valueOf<T>(result: CommitResult): T {
  if (result.disposition.outcome !== 'accepted') throw new Error('Unexpected refused command');
  return result.disposition.value as T;
}

export function turnOf(result: CommitResult): string {
  if (result.disposition.outcome !== 'accepted' || typeof result.disposition.value !== 'string') throw new Error('Input command has no Turn id');
  return result.disposition.value;
}

export function inputCommandId(key: string, threadId: string): string {
  return hash(['input', threadId, key]);
}

export function commitOwnerCommand(
  ctx: {
    ledger: HostLedger;
    now: () => number;
    rootBudget: () => RootBudgetPolicy;
    coalesce: CoalescePolicy | undefined;
    models: () => Record<string, BotExecutionTemplate>;
  },
  commandId: string,
  command: Command,
  extra?: (s: LedgerState, state: CollaborationState) => Partial<CommandPorts>,
): CommitResult {
  return commitInLedger(ctx.ledger, { scope: ctx.ledger.tenant, commandId, command }, s => {
    const state = stateOf(s.application);
    return {
      now: ctx.now,
      admit: next => admitCommand(state, next),
      publish: (key, value) => project(s, key, value),
      intents: intentRows(s),
      rootBudget: ctx.rootBudget(),
      admitInput: fields => admitUserInput(state, fields, ctx.coalesce, ctx.now()),
      contentDigest: text => `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`,
      updatePersona: (botId, persona) => updateBot(state, { botId, persona }, ctx.models()),
      routes: {
        enable: (conversation, channel, target, owner) => enablePush(state, conversation, channel, target, owner, ctx.now()).id,
        revoke: routeId => revokePush(state, routeId, ctx.now()),
        resend: deliveryId => resendUnknown(state, deliveryId, ctx.now()).id,
      },
      ...extra?.(s, state),
    };
  });
}

export async function setModelsInHost(
  ctx: {
    options: BotOptions;
    offer: () => CheckedOffer;
    checkHostInstructions: (models: Readonly<Record<string, BotExecutionTemplate>>) => void;
    write: <T>(apply: (state: LedgerState, rows: ApplicationRows) => T) => T;
    process: () => Promise<void>;
  },
  models: Readonly<Record<string, BotExecutionTemplate>>,
): Promise<void> {
  const next = structuredClone(models);
  ctx.checkHostInstructions(next);
  const keys = Object.keys(next);
  outcomeSchema(ctx.options.botId, stateOf({}), undefined, keys, [], ctx.offer(), undefined, undefined, undefined, keys.slice(0, PROVIDER_ENUM_MAX));
  ctx.write(s => applyModels(stateOf(s.application), next));
  ctx.options.models = next;
  await ctx.process();
}

export async function setProviderConfigurationInHost(
  ctx: {
    options: BotOptions;
    snapshot: () => CollaborationState;
    models: () => Record<string, BotExecutionTemplate>;
    write: <T>(apply: (state: LedgerState, rows: ApplicationRows) => T) => T;
    process: () => Promise<void>;
  },
  configuration: ProviderConfiguration,
): Promise<void> {
  const next = structuredClone(configuration);
  const team = ctx.snapshot().team;
  validateProviderConfiguration(next, ctx.models(), ctx.options.runtime, botId => (Object.hasOwn(team.bots, botId) ? team.bots[botId]?.model : undefined));
  ctx.write(s => { (stateOf(s.application).providers ??= {}).configuration = next; });
  await ctx.process();
}

export function resolveOfferOptionsInHost(
  ledger: HostLedger,
  options: BotOptions,
  input: Parameters<NonNullable<DaemonConfig['resolveOfferOptions']>>[0],
): ReturnType<NonNullable<DaemonConfig['resolveOfferOptions']>> {
  const snapshot = ledger.snapshot(), state = stateOf(snapshot.application);
  const intent = Object.values(snapshot.intents).find(row => row.taskId === input.taskId);
  const turn = intent && turnForIntent(state.turns, intent.key);
  if (!intent || !turn || canonical(intent.execution.payload.agentRef) !== canonical(input.agentRef)) return undefined;
  const resourceFolders = executorTurn(turn) ? options.resourceFolders?.(turn.botId) : undefined;
  return resourceFolders?.length ? { resourceFolders } : undefined;
}

export async function openThreadInHost(
  ctx: {
    now: () => number;
    refreshQuota: () => Promise<void>;
    commitOwner: (commandId: string, command: Command, extra?: (s: LedgerState, state: CollaborationState) => Partial<CommandPorts>) => CommitResult;
    providersFor: (ledger: LedgerState, state: CollaborationState, botId: string, now?: number, limit?: number) => { key: string }[];
    pinThreadSessions: () => void;
  },
  botId: string,
  input: { requestId: string; title: string; provider?: string },
): Promise<string> {
  await ctx.refreshQuota();
  const result = ctx.commitOwner(
    hash(['open_thread', botId, input.requestId]),
    { kind: 'open_thread', botId, requestId: input.requestId, title: input.title, ...(input.provider === undefined ? {} : { provider: input.provider }) },
    (ledger, state) => ({ threadProviders: id => ctx.providersFor(ledger, state, id, ctx.now(), Infinity).map(provider => provider.key) }),
  );
  ctx.pinThreadSessions();
  return valueOf<string>(result);
}

export async function closeThreadInHost(
  ctx: {
    ledger: HostLedger;
    core: HostExecutionCore;
    commitOwner: (commandId: string, command: Command, extra?: (s: LedgerState, state: CollaborationState) => Partial<CommandPorts>) => CommitResult;
    settleChain: (result: CommitResult) => Promise<void>;
  },
  threadId: string,
): Promise<void> {
  const result = ctx.commitOwner(randomUUID(), { kind: 'close_thread', threadId }, s => ({
    submitted: turnId => { const intent = intentFor(s, turnId); return !!intent && !(intent.phase === 'queued' && intent.attempts === 0); },
    routineOpen: id => botRoutines(Object.values(s.routines)).some(r => r.lifecycle !== 'completed' && routineThreadId(r.owner, r.id) === id),
  }));
  const { cancel } = valueOf<{ cancel: string[]; deliver: boolean }>(result);
  for (const id of cancel) await ctx.core.cancel(intentKeyFor(ctx.ledger.snapshot(), id));
  await ctx.settleChain(result);
}

export async function setWatchStateInHost(
  ctx: {
    ledger: HostLedger;
    core: HostExecutionCore;
    commitOwner: (commandId: string, command: Command, extra?: (s: LedgerState, state: CollaborationState) => Partial<CommandPorts>) => CommitResult;
    settleChain: (result: CommitResult) => Promise<void>;
  },
  watchId: string,
  state: Watch['state'],
): Promise<void> {
  const result = ctx.commitOwner(randomUUID(), { kind: 'set_watch_state', watchId, state }, s => ({
    submitted: turnId => { const intent = intentFor(s, turnId); return !!intent && !(intent.phase === 'queued' && intent.attempts === 0); },
  }));
  const { cancel } = valueOf<{ cancel: string[]; deliver: boolean }>(result);
  for (const id of cancel) await ctx.core.cancel(intentKeyFor(ctx.ledger.snapshot(), id));
  await ctx.settleChain(result);
}

export function askFromTaskInHost(
  ctx: {
    write: <T>(apply: (state: LedgerState, rows: ApplicationRows) => T) => T;
    deliverPort: (state: CollaborationState, taskId: string) => Pick<CommandPorts, 'deliver' | 'promote'>;
    schedulePass: () => void;
  },
  task: { taskId: string; turnId: string; botId: string; threadId: string },
  reason: string,
): boolean {
  const asked = ctx.write(s => {
    const state = stateOf(s.application);
    const turn = state.turns[task.turnId];
    const thread = state.threads[task.threadId];
    const intent = intentFor(s, task.turnId);
    const delegation = turn?.delegationId === undefined ? undefined : state.delegations[turn.delegationId];
    if (!turn || !thread || thread.state !== 'open' || turn.threadId !== thread.id
      || turn.botId !== task.botId || turn.conclusion !== undefined || inactive(state.team.bots[task.botId])
      || intent?.taskId !== task.taskId || intent.conclusion !== undefined || intent.cancelReason !== undefined
      || delegation?.cancel || delegation?.verdict) return false;
    const id = hash([task.taskId, 'host_ask_user', reason]);
    const previous = state.questions[id];
    if (previous) return previous.answer === undefined && !previous.closed;
    const { deliver } = ctx.deliverPort(state, task.taskId);
    recordAskUser(state, turn, id, { answerKind: 'text', question: reason }, {
      publish: (key, value) => project(s, key, value),
      ...(deliver ? { deliver: (owner, key, text) => deliver(owner, key, text, false) } : {}),
    });
    return true;
  });
  if (asked) ctx.schedulePass();
  return asked;
}

export async function decideCardInHost(
  ctx: {
    commitOwner: (commandId: string, command: Command) => CommitResult;
    process: () => Promise<void>;
  },
  id: string,
  decision: 'confirmed' | 'rejected',
): Promise<void> {
  let error: string | undefined;
  try {
    const { disposition } = ctx.commitOwner(hash(['decide', id]), { kind: 'decide', cardId: id, decision });
    if (disposition.outcome === 'refused') error = disposition.reason;
  } catch (cause) {
    // A different decision for a decided card throws after the process pass, as a refused decision does.
    if (!(cause instanceof CommitConflict) || cause.code !== 'identity_conflict') throw cause;
    error = cause.message;
  }
  await ctx.process();
  if (error) throw new Error(error);
}

export function routinesOfHost(ledger: HostLedger, botId?: string): RoutineSummary[] {
  const rows = ledger.snapshot().routines;
  return botRoutines(Object.values(rows)).filter(routine => botId === undefined || routine.owner === botId).map(routine => {
    const next = routine.lifecycle === 'completed' ? undefined : rows[hash(routine.id)]?.next?.availableAt;
    return { ...routine, threadId: routineThreadId(routine.owner, routine.id), ...(typeof next === 'number' ? { nextRunAt: next } : {}) };
  });
}
