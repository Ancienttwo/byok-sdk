import { createHash, randomUUID } from 'node:crypto';
import { inactive } from './rules/team.js';
import { buildHandoffPack, PROVIDER_ENUM_MAX, type HandoffPackBudgets, type UpdateRoutineAction } from '@byok-sdk/protocol';
import type { ByokServer, CreateByokServerOptions, DueWake } from '@byok-sdk/server';
import { enqueue, HostExecutionCore, WakeDispatchError, settle, type ExecutionServer, type HostOptions, type Intent, type IntentInput, type OutcomeTransaction,
  type MessageTransaction } from '@byok-sdk/server/execution-core';
import type { HostJobHandler, Routine } from '@byok-sdk/server/execution-core';
import { HostLedger, type Conclusion } from '@byok-sdk/server/execution-core';
import { canonical, hash, isOccurrenceIntentKey, project, setLifecycle, time, type ApplicationRows, type ExecutionTemplate, type Json, type LedgerState } from '@byok-sdk/server/execution-core';
import { turnForIntent } from './rules/turn.js';
import { withHostInstruction } from './rules/context.js';
import { intentFor, intentKeyFor, stateOf, type CollaborationState, type MessageRef, type Thread, type ThreadCleanupIntent, type Turn } from './model.js';
import { BOT_ACTIVE_THREADS_MAX, isMainThread, mainThreadId, ownerThreadId, routineThreadId, threadOf, threadStatus, type ThreadOverviewMeta, type ThreadRuntimeFacts, type ThreadStatus } from './rules/threads.js';
import { autoCloseIdleThreads, completeThreadCleanup, readyThreadCleanups, settleThreadCleanups } from './rules/thread-actions.js';
import { consumeRootReports, defaultReportSummary, flushThreadReports, latestThreadReport, recordThreadTurnReport } from './rules/mailbox.js';
import { threadFacts } from './thread-status.js';
import { checkLedgerWouldDo } from './ledger-compatibility.js';
import { backgroundThread, contextTurns, DEFAULT_HANDOFF_BUDGETS, outcomeOffer, outcomeSchema, SYSTEM_PROMPT, type CheckedOffer, type ContextTurn,
  type DraftChoices, type OutcomeOffer } from './schema.js';
import { DEFAULT_CANCEL_GRACE_MS, DEFAULT_INSTRUCTION_MAX_BYTES,
  intentRows, minimumInstructionBytes, observeDevices, REPLY_UNCERTAIN_AFTER_MS, rootBudgetPolicy, settleDelegations, type DelegationTimers,
  type RootBudgetPolicy } from './delegation.js';
import { delegationCancelAnswer, hostIntentCancelAnswer, HostIntentError, turnCancelAnswer, type DelegationCancelResult, type IntentCancelResult,
  type TurnCancelResult } from './rules/delegation.js';
import { cardRunning, checkReply, collaborationDue, CONNECTOR_OUTCOME_UNKNOWN, endCardRun, replyCheckDue, reportCardDecisions, settleCardCall, settleCardRun,
  commandBots, type Command, type CommandPorts, type KeylessCommand, type ReplyCheck } from './rules/commands.js';
import type { CommandRecord } from './rules/commit.js';
import { recordAskUser } from './rules/outcome.js';
import type { OutcomePorts } from './rules/outcome.js';
import { hostMessageDisposition, type MessageDisposition } from './rules/message.js';
import { claimCardRuns, CommitConflict, commitInLedger, commitInRows, retainInLedger, supersedeWaitingRoutine, syncTurnInLedger, terminalFailure, writeLedger, type CardConnector, type CardStart, type CommitResult } from './commit.js';
import type { CardSettle, CardSettleResult } from './rules/cards.js';
import type { RetentionInput, RetentionResult } from './retention.js';
import { BOT_DREAM, BOT_ROUTINE, botRoutines, endable, owned, routineCalendar, routineTurn,
  ownerRoutineUpdate, updateDefinition, type BotRoutineInput, type RoutineSummary } from './routines.js';
import { checkDreamInstruction, dreamPolicy, dreamReads, dreamYield, nextDreamAt, reconcileDreamRoutines, recordDream, syncDreams, type DreamPolicy, type DreamingOptions } from './dream.js';
import { DEFAULT_AUTONOMY, autonomyOf, wouldDoRows, type Autonomy, type WouldDo } from './rules/autonomy.js';
import { botOutcomePorts, IntentOutcomeError, outcomeFailure, routeTerminal, runHostIntentHandler, syncHead, syncTail } from './adapter-steps.js';
import { DEVICE_CONCURRENCY, admitDeviceSlot } from './rules/priority.js';
import { capacityHold, dispatchRow, executorTurn, threadHead } from './thread-scheduling.js';

import { addBot, applyManagement, applyModels, composeBotExecution, updateBot, writeSnapshotBot } from './team.js';
import { botCompactVeto, K8_FORMAT } from './compaction.js';
import { teamSnapshot, TeamModeError, type TeamSnapshot } from './rules/team.js';
import { advanceRoomsAndTurns, memberMentions, roomMessageProjection, roomMessages, type MemberMentions, type Mentions, type RoomMessage } from './rooms.js';
import type { RoomFields } from '@byok-sdk/protocol';

import { HISTORY_MAX_BYTES, HISTORY_MAX_ITEMS } from './rules/history.js';
import { flushHomes, type HomeServer } from './home-projections.js';
import { admitBot, admitDevice, botDeviceRefusal, checkTopology, DeviceModeError, deviceRefusal, deviceTopology, homeSent, switchDrained, switchStep, switchWork,
  type DeviceTopology,
  type SwitchWork } from './topology.js';
import { checkSwitchRecords, refuseExported, sealLedger, switchContent } from './switch.js';
import { sealSwitchExport, SwitchExportError, type SwitchExport, type SwitchHeader } from './migration.js';
import { admitUserInput, coalescePolicy, type CoalescePolicy, type InputFields } from './coalesce.js';
import { classifyInbound, inboundKey, isOwner, verified, type ChannelOptions, type Conversation, type InboundClass, type InboundMessage, type Principal, type PrincipalArg } from './channel.js';
import { acceptDeliveryEcho, readbackDelivery, recoverDelivery, settleDelivery, startDelivery, unknownDelivery } from './delivery.js';
import { supersededDeliveryIds } from './delivery-superseded.js';
import { cleanReplyTokens, deliveryRoute, echoCandidates, enablePush, promoteStaged, queueDelivery, queueNeedsYouNotice, refuseRoute,
  rememberFilteredInbound, rememberInbound, resendUnknown, revokePush } from './delivery-routing.js';
import { inboundDispositionsOf } from './inbound.js';
import { settleWatchCardInLedger, watchContext, watchOptions, type WatchOptions } from './watches.js';
import { liveWatches, materializeWatchTurns, recordWatchHits, settleWatchCheck, type Watch, type WatchContext, type WatchesState } from './rules/watches.js';
import { SYSTEM_PROMPT_MAX } from './rules/schema.js';
import type { WatchInboxHit } from '@byok-sdk/protocol/watch';
import type { DaemonConfig, DaemonOfferOptions } from '@byok-sdk/client';
import { accountOf, assignThreadProviders, availableProviderModels, availableProviders, clearQuotaFailure, coordinatorAccounts, dueQuotaReads, markQuotaFailure,
  providerExhaustion, quotaDue, recordQuotaRead, resolveTurnExecution, threadChoices, validateProviderConfiguration, type BotExecutionTemplate, type BotRuntimeAccess,
  type ProviderConfiguration } from './providers.js';
import type { InboundDisposition } from './rules/inbound.js';
export interface BotOptions {
  botId: string; execution: BotExecutionTemplate; now?: () => number;
  /** Owner principal id (#552 R2). Default `owner`. Only the human principal with this id passes the owner checks. */
  owner?: string;
  /** Optional Host IM outbox. Push stays off until an owner enables a route. */
  channel?: ChannelOptions;
  /**
   * Host-owned model templates. New Bots stay on the selected template's device. Construction and `setModels` apply each
   * template by model name to every unarchived Bot. A Bot whose model has none keeps its Turns blocked (`Unavailable model`).
   */
  models?: Record<string, BotExecutionTemplate>;
  /** Initial provider configuration. The ledger owns subsequent edits. */
  providers?: ProviderConfiguration;
  /** Device runtime capabilities, K8 Turn admission and daemon controls. */
  runtime?: BotRuntimeAccess;
  /** Local resource folders granted to reader Turns of this Bot. */
  resourceFolders?: (botId: string) => NonNullable<DaemonOfferOptions['resourceFolders']>;
  /**
   * The connector of confirmed cards (ADR-058 D4). The Host claims each card's one `start` in the ledger before it calls it,
   * outside the Host queue, so a long effect never holds the pass. `start` returns once the connector has taken the card over;
   * a throw means it did not, and the card fails with that error. The connector reports the end of the effect with
   * `settleCard`. `signal` aborts when the start outlasts `connectorStartTimeoutMs`, the owner cancels the card, its run
   * deadline passes, or the Host closes; each of these ends the card with `CONNECTOR_OUTCOME_UNKNOWN`. The optional
   * synchronous `validateDraft` runs in the Turn's outcome transaction after the frozen schema check. Its returned
   * reason rejects the action before staging and goes to the Bot's next Turn in the same thread.
   */
  connector: CardConnector & Pick<OutcomePorts, 'validateDraft'>;
  /** How long `start` may take before the card ends as `start_timeout`. Default 5_000. */
  connectorStartTimeoutMs?: number;
  contextMaxBytes?: number;
  contextTurnLimit?: number;
  /**
   * Bytes of the Bot history in a ContextPack. Default: `DEFAULT_HANDOFF_BUDGETS`. Construction checks it against an empty
   * pack only, so a `totalBytes` that cannot hold the digits of the turn count throws `RangeError` at sync.
   */
  handoff?: HandoffPackBudgets;
  /** UTF-8 bound of a whole bot_request or bot_reply instruction. Construction refuses a value below the proven minimum. */
  instructionMaxBytes?: number;
  /** A cancel with no terminal after this time shows `uncertain` (§8.3). */
  cancelGraceMs?: number;
  /** A claimed chain Turn, or a reply check, with no verdict after this time shows `uncertain` (§8.3). */
  uncertainAfterMs?: number;
  /**
   * Merge consecutive user inputs to a busy Bot into one Turn before K4 enqueue (#551). Absent means off.
   * Defaults: windowMs 10_000, maxItems 8, maxBytes 8192. Construction refuses a value outside
   * windowMs 1000 to 60_000, maxItems 2 to 16, or maxBytes 1024 to contextMaxBytes / 4.
   */
  coalesce?: Partial<CoalescePolicy>;
  /**
   * Handlers for the Host's own K4 Host job routines. They share the core with Bot routines,
   * so their rules use the same calendar: a `RoutineSchedule` whose `tz` is the definition time zone.
   */
  hostJobs?: Readonly<Record<string, HostJobHandler>>;
  /**
   * Handlers of the Host's own K4 intents (#882), by name. `enqueueHostIntent` stores the name with the intent.
   * At a `task.complete` terminal, the handler runs synchronously in the terminal transaction with the result document.
   * An intent whose execution has `messageEgress` also needs a handler of the same name in `hostIntentMessages`.
   */
  hostIntents?: Readonly<Record<string, HostIntentHandler>>;
  /**
   * Agent message handlers of Host intents (#1356), by the `hostIntents` name. The handler runs synchronously in the K4
   * message transaction and decides the message. K8 records an accepted message without its body and does not deliver it.
   * A Host intent whose name has no message handler refuses its messages with `binding_mismatch`.
   */
  hostIntentMessages?: Readonly<Record<string, HostIntentMessageHandler>>;
  /**
   * Dreaming (#1475). Absent: on, one dream per Bot per day that had a completed Turn, at 03:00 local time, on the Bot's own model.
   * `false`: off for the whole Host, and open dream routines end. See the README for the cost.
   */
  dreaming?: DreamingOptions | false;
  /** Passed to the K4 core. Default 100. */
  reconcileMs?: number;
  /** Passed to the K4 core: a coalesced hint after a commit that wrote the outbox. */
  onOutbox?: HostOptions['onOutbox'];
  /**
   * External history authority (#739 Q4). Absent: the ContextPack reads this ledger's Turns.
   * Present: before a Bot Turn freezes its offer, the Host reads the Bot's earlier history here, oldest first,
   * in the ContextPack row shape. The rows replace the stored Turns in that ContextPack and are not stored;
   * the Turn keeps only their hash. Cards, questions and rejected actions stay Host state. Room seats read `roomHistory`.
   * A read that throws, returns another shape or is still open after `historyTimeoutMs` leaves the Turn queued, and the timer
   * tries again. ADR-057 D4: each read names a thread, and every row must carry that `threadId`, or the whole read is refused.
   * The first Turn of a `bot` thread also reads its parent thread as background. A dream (#1475) reads here too, with
   * `threadId: null` for every thread of its Bot and `turnId` set to the dream's intent key. A failed read skips that day.
   */
  history?: (input: { botId: string; threadId: string | null; turnId: string }) => Promise<readonly ContextTurn[]>;
  /**
   * External room history authority (#883). Absent: a seat ContextPack reads the room messages of this ledger.
   * Present: before a seat Turn freezes its offer, the Host reads here the room messages that the seat's Bot can see,
   * oldest first. The authority selects them for that Bot. The rows replace `room.messages` in that ContextPack and are
   * not stored; the seat Turn keeps only their hash. `room.messages` is still written, for the request text and mentions.
   * A read that throws, returns another shape or is still open after `historyTimeoutMs` or at the seat deadline leaves the seat
   * queued, and the timer tries again until the seat deadline.
   */
  roomHistory?: (input: { roomId: string; botId: string; turnId: string }) => Promise<readonly RoomMessage[]>;
  /**
   * How long a `history` or `roomHistory` read may stay open before it counts as failed. The reads run one after another
   * in the Host queue, so this bounds how long a stalled authority holds it. The read is not aborted. Default 10_000.
   */
  historyTimeoutMs?: number;
  /**
   * External team authority (#739 Q4c). Absent: this Host creates the Main Bot (Captain) and owns its local team.
   * `external`: the constructor creates no Bot. `applyTeam` writes the authority's Bot snapshots, and
   * `setMainBot` refuses with `external_team`. The mode is stored
   * in the ledger, so a ledger cannot change its mode at a restart.
   */
  team?: 'external';
  /**
   * Host persona mode (#879), only with `team: 'external'`. The Host projects each Bot's Agent home itself. A snapshot
   * Bot carries the Host's `profileRevision`, which becomes its agentRef revision, and K8 queues no persona projection.
   * The Host reports an applied revision with `personaReady`. `retryPersona` refuses with `external_persona`.
   * The ledger stores the mode, so a restart cannot change it.
   */
  persona?: 'external';
  /**
   * External rooms mode (#1321), only with `team: 'external'`. Each team snapshot carries the authority's whole room list,
   * and a room that it no longer lists is archived for good. `createRoom`, `updateRoom`, `setMemberMentions` and the Main Bot's
   * `create_room` and `update_room` refuse with `external_rooms`. The ledger stores the mode, so a restart cannot change it.
   */
  rooms?: 'external';
  /**
   * Outcome offer (#881): allowlists of actions by Turn kind, the IANA time zones of routine actions, and the
   * `confirmable_action` branches. Each field only narrows the default. It applies to Turns frozen after construction,
   * until `setOffer` replaces it.
   */
  outcome?: OutcomeOffer;
  /**
   * Per-Bot draft enum choices (ADR-058 D2). When a Turn's outcome schema freezes, the Host reads the choices of the Turn's
   * Bot, and each named top-level draft property takes the given values in place of its static `enum` in that frozen
   * schema only, for example a browser draft's `basedOn`: the Bot session's latest observation id and `fresh`. Synchronous,
   * inside the pass's write transaction. A choice that names an action the offer lacks or a property its draft does not
   * declare as a string enum, an empty, over-long or duplicate list, or a throw fails the pass, and `drain()` rejects.
   * Absent: every draft keeps its static enums.
   */
  draftChoices?: (botId: string) => DraftChoices;
  /**
   * Watches (ADR-059), for a Topology L Host bound to a watch Worker. Absent: no watch section, guidance or `watch_*` branch,
   * and `recordWatchHits` refuses. Construction checks the catalog and that the `watch_*` branches fit the outcome budget at
   * the Bot limit.
   */
  watches?: WatchOptions;
  /**
   * The concurrent task limit of each device (#1229 item 1), as the daemon's `maxConcurrentTasks`. Default 16.
   * The Host leaves one slot free for main-thread work; submitted work is never cancelled to make room.
   */
  deviceConcurrency?: number;
  /**
   * User-adjustable per-root execution duration and cost budget (ADR-041 §6.2).
   * Defaults to `maxDurationMs = 2 * 60 * 60 * 1000` (2 hours) and no `maxCost` cap.
   */
  rootBudget?: RootBudgetPolicy;
}
/** Synchronous. A throw or a thenable leaves the intent open, and `drain()` rejects. */
export type HostIntentHandler = (document: unknown, transaction: OutcomeTransaction) => void;
/** Synchronous. A throw rolls the message transaction back, and a thenable or another result throws. */
export type HostIntentMessageHandler = (input: AgentMessageInput, transaction: MessageTransaction) => MessageDisposition;
/**
 * The cancel answer of a Host intent (K8 `IntentCancelResult`). `conclusion` is optional: an in-flight intent awaits its
 * terminal, and an unsubmitted intent may await a successful drain after a `drainError` or `wakePending` result.
 */
