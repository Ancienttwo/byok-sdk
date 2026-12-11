import { randomUUID } from 'node:crypto';
import { PROVIDER_ENUM_MAX, type HandoffPackBudgets, type UpdateRoutineAction } from '@byok-sdk/protocol';
import type { ByokServer, CreateByokServerOptions, DueWake } from '@byok-sdk/server';
import { HostExecutionCore, type ExecutionServer, type HostOptions, type Intent, type IntentInput, type OutcomeTransaction,
  type MessageTransaction } from '@byok-sdk/server/execution-core';
import type { HostJobHandler, Routine } from '@byok-sdk/server/execution-core';
import { HostLedger, type Conclusion } from '@byok-sdk/server/execution-core';
import { hash, project, setLifecycle, type ApplicationRows, type LedgerState } from '@byok-sdk/server/execution-core';
import { turnForIntent } from './rules/turn.js';
import { intentFor, stateOf, type CollaborationState, type MessageRef, type Thread, type ThreadCleanupIntent, type Turn } from './model.js';
import { mainThreadId, threadOf, threadStatus, type ThreadRuntimeFacts, type ThreadStatus } from './rules/threads.js';
import { completeThreadCleanup, readyThreadCleanups } from './rules/thread-actions.js';
import { threadFacts } from './thread-status.js';
import { type CheckedOffer, type ContextTurn, type DraftChoices, type OutcomeOffer } from './schema.js';
import { rootBudgetPolicy, type DelegationTimers, type RootBudgetPolicy } from './delegation.js';
import { delegationCancelAnswer, type DelegationCancelResult, type IntentCancelResult, type TurnCancelResult } from './rules/delegation.js';
import { type Command, type CommandPorts, type KeylessCommand } from './rules/commands.js';
import type { CommandRecord } from './rules/commit.js';
import type { OutcomePorts } from './rules/outcome.js';
import { type MessageDisposition } from './rules/message.js';
import { commitInRows, retainInLedger, writeLedger, type CardConnector, type CardStart, type CommitResult } from './commit.js';
import type { CardSettle, CardSettleResult } from './rules/cards.js';
import type { RetentionInput, RetentionResult } from './retention.js';
import { BOT_DREAM, BOT_ROUTINE, botRoutines, endable, owned, routineCalendar, routineTurn,
  ownerRoutineUpdate, updateDefinition, type BotRoutineInput, type RoutineSummary } from './routines.js';
import { dreamYield, nextDreamAt, recordDream, type DreamPolicy, type DreamingOptions } from './dream.js';
import { autonomyOf, wouldDoRows, type Autonomy, type WouldDo } from './rules/autonomy.js';
import { IntentOutcomeError } from './adapter-steps.js';
import { admitDeviceSlot } from './rules/priority.js';
import { dispatchRow } from './thread-scheduling.js';
import { writeSnapshotBot } from './team.js';
import { teamSnapshot, TeamModeError, type TeamSnapshot } from './rules/team.js';
import { type HomeServer } from './home-projections.js';
import { admitBot, deviceRefusal, deviceTopology, type DeviceTopology, type SwitchWork } from './topology.js';
import { refuseExported } from './switch.js';
import { type SwitchExport } from './migration.js';
import { type CoalescePolicy, type InputFields } from './coalesce.js';
import { isOwner, verified, type ChannelOptions, type Conversation, type InboundClass, type InboundMessage, type Principal, type PrincipalArg } from './channel.js';
import { recoverDelivery } from './delivery.js';
import { promoteStaged, queueDelivery } from './delivery-routing.js';
import { inboundDispositionsOf } from './inbound.js';
import { watchContext, type WatchOptions } from './watches.js';
import { liveWatches, recordWatchHits, type Watch, type WatchContext } from './rules/watches.js';
import type { WatchInboxHit } from '@byok-sdk/protocol/watch';
import type { DaemonConfig, DaemonOfferOptions } from '@byok-sdk/client';
import { availableProviders, clearQuotaFailure, type BotExecutionTemplate, type BotRuntimeAccess,
  type ProviderConfiguration } from './providers.js';
import type { InboundDisposition } from './rules/inbound.js';
import { checkHostInstructionsFor, checkedOfferFor, initializeHostLedger, validateAndResolveHostConfig } from './host/setup.js';
import { askFromTaskInHost, closeThreadInHost, commitOwnerCommand, decideCardInHost, inputCommandId, openThreadInHost, resolveOfferOptionsInHost, routinesOfHost, setModelsInHost, setProviderConfigurationInHost, setWatchStateInHost, turnOf, valueOf } from './host/commands.js';
import { applyHostMessage, applyHostOutcome, cancelHostIntentBatch, cancelSingleHostIntent, commitBotTurnOutcome, enqueueHostIntentInLedger, failStuckHostIntent, reportHostIntentFailures } from './host/intents.js';
import { canFreezeTurn, computeNextTimerDue, computeSchedulerFacts, observeTurnTerminal, readInjectedHistory, runHostPass, syncCollaborationLedger, type InjectedHistory } from './host/sync.js';
import { cancelOneTurnInHost, deliverPendingDelegationCancels, deliverPendingTurnCancels, flushDelegationReplies, pinBotThreadSessions, refreshDelegationDevices, refreshInflightApprovals, refreshProviderQuota } from './host/runtime-io.js';
import { flushCardRuns, flushPendingWatchChecks, reapCardRuns, settleCardInHost, startCardRun } from './host/cards-watches.js';
import { flushChannelDeliveries, receiveInboundMessage } from './host/channel-delivery.js';
import { abortDeviceSwitch, commitDomainSwitch, drainDeviceForSwitch, exportDomainForSwitch, freezeDeviceForSwitch } from './host/switch.js';

