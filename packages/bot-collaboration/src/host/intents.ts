import { enqueue, HostExecutionCore, HostLedger, WakeDispatchError, settle, hash, type ApplicationRows, type Conclusion, type Intent, type IntentInput, type Json, type LedgerState, type MessageTransaction, type OutcomeTransaction } from '@byok-sdk/server/execution-core';
import { turnForIntent } from '../rules/turn.js';
import { intentFor, stateOf, type CollaborationState, type Thread } from '../model.js';
import type { ThreadRuntimeFacts } from '../rules/threads.js';
import { intentRows, type RootBudgetPolicy } from '../delegation.js';
import { hostIntentCancelAnswer, HostIntentError, type IntentCancelResult } from '../rules/delegation.js';
import type { Command, CommandPorts } from '../rules/commands.js';
import { hostMessageDisposition } from '../rules/message.js';
import { CommitConflict, type CommitResult } from '../commit.js';
import { botOutcomePorts, IntentOutcomeError, outcomeFailure, routeTerminal, runHostIntentHandler } from '../adapter-steps.js';
import { applyManagement } from '../team.js';
import { admitDevice } from '../topology.js';
import { refuseExported } from '../switch.js';
import type { WatchContext } from '../rules/watches.js';
import { isOccurrenceIntentKey } from '@byok-sdk/server/execution-core';
import type { AgentMessageInput, BotOptions, HostIntentCancelResult, HostIntentHandler, HostIntentMessageHandler } from '../host.js';

export function hostIntent(state: CollaborationState, key: string): { handler: string } | undefined {
  return state.hostIntents && Object.hasOwn(state.hostIntents, key) ? state.hostIntents[key] : undefined;
}

/** The open K4 intent of `key`. Refuses an unknown or settled key. */
export function openIntent(intents: LedgerState['intents'], key: string): Intent {
  const intent = intents[hash(key)];
  if (!intent) throw new HostIntentError(key, 'unknown_intent', `Unknown intent: ${key}`);
  if (intent.conclusion) throw new HostIntentError(key, 'already_settled', `Intent already settled: ${key}`);
  return intent;
}

export interface HostIntentContext {
  ledger: HostLedger;
  core: HostExecutionCore;
  options: BotOptions;
  now: () => number;
  rootBudget: () => RootBudgetPolicy;
  hostIntentHandlers: ReadonlyMap<string, HostIntentHandler>;
  hostIntentMessageHandlers: ReadonlyMap<string, HostIntentMessageHandler>;
  intentFailures: Map<string, IntentOutcomeError>;
  auditedFailures: Map<string, string>;
  pendingTurnCancels: Set<string>;
  write: <T>(apply: (state: LedgerState, rows: ApplicationRows) => T) => T;
  commitCallback: (state: CollaborationState, rows: ApplicationRows, commandId: string, command: Command, ports: Omit<CommandPorts, 'now'>) => CommitResult;
  deliverPort: (state: CollaborationState, taskId: string) => Pick<CommandPorts, 'deliver' | 'promote'>;
  providersFor: (ledger: LedgerState, state: CollaborationState, botId: string, now?: number, limit?: number) => { key: string }[];
  schedulerFacts: (ledger: LedgerState, thread: Thread) => ThreadRuntimeFacts;
  watchContext: () => WatchContext | undefined;
  process: () => Promise<void>;
}

export function applyHostOutcome(ctx: HostIntentContext, document: unknown, tx: OutcomeTransaction): void {
  const state = stateOf(tx.application), taskId = tx.intent.taskId, key = tx.intent.key;
  const turnId = turnForIntent(state.turns, key)?.id ?? key;
  refuseExported(state);
  try {
    const route = routeTerminal(state, turnId, hostIntent(state, key)?.handler);
    if (route.kind === 'host_intent') runHostIntentHandler(key, route.handler, ctx.hostIntentHandlers.get(route.handler)?.bind(null, document, tx));
    else if (route.kind === 'bot_turn') {
      try { commitBotTurnOutcome(ctx, state, turnId, taskId, document, tx); } catch (cause) { throw outcomeFailure(key, cause); }
    }
  } catch (error) {
    if (error instanceof IntentOutcomeError) ctx.intentFailures.set(key, error);
    throw error;
  }
}