export type HostIntentCancelResult = IntentCancelResult<Conclusion> & { wakePending?: true; drainError?: unknown };
function hostIntent(state: CollaborationState, key: string): { handler: string } | undefined {
  return state.hostIntents && Object.hasOwn(state.hostIntents, key) ? state.hostIntents[key] : undefined;
}
/** The open K4 intent of `key`. Refuses an unknown or settled key. */
function openIntent(intents: LedgerState['intents'], key: string): Intent {
  const intent = intents[hash(key)];
  if (!intent) throw new HostIntentError(key, 'unknown_intent', `Unknown intent: ${key}`);
  if (intent.conclusion) throw new HostIntentError(key, 'already_settled', `Intent already settled: ${key}`);
  return intent;
}
/** Phase 1 of a history-mode sync: the injected rows of each Turn that can freeze its offer next, by Turn id. */
interface InjectedHistory {
  turns: ReadonlyMap<string, { rows: ContextTurn[]; background?: ContextTurn[]; digest: string }>;
  rooms: ReadonlyMap<string, { rows: RoomMessage[]; digest: string }>;
  dreams: ReadonlyMap<string, readonly ContextTurn[] | null>;
}
/** Reply readback port (§3.3). The Host acceptance record stays the body authority. */
export type MessageServer = { tasks: Partial<Pick<ByokServer['tasks'], 'agentMessage' | 'get'>> };
export type AgentMessageInput = Parameters<NonNullable<CreateByokServerOptions['agentMessage']>['consume']>[0];

/** A history read still open after `ms` counts as a failed read, so a stalled authority cannot hold the Host queue. */
function bounded<T>(read: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('History read timed out')), Math.max(0, ms)); });
  return Promise.race([read, late]).finally(() => clearTimeout(timer));
}
/** A Turn that has no offer yet and can freeze one: not concluded, failed or held, and its Bot is active with its profile applied. */
function awaitsOffer(ledger: LedgerState, state: CollaborationState, turn: Turn): boolean {
  const bot = state.team.bots[turn.botId];
  return !turn.conclusion && !turn.held && !intentFor(ledger, turn.id) && turn.status !== 'failed' && !!bot && !inactive(bot) && bot.readyRevision === bot.revision;
}
/** #957: a new owner command refuses while a device it would create work on is frozen or owned by H (`commandBots`). */
function admitCommand(state: CollaborationState, command: Command): void {
  for (const botId of commandBots(state, command)) admitBot(state, botId);
}
/** The value of an accepted disposition. Keyless commands refuse by throwing, so they always accept. */
function valueOf<T>(result: CommitResult): T {
  if (result.disposition.outcome !== 'accepted') throw new Error('Unexpected refused command');
  return result.disposition.value as T;
}
/** The Turn or round id of an input command. These commands never refuse; they throw. */
function turnOf(result: CommitResult): string {
  if (result.disposition.outcome !== 'accepted' || typeof result.disposition.value !== 'string') throw new Error('Input command has no Turn id');
  return result.disposition.value;
}
/** A state with `BOT_WATCH_MAX` live watches of `botId`: the largest `watch_*` enums, for the construction budget check. */
function watchBudgetState(botId: string): CollaborationState {
  const rows: WatchesState['rows'] = {};
  for (let i = 0; i < 8; i += 1) {
    const id = hash(['watch-budget', i]);
    rows[id] = { id, botId, threadId: id, version: 1, state: 'active', createdAt: 0, config: undefined as never };
  }
  return { ...stateOf({}), watches: { rows, hits: {}, checks: {}, cursors: {} } };
}
/** Picks the immutable mailbox report summary text for a concluded executor Turn (ADR-057 D6). */
function executorReportSummary(s: LedgerState, state: CollaborationState, turn: Turn, status: ThreadStatus): string {
  const intent = intentFor(s, turn.id);
  const envelope = intent ? s.executions[intent.taskId]?.terminal?.envelope : undefined;
  if (envelope?.type === 'task.complete') {
    const finalMessage = 'finalMessage' in envelope.payload && typeof envelope.payload.finalMessage === 'string' ? envelope.payload.finalMessage : undefined;
    const summary = 'summary' in envelope.payload && typeof envelope.payload.summary === 'string' ? envelope.payload.summary : undefined;
    const text = finalMessage ?? summary;
    if (text && text.trim()) return text;
  } else if (envelope?.type === 'task.fail' && 'reason' in envelope.payload && typeof envelope.payload.reason === 'string' && envelope.payload.reason.trim()) {
    return envelope.payload.reason;
  }
  const reply = intent ? state.replies[intent.taskId]?.body : undefined;
  if (reply && reply.trim()) return reply;
  if (status.reason?.kind === 'question') {
    const q = state.questions[status.reason.questionId];
    if (q?.value.question.trim()) return q.value.question;
  }
  if (status.reason?.kind === 'card') {
    const c = state.cards[status.reason.cardId];
    if (c?.action.summary.trim()) return c.action.summary;
  }
  return defaultReportSummary(status);
}
function inputCommandId(key: string, threadId: string): string {
  return hash(['input', threadId, key]);
}
/** A synthetic executor Turn for checking `confirmable_action` and `watch_*` schemas at construction and `setOffer`. */
function executorBudgetTurn(botId: string): Turn {
  return { id: 'check', root: 'check', botId, threadId: ownerThreadId(botId, 'check'), source: 'user', request: 'check', hop: 0, status: 'queued', authority: 'owner' };
}
/** The local K8 Host. Use one instance per ledger tenant. */
export class BotCollaboration {
  readonly core: HostExecutionCore;
  private chain: Promise<unknown> = Promise.resolve();
  private timer?: ReturnType<typeof setTimeout>;
  private closed = false;
  private passQueued = false;
  private readonly now: () => number;
  private readonly connectorStartTimeoutMs: number;
  /** The card runs this Host started, by card id. A running card that is not here started before a restart. */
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
  /** User-adjustable per-root duration/cost budget (ADR-041 §6.2). */
  private rootBudget: RootBudgetPolicy;
  private readonly coalesce?: CoalescePolicy;
  /** The current outcome offer. Turns frozen before keep their schema; card claims read the current one. */
  private offer: CheckedOffer;
  private readonly watch?: WatchOptions;
  /** The default principal of the owner APIs: the caller that the Host authenticated as the owner. */
  private readonly owner: Principal;
  /** History mode: Turns whose history read failed in this pass. The timer reads them again. */
  private unread = new Set<string>();
  private readonly hostIntentHandlers: ReadonlyMap<string, HostIntentHandler>;
  private readonly hostIntentMessageHandlers: ReadonlyMap<string, HostIntentMessageHandler>;
  /** Terminals that could not apply in the current K4 drain, by intent key. K4 also drains from its own timer. */
  private readonly intentFailures = new Map<string, IntentOutcomeError>();
  /** The last audited reason of each refused key, so a stuck intent adds one audit row and not one per pass. */
  private readonly auditedFailures = new Map<string, string>();
  /** Queued unsubmitted Turn intents that `resolve_thread` asked the Host to cancel in K4. */
  private readonly pendingTurnCancels = new Set<string>();
  private readonly sessionPins = new Map<string, string>();
  private approvals = new Map<string, NonNullable<ThreadRuntimeFacts['toolApproval']>>();
  constructor(readonly server: ExecutionServer & HomeServer & MessageServer & Partial<Pick<ByokServer, 'machines'>>, readonly ledger: HostLedger, private readonly options: BotOptions) {
    if (!options.botId || options.execution.payload.agentRef.agentId !== options.botId) throw new Error('Select this Bot Agent');
    // #816: every compaction of this ledger must ask K8 first. #2286: the ledger's k8 row is the format of the K8 state.
    if (ledger.compactVeto !== botCompactVeto || ledger.formats.k8 !== K8_FORMAT) throw new Error('Open the Host ledger with botLedgerOptions');
    options = this.options = { ...options, execution: structuredClone(options.execution),
      ...(options.models === undefined ? {} : { models: structuredClone(options.models) }) };
    const persisted = ledger.snapshot(), state = stateOf(persisted.application), team = state.team;
    const configuration = state.providers?.configuration ?? options.providers;
    if (state.providers?.configuration === undefined && options.providers) {
      validateProviderConfiguration(options.providers, this.models(), options.runtime, botId => (Object.hasOwn(team.bots, botId) ? team.bots[botId]?.model : undefined));
    }
    checkLedgerWouldDo(ledger, state);
    // #957: the owner records are read before any pass. Each refusal reads them again in the transaction that would write.
    checkTopology(state);
    // #975: an uncommitted import refuses here, before the constructor's own write and before K4 starts.
    checkSwitchRecords(state);
    // The team mode is stored in the ledger. A restart cannot change it.
    if (options.team === 'external' ? !team.external && Object.keys(team.bots).length : team.external) {
      throw new Error(`This ledger has ${team.external ? 'an external' : 'a local'} team`);
    }
    if (options.persona !== undefined && (options.persona !== 'external' || options.team !== 'external')) {
      throw new Error("The Host persona mode needs team: 'external'");
    }
    if (team.external && !!team.external.persona !== (options.persona === 'external')) {
      throw new Error(`This ledger has ${team.external.persona ? 'Host' : 'K8'} persona projections`);
    }
    if (options.rooms !== undefined && (options.rooms !== 'external' || options.team !== 'external')) {
      throw new Error("The external rooms mode needs team: 'external'");
    }
    if (team.external && !!team.external.rooms !== (options.rooms === 'external')) {
      throw new Error(`This ledger has ${team.external.rooms ? 'external' : 'local'} rooms`);
    }
    this.hostIntentHandlers = new Map(Object.entries(options.hostIntents ?? {}));
    this.hostIntentMessageHandlers = new Map(Object.entries(options.hostIntentMessages ?? {}));
    for (const name of this.hostIntentMessageHandlers.keys()) {
      if (!this.hostIntentHandlers.has(name)) throw new Error(`A Host intent message handler needs the Host intent handler ${name}`);
    }
    for (const [key, { handler }] of Object.entries(stateOf(persisted.application).hostIntents ?? {})) {
      // A record whose intent K4 compacted is stale until the next pass. It needs no handler.
      const intent = persisted.intents[hash(key)];
      if (intent && intent.conclusion === undefined && !this.hostIntentHandlers.has(handler)) {
        throw new Error(`An open Host intent needs the handler ${handler}`);
      }
      if (intent && intent.conclusion === undefined && intent.execution.payload.messageEgress && !this.hostIntentMessageHandlers.has(handler)) {
        throw new Error(`An open Host intent needs the message handler ${handler}`);
      }
    }
    this.owner = { id: options.owner ?? 'owner', kind: 'human' };
    if (!verified(this.owner)) throw new Error('Invalid owner principal');
    this.now = () => time((options.now ?? Date.now)());
    this.connectorStartTimeoutMs = time(options.connectorStartTimeoutMs ?? 5_000);
    if (this.connectorStartTimeoutMs < 1 || this.connectorStartTimeoutMs > 2_147_483_647) throw new Error('Invalid connector start timeout');
    this.deliveryTimeoutMs = time(options.channel?.sendTimeoutMs ?? 15_000);
    if (this.deliveryTimeoutMs < 1 || this.deliveryTimeoutMs > 2_147_483_647) throw new Error('Invalid delivery timeout');
    this.historyTimeoutMs = time(options.historyTimeoutMs ?? 10_000);
    if (this.historyTimeoutMs < 1 || this.historyTimeoutMs > 2_147_483_647) throw new Error('Invalid history timeout');
    this.contextMaxBytes = time(options.contextMaxBytes ?? HISTORY_MAX_BYTES);
    this.contextTurnLimit = time(options.contextTurnLimit ?? HISTORY_MAX_ITEMS);
    if (this.contextMaxBytes < 1 || this.contextTurnLimit < 1) throw new Error('Invalid ContextPack limits');
    this.handoff = options.handoff ?? DEFAULT_HANDOFF_BUDGETS;
    buildHandoffPack([], this.handoff);
    if (options.coalesce) this.coalesce = coalescePolicy(options.coalesce, this.contextMaxBytes);
    if (options.watches) this.watch = watchOptions(options.watches);
    this.offer = this.checkedOffer(options.outcome ?? {});
    this.instructionMaxBytes = time(options.instructionMaxBytes ?? DEFAULT_INSTRUCTION_MAX_BYTES);
    // A narrowed prompt (#881) keeps a subset of the SYSTEM_PROMPT sentences, so this minimum bounds it too. A Host with
    // watches adds the watch guidance (ADR-059 D9), so its longest prompt is SYSTEM_PROMPT_MAX.
    const promptBound = this.watch ? SYSTEM_PROMPT_MAX : SYSTEM_PROMPT;
    const minimum = minimumInstructionBytes(promptBound);
    if (this.instructionMaxBytes < minimum) throw new Error(`instructionMaxBytes must be at least ${minimum}`);
    this.promptBound = promptBound;
    this.checkHostInstructions(this.models());
    this.dreaming = dreamPolicy(options.dreaming);
    if (this.dreaming) checkDreamInstruction(this.instructionMaxBytes);
    this.timers = { cancelGraceMs: time(options.cancelGraceMs ?? DEFAULT_CANCEL_GRACE_MS), uncertainAfterMs: time(options.uncertainAfterMs ?? REPLY_UNCERTAIN_AFTER_MS) };
    if (this.timers.cancelGraceMs < 1 || this.timers.uncertainAfterMs < 1) throw new Error('Invalid delegation timers');
    this.rootBudget = rootBudgetPolicy(options.rootBudget);
    this.deviceConcurrency = time(options.deviceConcurrency ?? DEVICE_CONCURRENCY);
    if (this.deviceConcurrency < 1) throw new Error('Invalid device concurrency');
    this.core = new HostExecutionCore(server, ledger, { now: this.now, reconcileMs: options.reconcileMs ?? 100, nextOccurrence: routineCalendar,
      // K8 owns only Turn and Host intents, so no K8 owner could settle an occurrence intent: L concludes a Host job result
      // with `execution` `failed` (#793 K5) and refuses `execution` routines (#954), as H does.
      hostJobExecution: 'fail', executionRoutines: 'refuse',
      ...(options.hostJobs ? { hostJobs: options.hostJobs } : {}), ...(options.onOutbox ? { onOutbox: options.onOutbox } : {}),
      occurrenceHooks: { [BOT_ROUTINE]: (run, tx) => {
        const state = stateOf(tx.application);
        // #957: a slot of a Bot whose device is frozen or owned by H throws, so K4 records neither the slot nor a Turn and the
        // SDK delivers the wake again later. After an abort the slot runs. From the export on (#975) every slot refuses, and
        // the new owner schedules the routine's wakes on its own SDK.
        admitBot(state, (run.input as BotRoutineInput).owner);
        refuseExported(state);
        this.commitCallback(state, tx.rows, run.occurrenceKey, { kind: 'occurrence', key: run.occurrenceKey },
          { publish: tx.publish, occurrence: () => routineTurn(state, run) });
      }, [BOT_DREAM]: (run, tx) => {
        const state = stateOf(tx.application);
        admitBot(state, (run.input as { owner: string }).owner);
        refuseExported(state);
        recordDream(state, run, this.now());
      } },
      applyMessage: (input, tx) => this.applyMessage(input, tx),
      applyOutcome: (document, tx) => this.applyOutcome(document, tx),
      // #2244: K4 settles intents in drains that K8 did not start (events, cancel probes, retry timers).
      onSettled: () => this.schedulePass(),
      // #957: K4 sends nothing to a device that is frozen or owned by H: not the timer drain, not a `bot.core` call.
      // #1229: the Host also reserves one slot of each device for main-thread work.
      admitSubmit: (intent, state) => !deviceRefusal(stateOf(state.application as LedgerState['application']), intent.execution.deviceId)
        && this.admitsThreadSubmit(intent, state) && this.admitsDeviceSlot(intent, state),
      // #2334: a dream that no device has claimed yields to user input of its Bot.
      yieldUnclaimed: (state, intent) => dreamYield(stateOf(state.application as LedgerState['application']), intent.key) });
    // An exported domain stays as it was exported (#975), also across a restart.
    if (!stateOf(persisted.application).switchExport) {
      try {
        ledger.transaction(s => {
          const state = stateOf(s.application);
          if (configuration) (state.providers ??= {}).configuration = structuredClone(configuration);
          if (options.team === 'external') {
            state.team.external ??= { revision: 0, ...(options.persona === 'external' ? { persona: true as const } : {}),
              ...(options.rooms === 'external' ? { rooms: true as const } : {}) };
          } else {
            // ADR-057 D1, D10: the first-run Main Bot is named Captain with a generic coordinator persona and its `main` thread.
            if (!state.team.bots[options.botId]) addBot(state, { id: options.botId, name: 'Captain', role: 'Coordinator',
              persona: "You are Captain, the owner's coordinator. Understand goals, talk through options, dispatch execution to threads or team Bots, and track progress.",
              model: Object.keys(this.models())[0]!, mainBot: true, archived: false, autonomy: DEFAULT_AUTONOMY,
              revision: options.execution.payload.agentRef.profileRevision, readyRevision: options.execution.payload.agentRef.profileRevision,
              execution: composeBotExecution(options.execution, {}) }, this.now());
          }
          // #1357: the stored templates become the Host's current ones. Frozen intents keep the execution they froze with.
          applyModels(state, this.models());
        });
      } catch (error) {
        this.closed = true;
        void this.core.close().catch(() => {});
        throw error;
      }
    }
  }
  private models(): Record<string, BotExecutionTemplate> { return this.options.models ?? { default: this.options.execution }; }
  /**
   * Each template's `instruction` is the Host's base instruction, which every frozen Bot Turn carries after the role prompt
   * (`withHostInstruction`). It must be text, and a Cross-Bot Turn with it must still fit `instructionMaxBytes`.
   */
  private checkHostInstructions(models: Readonly<Record<string, BotExecutionTemplate>>): void {
    for (const [name, template] of Object.entries(models)) {
      const { instruction } = template.payload;
      if (typeof instruction !== 'string') throw new Error(`The instruction of model ${name} must be text`);
      const minimum = minimumInstructionBytes(withHostInstruction(this.promptBound, instruction));
      if (this.instructionMaxBytes < minimum) {
        throw new Error(`The instruction of model ${name} needs instructionMaxBytes of at least ${minimum}`);
      }
    }
  }
  /**
   * Replaces the Host's model templates at run time (#1357), for example after a device key changed. Each unarchived Bot takes
   * the template of its model; a Turn frozen before keeps its execution. No profile revision, readiness or persona projection
   * changes. A Bot whose model is missing keeps its Turns blocked until a later call provides it. A template that fails the
   * toolset/skill merge, or model names that the outcome schema cannot take, refuse the call and change nothing.
   */
  setModels(models: Readonly<Record<string, BotExecutionTemplate>>): Promise<void> {
    return this.exclusive(async () => {
      const next = structuredClone(models);
      this.checkHostInstructions(next);
      const keys = Object.keys(next);
      // The model/provider names enter the coordinator schema, as at construction.
      outcomeSchema(this.options.botId, stateOf({}), undefined, keys, [], this.offer, undefined, undefined, undefined, keys.slice(0, PROVIDER_ENUM_MAX));
      this.write(s => applyModels(stateOf(s.application), next));
      this.options.models = next;
      await this.process();
    });
  }
  /** ADR-064 D3, D6: replace the stored App defaults and Bot overrides. */
  setProviderConfiguration(configuration: ProviderConfiguration, ...by: PrincipalArg): Promise<void> {
    return this.exclusive(async () => {
      this.ownerOnly(by, 'setProviderConfiguration', this.options.botId);
      const next = structuredClone(configuration);
      const team = this.snapshot().team;
      validateProviderConfiguration(next, this.models(), this.options.runtime, botId => (Object.hasOwn(team.bots, botId) ? team.bots[botId]?.model : undefined));
      this.write(s => { (stateOf(s.application).providers ??= {}).configuration = next; });
      await this.process();
    });
  }