export interface BotOptions {
  botId: string; execution: BotExecutionTemplate; now?: () => number;
  owner?: string;
  channel?: ChannelOptions;
  models?: Record<string, BotExecutionTemplate>;
  providers?: ProviderConfiguration;
  runtime?: BotRuntimeAccess;
  resourceFolders?: (botId: string) => NonNullable<DaemonOfferOptions['resourceFolders']>;
  connector: CardConnector & Pick<OutcomePorts, 'validateDraft'>;
  connectorStartTimeoutMs?: number;
  contextMaxBytes?: number;
  contextTurnLimit?: number;
  handoff?: HandoffPackBudgets;
  instructionMaxBytes?: number;
  cancelGraceMs?: number;
  uncertainAfterMs?: number;
  coalesce?: Partial<CoalescePolicy>;
  hostJobs?: Readonly<Record<string, HostJobHandler>>;
  hostIntents?: Readonly<Record<string, HostIntentHandler>>;
  hostIntentMessages?: Readonly<Record<string, HostIntentMessageHandler>>;
  dreaming?: DreamingOptions | false;
  reconcileMs?: number;
  onOutbox?: HostOptions['onOutbox'];
  history?: (input: { botId: string; threadId: string | null; turnId: string }) => Promise<readonly ContextTurn[]>;
  historyTimeoutMs?: number;
  team?: 'external';
  persona?: 'external';
  outcome?: OutcomeOffer;
  draftChoices?: (botId: string) => DraftChoices;
  watches?: WatchOptions;
  deviceConcurrency?: number;
  rootBudget?: RootBudgetPolicy;
}
/** Synchronous. A throw or a thenable leaves the intent open, and `drain()` rejects. */
export type HostIntentHandler = (document: unknown, transaction: OutcomeTransaction) => void;
/** Synchronous. A throw rolls the message transaction back, and a thenable or another result throws. */
export type HostIntentMessageHandler = (input: AgentMessageInput, transaction: MessageTransaction) => MessageDisposition;
export type HostIntentCancelResult = IntentCancelResult<Conclusion> & { wakePending?: true; drainError?: unknown };
/** Reply readback port (§3.3). The Host acceptance record stays the body authority. */
export type MessageServer = { tasks: Partial<Pick<ByokServer['tasks'], 'agentMessage' | 'get'>> };
export type AgentMessageInput = Parameters<NonNullable<CreateByokServerOptions['agentMessage']>['consume']>[0];

/** The local K8 Host. Use one instance per ledger tenant. */
export class BotCollaboration {
  readonly core: HostExecutionCore;
  private chain: Promise<unknown> = Promise.resolve();
  private timer?: ReturnType<typeof setTimeout>;
  private closed = false;
  private passQueued = false;
  private readonly now: () => number;
  private readonly connectorStartTimeoutMs: number;
  private readonly runs = new Map<string, AbortController>();
  private readonly deliveryTimeoutMs: number;
  private readonly historyTimeoutMs: number;
  private readonly contextMaxBytes: number;
  private readonly contextTurnLimit: number;
  private readonly handoff: HandoffPackBudgets;
  private readonly dreaming: DreamPolicy | undefined;
  private readonly instructionMaxBytes: number;
  private readonly promptBound: string;
  private readonly deviceConcurrency: number;
  private readonly timers: DelegationTimers;
  private rootBudget: RootBudgetPolicy;
  private readonly coalesce?: CoalescePolicy;
  private offer: CheckedOffer;
  private readonly watch?: WatchOptions;
  private readonly owner: Principal;
  private unread = new Set<string>();
  private readonly hostIntentHandlers: ReadonlyMap<string, HostIntentHandler>;
  private readonly hostIntentMessageHandlers: ReadonlyMap<string, HostIntentMessageHandler>;
  private readonly intentFailures = new Map<string, IntentOutcomeError>();
  private readonly auditedFailures = new Map<string, string>();
  private readonly pendingTurnCancels = new Set<string>();
  private readonly sessionPins = new Map<string, string>();
  private approvals = new Map<string, NonNullable<ThreadRuntimeFacts['toolApproval']>>();

  constructor(readonly server: ExecutionServer & HomeServer & MessageServer & Partial<Pick<ByokServer, 'machines'>>, readonly ledger: HostLedger, private readonly options: BotOptions) {
    const resolved = validateAndResolveHostConfig(ledger, options);
    options = this.options = resolved.options;
    this.hostIntentHandlers = resolved.hostIntentHandlers;
    this.hostIntentMessageHandlers = resolved.hostIntentMessageHandlers;
    this.owner = resolved.owner;
    this.now = resolved.now;
    this.connectorStartTimeoutMs = resolved.connectorStartTimeoutMs;
    this.deliveryTimeoutMs = resolved.deliveryTimeoutMs;
    this.historyTimeoutMs = resolved.historyTimeoutMs;
    this.contextMaxBytes = resolved.contextMaxBytes;
    this.contextTurnLimit = resolved.contextTurnLimit;
    this.handoff = resolved.handoff;
    this.coalesce = resolved.coalesce;
    this.watch = resolved.watch;
    this.offer = resolved.offer;
    this.instructionMaxBytes = resolved.instructionMaxBytes;
    this.promptBound = resolved.promptBound;
    this.dreaming = resolved.dreaming;
    this.timers = resolved.timers;
    this.rootBudget = resolved.rootBudget;
    this.deviceConcurrency = resolved.deviceConcurrency;
    this.core = new HostExecutionCore(server, ledger, {
      now: this.now, reconcileMs: options.reconcileMs ?? 100, nextOccurrence: routineCalendar,
      hostJobExecution: 'fail', executionRoutines: 'refuse',
      ...(options.hostJobs ? { hostJobs: options.hostJobs } : {}), ...(options.onOutbox ? { onOutbox: options.onOutbox } : {}),
      occurrenceHooks: {
        [BOT_ROUTINE]: (run, tx) => {
          const state = stateOf(tx.application);
          admitBot(state, (run.input as BotRoutineInput).owner);
          refuseExported(state);
          this.commitCallback(state, tx.rows, run.occurrenceKey, { kind: 'occurrence', key: run.occurrenceKey },
            { publish: tx.publish, occurrence: () => routineTurn(state, run) });
        },
        [BOT_DREAM]: (run, tx) => {
          const state = stateOf(tx.application);
          admitBot(state, (run.input as { owner: string }).owner);
          refuseExported(state);
          recordDream(state, run, this.now());
        },
      },
      applyMessage: (input, tx) => this.applyMessage(input, tx),
      applyOutcome: (document, tx) => this.applyOutcome(document, tx),
      onSettled: () => this.schedulePass(),
      admitSubmit: (intent, state) => !deviceRefusal(stateOf(state.application as LedgerState['application']), intent.execution.deviceId)
        && this.admitsThreadSubmit(intent, state) && this.admitsDeviceSlot(intent, state),
      yieldUnclaimed: (state, intent) => dreamYield(stateOf(state.application as LedgerState['application']), intent.key),
    });
    if (!stateOf(resolved.persisted.application).switchExport) {
      try {
        initializeHostLedger(ledger, options, this.models(), resolved.configuration, this.now);
      } catch (error) {
        this.closed = true;
        void this.core.close().catch(() => {});
        throw error;
      }
    }
  }