export function commitBotTurnOutcome(
  ctx: HostIntentContext,
  state: CollaborationState,
  key: string,
  taskId: string,
  document: unknown,
  tx: OutcomeTransaction,
): void {
  const committed = ctx.ledger.snapshot();
  const watch = ctx.watchContext();
  ctx.commitCallback(state, tx.rows, taskId, { kind: 'outcome', turnId: key, taskId, document: document as Json }, {
    publish: tx.publish,
    ...ctx.deliverPort(state, taskId),
    outcome: {
      // The terminal transaction has not written yet, so a ledger snapshot is the committed state.
      committed: { intent: id => intentRows(committed).intent(id) },
      ...botOutcomePorts({
        taskId,
        routines: tx.routines,
        manage: (turn, outcome, managed) => applyManagement(state, turn.botId, taskId, outcome, managed),
        providerAvailable: (botId, providerKey) => ctx.providersFor(committed, state, botId, ctx.now(), Infinity).some(provider => provider.key === providerKey),
        submitted: turnId => { const intent = intentFor(committed, turnId); return !!intent && !(intent.phase === 'queued' && intent.attempts === 0); },
        onCloseCancel: turnIds => { for (const turnId of turnIds) ctx.pendingTurnCancels.add(turnId); },
        rootBudget: ctx.rootBudget(),
      }),
      threadRuntime: threadId => state.threads[threadId] && ctx.schedulerFacts(committed, state.threads[threadId]!),
      validateDraft: (action, draft) => ctx.options.connector.validateDraft?.(action, draft),
      ...(watch ? { watch } : {}),
    },
  });
}

/** The refused terminals of the last K4 drain: one audit row for each new key and reason, and the error of the pass. */
export function reportHostIntentFailures(ctx: Pick<HostIntentContext, 'intentFailures' | 'auditedFailures' | 'write'>): IntentOutcomeError | undefined {
  const failures = [...ctx.intentFailures.values()], fresh = failures.filter(f => ctx.auditedFailures.get(f.key) !== f.message);
  if (fresh.length) {
    ctx.write(s => {
      const state = stateOf(s.application);
      for (const f of fresh) state.audit.push(`Intent outcome refused ${f.code}: ${f.key} ${f.message}`.slice(0, 1024));
    });
    for (const f of fresh) ctx.auditedFailures.set(f.key, f.message);
  }
  return failures[0];
}

export async function enqueueHostIntentInLedger(
  ctx: Pick<HostIntentContext, 'ledger' | 'core' | 'hostIntentHandlers' | 'hostIntentMessageHandlers' | 'write' | 'process'>,
  input: IntentInput,
  handler: string,
): Promise<Intent> {
  if (!ctx.hostIntentHandlers.has(handler)) throw new Error(`Unknown Host intent handler: ${handler}`);
  // Only K8's own hooks promote an occurrence.
  if (isOccurrenceIntentKey(input.key)) throw new Error('Host intent identity conflict: the key is an occurrence');
  if (input.execution.payload.messageEgress && !ctx.hostIntentMessageHandlers.has(handler)) {
    throw new Error(`Host intent handler ${handler} has no message handler`);
  }
  ctx.write(s => {
    const state = stateOf(s.application), owner = hostIntent(state, input.key);
    if (Object.hasOwn(state.turns, input.key)) throw new Error('Host intent identity conflict: the key is a Bot Turn');
    if (owner ? owner.handler !== handler : s.intents[hash(input.key)]) throw new Error('Host intent identity conflict');
    // A replay keeps its first answer; only a new intent is admitted.
    if (!owner) admitDevice(state, input.execution.deviceId);
    enqueue(s, ctx.ledger.tenant, input);
    // The key is the Host's string, so define as an own property rather than through a setter such as `__proto__`.
    Object.defineProperty(state.hostIntents ??= {}, input.key, { value: { handler }, enumerable: true, writable: true, configurable: true });
  });
  await ctx.process();
  return ctx.core.intent(input.key)!;
}

export async function cancelSingleHostIntent(
  ctx: Pick<HostIntentContext, 'ledger' | 'core' | 'process'>,
  key: string,
): Promise<HostIntentCancelResult> {
  const snapshot = ctx.ledger.snapshot(), state = stateOf(snapshot.application), intent = snapshot.intents[hash(key)];
  const settled = hostIntentCancelAnswer(key, Object.hasOwn(state.turns, key), hostIntent(state, key) && intent);
  if (settled) return { key, ...settled };
  const dispatch = await ctx.core.cancel(key);
  try { await ctx.process(); }
  catch (error) {
    if (error instanceof WakeDispatchError) dispatch.wakePending = true;
    else if (!('drainError' in dispatch)) dispatch.drainError = error;
  }
  if (intent!.phase === 'inflight') return { key, result: 'cancel_pending', ...dispatch };
  const conclusion = ctx.core.intent(key)?.conclusion;
  return { key, result: 'cancelled', ...(conclusion === undefined ? {} : { conclusion }), ...dispatch };
}