  /** ADR-064 D5: clear a provider's runtime exhaustion mark on the named device. */
  clearProviderExhaustion(deviceId: string, provider: string, ...by: PrincipalArg): Promise<void> {
    return this.exclusive(async () => {
      this.ownerOnly(by, 'clearProviderExhaustion', provider);
      this.write(s => clearQuotaFailure(stateOf(s.application), deviceId, provider));
      await this.process();
    });
  }

  /** Supply this callback to the device's DaemonConfig for local-only offer options. */
  readonly resolveOfferOptions: NonNullable<DaemonConfig['resolveOfferOptions']> = ({ taskId, agentRef }) => {
    const ledger = this.ledger.snapshot(), state = stateOf(ledger.application);
    const intent = Object.values(ledger.intents).find(row => row.taskId === taskId);
    const turn = intent && turnForIntent(state.turns, intent.key);
    if (!intent || !turn || canonical(intent.execution.payload.agentRef) !== canonical(agentRef)) return undefined;
    const resourceFolders = executorTurn(turn) ? this.options.resourceFolders?.(turn.botId) : undefined;
    return resourceFolders?.length ? { resourceFolders } : undefined;
  };

  private providersFor(ledger: LedgerState, state: CollaborationState, botId: string, now = this.now(), limit = PROVIDER_ENUM_MAX) {
    return availableProviders(ledger, state, botId, this.models(), this.options.runtime, now,
      deviceId => deviceRefusal(state, deviceId) === undefined, limit);
  }