  private models(): Record<string, BotExecutionTemplate> { return this.options.models ?? { default: this.options.execution }; }
  private checkHostInstructions(models: Readonly<Record<string, BotExecutionTemplate>>): void { checkHostInstructionsFor(models, this.promptBound, this.instructionMaxBytes); }
  setModels(models: Readonly<Record<string, BotExecutionTemplate>>): Promise<void> {
    return this.exclusive(() => setModelsInHost({
      options: this.options, offer: () => this.offer, checkHostInstructions: next => this.checkHostInstructions(next),
      write: apply => this.write(apply), process: () => this.process(),
    }, models));
  }
  setProviderConfiguration(configuration: ProviderConfiguration, ...by: PrincipalArg): Promise<void> {
    return this.exclusive(() => {
      this.ownerOnly(by, 'setProviderConfiguration', this.options.botId);
      return setProviderConfigurationInHost({
        options: this.options, snapshot: () => this.snapshot(), models: () => this.models(),
        write: apply => this.write(apply), process: () => this.process(),
      }, configuration);
    });
  }
  clearProviderExhaustion(deviceId: string, provider: string, ...by: PrincipalArg): Promise<void> {
    return this.exclusive(async () => {
      this.ownerOnly(by, 'clearProviderExhaustion', provider);
      this.write(s => clearQuotaFailure(stateOf(s.application), deviceId, provider));
      await this.process();
    });
  }
  readonly resolveOfferOptions: NonNullable<DaemonConfig['resolveOfferOptions']> = input => resolveOfferOptionsInHost(this.ledger, this.options, input);
  private providersFor(ledger: LedgerState, state: CollaborationState, botId: string, now = this.now(), limit = PROVIDER_ENUM_MAX) {
    return availableProviders(ledger, state, botId, this.models(), this.options.runtime, now, deviceId => deviceRefusal(state, deviceId) === undefined, limit);
  }
  setOffer(offer: OutcomeOffer): Promise<void> { return this.exclusive(async () => { this.offer = this.checkedOffer(offer); await this.process(); }); }
  setRootBudget(policy: RootBudgetPolicy): Promise<void> { return this.exclusive(async () => { this.rootBudget = rootBudgetPolicy(policy); await this.process(); }); }
  private checkedOffer(offer: OutcomeOffer): CheckedOffer { return checkedOfferFor(this.options.botId, offer, this.models(), this.watch); }
  snapshot(): CollaborationState { return stateOf(this.ledger.snapshot().application); }
  private write<T>(apply: (state: LedgerState, rows: ApplicationRows) => T): T { return writeLedger(this.ledger, apply); }
  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    if (this.closed) return Promise.reject(new Error('Bot Host is closed'));
    const next = this.chain.then(work);
    this.chain = next.catch(() => {});
    return next;
  }
  input(key: string, input: string | Pick<InputFields, 'request' | 'images'>, target: { threadId: string }, ...by: PrincipalArg): Promise<string> {
    return this.exclusive(async () => {
      const { threadId } = target;
      const principal = this.ownerOnly(by, 'input', threadId);
      const { request, images } = typeof input === 'string' ? { request: input } : input;
      const result = this.commitOwner(inputCommandId(key, threadId), { kind: 'input', threadId, key, request, sender: principal.id, ...(images === undefined ? {} : { images }) });
      await this.process();
      return turnOf(result);
    });
  }
  mainThreadId(botId = this.options.botId): string { return mainThreadId(botId); }
  threads(botId?: string): Thread[] { return Object.values(this.snapshot().threads).filter(thread => botId === undefined || thread.botId === botId); }
  openThread(botId: string, input: { requestId: string; title: string; provider?: string }, ...by: PrincipalArg): Promise<string> {
    return this.exclusive(() => {
      this.ownerOnly(by, 'openThread', botId);
      return openThreadInHost({
        now: this.now, refreshQuota: () => this.refreshQuota(), commitOwner: (id, cmd, extra) => this.commitOwner(id, cmd, extra),
        providersFor: (l, s, id, now, limit) => this.providersFor(l, s, id, now, limit), pinThreadSessions: () => this.pinThreadSessions(),
      }, botId, input);
    });
  }
  closeThread(threadId: string, ...by: PrincipalArg): Promise<void> {
    return this.exclusive(() => {
      this.ownerOnly(by, 'closeThread', threadId);
      return closeThreadInHost({
        ledger: this.ledger, core: this.core, commitOwner: (id, cmd, extra) => this.commitOwner(id, cmd, extra), settleChain: r => this.settleChain(r),
      }, threadId);
    });
  }
  reopenThread(threadId: string, ...by: PrincipalArg): Promise<void> {
    return this.exclusive(async () => { this.ownerOnly(by, 'reopenThread', threadId); this.commitKeyless({ kind: 'reopen_thread', threadId }); this.pinThreadSessions(); });
  }
  renameThread(threadId: string, title: string, ...by: PrincipalArg): Promise<void> {
    return this.exclusive(async () => { this.ownerOnly(by, 'renameThread', threadId); this.commitKeyless({ kind: 'rename_thread', threadId, title }); });
  }
  readyThreadCleanups(): ThreadCleanupIntent[] { return readyThreadCleanups(this.snapshot()); }
  completeThreadCleanup(cleanupId: string): Promise<boolean> { return this.exclusive(async () => this.write(s => completeThreadCleanup(stateOf(s.application), cleanupId))); }
  markThreadViewed(threadId: string, ...by: PrincipalArg): Promise<number> {
    return this.exclusive(async () => {
      const principal = this.ownerOnly(by, 'markThreadViewed', threadId);
      return valueOf<number>(this.commitKeyless({ kind: 'mark_thread_viewed', threadId, viewer: principal.id }));
    });
  }
  forward(ref: MessageRef, target: { botId: string; threadId: string; note?: string; body?: string }, ...by: PrincipalArg): Promise<string> {
    return this.exclusive(async () => {
      this.ownerOnly(by, 'forward', target.threadId);
      const result = this.commitOwner(hash(['forward', ref.turnId, ref.inputId ?? null, target.threadId]), { kind: 'forward', ref, ...target });
      await this.process();
      return turnOf(result);
    });
  }
  threadStatus(threadId: string, viewer = this.owner.id, runtime?: ThreadRuntimeFacts): ThreadStatus {
    const ledger = this.ledger.snapshot(), thread = threadOf(stateOf(ledger.application), threadId);
    return threadStatus(thread, threadFacts(ledger, threadId, viewer, botRoutines(Object.values(ledger.routines)),
      this.watch?.facts(), { ...this.schedulerFacts(ledger, thread), ...runtime }));
  }
  recordWatchHits(bindingId: string, hits: readonly WatchInboxHit[]): Promise<number> {
    return this.exclusive(async () => {
      const options = this.watchOrThrow();
      const added = this.write(s => recordWatchHits(stateOf(s.application), bindingId, hits,
        { hasIntent: turnId => !!intentFor(s, turnId), catalog: options.catalog }, (key, value) => project(s, key, value)));
      if (added) this.schedulePass();
      return added;
    });
  }
  watchRows(botId?: string): Watch[] { return Object.values(this.snapshot().watches?.rows ?? {}).filter(row => botId === undefined || row.botId === botId); }
  liveWatches(botId: string): Watch[] { return liveWatches(this.snapshot(), botId); }
  setWatchState(watchId: string, state: Watch['state'], ...by: PrincipalArg): Promise<void> {
    return this.exclusive(() => {
      this.ownerOnly(by, 'setWatchState', watchId);
      return setWatchStateInHost({
        ledger: this.ledger, core: this.core, commitOwner: (id, cmd, extra) => this.commitOwner(id, cmd, extra), settleChain: r => this.settleChain(r),
      }, watchId, state);
    });
  }
  private watchOrThrow(): WatchOptions { if (!this.watch) throw new Error('This Host has no watches'); return this.watch; }
  private watchContext(): WatchContext | undefined { return watchContext(this.watch); }
  inputRoot(key: string, target: { threadId: string }): string | undefined {
    const id = inputCommandId(key, target.threadId), commands = stateOf(this.ledger.snapshot().application).commands;
    const record = commands && Object.hasOwn(commands, id) ? commands[id]
      : this.ledger.transaction((_, rows) => rows.get('commands', id) as CommandRecord | undefined);
    return record && turnOf(record.result);
  }
  receive(message: InboundMessage): Promise<{ kind: InboundClass; id?: string }> {
    return receiveInboundMessage({
      channel: this.options.channel, ownerId: this.owner.id, deliveryTimeoutMs: this.deliveryTimeoutMs,
      isClosed: () => this.closed, now: this.now, snapshot: () => this.snapshot(), write: apply => this.write(apply),
      exclusive: work => this.exclusive(work), ownerOnly: (by, action, target) => this.ownerOnly(by, action, target),
      commitOwner: (id, cmd, extra) => this.commitOwner(id, cmd, extra), turnOf, process: () => this.process(),
    }, message);
  }
  enablePushRoute(conversation: Conversation, channel: string, target: string, ...by: PrincipalArg): Promise<string> {
    return this.exclusive(async () => {
      const principal = this.ownerOnly(by, 'enablePushRoute', conversation.id);
      if (!this.options.channel) throw new Error('Channel is not configured');
      return valueOf<string>(this.commitKeyless({ kind: 'enable_push_route', conversation, channel, target, owner: principal.id }));
    });
  }
  revokePushRoute(id: string, ...by: PrincipalArg): Promise<void> {
    return this.exclusive(async () => { this.ownerOnly(by, 'revokePushRoute', id); this.commitKeyless({ kind: 'revoke_push_route', routeId: id }); await this.process(); });
  }
  resendDelivery(id: string, ...by: PrincipalArg): Promise<string> {
    return this.exclusive(async () => {
      this.ownerOnly(by, 'resendDelivery', id);
      if (!this.options.channel) throw new Error('Channel is not configured');
      const next = valueOf<string>(this.commitKeyless({ kind: 'resend_delivery', deliveryId: id }));
      await this.process();
      return next;
    });
  }
  private audit(line: string): void { this.write(s => { stateOf(s.application).audit.push(line.slice(0, 1024)); }); }
  private verifiedOnly(principal: Principal | undefined, action: string, target: string): Principal {
    if (verified(principal)) return principal;
    this.audit(`Action refused unverified_sender: ${action} ${target}`);
    throw new Error(`unverified_sender: ${action} needs a verified principal`);
  }
  private ownerOnly(by: PrincipalArg, action: string, target: string): Principal {
    const principal = this.verifiedOnly(by.length ? by[0] : this.owner, action, target);
    if (isOwner(principal, this.owner.id)) return principal;
    this.audit(`Action refused not_owner: ${action} ${target} ${principal.kind}:${principal.id}`);
    throw new Error(`not_owner: ${action} needs the owner principal`);
  }
  private applyOutcome(document: unknown, tx: OutcomeTransaction): void {
    applyHostOutcome({
      ledger: this.ledger, core: this.core, options: this.options, now: this.now, rootBudget: () => this.rootBudget,
      hostIntentHandlers: this.hostIntentHandlers, hostIntentMessageHandlers: this.hostIntentMessageHandlers,
      intentFailures: this.intentFailures, auditedFailures: this.auditedFailures, pendingTurnCancels: this.pendingTurnCancels,
      write: apply => this.write(apply), commitCallback: (s, r, id, c, p) => this.commitCallback(s, r, id, c, p),
      deliverPort: (s, taskId) => this.deliverPort(s, taskId), providersFor: (l, s, id, now, limit) => this.providersFor(l, s, id, now, limit),
      schedulerFacts: (l, t) => this.schedulerFacts(l, t), watchContext: () => this.watchContext(), process: () => this.process(),
    }, document, tx);
  }
  private commitBotOutcome(state: CollaborationState, key: string, taskId: string, document: unknown, tx: OutcomeTransaction): void {
    commitBotTurnOutcome({
      ledger: this.ledger, core: this.core, options: this.options, now: this.now, rootBudget: () => this.rootBudget,
      hostIntentHandlers: this.hostIntentHandlers, hostIntentMessageHandlers: this.hostIntentMessageHandlers,
      intentFailures: this.intentFailures, auditedFailures: this.auditedFailures, pendingTurnCancels: this.pendingTurnCancels,
      write: apply => this.write(apply), commitCallback: (s, r, id, c, p) => this.commitCallback(s, r, id, c, p),
      deliverPort: (s, taskId) => this.deliverPort(s, taskId), providersFor: (l, s, id, now, limit) => this.providersFor(l, s, id, now, limit),
      schedulerFacts: (l, t) => this.schedulerFacts(l, t), watchContext: () => this.watchContext(), process: () => this.process(),
    }, state, key, taskId, document, tx);
  }
  private reportIntentFailures(): IntentOutcomeError | undefined {
    return reportHostIntentFailures({ intentFailures: this.intentFailures, auditedFailures: this.auditedFailures, write: apply => this.write(apply) });
  }
  enqueueHostIntent(input: IntentInput, handler: string): Promise<Intent> {
    return this.exclusive(() => enqueueHostIntentInLedger({
      ledger: this.ledger, core: this.core, hostIntentHandlers: this.hostIntentHandlers,
      hostIntentMessageHandlers: this.hostIntentMessageHandlers, write: apply => this.write(apply), process: () => this.process(),
    }, input, handler));
  }
  cancelHostIntent(key: string, ...by: PrincipalArg): Promise<HostIntentCancelResult> {
    return this.exclusive(() => { this.ownerOnly(by, 'cancelHostIntent', key); return cancelSingleHostIntent({ ledger: this.ledger, core: this.core, process: () => this.process() }, key); });
  }
  cancelHostIntents(keys: readonly string[], ...by: PrincipalArg): Promise<(IntentCancelResult<Conclusion> & { result: 'cancelled' | 'already_settled'; conclusion: Conclusion })[]> {
    return this.exclusive(async () => { this.ownerOnly(by, 'cancelHostIntents', keys.join(' ')); return cancelHostIntentBatch({ write: apply => this.write(apply) }, keys); });
  }
  failStuckIntent(key: string, ...by: PrincipalArg): Promise<void> {
    return this.exclusive(() => {
      this.ownerOnly(by, 'failStuckIntent', key);
      return failStuckHostIntent({
        ledger: this.ledger, core: this.core, intentFailures: this.intentFailures,
        auditedFailures: this.auditedFailures, write: apply => this.write(apply), process: () => this.process(),
      }, key);
    });
  }
  private deliverPort(state: CollaborationState, taskId: string): Pick<CommandPorts, 'deliver' | 'promote'> {
    if (!this.options.channel) return {};
    return {
      deliver: (turn, key, text, staged) => queueDelivery(this.ledger.snapshot(), state, turn, taskId, key, text, this.now(), staged, this.options.channel?.threadLink)?.id,
      promote: id => promoteStaged(state, id),
    };
  }
  private commitOwner(commandId: string, command: Command, extra?: (s: LedgerState, state: CollaborationState) => Partial<CommandPorts>): CommitResult {
    return commitOwnerCommand({ ledger: this.ledger, now: this.now, rootBudget: () => this.rootBudget, coalesce: this.coalesce, models: () => this.models() }, commandId, command, extra);
  }
  private commitKeyless(command: KeylessCommand): CommitResult { return this.commitOwner(randomUUID(), command); }
  private commitCallback(state: CollaborationState, rows: ApplicationRows, commandId: string, command: Command, ports: Omit<CommandPorts, 'now'>): CommitResult {
    return commitInRows(state, this.ledger.tenant, { scope: this.ledger.tenant, commandId, command }, rows, { now: this.now, ...ports });
  }
  async consumeMessage(input: AgentMessageInput): Promise<{ outcome: 'accepted' | 'refused'; reasonCode?: string }> {
    if (this.closed) throw new Error('Bot Host is closed');
    refuseExported(this.snapshot());
    const result = await this.core.consumeMessage(input);
    if (result.outcome === 'accepted') this.schedulePass();
    return result;
  }
  private schedulePass(): void {
    if (this.closed || this.passQueued) return;
    this.passQueued = true;
    queueMicrotask(() => { void this.exclusive(async () => { this.passQueued = false; await this.process(); }).catch(() => {}); });
  }
  private applyMessage(input: AgentMessageInput, tx: MessageTransaction): { outcome: 'accepted' | 'refused'; reasonCode?: string } {
    return applyHostMessage({
      hostIntentMessageHandlers: this.hostIntentMessageHandlers,
      commitCallback: (s, r, id, c, p) => this.commitCallback(s, r, id, c, p),
      deliverPort: (s, taskId) => this.deliverPort(s, taskId),
    }, input, tx);
  }
  cancelDelegation(id: string, ...by: PrincipalArg): Promise<DelegationCancelResult> {
    return this.exclusive(async () => {
      this.ownerOnly(by, 'cancelDelegation', id);
      const settled = delegationCancelAnswer(this.snapshot(), id);
      if (settled) return { delegationId: id, ...settled };
      await this.settleChain(this.commitKeyless({ kind: 'cancel_delegation', delegationId: id }));
      return { delegationId: id, result: 'cancelled' };
    });
  }
  abandonDelegation(id: string, ...by: PrincipalArg): Promise<void> {
    return this.exclusive(() => { this.ownerOnly(by, 'abandonDelegation', id); return this.settleChain(this.commitKeyless({ kind: 'abandon_delegation', delegationId: id })); });
  }
  private async settleChain(result: CommitResult): Promise<void> {
    if (valueOf<{ deliver: boolean }>(result).deliver) await this.deliverCancels();
    await this.process();
  }
  private admitsThreadSubmit(intent: Intent, ledger: LedgerState): boolean {
    const state = stateOf(ledger.application), turn = turnForIntent(state.turns, intent.key);
    if (!turn?.threadId) return true;
    return !Object.values(state.turns).some(previous => previous.threadId === turn.threadId && !previous.conclusion && intentFor(ledger, previous.id)?.conclusion !== undefined);
  }
  private admitsDeviceSlot(intent: Intent, state: LedgerState): boolean {
    const collaboration = stateOf(state.application);
    return admitDeviceSlot(dispatchRow(state, collaboration, intent), Object.values(state.intents).map(row => dispatchRow(state, collaboration, row)), this.deviceConcurrency);
  }
  private deliverCancels(): Promise<void> {
    return deliverPendingDelegationCancels({ ledger: this.ledger, core: this.core, snapshot: () => this.snapshot(), write: apply => this.write(apply) });
  }
  private deliverTurnCancels(): Promise<void> {
    return deliverPendingTurnCancels({ ledger: this.ledger, core: this.core, pendingTurnCancels: this.pendingTurnCancels });
  }
  async personaReady(botId: string, revision: string): Promise<void> { await this.exclusive(async () => { this.commitKeyless({ kind: 'persona_ready', botId, revision }); await this.process(); }); }
  async retryPersona(botId: string): Promise<void> { await this.exclusive(async () => { this.commitKeyless({ kind: 'retry_persona', botId }); await this.process(); }); }
  async applyTeam(snapshot: TeamSnapshot): Promise<void> {
    await this.exclusive(async () => {
      const valid = teamSnapshot(snapshot);
      const { disposition } = this.commitOwner(hash(['team', valid.revision]), { kind: 'team_snapshot', snapshot: valid },
        (_s, state) => ({ teamBot: row => writeSnapshotBot(state, row, this.models(), this.now()) }));
      await this.process();
      if (disposition.outcome === 'refused') throw new TeamModeError('stale_team', disposition.reason ?? 'stale_team');
    });
  }
  async setMainBot(botId: string, mainBot: boolean): Promise<void> { await this.exclusive(async () => { this.commitKeyless({ kind: 'set_main_bot', botId, mainBot }); await this.process(); }); }
  autonomy(botId: string): Autonomy {
    const bots = this.snapshot().team.bots, bot = Object.hasOwn(bots, botId) ? bots[botId] : undefined;
    if (!bot) throw new Error('Bot not found');
    return autonomyOf(bot);
  }
  wouldDoRecords(botId?: string): WouldDo[] { return wouldDoRows(this.snapshot(), botId); }
  inboundDispositions(): InboundDisposition[] { return inboundDispositionsOf(this.snapshot()); }
  setBotAutonomy(botId: string, autonomy: Autonomy, ...by: PrincipalArg): Promise<void> {
    return this.exclusive(async () => {
      this.ownerOnly(by, 'setBotAutonomy', botId);
      if (autonomy !== 'observe' && autonomy !== 'auto') throw new Error('Invalid autonomy');
      this.commitKeyless({ kind: 'set_autonomy', botId, autonomy });
      await this.process();
    });
  }
  askFromTask(task: { taskId: string; turnId: string; botId: string; threadId: string }, reason: string): Promise<boolean> {
    return this.exclusive(async () => askFromTaskInHost({
      write: apply => this.write(apply), deliverPort: (s, id) => this.deliverPort(s, id), schedulePass: () => this.schedulePass(),
    }, task, reason));
  }
  async answer(id: string, answer: string, ...by: PrincipalArg): Promise<void> {
    await this.exclusive(async () => { this.ownerOnly(by, 'answer', id); this.commitOwner(hash(['answer', id]), { kind: 'answer', questionId: id, answer }); await this.process(); });
  }
  async decide(id: string, decision: 'confirmed' | 'rejected', ...by: PrincipalArg): Promise<void> {
    await this.exclusive(() => {
      this.ownerOnly(by, 'decide', id);
      return decideCardInHost({ commitOwner: (cmdId, cmd) => this.commitOwner(cmdId, cmd), process: () => this.process() }, id, decision);
    });
  }
  routines(botId?: string): RoutineSummary[] { return routinesOfHost(this.ledger, botId); }
  nextDream(botId: string): number | undefined { return nextDreamAt(Object.values(this.ledger.snapshot().routines), botId); }
  async setRoutineLifecycle(botId: string, id: string, value: Routine['lifecycle'], ...by: PrincipalArg): Promise<void> {
    await this.exclusive(async () => {
      this.ownerOnly(by, 'setRoutineLifecycle', id);
      refuseExported(this.snapshot());
      try { await this.core.lifecycle(owned(this.routineRows(), botId, id).definition.id, value); } finally { await this.process(); }
    });
  }
  async endRoutine(id: string): Promise<void> {
    await this.exclusive(async () => {
      try {
        this.commitOwner(randomUUID(), { kind: 'end_routine', botId: this.options.botId, routineId: id }, s => ({ routines: {
          end: routineId => setLifecycle(s, endable(Object.values(s.routines), routineId).definition.id, 'completed', this.now(), routineCalendar) } }));
      } finally { await this.process(); }
    });
  }
  async updateRoutine(botId: string, action: UpdateRoutineAction, ...by: PrincipalArg): Promise<void> {
    await this.exclusive(async () => {
      this.ownerOnly(by, 'updateRoutine', action.routineId);
      refuseExported(this.snapshot());
      try { await this.core.updateRoutine(updateDefinition(this.routineRows(), botId, ownerRoutineUpdate(action))); } finally { await this.process(); }
    });
  }
  private routineRows(): Routine[] { return Object.values(this.ledger.snapshot().routines); }
  readonly consume = (wake: DueWake, signal: AbortSignal): Promise<void> => this.exclusive(async () => {
    signal.throwIfAborted();
    this.write((s, rows) => { this.sync(s, rows); });
    try { await this.core.consume(wake, signal); } finally { await this.process(); }
  });
  drain(): Promise<void> { return this.exclusive(() => this.process()); }
  cancelTurn(id: string, ...by: PrincipalArg): Promise<TurnCancelResult & { wakePending?: true; drainError?: unknown }> {
    return this.exclusive(async () => { this.ownerOnly(by, 'cancelTurn', id); return this.cancelOneTurn(id); });
  }
  private cancelOneTurn(id: string): Promise<TurnCancelResult & { wakePending?: true; drainError?: unknown }> {
    return cancelOneTurnInHost({
      ledger: this.ledger, core: this.core, commitKeyless: cmd => this.commitKeyless(cmd),
      valueOf, settleChain: r => this.settleChain(r), process: () => this.process(),
    }, id);
  }
  topology(deviceId: string): DeviceTopology { return deviceTopology(this.snapshot(), deviceId); }
  freezeForSwitch(deviceId: string, expectedRevision: number): Promise<DeviceTopology> {
    return this.exclusive(async () => freezeDeviceForSwitch({ write: apply => this.write(apply), topology: id => this.topology(id) }, deviceId, expectedRevision));
  }
  drainForSwitch(deviceId: string, { cancel = false }: { cancel?: boolean } = {}): Promise<SwitchWork> {
    return this.exclusive(() => drainDeviceForSwitch({
      ledger: this.ledger, write: apply => this.write(apply), cancelOneTurn: id => this.cancelOneTurn(id), process: () => this.process(),
    }, deviceId, cancel));
  }
  exportForSwitch(devices: { deviceId: string; expectedRevision: number }[], exportedAt = this.now()): Promise<SwitchExport> {
    return this.exclusive(async () => exportDomainForSwitch({ ledger: this.ledger, snapshot: () => this.snapshot() }, devices, exportedAt));
  }
  commitSwitch(deviceId: string, expectedRevision: number, receipt: string): Promise<DeviceTopology> {
    return this.exclusive(async () => commitDomainSwitch({ ledger: this.ledger, snapshot: () => this.snapshot(), topology: id => this.topology(id) }, deviceId, expectedRevision, receipt));
  }
  abortSwitch(deviceId: string, expectedRevision: number): Promise<DeviceTopology & { wakePending?: true; drainError?: unknown }> {
    return this.exclusive(() => abortDeviceSwitch({ ledger: this.ledger, topology: id => this.topology(id), process: () => this.process() }, deviceId, expectedRevision));
  }
  retain(input: RetentionInput): Promise<RetentionResult> {
    return this.exclusive(async () => retainInLedger(this.ledger, input, { contextTurnLimit: this.contextTurnLimit, handoff: this.handoff }));
  }
  recover(): Promise<void> {
    return this.exclusive(async () => {
      this.write((s, rows) => {
        for (const row of Object.values(stateOf(s.application).channel?.deliveries ?? {})) recoverDelivery(row);
        this.sync(s, rows);
      });
      try { await this.core.recover(); } finally { await this.process(); }
    });
  }
  private schedulerFacts(s: LedgerState, thread: Thread): ThreadRuntimeFacts {
    return computeSchedulerFacts({ options: this.options, models: () => this.models(), now: this.now, deviceConcurrency: this.deviceConcurrency, approvals: () => this.approvals }, s, thread);
  }
  private mayFreeze(s: LedgerState, state: CollaborationState, turn: Turn): boolean {
    return canFreezeTurn({ options: this.options, models: () => this.models(), now: this.now, deviceConcurrency: this.deviceConcurrency }, s, state, turn);
  }
  private observeThreadTerminal(s: LedgerState, state: CollaborationState, turn: Turn, now: number): void {
    observeTurnTerminal({ options: this.options, models: () => this.models() }, s, state, turn, now);
  }
  private refreshApprovals(): Promise<void> {
    return refreshInflightApprovals({ server: this.server, ledger: this.ledger, setApprovals: next => { this.approvals = next; } });
  }
  private refreshQuota(): Promise<void> {
    return refreshProviderQuota({ runtime: this.options.runtime, now: this.now, snapshot: () => this.snapshot(), models: () => this.models(), write: apply => this.write(apply) });
  }
  private pinThreadSessions(): void {
    pinBotThreadSessions({ runtime: this.options.runtime, ledger: this.ledger, ownerId: this.owner.id, watch: this.watch, sessionPins: this.sessionPins, schedulerFacts: (l, t) => this.schedulerFacts(l, t) });
  }
  private sync(s: LedgerState, rows: ApplicationRows, injected?: InjectedHistory): boolean {
    return syncCollaborationLedger({
      ledger: this.ledger, options: this.options, ownerId: this.owner.id, historyTimeoutMs: this.historyTimeoutMs,
      contextMaxBytes: this.contextMaxBytes, contextTurnLimit: this.contextTurnLimit, handoff: this.handoff, dreaming: this.dreaming,
      instructionMaxBytes: this.instructionMaxBytes, deviceConcurrency: this.deviceConcurrency, timers: this.timers, coalesce: this.coalesce,
      watch: this.watch, unread: this.unread, pendingTurnCancels: this.pendingTurnCancels, approvals: () => this.approvals,
      now: this.now, models: () => this.models(), offer: () => this.offer, rootBudget: () => this.rootBudget, watchContext: () => this.watchContext(),
      providersFor: (l, st, id, now, limit) => this.providersFor(l, st, id, now, limit), schedulerFacts: (l, t) => this.schedulerFacts(l, t),
      mayFreeze: (l, st, turn) => this.mayFreeze(l, st, turn), observeThreadTerminal: (l, st, turn, now) => this.observeThreadTerminal(l, st, turn, now),
      hasTasksGet: !!this.server.tasks.get,
    }, s, rows, injected);
  }
  private flushReplies(): Promise<void> {
    return flushDelegationReplies({ server: this.server, ledger: this.ledger, snapshot: () => this.snapshot(), now: this.now, write: apply => this.write(apply), timers: this.timers, rootBudget: () => this.rootBudget });
  }
  private flushCards(): void {
    flushCardRuns({
      ledger: this.ledger, runs: this.runs, connector: this.options.connector, connectorStartTimeoutMs: this.connectorStartTimeoutMs,
      watch: this.watch, isClosed: () => this.closed, now: this.now, offer: () => this.offer, snapshot: () => this.snapshot(),
      write: apply => this.write(apply), exclusive: work => this.exclusive(work), deliverPort: (s, id) => this.deliverPort(s, id),
      watchContext: () => this.watchContext(), process: () => this.process(),
    }, card => this.startCard(card));
  }
  private reapRuns(): void { reapCardRuns({ runs: this.runs, snapshot: () => this.snapshot() }); }
  private startCard(card: CardStart): void {
    startCardRun({
      ledger: this.ledger, runs: this.runs, connector: this.options.connector, connectorStartTimeoutMs: this.connectorStartTimeoutMs,
      watch: this.watch, isClosed: () => this.closed, now: this.now, offer: () => this.offer, snapshot: () => this.snapshot(),
      write: apply => this.write(apply), exclusive: work => this.exclusive(work), deliverPort: (s, id) => this.deliverPort(s, id),
      watchContext: () => this.watchContext(), process: () => this.process(),
    }, card);
  }
  settleCard(cardId: string, outcome: CardSettle): Promise<CardSettleResult> {
    return this.exclusive(() => settleCardInHost({ now: this.now, write: apply => this.write(apply), process: () => this.process() }, cardId, outcome));
  }
  async cancelCard(cardId: string, ...by: PrincipalArg): Promise<void> {
    await this.exclusive(async () => { this.ownerOnly(by, 'cancelCard', cardId); this.commitKeyless({ kind: 'cancel_card', cardId }); this.reapRuns(); await this.process(); });
  }
  private flushWatchChecks(): Promise<void> {
    return flushPendingWatchChecks({ watch: this.watch, snapshot: () => this.snapshot(), write: apply => this.write(apply), watchContext: () => this.watchContext(), now: this.now, deliverPort: (s, id) => this.deliverPort(s, id) });
  }
  private flushDeliveries(): Promise<void> {
    return flushChannelDeliveries({ channel: this.options.channel, deliveryTimeoutMs: this.deliveryTimeoutMs, now: this.now, snapshot: () => this.snapshot(), write: apply => this.write(apply) });
  }
  private async syncWithHistory(): Promise<boolean> { const injected = await this.readHistory(); return this.write((s, rows) => this.sync(s, rows, injected)); }
  private readHistory(): Promise<InjectedHistory | undefined> {
    return readInjectedHistory({ options: this.options, ledger: this.ledger, historyTimeoutMs: this.historyTimeoutMs, unread: this.unread, mayFreeze: (s, st, turn) => this.mayFreeze(s, st, turn) });
  }
  private async process(): Promise<void> { try { await this.pass(); } finally { this.armTimer(); } }
  private pass(): Promise<void> {
    return runHostPass({
      server: this.server, ledger: this.ledger, core: this.core, unread: this.unread, intentFailures: this.intentFailures,
      now: this.now, snapshot: () => this.snapshot(), refreshQuota: () => this.refreshQuota(),
      deliverCancels: () => this.deliverCancels(), deliverTurnCancels: () => this.deliverTurnCancels(),
      syncWithHistory: () => this.syncWithHistory(), pinThreadSessions: () => this.pinThreadSessions(),
      refreshApprovals: () => this.refreshApprovals(), reportIntentFailures: () => this.reportIntentFailures(),
      refreshDevices: () => this.refreshDevices(), flushCards: () => this.flushCards(),
      flushWatchChecks: () => this.flushWatchChecks(), flushReplies: () => this.flushReplies(),
      flushDeliveries: () => this.flushDeliveries(), mayFreeze: (s, st, turn) => this.mayFreeze(s, st, turn),
    });
  }
  private armTimer(): void {
    clearTimeout(this.timer);
    if (!this.closed && !this.snapshot().switchExport) {
      const due = computeNextTimerDue({
        ledger: this.ledger, options: this.options, ownerId: this.owner.id, timers: this.timers,
        watch: this.watch, unread: this.unread, now: this.now,
        schedulerFacts: (l, t) => this.schedulerFacts(l, t), hasTasksGet: !!this.server.tasks.get,
      });
      if (due.length) {
        this.timer = setTimeout(() => { void this.drain().catch(() => {}); }, Math.max(1, Math.min(60_000, Math.min(...due) - this.now())));
        this.timer.unref?.();
      }
    }
  }
  private refreshDevices(): Promise<void> { return refreshDelegationDevices({ server: this.server, snapshot: () => this.snapshot(), write: apply => this.write(apply) }); }
  /** A running card stays running in the ledger; the next Host ends it as `restart`. Its start signal aborts here. */
  async close(): Promise<void> {
    this.closed = true; clearTimeout(this.timer); await this.chain; clearTimeout(this.timer);
    for (const controller of this.runs.values()) controller.abort(new Error('Bot Host is closed'));
    this.runs.clear();
    await this.core.close();
  }
}