export function cancelHostIntentBatch(
  ctx: Pick<HostIntentContext, 'write'>,
  keys: readonly string[],
): (IntentCancelResult<Conclusion> & { result: 'cancelled' | 'already_settled'; conclusion: Conclusion })[] {
  const seen = new Set<string>();
  for (const key of keys) { if (seen.has(key)) throw new Error(`Duplicate Host intent key: ${key}`); seen.add(key); }
  return ctx.write(s => {
    const state = stateOf(s.application), rejected: { key: string; code: HostIntentError['code'] }[] = [];
    for (const key of keys) {
      const intent = s.intents[hash(key)];
      if (Object.hasOwn(state.turns, key)) rejected.push({ key, code: 'not_host_intent' });
      else if (!hostIntent(state, key) || !intent) rejected.push({ key, code: 'unknown_intent' });
      else if (!intent.conclusion && intent.phase === 'inflight') rejected.push({ key, code: 'inflight' });
    }
    if (rejected.length) {
      const first = rejected[0]!;
      const message = first.code === 'inflight' ? 'The intent is in flight: use cancelHostIntent'
        : first.code === 'not_host_intent' ? 'The key is a Bot Turn: use cancelTurn' : 'No Host intent has this key';
      throw new HostIntentError(first.key, first.code, message, rejected);
    }
    return keys.map(key => {
      const intent = s.intents[hash(key)]!;
      if (intent.conclusion) return { key, result: 'already_settled' as const, conclusion: intent.conclusion };
      intent.cancelReason = 'cancelled'; settle(s, intent, 'cancelled');
      return { key, result: 'cancelled' as const, conclusion: 'cancelled' as const };
    });
  });
}

export async function failStuckHostIntent(
  ctx: Pick<HostIntentContext, 'ledger' | 'core' | 'intentFailures' | 'auditedFailures' | 'write' | 'process'>,
  key: string,
): Promise<void> {
  openIntent(ctx.ledger.snapshot().intents, key);
  ctx.intentFailures.clear();
  // A scan that stopped early may not have reached this key, so its error is the cause when the key has no refusal.
  const drained = await ctx.core.drain().then(() => undefined, (error: unknown) => ({ error }));
  const refused = ctx.intentFailures.get(key);
  ctx.write(s => {
    const intent = openIntent(s.intents, key);
    if (!refused) throw drained ? drained.error : new HostIntentError(key, 'not_stuck', `Intent is not stuck: ${key} has no refused terminal`);
    settle(s, intent, 'failed');
    // Only a Bot Turn's outcome commit refuses with `outcome_failed`, so the key is a Turn.
    if (refused.code === 'outcome_failed') stateOf(s.application).turns[key]!.settleCode = refused.code;
    stateOf(s.application).audit.push(`Intent failed by owner ${refused.code}: ${key} ${refused.message}`.slice(0, 1024));
  });
  ctx.intentFailures.delete(key);
  ctx.auditedFailures.delete(key);
  await ctx.process();
}

export function applyHostMessage(
  ctx: Pick<HostIntentContext, 'hostIntentMessageHandlers' | 'commitCallback' | 'deliverPort'>,
  input: AgentMessageInput,
  tx: MessageTransaction,
): { outcome: 'accepted' | 'refused'; reasonCode?: string } {
  const state = stateOf(tx.application);
  refuseExported(state);
  const name = hostIntent(state, tx.intent.key)?.handler, handler = name === undefined ? undefined : ctx.hostIntentMessageHandlers.get(name);
  let disposition;
  try {
    ({ disposition } = ctx.commitCallback(state, tx.rows, `${input.taskId}:${input.payload.messageId}`,
      { kind: 'message', turnId: turnForIntent(state.turns, tx.intent.key)?.id ?? tx.intent.key, message: { taskId: input.taskId, payload: input.payload } },
      { publish: tx.publish, ...ctx.deliverPort(state, input.taskId),
        ...(handler ? { hostMessage: () => hostMessageDisposition(handler(input, tx)) } : {}) }));
  } catch (cause) {
    // Other content for the id of a refused message: the same refusal that K4 gives for an accepted one.
    if (cause instanceof CommitConflict && cause.code === 'identity_conflict') return { outcome: 'refused', reasonCode: 'message_conflict' };
    throw cause;
  }
  return disposition.outcome === 'accepted' ? { outcome: 'accepted' } : { outcome: 'refused', reasonCode: disposition.reasonCode };
}