  /**
   * Replaces the Host's outcome offer at run time, for example when the Host gains or loses the backend of a confirmable
   * action. It applies to Turns frozen after it; a frozen schema never changes. A confirmed card claims its run deadline
   * from the current offer, so a card whose action the new offer lacks fails with no start. An offer that `outcomeOffer`
   * or the outcome schema refuses throws and changes nothing.
   */
  setOffer(offer: OutcomeOffer): Promise<void> {
    return this.exclusive(async () => {
      this.offer = this.checkedOffer(offer);
      await this.process();
    });
  }
  /** ADR-041 §6.2: replaces the user-adjustable per-root duration/cost budget policy at run time. */
  setRootBudget(policy: RootBudgetPolicy): Promise<void> {
    return this.exclusive(async () => {
      this.rootBudget = rootBudgetPolicy(policy);
      await this.process();
    });
  }
  /**
   * Checks an offer across both coordinator and executor roles: composed once, so a Host draft outside the protocol limits
   * fails here and not at each Turn, and with watches, beside the `watch_*` branches at the Bot limit with every catalog
   * source (ADR-059 D9).
   */
  private checkedOffer(offer: OutcomeOffer): CheckedOffer {
    const checked = outcomeOffer(offer), models = Object.keys(this.models());
    const providers = models.slice(0, PROVIDER_ENUM_MAX);
    outcomeSchema(this.options.botId, stateOf({}), undefined, models, [], checked, undefined, undefined, undefined, providers);
    outcomeSchema(this.options.botId, stateOf({}), executorBudgetTurn(this.options.botId), models, [], checked);
    if (this.watch) {
      outcomeSchema(this.options.botId, watchBudgetState(this.options.botId), executorBudgetTurn(this.options.botId), models, [], checked,
        { connection: 'connected', secrets: {}, bots: [this.options.botId], catalog: this.watch.catalog, hostBranches: this.watch.hostBranches });
    }
    return checked;
  }
  snapshot(): CollaborationState { return stateOf(this.ledger.snapshot().application); }
  /**
   * Every K8 write of this Host, except the switch steps (#975). It refuses while the domain is exported, after the work,
   * so a new command on a frozen or H-owned device still gets its device refusal (`writeLedger` lists the others).
   */
  private write<T>(apply: (state: LedgerState, rows: ApplicationRows) => T): T { return writeLedger(this.ledger, apply); }
  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    if (this.closed) return Promise.reject(new Error('Bot Host is closed'));
    const next = this.chain.then(work);
    this.chain = next.catch(() => {});
    return next;
  }
  /**
   * Returns the id of the Turn that answers this input. With `coalesce`, it is the batch id
   * (the first batched input's id); that Turn appears when the batch seals.
   * Only the owner starts a 1:1 execution (R2). ADR-057 D7: every input names its thread; there is no default thread.
   * A closed thread refuses with `ThreadError` `thread_closed`.
   */
  input(key: string, input: string | Pick<InputFields, 'request' | 'images'>, target: { threadId: string }, ...by: PrincipalArg): Promise<string> {
    return this.exclusive(async () => {
      const { threadId } = target;
      const principal = this.ownerOnly(by, 'input', threadId);
      const { request, images } = typeof input === 'string' ? { request: input } : input;
      const result = this.commitOwner(inputCommandId(key, threadId), { kind: 'input', threadId, key, request, sender: principal.id,
        ...(images === undefined ? {} : { images }) });
      await this.process();
      return turnOf(result);
    });
  }
  /** The id of a Bot's `main` thread (ADR-057 D1). Every Bot has one from its creation. */
  mainThreadId(botId = this.options.botId): string { return mainThreadId(botId); }
  /** The threads of one Bot, or of every Bot, in creation order. A thread's status comes only from `threadStatus` (D6). */
  threads(botId?: string): Thread[] {
    return Object.values(this.snapshot().threads).filter(thread => botId === undefined || thread.botId === botId);
  }
  /**
   * ADR-057 D7: opens an `owner` thread of `botId` and returns its id. It starts no Turn: the first message goes through
   * `input(..., { threadId })` like every later one. `requestId` is the idempotency key: a repeat returns the same thread.
   */
  openThread(botId: string, input: { requestId: string; title: string; provider?: string }, ...by: PrincipalArg): Promise<string> {
    return this.exclusive(async () => {
      this.ownerOnly(by, 'openThread', botId);
      await this.refreshQuota();
      const result = this.commitOwner(hash(['open_thread', botId, input.requestId]),
        { kind: 'open_thread', botId, requestId: input.requestId, title: input.title,
          ...(input.provider === undefined ? {} : { provider: input.provider }) },
        (ledger, state) => ({ threadProviders: id => this.providersFor(ledger, state, id, this.now(), Infinity).map(provider => provider.key) }));
      this.pinThreadSessions();
      return valueOf<string>(result);
    });
  }
  /**
   * ADR-057 D4a: closes a thread. Queued Turns are cancelled, a running Turn finishes and its new Turns are refused, pending
   * cards expire, a running card ends as cancelled and its start signal aborts (ADR-058 D4), open questions close, the open batch is discarded and the delegations that the thread started are
   * cancelled. `main` refuses with `main_thread`, a routine thread of an open routine with `routine_open`.
   */
  closeThread(threadId: string, ...by: PrincipalArg): Promise<void> {
    return this.exclusive(async () => {
      this.ownerOnly(by, 'closeThread', threadId);
      const result = this.commitOwner(randomUUID(), { kind: 'close_thread', threadId }, s => ({
        submitted: turnId => { const intent = intentFor(s, turnId); return !!intent && !(intent.phase === 'queued' && intent.attempts === 0); },
        routineOpen: id => botRoutines(Object.values(s.routines)).some(r => r.lifecycle !== 'completed' && routineThreadId(r.owner, r.id) === id),
      }));
      const { cancel } = valueOf<{ cancel: string[]; deliver: boolean }>(result);
      for (const id of cancel) await this.core.cancel(intentKeyFor(this.ledger.snapshot(), id));
      await this.settleChain(result);
    });
  }
  /** ADR-057 D4a: reopens a closed thread. Nothing that the close disposed of comes back. */
  reopenThread(threadId: string, ...by: PrincipalArg): Promise<void> {
    return this.exclusive(async () => {
      this.ownerOnly(by, 'reopenThread', threadId);
      this.commitKeyless({ kind: 'reopen_thread', threadId });
      this.pinThreadSessions();
    });
  }
  /** ADR-057 D9 / D11: owner command renaming any non-`main` thread. */
  renameThread(threadId: string, title: string, ...by: PrincipalArg): Promise<void> {
    return this.exclusive(async () => {
      this.ownerOnly(by, 'renameThread', threadId);
      this.commitKeyless({ kind: 'rename_thread', threadId, title });
    });
  }
  /** ADR-057 D7: durable post-close cleanup intents ready for the daemon layer to unpin sessions and clean worktrees. */
  readyThreadCleanups(): ThreadCleanupIntent[] {
    return readyThreadCleanups(this.snapshot());
  }
  /** ADR-057 D7: removes a completed post-close cleanup intent after session unpin and worktree cleanup finish. */
  completeThreadCleanup(cleanupId: string): Promise<boolean> {
    return this.exclusive(async () => this.write(s => completeThreadCleanup(stateOf(s.application), cleanupId)));
  }
  /** ADR-057 D6: records the caller's last viewed position of a thread. Returns it, a `sequence` value. */
  markThreadViewed(threadId: string, ...by: PrincipalArg): Promise<number> {
    return this.exclusive(async () => {
      const principal = this.ownerOnly(by, 'markThreadViewed', threadId);
      return valueOf<number>(this.commitKeyless({ kind: 'mark_thread_viewed', threadId, viewer: principal.id }));
    });
  }
  /**
   * ADR-057 D4b: forwards an owner input (`ref.inputId`) or a Bot reply (`ref` without `inputId`, with its `body`) to
   * `threadId` of `botId`. The new Turn has the lower of the owner's and the author's authority, so a forwarded Bot reply
   * cannot drive management. A repeat of the same message to the same thread returns the same Turn.
   */
  forward(ref: MessageRef, target: { botId: string; threadId: string; note?: string; body?: string }, ...by: PrincipalArg): Promise<string> {
    return this.exclusive(async () => {
      this.ownerOnly(by, 'forward', target.threadId);
      const result = this.commitOwner(hash(['forward', ref.turnId, ref.inputId ?? null, target.threadId]), { kind: 'forward', ref, ...target });
      await this.process();
      return turnOf(result);
    });
  }
  /**
   * ADR-057 D9: the status of one thread, computed from the ledger each time. Nothing stores it. A watch thread with nothing
   * else to show reads the Host's last status (ADR-059 D7). Optional `runtime` supplies scheduler/runtime facts.
   */
  threadStatus(threadId: string, viewer = this.owner.id, runtime?: ThreadRuntimeFacts): ThreadStatus {
    const ledger = this.ledger.snapshot();
    const thread = threadOf(stateOf(ledger.application), threadId);
    return threadStatus(thread, threadFacts(ledger, threadId, viewer, botRoutines(Object.values(ledger.routines)),
      this.watch?.facts(), { ...this.schedulerFacts(ledger, thread), ...runtime }));
  }
  /**
   * ADR-059 D6, D13: commits one `watch-inbox.v1` page of this Host's binding, before the Host acks it. This is the only way a
   * hit enters K8. A resent hit (at or below the generation's committed seq) is a no-op, so a lost ack is safe. Each new hit
   * of a watch's current version joins that watch's one open `watch` Turn, or waits for it to end (D7). Resolves with the
   * number of new hits once they are committed; the Turns run in the next pass.
   */
  recordWatchHits(bindingId: string, hits: readonly WatchInboxHit[]): Promise<number> {
    return this.exclusive(async () => {
      const options = this.watchOrThrow();
      const added = this.write(s => recordWatchHits(stateOf(s.application), bindingId, hits,
        { hasIntent: turnId => !!intentFor(s, turnId), catalog: options.catalog }, (key, value) => project(s, key, value)));
      if (added) this.schedulePass();
      return added;
    });
  }
  /** ADR-059: the watches of one Bot, or of every Bot, removed ones included. The Host rewrites its Worker from these (D5). */
  watchRows(botId?: string): Watch[] {
    return Object.values(this.snapshot().watches?.rows ?? {}).filter(row => botId === undefined || row.botId === botId);
  }
  /** ADR-059 D1: the Bot's watches that count against `BOT_WATCH_MAX`. */
  liveWatches(botId: string): Watch[] { return liveWatches(this.snapshot(), botId); }
  /**
   * ADR-059 D9: the owner paused, resumed or removed a watch (desktop: Settings › Connectors). Call it after the Host's custody write of the same
   * Worker copy succeeded; the owner's press is the confirmation. A remove closes the watch's thread.
   */
  setWatchState(watchId: string, state: Watch['state'], ...by: PrincipalArg): Promise<void> {
    return this.exclusive(async () => {
      this.ownerOnly(by, 'setWatchState', watchId);
      const result = this.commitOwner(randomUUID(), { kind: 'set_watch_state', watchId, state }, s => ({
        submitted: turnId => { const intent = intentFor(s, turnId); return !!intent && !(intent.phase === 'queued' && intent.attempts === 0); },
      }));
      const { cancel } = valueOf<{ cancel: string[]; deliver: boolean }>(result);
      for (const id of cancel) await this.core.cancel(intentKeyFor(this.ledger.snapshot(), id));
      await this.settleChain(result);
    });
  }
  private watchOrThrow(): WatchOptions {
    if (!this.watch) throw new Error('This Host has no watches');
    return this.watch;
  }
  /** The watch context of this moment, or undefined for a Host without watches. */
  private watchContext(): WatchContext | undefined { return watchContext(this.watch); }
  /**
   * Read-only (#1407): the id that `input` returned for this key, from its command record, or `undefined` when the
   * input is not committed. It runs no `process()` and changes no ledger state, so a caller can tell whether an `input`
   * that threw on its drain committed. A record that retention moved is read from its K4 row in a transaction that writes
   * nothing new; once that row expires, the key reads as not committed.
   */
  inputRoot(key: string, target: { threadId: string }): string | undefined {
    const id = inputCommandId(key, target.threadId), commands = stateOf(this.ledger.snapshot().application).commands;
    const record = commands && Object.hasOwn(commands, id) ? commands[id]
      : this.ledger.transaction((_, rows) => rows.get('commands', id) as CommandRecord | undefined);
    return record && turnOf(record.result);
  }
  /**
   * IM entry (#552). Classify one message that the channel adapter translated (docs/host-im-adapter.md §3).
   * The input key is `inboundKey(message)`. Only audit rows record a refused or 1:1 bot message.
   * `id` is the Turn id of `owner_input`, or the room input id of `room_input` and `bot_background`.
   */
  async receive(message: InboundMessage): Promise<{ kind: InboundClass; id?: string }> {
    if (this.closed) throw new Error('Bot Host is closed');
    const kind = classifyInbound(message, this.owner.id, this.options.channel?.self), { channel, conversation, platformMessageId, sender } = message;
    if (kind === 'echo') {
      // A send can be waiting for this echo. Do not queue it behind that send.
      this.write(s => {
        const state = stateOf(s.application), matches = echoCandidates(state, message);
        if (matches.length !== 1 || !acceptDeliveryEcho(matches[0]!, platformMessageId)) state.audit.push(`Delivery unmatched_echo: ${channel} ${platformMessageId}`.slice(0, 1024));
        cleanReplyTokens(s, state, this.now());
      });
      return { kind };
    }
    if (kind === 'owner_input' || kind === 'room_input') return this.exclusive(async () => {
      const principal = kind === 'owner_input' ? this.ownerOnly([sender], 'input', conversation.id) : this.verifiedOnly(sender, 'roomInput', conversation.id);
      const key = inboundKey(message);
      const command: Command = kind === 'owner_input'
        ? { kind: 'receive', inbound: kind, key, botId: conversation.id, request: message.text, sender: principal.id }
        : { kind: 'receive', inbound: kind, key, roomId: conversation.id, text: message.text,
          mentions: this.seatMentions(conversation.id, principal, message.mentions), from: principal.id };
      // #1229 item 3: remember every inbound human message, with or without a channel, so the Host UI can project its
      // destination. A room input's root is its round id; the seat Turns carry their own roots.
      const result = this.commitOwner(hash(['receive', key]), command,
        (_s, state) => ({ remember: root => rememberInbound(state, message, root) }));
      await this.process();
      return { kind, id: turnOf(result) };
    });
    if (kind === 'bot_background') {
      return { kind, id: await this.roomInput(inboundKey(message), conversation.id, message.text, message.mentions, sender) };
    }
    const who = verified(sender) ? ` ${sender.kind}:${sender.id}` : '';
    // #1229 item 3: a refused human message gets a durable inbound row too, so it never lacks a destination.
    const filtered = kind === 'unverified_sender' || kind === 'not_owner' ? kind : undefined;
    await this.exclusive(async () => this.write(s => {
      const state = stateOf(s.application);
      if (filtered) rememberFilteredInbound(state, message, filtered);
      state.audit.push(`Inbound ${kind}: ${channel} ${conversation.kind}:${conversation.id} ${platformMessageId}${who}`.slice(0, 1024));
    }));
    return { kind };
  }
  /** Owner opt-in for one canonical conversation. Enabling a replacement revokes its old route. */
  enablePushRoute(conversation: Conversation, channel: string, target: string, ...by: PrincipalArg): Promise<string> {
    return this.exclusive(async () => {
      const principal = this.ownerOnly(by, 'enablePushRoute', conversation.id);
      if (!this.options.channel) throw new Error('Channel is not configured');
      return valueOf<string>(this.commitKeyless({ kind: 'enable_push_route', conversation, channel, target, owner: principal.id }));
    });
  }
  revokePushRoute(id: string, ...by: PrincipalArg): Promise<void> {
    return this.exclusive(async () => {
      this.ownerOnly(by, 'revokePushRoute', id);
      this.commitKeyless({ kind: 'revoke_push_route', routeId: id });
      await this.process();
    });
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
  /** Adapter data can be unverified, so one row is at most 1024 characters. */
  private audit(line: string): void {
    this.write(s => { stateOf(s.application).audit.push(line.slice(0, 1024)); });
  }
  /** R2: refuse an unverified principal. The audit row commits before the error. */
  private verifiedOnly(principal: Principal | undefined, action: string, target: string): Principal {
    if (verified(principal)) return principal;
    this.audit(`Action refused unverified_sender: ${action} ${target}`);
    throw new Error(`unverified_sender: ${action} needs a verified principal`);
  }
  /**
   * The mention entities that may open seats (#1230). A bot mentions nothing (R5). In a group whose `memberMentions`
   * setting is `ignore`, a human who is not the owner mentions nothing either: the message stays room background, with
   * no seat, no device work and no BYOK key. The owner's mention still selects seats, and an omitted principal is the
   * Host's own call. The setting is read here, so it applies to this inbound message only, never to an open root or seat.
   */
  private seatMentions(roomId: string, principal: Principal | undefined, mentions: Mentions): Mentions {
    if (!principal || isOwner(principal, this.owner.id)) return mentions;
    if (principal.kind === 'bot') return [];
    const room = this.snapshot().team.rooms[roomId];
    return room && memberMentions(room) === 'ignore' ? [] : mentions;
  }
  /** R2: only the owner principal acts. An omitted principal is the owner. A given `undefined` is unverified. */
  private ownerOnly(by: PrincipalArg, action: string, target: string): Principal {
    const principal = this.verifiedOnly(by.length ? by[0] : this.owner, action, target);
    if (isOwner(principal, this.owner.id)) return principal;
    this.audit(`Action refused not_owner: ${action} ${target} ${principal.kind}:${principal.id}`);
    throw new Error(`not_owner: ${action} needs the owner principal`);
  }
  private applyOutcome(document: unknown, tx: OutcomeTransaction): void {
    const state = stateOf(tx.application), taskId = tx.intent.taskId, key = tx.intent.key;
    const turnId = turnForIntent(state.turns, key)?.id ?? key;
    refuseExported(state);
    try {
      const route = routeTerminal(state, turnId, hostIntent(state, key)?.handler);
      if (route.kind === 'host_intent') runHostIntentHandler(key, route.handler, this.hostIntentHandlers.get(route.handler)?.bind(null, document, tx));
      else if (route.kind === 'bot_turn') {
        try { this.commitBotOutcome(state, turnId, taskId, document, tx); } catch (cause) { throw outcomeFailure(key, cause); }
      }
    } catch (error) {
      if (error instanceof IntentOutcomeError) this.intentFailures.set(key, error);
      throw error;
    }
  }
  private commitBotOutcome(state: CollaborationState, key: string, taskId: string, document: unknown, tx: OutcomeTransaction): void {
    const committed = this.ledger.snapshot();
    this.commitCallback(state, tx.rows, taskId, { kind: 'outcome', turnId: key, taskId, document: document as Json }, {
      publish: tx.publish,
      ...this.deliverPort(state, taskId),
      outcome: {
        // The terminal transaction has not written yet, so a ledger snapshot is the committed state.
        committed: { intent: id => intentRows(committed).intent(id) },
        ...botOutcomePorts({
          taskId,
          routines: tx.routines,
          roomPosts: !!this.options.roomHistory,
          manage: (turn, outcome, managed) => applyManagement(state, turn.botId, taskId, outcome, managed),
          providerAvailable: (botId, providerKey) => this.providersFor(committed, state, botId, this.now(), Infinity).some(provider => provider.key === providerKey),
          submitted: turnId => { const intent = intentFor(committed, turnId); return !!intent && !(intent.phase === 'queued' && intent.attempts === 0); },
          onCloseCancel: turnIds => { for (const turnId of turnIds) this.pendingTurnCancels.add(turnId); },
          rootBudget: this.rootBudget,
        }),
        threadRuntime: threadId => state.threads[threadId] && this.schedulerFacts(committed, state.threads[threadId]!),
        validateDraft: (action, draft) => this.options.connector.validateDraft?.(action, draft),
        ...(this.watch ? { watch: this.watchContext() } : {}),
      },
    });
  }
  /** The refused terminals of the last K4 drain: one audit row for each new key and reason, and the error of the pass. */
  private reportIntentFailures(): IntentOutcomeError | undefined {
    const failures = [...this.intentFailures.values()], fresh = failures.filter(f => this.auditedFailures.get(f.key) !== f.message);
    if (fresh.length) {
      this.write(s => {
        const state = stateOf(s.application);
        for (const f of fresh) state.audit.push(`Intent outcome refused ${f.code}: ${f.key} ${f.message}`.slice(0, 1024));
      });
      for (const f of fresh) this.auditedFailures.set(f.key, f.message);
    }
    return failures[0];
  }
  /**
   * Host intent (#882): the Host's own work in this tenant's K4 FIFO, with Host authority. One transaction enqueues the
   * intent and records its handler name. Its outcome goes to that handler, never to a Bot Turn. An exact replay returns
   * the same intent. On a Bot's agentRef, it shares that Bot's FIFO.
   */
  enqueueHostIntent(input: IntentInput, handler: string): Promise<Intent> {
    return this.exclusive(async () => {
      if (!this.hostIntentHandlers.has(handler)) throw new Error(`Unknown Host intent handler: ${handler}`);
      // Only K8's own hooks promote an occurrence.
      if (isOccurrenceIntentKey(input.key)) throw new Error('Host intent identity conflict: the key is an occurrence');
      if (input.execution.payload.messageEgress && !this.hostIntentMessageHandlers.has(handler)) {
        throw new Error(`Host intent handler ${handler} has no message handler`);
      }
      this.write(s => {
        const state = stateOf(s.application), owner = hostIntent(state, input.key);
        if (Object.hasOwn(state.turns, input.key)) throw new Error('Host intent identity conflict: the key is a Bot Turn');
        if (owner ? owner.handler !== handler : s.intents[hash(input.key)]) throw new Error('Host intent identity conflict');
        // #957: a replay keeps its first answer; only a new intent is admitted.
        if (!owner) admitDevice(state, input.execution.deviceId);
        enqueue(s, this.ledger.tenant, input);
        // The key is the Host's string, so it is defined as an own property, never through a setter such as `__proto__`.
        Object.defineProperty(state.hostIntents ??= {}, input.key, { value: { handler }, enumerable: true, writable: true, configurable: true });
      });
      await this.process();
      return this.core.intent(input.key)!;
    });
  }
  /**
   * Owner API (#1320): cancels a Host intent through K4, which records the cancel on the intent row. A settled intent returns
   * `already_settled` and sends nothing, so a replay does not fail. An unsubmitted intent returns `cancelled` once its cancel
   * commits; `conclusion` is absent if a failed drain or process pass leaves settlement unfinished. A later successful
   * drain settles it without running its handler and advances its FIFO. Replay to read `already_settled` with its conclusion,
   * or `cancel_pending` while a submitted intent awaits its terminal. A submitted intent gets an SDK cancel; a
   * `task.complete` that arrived before the cancel still runs the handler once. A `handler_failed` intent stays stuck,
   * because K4 applies its terminal again: `failStuckIntent` settles it. Refuses a Bot Turn key and an unknown key.
   *
   * After commit, a wake-only failure returns `wakePending: true`. Other failures return `drainError`, the unchanged
   * first drain or process rejection (the whole AggregateError for mixed failures), even if a later pass succeeds.
   * A drain error comes from that same drain, which coalesces with an in-flight drain and may fail on other Host work.
   * Check `'drainError' in result`, report it and retry pending work with `drain()` or recovery. The cancellation
   * committed; reconciliation may be unfinished. Job/outbox retry state is unchanged; explicit drains and wake hooks
   * still reject. Pre-commit failures still reject.
   */
  cancelHostIntent(key: string, ...by: PrincipalArg): Promise<HostIntentCancelResult> {
    return this.exclusive(async () => {
      this.ownerOnly(by, 'cancelHostIntent', key);
      const snapshot = this.ledger.snapshot(), state = stateOf(snapshot.application), intent = snapshot.intents[hash(key)];
      const settled = hostIntentCancelAnswer(key, Object.hasOwn(state.turns, key), hostIntent(state, key) && intent);
      if (settled) return { key, ...settled };
      const dispatch = await this.core.cancel(key);
      try { await this.process(); }
      catch (error) {
        if (error instanceof WakeDispatchError) dispatch.wakePending = true;
        else if (!('drainError' in dispatch)) dispatch.drainError = error;
      }
      if (intent!.phase === 'inflight') return { key, result: 'cancel_pending', ...dispatch };
      const conclusion = this.core.intent(key)?.conclusion;
      return { key, result: 'cancelled', ...(conclusion === undefined ? {} : { conclusion }), ...dispatch };
    });
  }
  /**
   * Cancel selected Host intents atomically without a pass. A submitted intent refuses the whole set; after a successful
   * call, successors wait for the next pass, or the Host can call `drain()`. Results keep input order and are replayable.
   */
  cancelHostIntents(keys: readonly string[], ...by: PrincipalArg): Promise<(IntentCancelResult<Conclusion> & { result: 'cancelled' | 'already_settled'; conclusion: Conclusion })[]> {
    return this.exclusive(async () => {
      this.ownerOnly(by, 'cancelHostIntents', keys.join(' '));
      const seen = new Set<string>();
      for (const key of keys) { if (seen.has(key)) throw new Error(`Duplicate Host intent key: ${key}`); seen.add(key); }
      return this.write(s => {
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
    });
  }
  /**
   * Owner API (#882): settles as `failed` an open intent whose K4 terminal K8 refuses with `IntentOutcomeError`, so its FIFO
   * moves on. A fresh K4 drain decides that the intent is stuck, so the call also works right after a restart. One transaction
   * settles it and writes the audit row. The settle runs no handler, and the intent records no terminal; the server task
   * keeps it. The drain before the settle applies the terminal once more, so a `handler_failed` handler runs once inside
   * the call. If that drain applies the outcome, the call refuses with `already_settled`. A Bot Turn records the refusal
   * code as its `settleCode`. A Host intent keeps its `hostIntents` record until K4 compacts it, so an exact replay of
   * `enqueueHostIntent` returns the failed intent. Refuses with `HostIntentError`: `unknown_intent`, `already_settled`, and
   * `not_stuck` for an intent whose terminal K8 did not refuse.
   */
  failStuckIntent(key: string, ...by: PrincipalArg): Promise<void> {
    return this.exclusive(async () => {
      this.ownerOnly(by, 'failStuckIntent', key);
      openIntent(this.ledger.snapshot().intents, key);
      this.intentFailures.clear();
      // A scan that stopped early may not have reached this key, so its error is the cause when the key has no refusal.
      const drained = await this.core.drain().then(() => undefined, (error: unknown) => ({ error }));
      const refused = this.intentFailures.get(key);
      this.write(s => {
        const intent = openIntent(s.intents, key);
        if (!refused) throw drained ? drained.error : new HostIntentError(key, 'not_stuck', `Intent is not stuck: ${key} has no refused terminal`);
        settle(s, intent, 'failed');
        // Only a Bot Turn's outcome commit refuses with `outcome_failed`, so the key is a Turn.
        if (refused.code === 'outcome_failed') stateOf(s.application).turns[key]!.settleCode = refused.code;
        stateOf(s.application).audit.push(`Intent failed by owner ${refused.code}: ${key} ${refused.message}`.slice(0, 1024));
      });
      this.intentFailures.delete(key);
      this.auditedFailures.delete(key);
      await this.process();
    });
  }
  /** The channel outbox port of a K4 callback. Delivery code reads the committed ledger. */
  private deliverPort(state: CollaborationState, taskId: string): Pick<CommandPorts, 'deliver' | 'promote'> {
    if (!this.options.channel) return {};
    return { deliver: (turn, key, text, staged) => queueDelivery(this.ledger.snapshot(), state, turn, taskId, key, text, this.now(), staged, this.options.channel?.threadLink)?.id,
      promote: id => promoteStaged(state, id) };
  }
  /** An owner command in its own ledger transaction. K4 callbacks use `commitCallback` inside the K4 transaction. */
  private commitOwner(commandId: string, command: Command, extra?: (s: LedgerState, state: CollaborationState) => Partial<CommandPorts>): CommitResult {
    return commitInLedger(this.ledger, { scope: this.ledger.tenant, commandId, command }, s => {
      const state = stateOf(s.application);
      return { now: this.now, admit: next => admitCommand(state, next), publish: (key, value) => project(s, key, value), intents: intentRows(s),
        rootBudget: this.rootBudget,
        admitInput: fields => admitUserInput(state, fields, this.coalesce, this.now()),
        contentDigest: text => `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`,
        updatePersona: (botId, persona) => updateBot(state, { botId, persona }, this.models()),
        routes: {
          enable: (conversation, channel, target, owner) => enablePush(state, conversation, channel, target, owner, this.now()).id,
          revoke: routeId => revokePush(state, routeId, this.now()),
          resend: deliveryId => resendUnknown(state, deliveryId, this.now()).id,
        }, ...extra?.(s, state) };
    });
  }
  /** A keyless owner command (#739 6a). Its id is new at each call, because the store keeps no record of it. */
  private commitKeyless(command: KeylessCommand): CommitResult { return this.commitOwner(randomUUID(), command); }
  private commitCallback(state: CollaborationState, rows: ApplicationRows, commandId: string, command: Command,
    ports: Omit<CommandPorts, 'now'>): CommitResult {
    return commitInRows(state, this.ledger.tenant, { scope: this.ledger.tenant, commandId, command }, rows, { now: this.now, ...ports });
  }

  /**
   * Install as the server's `agentMessage.consume`. One ledger transaction
   * checks the exact binding and records the first acceptance (§3.3).
   */
  async consumeMessage(input: AgentMessageInput): Promise<{ outcome: 'accepted' | 'refused'; reasonCode?: string }> {
    if (this.closed) throw new Error('Bot Host is closed');
    refuseExported(this.snapshot());
    const result = await this.core.consumeMessage(input);
    if (result.outcome === 'accepted') this.schedulePass();
    return result;
  }
  /**
   * One coalesced K8 pass after a K4 settlement or an accepted message. The caller never awaits it: a K8 pass calls
   * `core.drain()`, so a K4 callback that waited for it would wait on itself. A pass that is queued and not started reads
   * the ledger when it starts, so later notices join it. After `close()` the ledger keeps the work for `recover()`.
   */
  private schedulePass(): void {
    if (this.closed || this.passQueued) return;
    this.passQueued = true;
    queueMicrotask(() => { void this.exclusive(async () => { this.passQueued = false; await this.process(); }).catch(() => {}); });
  }
  private applyMessage(input: AgentMessageInput, tx: MessageTransaction): { outcome: 'accepted' | 'refused'; reasonCode?: string } {
    const state = stateOf(tx.application);
    refuseExported(state);
    const name = hostIntent(state, tx.intent.key)?.handler, handler = name === undefined ? undefined : this.hostIntentMessageHandlers.get(name);
    let disposition;
    try {
      ({ disposition } = this.commitCallback(state, tx.rows, `${input.taskId}:${input.payload.messageId}`,
        { kind: 'message', turnId: turnForIntent(state.turns, tx.intent.key)?.id ?? tx.intent.key, message: { taskId: input.taskId, payload: input.payload } },
        { publish: tx.publish, ...this.deliverPort(state, input.taskId),
          ...(handler ? { hostMessage: () => hostMessageDisposition(handler(input, tx)) } : {}) }));
    } catch (cause) {
      // Other content for the id of a refused message: the same refusal that K4 gives for an accepted one.
      if (cause instanceof CommitConflict && cause.code === 'identity_conflict') return { outcome: 'refused', reasonCode: 'message_conflict' };
      throw cause;
    }
    return disposition.outcome === 'accepted' ? { outcome: 'accepted' } : { outcome: 'refused', reasonCode: disposition.reasonCode };
  }
  /**
   * Owner API ("Cancel", §8.8), from A's delegation chip or from B's `bot_request` Turn. Idempotent (#1405): an earlier cancel
   * gives `cancel_pending` and a verdict `already_settled`, and neither writes or sends. Refuses with `DelegationError`.
   * It rejects when `core.cancel` fails. The cancel fact is already committed. A failure before the K4 commit leaves it for
   * the timer; a drain failure after the commit leaves it delivered (#2253).
   */
  cancelDelegation(id: string, ...by: PrincipalArg): Promise<DelegationCancelResult> {
    return this.exclusive(async () => {
      this.ownerOnly(by, 'cancelDelegation', id);
      const settled = delegationCancelAnswer(this.snapshot(), id);
      if (settled) return { delegationId: id, ...settled };
      await this.settleChain(this.commitKeyless({ kind: 'cancel_delegation', delegationId: id }));
      return { delegationId: id, result: 'cancelled' };
    });
  }
  /** Owner API ("End", §8.3): close a held reply or an uncertain delegation with `abandoned`. */
  abandonDelegation(id: string, ...by: PrincipalArg): Promise<void> {
    return this.exclusive(() => {
      this.ownerOnly(by, 'abandonDelegation', id);
      return this.settleChain(this.commitKeyless({ kind: 'abandon_delegation', delegationId: id }));
    });
  }
  /** A committed cancel fact is delivered after the commit. */
  private async settleChain(result: CommitResult): Promise<void> {
    if (valueOf<{ deliver: boolean }>(result).deliver) await this.deliverCancels();
    await this.process();
  }
  private admitsThreadSubmit(intent: Intent, ledger: LedgerState): boolean {
    const state = stateOf(ledger.application), turn = turnForIntent(state.turns, intent.key);
    if (!turn?.threadId) return true;
    // K4 can select the next writer as soon as it has the previous terminal. K8 still has to synchronize that terminal.
    return !Object.values(state.turns).some(previous => previous.threadId === turn.threadId && !previous.conclusion
      && intentFor(ledger, previous.id)?.conclusion !== undefined);
  }
  /** The slot admission of one device (#1229 item 1): user-source work may take the last slot, other work may not. */
  private admitsDeviceSlot(intent: Intent, state: LedgerState): boolean {
    const collaboration = stateOf(state.application);
    const rows = Object.values(state.intents).map(row => dispatchRow(state, collaboration, row));
    return admitDeviceSlot(dispatchRow(state, collaboration, intent), rows, this.deviceConcurrency);
  }
  /**
   * Deliver each committed cancel to its frozen target (§8.8). A crash before
   * `delivered` leaves the fact for the next pass. It never picks a new Turn.
   * A cancel is delivered once K4 commits it, even when the drain after that commit fails, and when its target intent has
   * concluded or was compacted after concluding (#2253). Each fact is tried on its own; the first error is rethrown.
   */
  private async deliverCancels(): Promise<void> {
    let failure: { error: unknown } | undefined;
    for (const d of Object.values(this.snapshot().delegations)) {
      if (!d.cancel || d.cancel.delivered) continue;
      try {
        const target = intentFor(this.ledger.snapshot(), d.cancel.targetTurnId);
        const result = target && !target.conclusion ? await this.core.cancel(target.key) : {};
        this.write(s => { stateOf(s.application).delegations[d.id]!.cancel!.delivered = true; });
        if ('drainError' in result) throw result.drainError;
      } catch (error) { failure ??= { error }; }
    }
    if (failure) throw failure.error;
  }

  private async deliverTurnCancels(): Promise<void> {
    for (const key of [...this.pendingTurnCancels]) {
      const target = intentFor(this.ledger.snapshot(), key);
      if (target && !target.conclusion) await this.core.cancel(target.key);
      this.pendingTurnCancels.delete(key);
    }
  }
  /**
   * Host persona mode (#879): the Host applied `revision` of this Bot's profile to its Agent home. The current revision
   * readies the Bot. An older revision changes nothing, and a newer one refuses.
   */
  async personaReady(botId: string, revision: string): Promise<void> {
    await this.exclusive(async () => {
      this.commitKeyless({ kind: 'persona_ready', botId, revision });
      await this.process();
    });
  }
  /** Owner API. Advance the desired revision after a rejected persona delivery. */
  async retryPersona(botId: string): Promise<void> {
    await this.exclusive(async () => {
      this.commitKeyless({ kind: 'retry_persona', botId });
      await this.process();
    });
  }
  /**
   * External team mode (#739 Q4c): apply the authority's team snapshot. The command id is its team revision,
   * so the same revision with the same Bots replays, and other Bots are an identity conflict. A revision that
   * is not newer, and not applied before, refuses with `stale_team` after the process pass.
   */
  async applyTeam(snapshot: TeamSnapshot): Promise<void> {
    await this.exclusive(async () => {
      const valid = teamSnapshot(snapshot);
      const { disposition } = this.commitOwner(hash(['team', valid.revision]), { kind: 'team_snapshot', snapshot: valid },
        (_s, state) => ({ teamBot: row => writeSnapshotBot(state, row, this.models(), this.now()) }));
      await this.process();
      if (disposition.outcome === 'refused') throw new TeamModeError('stale_team', disposition.reason ?? 'stale_team');
    });
  }
  async setMainBot(botId: string, mainBot: boolean): Promise<void> {
    await this.exclusive(async () => {
      this.commitKeyless({ kind: 'set_main_bot', botId, mainBot });
      await this.process();
    });
  }
  /** The resolved autonomy of one Bot (#1229, ADR-057 D10). A Bot without the field is in `auto`, the default of a new Bot. */
  autonomy(botId: string): Autonomy {
    const bots = this.snapshot().team.bots, bot = Object.hasOwn(bots, botId) ? bots[botId] : undefined;
    if (!bot) throw new Error('Bot not found');
    return autonomyOf(bot);
  }
  /** The would-do rows of one Bot, or of every Bot, oldest first (#1229). The Host UI lists these for the owner. */
  wouldDoRecords(botId?: string): WouldDo[] { return wouldDoRows(this.snapshot(), botId); }
  /**
   * The destination of every recorded inbound human message (#1229 item 3), oldest first. It is a projection of the
   * inbound, batch and Turn rows: the ledger holds no second disposition.
   */
  inboundDispositions(): InboundDisposition[] { return inboundDispositionsOf(this.snapshot()); }
  /**
   * Owner API (#1229): switch one Bot between observe and auto. Only the owner principal may switch. It applies to
   * outcomes recorded after the switch; a record made in observe is never replayed.
   */
  setBotAutonomy(botId: string, autonomy: Autonomy, ...by: PrincipalArg): Promise<void> {
    return this.exclusive(async () => {
      this.ownerOnly(by, 'setBotAutonomy', botId);
      if (autonomy !== 'observe' && autonomy !== 'auto') throw new Error('Invalid autonomy');
      this.commitKeyless({ kind: 'set_autonomy', botId, autonomy });
      await this.process();
    });
  }
  /** Any verified human can post in a room. The room message records the principal id; without one it is from `user`. */
  async roomInput(key: string, roomId: string, text: string, mentions: Mentions = [], ...by: PrincipalArg): Promise<string> {
    let id!: string;
    await this.exclusive(async () => {
      const principal = by.length ? this.verifiedOnly(by[0], 'roomInput', roomId) : undefined;
      // R5 and #1230: a bot message, and an ignored non-owner mention, are room background. They select no seat.
      const called = this.seatMentions(roomId, principal, mentions);
      const result = this.commitOwner(hash(['room_input', roomId, key]),
        { kind: 'room_input', key, roomId, text, mentions: called, ...(principal ? { from: principal.id } : {}) });
      id = turnOf(result);
      await this.process();
    });
    return id;
  }
  /**
   * Owner API (#1230): whether a structured mention from a non-owner human in this group opens seats. Only the owner
   * changes it, and only inbound messages that arrive after it see the new value.
   */
  async setMemberMentions(roomId: string, value: MemberMentions, ...by: PrincipalArg): Promise<void> {
    await this.exclusive(async () => {
      this.ownerOnly(by, 'setMemberMentions', roomId);
      this.commitKeyless({ kind: 'set_room_member_mentions', roomId, memberMentions: value });
      await this.process();
    });
  }
  /**
   * Owner API (#1321): create room `roomId` with no model run. The command id comes from the room id, so the same id with
   * the same fields replays, and other fields are an identity conflict.
   */
  async createRoom(roomId: string, fields: RoomFields): Promise<void> {
    await this.exclusive(async () => {
      this.commitOwner(hash(['create_room', roomId]), { kind: 'create_room', roomId, fields });
      await this.process();
    });
  }
  async updateRoom(roomId: string, update: Partial<RoomFields>): Promise<void> {
    await this.exclusive(async () => {
      this.commitKeyless({ kind: 'update_room', roomId, update });
      await this.process();
    });
  }
  /** A Host-controlled tool can ask in its authenticated, still-active thread Turn. */
  askFromTask(task: { taskId: string; turnId: string; botId: string; threadId: string }, reason: string): Promise<boolean> {
    return this.exclusive(async () => {
      const asked = this.write(s => {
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
        const { deliver } = this.deliverPort(state, task.taskId);
        recordAskUser(state, turn, id, { answerKind: 'text', question: reason }, {
          publish: (key, value) => project(s, key, value),
          ...(deliver ? { deliver: (owner, key, text) => deliver(owner, key, text, false) } : {}),
        });
        return true;
      });
      if (asked) this.schedulePass();
      return asked;
    });
  }

  async answer(id: string, answer: string, ...by: PrincipalArg): Promise<void> {
    await this.exclusive(async () => {
      this.ownerOnly(by, 'answer', id);
      this.commitOwner(hash(['answer', id]), { kind: 'answer', questionId: id, answer });
      await this.process();
    });
  }
  /** For IM, call it only from a verified button callback, never for a text command (R2). */
  async decide(id: string, decision: 'confirmed' | 'rejected', ...by: PrincipalArg): Promise<void> {
    await this.exclusive(async () => {
      this.ownerOnly(by, 'decide', id);
      let error: string | undefined;
      try {
        const { disposition } = this.commitOwner(hash(['decide', id]), { kind: 'decide', cardId: id, decision });
        if (disposition.outcome === 'refused') error = disposition.reason;
      } catch (cause) {
        // A different decision for a decided card throws after the process pass, as a refused decision does.
        if (!(cause instanceof CommitConflict) || cause.code !== 'identity_conflict') throw cause;
        error = cause.message;
      }
      await this.process();
      if (error) throw new Error(error);
    });
  }
  /**
   * Owner view of the Bot routines of `botId`, or of every Bot, in K4 row order: the ContextPack view plus the routine's
   * thread (ADR-057 D8) and its next reserved run, while it has one. A completed routine stays listed until K4 compacts it.
   */
  routines(botId?: string): RoutineSummary[] {
    const rows = this.ledger.snapshot().routines;
    return botRoutines(Object.values(rows)).filter(routine => botId === undefined || routine.owner === botId).map(routine => {
      const next = routine.lifecycle === 'completed' ? undefined : rows[hash(routine.id)]?.next?.availableAt;
      return { ...routine, threadId: routineThreadId(routine.owner, routine.id), ...(typeof next === 'number' ? { nextRunAt: next } : {}) };
    });
  }
  /**
   * Owner view: when the next dream occurrence of `botId` is due (epoch ms), or `undefined` while it has none reserved. The
   * occurrence dreams only if the Bot finished a Turn since its last dream; otherwise it is skipped with `no_new_turns`.
   */
  nextDream(botId: string): number | undefined { return nextDreamAt(Object.values(this.ledger.snapshot().routines), botId); }
  /** Owner API: pauses, resumes or completes a routine of `botId`. Completing it stops new occurrences; accepted work finishes. */
  async setRoutineLifecycle(botId: string, id: string, value: Routine['lifecycle'], ...by: PrincipalArg): Promise<void> {
    await this.exclusive(async () => {
      this.ownerOnly(by, 'setRoutineLifecycle', id);
      // #975: the K4 core writes this itself, outside the K8 write fence.
      refuseExported(this.snapshot());
      try { await this.core.lifecycle(owned(this.routineRows(), botId, id).definition.id, value); }
      finally { await this.process(); }
    });
  }
  /** Owner API (§55c): completes any open Bot routine, an archived owner's too, with this Host's Main Bot authority. */
  async endRoutine(id: string): Promise<void> {
    await this.exclusive(async () => {
      try {
        this.commitOwner(randomUUID(), { kind: 'end_routine', botId: this.options.botId, routineId: id }, s => ({ routines: {
          end: routineId => setLifecycle(s, endable(Object.values(s.routines), routineId).definition.id, 'completed', this.now(), routineCalendar) } }));
      } finally { await this.process(); }
    });
  }
  /** Owner API: stages the next version of a routine of `botId`, with a new schedule or prompt. */
  async updateRoutine(botId: string, action: UpdateRoutineAction, ...by: PrincipalArg): Promise<void> {
    await this.exclusive(async () => {
      this.ownerOnly(by, 'updateRoutine', action.routineId);
      refuseExported(this.snapshot());
      try { await this.core.updateRoutine(updateDefinition(this.routineRows(), botId, ownerRoutineUpdate(action))); }
      finally { await this.process(); }
    });
  }
  private routineRows(): Routine[] { return Object.values(this.ledger.snapshot().routines); }
  /** K4 records routine wakes. The `bot-routine` hook writes the routine Turn in the same commit. */
  readonly consume = (wake: DueWake, signal: AbortSignal): Promise<void> => this.exclusive(async () => {
    signal.throwIfAborted();
    this.write((s, rows) => { this.sync(s, rows); });
    try { await this.core.consume(wake, signal); } finally { await this.process(); }
  });
  drain(): Promise<void> { return this.exclusive(() => this.process()); }
  /**
   * Owner API. Cancels a Turn, an input batch by its id or a member input id, or B's chain Turn through its delegation.
   * Idempotent (#1405): a Turn whose K4 intent already has a cancel gives `cancel_pending`, and an ended Turn
   * `already_settled`; neither writes or calls `core.cancel`.
   * After commit, a wake-only failure returns `wakePending: true`. Other failures return `drainError`, the unchanged
   * first drain rejection (the whole AggregateError for mixed failures), even if a later pass retries it successfully.
   * Its presence means cancellation committed, not that reconciliation finished. Inspect/report it and retry pending
   * work with `drain()` or recovery, rather than repeating the cancellation. Job/outbox retry state is unchanged;
   * explicit drains and wake hooks still reject. Pre-commit failures still reject.
   */
  cancelTurn(id: string, ...by: PrincipalArg): Promise<TurnCancelResult & { wakePending?: true; drainError?: unknown }> {
    return this.exclusive(async () => {
      this.ownerOnly(by, 'cancelTurn', id);
      return this.cancelOneTurn(id);
    });
  }
  private async cancelOneTurn(id: string): Promise<TurnCancelResult & { wakePending?: true; drainError?: unknown }> {
    // The read and the commit run in one synchronous step, so no K4 transaction lands between them.
    const snapshot = this.ledger.snapshot(), settled = turnCancelAnswer(stateOf(snapshot.application), intentRows(snapshot), id);
    if (settled) return { turnId: id, ...settled };
    const result = this.commitKeyless({ kind: 'cancel_turn', turnId: id });
    const value = valueOf<{ deliver: boolean } | { target: string; admitted: boolean }>(result);
    const dispatch = 'target' in value && value.admitted ? await this.core.cancel(intentKeyFor(snapshot, value.target)) : {};
    try {
      if ('deliver' in value) await this.settleChain(result);
      else await this.process();
    } catch (error) {
      if (error instanceof WakeDispatchError) dispatch.wakePending = true;
      else if (!('drainError' in dispatch)) dispatch.drainError = error;
    }
    return { turnId: id, result: 'cancelled', ...dispatch };
  }
  /** The L owner record of a device (#957, §4.1). A device with no record is L at revision 0. */
  topology(deviceId: string): DeviceTopology { return deviceTopology(this.snapshot(), deviceId); }
  /**
   * Step 1 of a switch away from L (#957, §4.1): durably freezes new work on the device and returns the record read back
   * from the ledger. From the commit on, each entry that can create execution for the device refuses with
   * `DeviceSwitchingError`, and the sync holds the device's Turns. Raises the revision.
   */
  freezeForSwitch(deviceId: string, expectedRevision: number): Promise<DeviceTopology> {
    return this.exclusive(async () => {
      this.write(s => switchStep(s, deviceId, expectedRevision, 'freeze'));
      return this.topology(deviceId);
    });
  }
  /**
   * Step 2: the device's open work. With `cancel`, cancels every open intent and every open Turn and input batch, then runs a
   * pass. Returns the work still open: a tried intent stays open until the reconciler reads its terminal. Waits for nothing.
   */
  drainForSwitch(deviceId: string, { cancel = false }: { cancel?: boolean } = {}): Promise<SwitchWork> {
    return this.exclusive(async () => {
      const work = this.write(s => {
        if (!deviceTopology(stateOf(s.application), deviceId).switching) throw new Error(`Device ${deviceId} is not switching`);
        const open = switchWork(s, deviceId);
        if (cancel) for (const key of open.intents) s.intents[hash(key)]!.cancelReason ??= 'cancelled';
        return open;
      });
      if (cancel) {
        for (const id of [...work.batches, ...work.turns]) await this.cancelOneTurn(id);
        await this.process();
      }
      return switchWork(this.ledger.snapshot(), deviceId);
    });
  }
  /**
   * Step 3 (#975): seals the domain's whole state into a switch export, after each of its devices is frozen at the given
   * revision and drained. The export must name every device of a live Bot. From the export on, this Host writes nothing to
   * the ledger, also after a restart, so the commit away can check that the ledger still holds what was exported. Refuses
   * Agent memory, a pending projection (flush them first), and a pending Host job, which K4 would run while the export
   * waits for its commit.
   */
  exportForSwitch(devices: { deviceId: string; expectedRevision: number }[], exportedAt = this.now()): Promise<SwitchExport> {
    return this.exclusive(async () => {
      const state = this.snapshot();
      refuseExported(state);
      for (const { deviceId, expectedRevision } of devices) {
        const row = deviceTopology(state, deviceId);
        if (row.revision !== expectedRevision) {
          throw new CommitConflict('stale_revision', `Device ${deviceId} is at topology revision ${row.revision}, not ${expectedRevision}`);
        }
        if (row.mode !== 'L') throw new DeviceModeError(deviceId, row.mode, row.revision);
        if (!row.switching) throw new Error(`Device ${deviceId} is not switching`);
        if (!switchDrained(switchWork(this.ledger.snapshot(), deviceId))) throw new Error(`Device ${deviceId} still has open work`);
      }
      const header: SwitchHeader = { source: 'L', domain: this.ledger.tenant, exportedAt,
        devices: devices.map(({ deviceId, expectedRevision }) => ({ deviceId, frozenRevision: expectedRevision })) };
      // The dump, the seal and the mark run with no await between them, so no other write of this process comes between.
      const dump = this.ledger.dumpForSwitch();
      const job = Object.values(dump.body.outbox).find(row => row.kind === 'host-job');
      if (job) throw new SwitchExportError('open_work', `Switch export source: Host job ${job.occurrenceKey} is pending; let it run first`);
      const document = sealSwitchExport(switchContent(dump, this.ledger.tenant, header));
      this.ledger.transaction(s => {
        stateOf(s.application).switchExport = { digest: document.manifest.digest, exportedAt, devices: document.devices.map(device => ({ ...device })) };
      });
      return document;
    });
  }
  /**
   * Step 5, after the new owner imported and verified the export: L records that the new owner owns the whole domain. Every
   * device of the export moves to H in one transaction, on its frozen revision, only when none has open work and `receipt`
   * is the digest of this Host's export. The ledger is sealed again under the export's header and must give the same
   * digest. `deviceId` and `expectedRevision` name one device of the export, whose record is returned. Every entry then
   * refuses those devices with `DeviceModeError`, also after a restart. The export stays, so this Host keeps writing nothing.
   */
  commitSwitch(deviceId: string, expectedRevision: number, receipt: string): Promise<DeviceTopology> {
    return this.exclusive(async () => {
      // The device checks first, on a copy, so a device that is not ready refuses the same way with or without an export.
      switchStep(structuredClone(this.ledger.snapshot()), deviceId, expectedRevision, 'commit');
      const mark = this.snapshot().switchExport;
      if (!mark) throw new Error('This Host has not exported its domain for a switch');
      if (mark.digest !== receipt) throw new Error(`The receipt ${receipt} is not this Host's export ${mark.digest}`);
      if (!mark.devices.some(device => device.deviceId === deviceId && device.frozenRevision === expectedRevision)) {
        throw new Error(`Device ${deviceId} at revision ${expectedRevision} is not a device of the export`);
      }
      // The fence covers this Host's writes; the K4 core also writes on its own timers. A change to what moves refuses.
      const now = sealLedger(this.ledger, { source: 'L', domain: this.ledger.tenant, devices: mark.devices, exportedAt: mark.exportedAt });
      if (now.manifest.digest !== mark.digest) throw new Error(`The ledger changed after its export: ${now.manifest.digest}, not ${mark.digest}`);
      this.ledger.transaction(s => { for (const device of mark.devices) switchStep(s, device.deviceId, device.frozenRevision, 'commit'); });
      return this.topology(deviceId);
    });
  }
  /**
   * A failed export or check: clears the freeze on the frozen revision, so L owns the device again and held Turns run. An
   * abort of a device of the export ends the export, and the new owner discards its import. After the commit every device
   * of the export is owned by H, so none aborts.
   * After commit, a wake-only failure returns `wakePending: true`. Other failures return `drainError`, the unchanged
   * process rejection (the whole AggregateError for mixed failures). Its presence means the abort committed, not that
   * reconciliation finished. Inspect/report it and retry pending work with `drain()` or recovery, rather than repeating
   * the abort with its now-stale revision. Job/outbox retry state is unchanged; explicit drains and wake hooks still
   * reject. A failure may concern other work or already be retried before return. Pre-commit failures still reject.
   */
  abortSwitch(deviceId: string, expectedRevision: number): Promise<DeviceTopology & { wakePending?: true; drainError?: unknown }> {
    return this.exclusive(async () => {
      this.ledger.transaction(s => {
        const state = stateOf(s.application), step = switchStep(s, deviceId, expectedRevision, 'abort');
        if (state.switchExport?.devices.some(device => device.deviceId === deviceId)) delete state.switchExport;
        return step;
      });
      try { await this.process(); }
      catch (error) { return { ...this.topology(deviceId), ...(error instanceof WakeDispatchError ? { wakePending: true as const } : { drainError: error }) }; }
      return this.topology(deviceId);
    });
  }
  /**
   * Explicit retention (#798). Moves every row of each acknowledged settled root out of the state, and retires its ids.
   * A root that is still in use throws `RetentionRefused`, and nothing changes. Never runs on its own.
   */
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
    const state = stateOf(s.application), turn = threadHead(s, state, thread.id);
    const deviceId = state.team.bots[thread.botId]?.execution.deviceId;
    const exhausted = deviceId && thread.provider
      ? providerExhaustion(state, this.options.runtime, this.models(), thread.botId, deviceId, thread.provider, this.now()) : undefined;
    const providerExhausted = exhausted ? { turnId: exhausted.turnId, provider: exhausted.provider,
      resetsAt: new Date(exhausted.until).toISOString(), scope: exhausted.scope } : null;
    const scope = turn && deviceId && !intentFor(s, turn.id) ? capacityHold(s, state, turn, deviceId, this.deviceConcurrency) : undefined;
    const toolApproval = turn && this.approvals.get(turn.id);
    return { providerExhausted, ...(toolApproval ? { toolApproval } : {}),
      ...(scope && turn ? { concurrencyFull: { turnId: turn.id, scope } } : {}) };
  }
  /** A thread's next offer is frozen only when it can start. This keeps slot waits outside K4's offer deadline. */
  private mayFreeze(s: LedgerState, state: CollaborationState, turn: Turn): boolean {
    if (!executorTurn(turn)) return true;
    if (threadHead(s, state, turn.threadId!)?.id !== turn.id) return false;
    if (state.team.homeOperations.some(op => op.botId === turn.botId && op.status === 'pending')) return false;
    const deviceId = state.team.bots[turn.botId]?.execution.deviceId;
    const key = turn.threadId && state.threads[turn.threadId]?.provider;
    if (deviceId && key && providerExhaustion(state, this.options.runtime, this.models(), turn.botId, deviceId, key, this.now())) return false;
    return deviceId === undefined || capacityHold(s, state, turn, deviceId, this.deviceConcurrency) === undefined;
  }
  private observeThreadTerminal(s: LedgerState, state: CollaborationState, turn: Turn, now: number): void {
    if (turn.conclusion !== undefined || !turn.provider) return;
    const intent = intentFor(s, turn.id);
    if (!intent?.conclusion) return;
    const terminal = s.executions[intent.taskId]?.terminal?.envelope;
    if (terminal?.type === 'task.decline' && terminal.payload.code === 'agent_home_reader_busy') {
      state.audit.push(`Host reader capacity exceeded: ${turn.id}`);
    }
    const failure = terminalFailure(s, turn.id);
    if (intent.conclusion === 'failed' && failure?.class === 'quota') {
      markQuotaFailure(state, this.models(), { id: turn.id, botId: turn.botId, provider: turn.provider },
        intent.execution.deviceId, accountOf(intent.execution), failure, now, this.options.runtime);
    }
    if (!executorTurn(turn)) return;
    const thread = state.threads[turn.threadId!];
    if (!thread || terminal?.type !== 'task.complete' || terminal.payload.sealed !== undefined) return;
    const { executor, sessionRef } = terminal.payload;
    const account = accountOf(intent.execution);
    if (sessionRef) thread.session = { provider: turn.provider, runtimeId: executor.id, ...(account === null ? {} : { account }),
      profileRevision: intent.execution.payload.agentRef.profileRevision, sessionRef };
  }

  private async refreshApprovals(): Promise<void> {
    if (!this.server.tasks.get) return;
    const ledger = this.ledger.snapshot(), state = stateOf(ledger.application);
    const open = Object.values(ledger.intents).filter(intent => intent.phase === 'inflight'
      && intent.execution.payload.homeAccess === 'memory-reader' && turnForIntent(state.turns, intent.key) !== undefined);
    const observed = await Promise.all(open.map(async intent => {
      const task = await this.server.tasks.get!(intent.taskId).catch(() => undefined);
      return { intent, approvalId: task?.pendingApprovalId };
    }));
    this.approvals = new Map(observed.flatMap(({ intent, approvalId }) => approvalId === undefined
      ? [] : [[turnForIntent(state.turns, intent.key)!.id, { taskId: intent.taskId, approvalId }]]));
  }

  private async refreshQuota(): Promise<void> {
    const runtime = this.options.runtime;
    if (!runtime?.accountUsage) return;
    const now = this.now(), state = this.snapshot();
    const requests = [...dueQuotaReads(state, this.models(), runtime, now)].filter(([, target]) => deviceRefusal(state, target.deviceId) === undefined);
    const readings = await Promise.all(requests.map(async ([id, { deviceId, runtimeId, account }]) => ({
      id, usage: await runtime.accountUsage!(deviceId, runtimeId, account).catch(() => undefined),
    })));
    if (readings.length) this.write(s => {
      const state = stateOf(s.application);
      for (const { id, usage } of readings) recordQuotaRead(state, id, usage, now);
    });
  }

  private pinThreadSessions(): void {
    const runtime = this.options.runtime;
    if (!runtime?.pinReaderSessions) return;
    const ledger = this.ledger.snapshot(), state = stateOf(ledger.application);
    const routines = botRoutines(Object.values(ledger.routines));
    for (const bot of Object.values(state.team.bots)) {
      const threads = Object.values(state.threads).filter(thread => thread.botId === bot.id && thread.origin !== 'main');
      const sessions = threads.flatMap(thread => {
        if (!thread.session || thread.state !== 'open') return [];
        const facts = threadFacts(ledger, thread.id, this.owner.id, routines, this.watch?.facts(), this.schedulerFacts(ledger, thread));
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
      if (this.sessionPins.get(bot.id) === digest) continue;
      runtime.pinReaderSessions(bot.execution.deviceId, agent, refs);
      this.sessionPins.set(bot.id, digest);
    }
  }

  private sync(s: LedgerState, rows: ApplicationRows, injected?: InjectedHistory): boolean {
    const state = stateOf(s.application);
    // A Host intent record lives as long as K4 keeps the intent, so a replay stays exact until K4 compacts it.
    // Its accepted message records (#1356) go with it.
    for (const key of Object.keys(state.hostIntents ?? {})) {
      if (s.intents[hash(key)]) continue;
      delete state.hostIntents![key];
      for (const [taskId, reply] of Object.entries(state.replies)) if (reply.turnId === key) delete state.replies[taskId];
    }
    const now = this.now();
    const emit = (key: string, value: Json) => project(s, key, value);
    syncHead(state, this.coalesce, now);
    reconcileDreamRoutines(s, this.dreaming, this.models(), now);
    const routines = botRoutines(Object.values(s.routines));
    const watch = this.watchContext();
    const hasIntent = (turnId: string) => !!intentFor(s, turnId);
    const canDispatch = (botId: string) => { const bot = state.team.bots[botId]; return !!bot && !inactive(bot) && botDeviceRefusal(state, botId) === undefined; };
    // ADR-059 D7: hits that waited for their watch's open Turn to end join a new one, before the Turn steps freeze it.
    if (watch) materializeWatchTurns(state, { hasIntent, catalog: watch.catalog }, emit);
    // ADR-057 D6: same-root owner input Turns on `main` consume their own root's pending reports; due per-root reports flush.
    for (const turn of Object.values(state.turns)) {
      if (!turn.conclusion && !hasIntent(turn.id) && turn.source === 'user' && isMainThread(state, turn.botId, turn.threadId)) {
        consumeRootReports(state, turn, hasIntent, now);
      }
    }
    const flushedBefore = flushThreadReports(state, hasIntent, now, canDispatch);
    const openBefore = new Set(Object.values(state.turns).filter(turn => !turn.conclusion).map(turn => turn.id));
    const blockedBefore = new Set(Object.values(state.turns).filter(turn => turn.status === 'blocked').map(turn => turn.id));
    const limits = { turnLimit: this.contextTurnLimit, contextMaxBytes: this.contextMaxBytes, instructionMaxBytes: this.instructionMaxBytes, handoff: this.handoff };
    const terminalSync = Object.values(state.turns).some(turn => !turn.conclusion && !!intentFor(s, turn.id)?.conclusion);
    if (terminalSync) for (const turn of Object.values(state.turns)) this.observeThreadTerminal(s, state, turn, now);
    const models = this.models(), modelKeys = Object.keys(models), runtime = this.options.runtime;
    const bound = (deviceId: string) => deviceRefusal(state, deviceId) === undefined;
    const providersFor = (botId: string) => availableProviderModels(state, botId, models, runtime, now, bound);
    assignThreadProviders(state, botId => threadChoices(state, botId, models, providersFor(botId)));
    let cachedWatchFacts: ReturnType<NonNullable<BotOptions['watches']>['facts']> | undefined;
    let watchFactsRead = false;
    const statusOfThread = (thread: Thread): ThreadStatus => {
      if (!watchFactsRead) { watchFactsRead = true; cachedWatchFacts = this.watch?.facts(); }
      return threadStatus(thread, threadFacts(s, thread.id, this.owner.id, routines, cachedWatchFacts, this.schedulerFacts(s, thread)));
    };
    const overviewMeta = (botId: string): Record<string, ThreadOverviewMeta> => {
      const meta: Record<string, ThreadOverviewMeta> = {};
      for (const thread of Object.values(state.threads)) {
        if (thread.botId !== botId || thread.state !== 'open' || thread.origin === 'main') continue;
        const status = statusOfThread(thread);
        const latestReport = latestThreadReport(state, thread.id);
        meta[thread.id] = {
          status: status.status,
          ...(status.reason === undefined ? {} : { reason: status.reason }),
          ...(latestReport === undefined ? {} : { latestReportSummary: latestReport.summary }),
        };
      }
      return meta;
    };
    const materialized = advanceRoomsAndTurns(s, state, now, turn => {
      if (supersedeWaitingRoutine(s, turn, now)) return true;
      const prior = intentFor(s, turn.id);
      if (!prior && !turn.conclusion && !this.mayFreeze(s, state, turn)) return false;
      const main = isMainThread(state, turn.botId, turn.threadId);
      const providers = main || turn.source === 'watch' ? this.providersFor(s, state, turn.botId, now) : [];
      return syncTurnInLedger(this.ledger, s, rows, turn, {
        now,
        models: modelKeys, providers: providers.map(provider => provider.key),
        ...(main ? { threadOverviewMeta: overviewMeta(turn.botId), providerSummaries: providers.map(provider => provider.summary) } : {}),
        limits, historyMode: !!this.options.history,
        history: injected?.turns.get(turn.id), roomHistoryMode: !!this.options.roomHistory, roomHistory: injected?.rooms.get(turn.id), routines,
        offer: this.offer, draftChoices: this.options.draftChoices, ...(watch ? { watch } : {}),
        anotherAccount: failed => main ? coordinatorAccounts(state, failed.botId, models, runtime, now).length > 0
          : failed.provider !== undefined && providersFor(failed.botId).some(provider => provider.key === failed.provider),
      }, candidate => resolveTurnExecution(state, candidate, models, runtime, providersFor, now));
    }, emit);
    // After the Turns of this pass, so a dream queues behind them.
    const dreamed = syncDreams(s, { tenant: this.ledger.tenant, policy: this.dreaming, models: this.models(), instructionMaxBytes: this.instructionMaxBytes,
      now, refused: botId => botDeviceRefusal(state, botId) !== undefined, history: injected?.dreams, historyMode: !!this.options.history });
    settleDelegations(s, state, now, emit, this.timers, this.rootBudget);
    reportCardDecisions(state, emit);
    // ADR-057 D6 & D10 R9: record immutable executor reports for newly concluded executor Turns, and emit IM needs_you notices.
    for (const turn of Object.values(state.turns)) {
      if (turn.threadId === undefined || isMainThread(state, turn.botId, turn.threadId)) continue;
      const thread = state.threads[turn.threadId];
      if (!thread) continue;
      if (openBefore.has(turn.id) && turn.conclusion !== undefined) {
        const status = statusOfThread(thread);
        recordThreadTurnReport(state, turn, status, executorReportSummary(s, state, turn, status), now, hasIntent);
        if (this.options.channel && status.status === 'needs_you' && status.reason
          && (status.reason.kind === 'failed' || status.reason.kind === 'provider_exhausted')) {
          queueNeedsYouNotice(s, state, turn, intentFor(s, turn.id)?.taskId ?? turn.id, status.reason.kind, now, this.options.channel.threadLink);
        }
      } else if (!blockedBefore.has(turn.id) && turn.status === 'blocked' && !turn.conclusion) {
        if (this.options.channel) {
          queueNeedsYouNotice(s, state, turn, intentFor(s, turn.id)?.taskId ?? turn.id, 'blocked', now, this.options.channel.threadLink);
        }
      }
    }
    const flushedAfter = flushThreadReports(state, hasIntent, now, canDispatch);
    settleThreadCleanups(state, now, emit);
    const autoClosed = autoCloseIdleThreads(state, {
      intent: id => intentRows(s).intent(id),
      submitted: turnId => { const intent = intentFor(s, turnId); return !!intent && !(intent.phase === 'queued' && intent.attempts === 0); },
    }, now, emit, statusOfThread);
    for (const turnId of autoClosed.cancel) this.pendingTurnCancels.add(turnId);
    syncTail(state, s, now, emit);
    return terminalSync || materialized || dreamed || flushedBefore.length > 0 || flushedAfter.length > 0 || autoClosed.cancel.length > 0 || autoClosed.deliver;
  }
  /** Example reconcile loop (§3.10). K4 arms no scan after a settled intent, so the Host checks replies itself. */
  private async flushReplies(): Promise<void> {
    for (const d of Object.values(this.snapshot().delegations)) {
      if (!replyCheckDue(d, this.now())) continue;
      // A compacted chain intent has no readback evidence. It takes the failed readback path and cannot stop the pass.
      const intent = intentFor(this.ledger.snapshot(), d.chainTurnIds.at(-1)!);
      let check: ReplyCheck = { failed: true };
      if (intent) try {
        if (!this.server.tasks.agentMessage) throw new Error('Agent message readback API required');
        check = { taskId: intent.taskId, failed: false,
          readback: await this.server.tasks.agentMessage(intent.taskId, intent.execution.deviceId, intent.execution.payload.agentRef) };
      } catch { check = { taskId: intent.taskId, failed: true }; }
      this.write(s => {
        const state = stateOf(s.application);
        checkReply(state, state.delegations[d.id]!, check, this.now(), (key: string, value: Json) => project(s, key, value), this.timers.uncertainAfterMs, this.rootBudget);
      });
    }
  }
  /**
   * The card step of a pass (ADR-058 D4). It drops the runs whose card has its outcome, aborting the ones that ended unknown
   * (deadline or cancel), claims the due cards in one transaction, and starts each claimed card without awaiting it.
   */
  private flushCards(): void {
    this.reapRuns();
    const starts = claimCardRuns(this.ledger, this.offer, this.now(), id => this.runs.has(id));
    for (const card of starts) this.startCard(card);
  }
  private reapRuns(): void {
    const cards = this.snapshot().cards;
    for (const [id, controller] of this.runs) {
      const card = cards[id];
      if (card && cardRunning(card)) continue;
      this.runs.delete(id);
      if (!card || card.runEnd) controller.abort(new Error(CONNECTOR_OUTCOME_UNKNOWN));
    }
  }
  private startCard(card: CardStart): void {
    const controller = new AbortController();
    this.runs.set(card.id, controller);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<'late'>(resolve => { timer = setTimeout(() => resolve('late'), this.connectorStartTimeoutMs); });
    void Promise.race([Promise.resolve().then(() => this.options.connector.start(card, controller.signal)), late]).then(
      value => value === 'late' ? { end: 'start_timeout' as const } : undefined, (error: unknown) => ({ error })).then(failure => {
      clearTimeout(timer);
      if (!failure || this.closed) return;
      return this.exclusive(async () => {
        this.write(s => {
          const row = stateOf(s.application).cards[card.id];
          if (!row || !cardRunning(row)) return;
          if ('end' in failure) endCardRun(row, failure.end); else settleCardCall(row, { error: failure.error });
        });
        // The start timeout commits before the abort, so a settle that the abort triggers finds the run ended and is refused.
        if ('end' in failure) controller.abort(new Error(CONNECTOR_OUTCOME_UNKNOWN));
        await this.process();
      });
    }).catch(() => {});
  }
  /**
   * Connector API (ADR-058 D4): the end of a card's effect. A running card commits its result or error in one write
   * transaction, and the pass adds its `action_result` Turn. A card that is not running refuses: an unknown or unstarted
   * card, one that already has its outcome, or one whose run ended (deadline, cancel, restart, start timeout). A settle at
   * or after the run deadline ends the card as `deadline` and refuses.
   */
  settleCard(cardId: string, outcome: CardSettle): Promise<CardSettleResult> {
    return this.exclusive(async () => {
      const result = this.write(s => {
        const card = stateOf(s.application).cards[cardId], now = this.now(), settled = settleCardRun(card, outcome, now);
        // ADR-059 D9: a watch card's success writes its watch row in the settle transaction.
        if (settled.outcome === 'settled') settleWatchCardInLedger(s, card!, now);
        return settled;
      });
      await this.process();
      return result;
    });
  }
  /**
   * Owner API (ADR-058 D4). A running card ends with `CONNECTOR_OUTCOME_UNKNOWN` as `cancelled`, its start signal aborts, and
   * a later `settleCard` refuses. A confirmed card that has not started fails with no start. Any other card throws.
   */
  async cancelCard(cardId: string, ...by: PrincipalArg): Promise<void> {
    await this.exclusive(async () => {
      this.ownerOnly(by, 'cancelCard', cardId);
      this.commitKeyless({ kind: 'cancel_card', cardId });
      this.reapRuns();
      await this.process();
    });
  }
  /**
   * ADR-059 D9: each `watch_create` and `watch_update` proposal runs its dry run on the Worker outside any transaction, then
   * one transaction makes its card or records `watch_dry_run_failed:<code>` in the proposing thread.
   */
  private async flushWatchChecks(): Promise<void> {
    const options = this.watch;
    if (!options) return;
    for (const check of Object.values(this.snapshot().watches?.checks ?? {})) {
      let result: Parameters<typeof settleWatchCheck>[2];
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        result = await Promise.race([
          Promise.resolve().then(() => options.dryRun(check.config, controller.signal)),
          new Promise<never>((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error('watch_dry_run_timeout')); }, options.dryRunTimeoutMs!); }),
        ]);
      } catch (error) {
        const code = (error as { code?: unknown } | null)?.code;
        result = { ok: false, code: typeof code === 'string' && /^[a-z_]{1,64}$/.test(code) ? code
          : error instanceof Error && error.message === 'watch_dry_run_timeout' ? 'watch_dry_run_timeout' : 'watch_unreachable' };
      } finally { clearTimeout(timer); }
      this.write(s => {
        const state = stateOf(s.application);
        const card = settleWatchCheck(state, check.id, result, this.watchContext(), this.now(), (key, value) => project(s, key, value));
        if (card) this.deliverPort(state, check.taskId).deliver?.(state.turns[card.turnId]!, `card:${card.id}`, card.action.summary, false);
      });
    }
  }
  private async flushDeliveries(): Promise<void> {
    const port = this.options.channel?.port;
    if (!port) return;
    const deliveries = this.snapshot().channel?.deliveries ?? {}, superseded = supersededDeliveryIds(deliveries);
    if (port.readback) for (const old of Object.values(deliveries).filter(row => row.state === 'unknown' && !superseded.has(row.id))) {
      try {
        const result = await port.readback(old.id);
        this.write(s => {
          const current = stateOf(s.application).channel?.deliveries ?? {}, row = current[old.id];
          if (row && !supersededDeliveryIds(current).has(row.id)) readbackDelivery(row, old.attempts, result, this.now());
        });
      } catch { continue; } // Missing readback evidence leaves this row unknown.
    }
    for (const old of Object.values(this.snapshot().channel?.deliveries ?? {})) {
      const claim = this.write(s => {
        const state = stateOf(s.application), row = state.channel!.deliveries[old.id]!;
        if (row.state !== 'pending' || (row.nextAttemptAt ?? 0) > this.now()) return;
        const route = deliveryRoute(state, row, this.now());
        if (!route) { refuseRoute(state, row); return; }
        if (startDelivery(row, this.now())) return { row, route };
      });
      if (!claim) continue;
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => { controller.abort(); reject(new Error('delivery_timeout')); }, this.deliveryTimeoutMs);
      });
      try {
        const result = await Promise.race([
          Promise.resolve().then(() => port.send({ deliveryId: claim.row.id, route: claim.route, body: claim.row.body }, controller.signal)), deadline,
        ]);
        this.write(s => settleDelivery(stateOf(s.application).channel!.deliveries[claim.row.id]!, claim.row.attempts, result, this.now()));
      } catch {
        // send has started: neither an exception nor a deadline proves absence.
        this.write(s => unknownDelivery(stateOf(s.application).channel!.deliveries[claim.row.id]!, claim.row.attempts,
          controller.signal.aborted ? 'send_timeout' : 'send_failed'));
      } finally { clearTimeout(timer); }
    }
    this.write(s => cleanReplyTokens(s, stateOf(s.application), this.now()));
  }
  /** One sync transaction. In history mode, phase 1 reads the history first, outside the transaction. */
  private async syncWithHistory(): Promise<boolean> {
    const injected = await this.readHistory();
    return this.write((s, rows) => this.sync(s, rows, injected));
  }
  private async readHistory(): Promise<InjectedHistory | undefined> {
    const read = this.options.history, readRoom = this.options.roomHistory;
    if (!read && !readRoom) return undefined;
    const ledger = this.ledger.snapshot(), state = stateOf(ledger.application);
    const injected = { turns: new Map<string, { rows: ContextTurn[]; background?: ContextTurn[]; digest: string }>(), rooms: new Map<string, { rows: RoomMessage[]; digest: string }>(),
      dreams: new Map<string, readonly ContextTurn[] | null>() };
    for (const turn of Object.values(state.turns)) {
      if (!awaitsOffer(ledger, state, turn) || !this.mayFreeze(ledger, state, turn) || this.unread.has(turn.id)) continue;
      const seat = turn.source === 'room_slot' ? state.team.seats[turn.id] : undefined;
      try {
        if (seat && readRoom && !seat.released) {
          const roomId = state.team.rounds[seat.roundId]!.roomId;
          // Q2 A (#883): the Host writes each post to its authority before the next seat reads it. A seat whose room still has
          // an undelivered post waits like a failed read, so the pass does not spin and the timer looks again.
          if (Object.values(ledger.outbox).some(row => row.kind === 'projection' && row.id.startsWith(roomMessageProjection(roomId, ''))
            && (row.value as { roomId?: unknown }).roomId === roomId)) { this.unread.add(turn.id); continue; }
          // A read still open at the seat deadline fails too, so the sync can expire the seat (#883).
          const ms = Math.min(this.historyTimeoutMs, seat.deadline === undefined ? Infinity : seat.deadline - this.now());
          const rows = roomMessages(await bounded(readRoom({ roomId, botId: turn.botId, turnId: turn.id }), ms));
          injected.rooms.set(turn.id, { rows, digest: hash(canonical(rows)) });
        } else if (turn.source !== 'room_slot' && read) {
          // ADR-057 D4: the read names the Turn's thread, and a row of another thread refuses the whole history. A `bot`
          // thread's first Turn also reads its parent thread as background, from the same authority.
          const threadId = turn.threadId!, parent = backgroundThread(state, turn);
          const rows = contextTurns(await bounded(read({ botId: turn.botId, threadId, turnId: turn.id }), this.historyTimeoutMs), threadId);
          const background = parent === undefined ? undefined
            : contextTurns(await bounded(read({ botId: turn.botId, threadId: parent, turnId: turn.id }), this.historyTimeoutMs), parent);
          injected.turns.set(turn.id, background ? { rows, background, digest: hash(canonical({ rows, background })) } : { rows, digest: hash(canonical(rows)) });
        }
      } catch { this.unread.add(turn.id); }
    }
    if (read) for (const { key, botId, turnId } of dreamReads(state)) {
      // A dream reads every thread of its Bot (D4): one memory per Bot.
      injected.dreams.set(key, await bounded(read({ botId, threadId: null, turnId }), this.historyTimeoutMs).then(rows => contextTurns(rows, null)).catch(() => null));
    }
    return injected;
  }
  /** A failed pass still re-arms the timer, so other timer work keeps its times. K4 retries a failed wake call itself. */
  private async process(): Promise<void> {
    try { await this.pass(); } finally { this.armTimer(); }
  }
  /**
   * A failed K4 drain does not stop the rest of the pass, so deliveries and reply checks still move their due times.
   * The pass does not repeat after it, and it rethrows the first drain error for the caller and the SDK hook.
   */
  private async pass(): Promise<void> {
    // An exported domain runs nothing: no sync, send, expiry or K4 drain changes what it holds (#975).
    if (this.snapshot().switchExport) return;
    this.unread.clear();
    await this.refreshQuota();
    let failure: { error: unknown } | undefined;
    let more: boolean;
    do {
      // A failed delivery keeps `delivered = false`. The timer retries it.
      await this.deliverCancels().catch(() => {});
      await this.deliverTurnCancels().catch(() => {});
      const admitted = await this.syncWithHistory();
      this.pinThreadSessions();
      await flushHomes(this.server, this.ledger, this.now);
      this.intentFailures.clear();
      try { await this.core.drain(); } catch (error) { failure ??= { error }; }
      await this.refreshApprovals();
      const refused = this.reportIntentFailures();
      if (refused) failure ??= { error: refused };
      // A delegation cancel or resolve_thread cancel applied in this drain commits pending cancels.
      await this.deliverCancels().catch(() => {});
      await this.deliverTurnCancels().catch(() => {});
      let materialized = await this.syncWithHistory();
      await this.refreshDevices();
      this.flushCards();
      await this.flushWatchChecks();
      materialized = await this.syncWithHistory() || materialized;
      await this.flushReplies();
      materialized = await this.syncWithHistory() || materialized;
      this.pinThreadSessions();
      await this.flushDeliveries();
      const ledger = this.ledger.snapshot();
      // An immediate runtime terminal can create another turn on any pass.
      // Drain to a fixed point, so no application-only turn can lose its wake.
      const state = stateOf(ledger.application);
      more = admitted || materialized || Object.values(ledger.intents).some(intent => intent.phase === 'queued' && intent.cancelReason && !intent.conclusion)
        || Object.values(state.turns).some(turn => turn.status !== 'blocked' && awaitsOffer(ledger, state, turn) && this.mayFreeze(ledger, state, turn) && !this.unread.has(turn.id));
    } while (more && !failure);
    if (failure) throw failure.error;
  }
  private armTimer(): void {
    clearTimeout(this.timer);
    if (!this.closed && !this.snapshot().switchExport) {
      // Durable state is authority. The timer only retries outbox work, expires cards and seals input batches at their window end.
      const ledger = this.ledger.snapshot(), state = stateOf(ledger.application);
      const routines = botRoutines(Object.values(ledger.routines)), watchFacts = this.watch?.facts();
      const statusOfThread = (thread: Thread) => threadStatus(thread, threadFacts(ledger, thread.id, this.owner.id, routines, watchFacts, this.schedulerFacts(ledger, thread)));
      const canDispatch = (botId: string) => !inactive(state.team.bots[botId]) && botDeviceRefusal(state, botId) === undefined;
      // K4 retries a failed wake call from its own timer.
      const due = [...(this.options.channel ? Object.values(state.channel?.deliveries ?? {}).filter(row => row.state === 'pending').map(row => row.nextAttemptAt ?? this.now()) : []),
        ...Object.values(state.channel?.inbounds ?? {}).filter(row => row.reply?.token).map(row => row.reply!.expiresAt),
        ...collaborationDue(state, this.timers, statusOfThread, canDispatch),
        ...quotaDue(state, this.now()),
        ...(this.server.tasks.get && Object.values(ledger.intents).some(intent =>
          intent.phase === 'inflight' && intent.execution.payload.homeAccess === 'memory-reader' && turnForIntent(state.turns, intent.key) !== undefined) ? [this.now() + 1000] : []),
        // #957: a refused device waits only for the readback of a sent write; it never gets a new one.
        ...state.team.homeOperations.filter(op => op.status === 'pending' && (homeSent(op) || !deviceRefusal(state, op.request.deviceId)))
          .map(op => Math.max(this.now() + 1000, op.retryAt ?? 0)),
        ...Object.values(state.delegations).filter(d => d.cancel && !d.cancel.delivered).map(() => this.now() + 1000),
        ...this.unread.size ? [this.now() + 1000] : []];
      if (due.length) {
        this.timer = setTimeout(() => { void this.drain().catch(() => {}); }, Math.max(1, Math.min(60_000, Math.min(...due) - this.now())));
        this.timer.unref?.();
      }
    }
  }
  private async refreshDevices(): Promise<void> {
    if (!this.server.machines) return;
    if (!Object.values(this.snapshot().delegations).some(d => !d.verdict && !d.cancel && (d.status === 'queued' || d.status === 'waiting_device'))) return;
    // A discovery failure must not block execution or invent an offline fact.
    let devices: Awaited<ReturnType<ByokServer['machines']['list']>>;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      devices = await Promise.race([
        this.server.machines.list(),
        new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('Device discovery timed out')), 1000); }),
      ]);
    } catch { return; } finally { clearTimeout(timer); }
    this.write(s => observeDevices(s, stateOf(s.application), new Map(devices.map(d => [d.deviceId, d.connected])),
      (key, value) => project(s, key, value)));
  }
  /** A running card stays running in the ledger; the next Host ends it as `restart`. Its start signal aborts here. */
  async close(): Promise<void> {
    this.closed = true; clearTimeout(this.timer); await this.chain; clearTimeout(this.timer);
    for (const controller of this.runs.values()) controller.abort(new Error('Bot Host is closed'));
    this.runs.clear();
    await this.core.close();
  }
}
