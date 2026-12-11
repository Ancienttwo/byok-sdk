import { buildHandoffPack, PROVIDER_ENUM_MAX, type HandoffPackBudgets } from '@byok-sdk/protocol';
import { HostLedger, hash, time, type LedgerState } from '@byok-sdk/server/execution-core';
import { withHostInstruction } from '../rules/context.js';
import { stateOf, type CollaborationState, type Turn } from '../model.js';
import { ownerThreadId } from '../rules/threads.js';
import { checkLedgerWouldDo } from '../ledger-compatibility.js';
import { DEFAULT_HANDOFF_BUDGETS, outcomeOffer, outcomeSchema, SYSTEM_PROMPT, type CheckedOffer, type OutcomeOffer } from '../schema.js';
import { DEFAULT_CANCEL_GRACE_MS, DEFAULT_INSTRUCTION_MAX_BYTES, minimumInstructionBytes, REPLY_UNCERTAIN_AFTER_MS, rootBudgetPolicy, type DelegationTimers, type RootBudgetPolicy } from '../delegation.js';
import { checkDreamInstruction, dreamPolicy, type DreamPolicy } from '../dream.js';
import { DEFAULT_AUTONOMY } from '../rules/autonomy.js';
import { DEVICE_CONCURRENCY } from '../rules/priority.js';
import { addBot, applyModels, composeBotExecution } from '../team.js';
import { botCompactVeto, K8_FORMAT } from '../compaction.js';
import { HISTORY_MAX_BYTES, HISTORY_MAX_ITEMS } from '../rules/history.js';
import { checkTopology } from '../topology.js';
import { checkSwitchRecords } from '../switch.js';
import { coalescePolicy, type CoalescePolicy } from '../coalesce.js';
import { verified, type Principal } from '../channel.js';
import { watchOptions, type WatchOptions } from '../watches.js';
import type { WatchesState } from '../rules/watches.js';
import { SYSTEM_PROMPT_MAX } from '../rules/schema.js';
import { validateProviderConfiguration, type BotExecutionTemplate, type ProviderConfiguration } from '../providers.js';
import type { BotOptions, HostIntentHandler, HostIntentMessageHandler } from '../host.js';

/** A state with `BOT_WATCH_MAX` live watches of `botId`: the largest `watch_*` enums, for the construction budget check. */
export function watchBudgetState(botId: string): CollaborationState {
  const rows: WatchesState['rows'] = {};
  for (let i = 0; i < 8; i += 1) {
    const id = hash(['watch-budget', i]);
    rows[id] = { id, botId, threadId: id, version: 1, state: 'active', createdAt: 0, config: undefined as never };
  }
  return { ...stateOf({}), watches: { rows, hits: {}, checks: {}, cursors: {} } };
}

/** A synthetic executor Turn for checking `confirmable_action` and `watch_*` schemas at construction and `setOffer`. */
export function executorBudgetTurn(botId: string): Turn {
  return { id: 'check', root: 'check', botId, threadId: ownerThreadId(botId, 'check'), ordinal: 1, source: 'user', request: 'check', hop: 0, status: 'queued', authority: 'owner' };
}

/**
 * Checks an offer across both coordinator and executor roles: composed once, so a Host draft outside the protocol limits
 * fails here and not at each Turn, and with watches, beside the `watch_*` branches at the Bot limit with every catalog
 * source (ADR-059 D9).
 */
export function checkedOfferFor(
  botId: string,
  offer: OutcomeOffer,
  models: Readonly<Record<string, BotExecutionTemplate>>,
  watch: WatchOptions | undefined,
): CheckedOffer {
  const checked = outcomeOffer(offer), modelKeys = Object.keys(models);
  const providers = modelKeys.slice(0, PROVIDER_ENUM_MAX);
  outcomeSchema(botId, stateOf({}), undefined, modelKeys, [], checked, undefined, undefined, undefined, providers);
  outcomeSchema(botId, stateOf({}), executorBudgetTurn(botId), modelKeys, [], checked);
  if (watch) {
    outcomeSchema(botId, watchBudgetState(botId), executorBudgetTurn(botId), modelKeys, [], checked,
      { connection: 'connected', secrets: {}, bots: [botId], catalog: watch.catalog, hostBranches: watch.hostBranches });
  }
  return checked;
}

/**
 * Each template's `instruction` is the Host's base instruction, which every frozen Bot Turn carries after the role prompt
 * (`withHostInstruction`). It must be text, and a Cross-Bot Turn with it must still fit `instructionMaxBytes`.
 */
export function checkHostInstructionsFor(
  models: Readonly<Record<string, BotExecutionTemplate>>,
  promptBound: string,
  instructionMaxBytes: number,
): void {
  for (const [name, template] of Object.entries(models)) {
    const { instruction } = template.payload;
    if (typeof instruction !== 'string') throw new Error(`The instruction of model ${name} must be text`);
    const minimum = minimumInstructionBytes(withHostInstruction(promptBound, instruction));
    if (instructionMaxBytes < minimum) {
      throw new Error(`The instruction of model ${name} needs instructionMaxBytes of at least ${minimum}`);
    }
  }
}

export interface ResolvedHostConfig {
  options: BotOptions;
  persisted: LedgerState;
  configuration: ProviderConfiguration | undefined;
  hostIntentHandlers: ReadonlyMap<string, HostIntentHandler>;
  hostIntentMessageHandlers: ReadonlyMap<string, HostIntentMessageHandler>;
  owner: Principal;
  now: () => number;
  connectorStartTimeoutMs: number;
  deliveryTimeoutMs: number;
  historyTimeoutMs: number;
  contextMaxBytes: number;
  contextTurnLimit: number;
  handoff: HandoffPackBudgets;
  coalesce: CoalescePolicy | undefined;
  watch: WatchOptions | undefined;
  offer: CheckedOffer;
  instructionMaxBytes: number;
  promptBound: string;
  dreaming: DreamPolicy | undefined;
  timers: DelegationTimers;
  rootBudget: RootBudgetPolicy;
  deviceConcurrency: number;
}

/** Validates ledger format/mode invariants and resolves all Host configuration options at construction. */
export function validateAndResolveHostConfig(ledger: HostLedger, rawOptions: BotOptions): ResolvedHostConfig {
  if (!rawOptions.botId || rawOptions.execution.payload.agentRef.agentId !== rawOptions.botId) throw new Error('Select this Bot Agent');
  // Every compaction of this ledger must ask K8 first; the ledger's k8 row is the format of K8 state.
  if (ledger.compactVeto !== botCompactVeto || ledger.formats.k8 !== K8_FORMAT) throw new Error('Open the Host ledger with botLedgerOptions');
  const options: BotOptions = {
    ...rawOptions,
    execution: structuredClone(rawOptions.execution),
    ...(rawOptions.models === undefined ? {} : { models: structuredClone(rawOptions.models) }),
  };
  const models = options.models ?? { default: options.execution };
  const persisted = ledger.snapshot(), state = stateOf(persisted.application), team = state.team;
  const configuration = state.providers?.configuration ?? options.providers;
  if (state.providers?.configuration === undefined && options.providers) {
    validateProviderConfiguration(options.providers, models, options.runtime, botId => (Object.hasOwn(team.bots, botId) ? team.bots[botId]?.model : undefined));
  }
  checkLedgerWouldDo(ledger, state);
  checkTopology(state);
  checkSwitchRecords(state);
  if (options.team === 'external' ? !team.external && Object.keys(team.bots).length : team.external) {
    throw new Error(`This ledger has ${team.external ? 'an external' : 'a local'} team`);
  }
  if (options.persona !== undefined && (options.persona !== 'external' || options.team !== 'external')) {
    throw new Error("The Host persona mode needs team: 'external'");
  }
  if (team.external && !!team.external.persona !== (options.persona === 'external')) {
    throw new Error(`This ledger has ${team.external.persona ? 'Host' : 'K8'} persona projections`);
  }
  const hostIntentHandlers = new Map(Object.entries(options.hostIntents ?? {}));
  const hostIntentMessageHandlers = new Map(Object.entries(options.hostIntentMessages ?? {}));
  for (const name of hostIntentMessageHandlers.keys()) {
    if (!hostIntentHandlers.has(name)) throw new Error(`A Host intent message handler needs the Host intent handler ${name}`);
  }
  for (const [key, { handler }] of Object.entries(stateOf(persisted.application).hostIntents ?? {})) {
    const intent = persisted.intents[hash(key)];
    if (intent && intent.conclusion === undefined && !hostIntentHandlers.has(handler)) {
      throw new Error(`An open Host intent needs the handler ${handler}`);
    }
    if (intent && intent.conclusion === undefined && intent.execution.payload.messageEgress && !hostIntentMessageHandlers.has(handler)) {
      throw new Error(`An open Host intent needs the message handler ${handler}`);
    }
  }
  const owner: Principal = { id: options.owner ?? 'owner', kind: 'human' };
  if (!verified(owner)) throw new Error('Invalid owner principal');
  const now = () => time((options.now ?? Date.now)());
  const connectorStartTimeoutMs = time(options.connectorStartTimeoutMs ?? 5_000);
  if (connectorStartTimeoutMs < 1 || connectorStartTimeoutMs > 2_147_483_647) throw new Error('Invalid connector start timeout');
  const deliveryTimeoutMs = time(options.channel?.sendTimeoutMs ?? 15_000);
  if (deliveryTimeoutMs < 1 || deliveryTimeoutMs > 2_147_483_647) throw new Error('Invalid delivery timeout');
  const historyTimeoutMs = time(options.historyTimeoutMs ?? 10_000);
  if (historyTimeoutMs < 1 || historyTimeoutMs > 2_147_483_647) throw new Error('Invalid history timeout');
  const contextMaxBytes = time(options.contextMaxBytes ?? HISTORY_MAX_BYTES);
  const contextTurnLimit = time(options.contextTurnLimit ?? HISTORY_MAX_ITEMS);
  if (contextMaxBytes < 1 || contextTurnLimit < 1) throw new Error('Invalid ContextPack limits');
  const handoff = options.handoff ?? DEFAULT_HANDOFF_BUDGETS;
  buildHandoffPack([], handoff);
  const coalesce = options.coalesce ? coalescePolicy(options.coalesce, contextMaxBytes) : undefined;
  const watch = options.watches ? watchOptions(options.watches) : undefined;
  const offer = checkedOfferFor(options.botId, options.outcome ?? {}, models, watch);
  const instructionMaxBytes = time(options.instructionMaxBytes ?? DEFAULT_INSTRUCTION_MAX_BYTES);
  const promptBound = watch ? SYSTEM_PROMPT_MAX : SYSTEM_PROMPT;
  const minimum = minimumInstructionBytes(promptBound);
  if (instructionMaxBytes < minimum) throw new Error(`instructionMaxBytes must be at least ${minimum}`);
  checkHostInstructionsFor(models, promptBound, instructionMaxBytes);
  const dreaming = dreamPolicy(options.dreaming);
  if (dreaming) checkDreamInstruction(instructionMaxBytes);
  const timers: DelegationTimers = {
    cancelGraceMs: time(options.cancelGraceMs ?? DEFAULT_CANCEL_GRACE_MS),
    uncertainAfterMs: time(options.uncertainAfterMs ?? REPLY_UNCERTAIN_AFTER_MS),
  };
  if (timers.cancelGraceMs < 1 || timers.uncertainAfterMs < 1) throw new Error('Invalid delegation timers');
  const rootBudget = rootBudgetPolicy(options.rootBudget);
  const deviceConcurrency = time(options.deviceConcurrency ?? DEVICE_CONCURRENCY);
  if (deviceConcurrency < 1) throw new Error('Invalid device concurrency');
  return {
    options, persisted, configuration, hostIntentHandlers, hostIntentMessageHandlers, owner, now,
    connectorStartTimeoutMs, deliveryTimeoutMs, historyTimeoutMs, contextMaxBytes, contextTurnLimit,
    handoff, coalesce, watch, offer, instructionMaxBytes, promptBound, dreaming, timers, rootBudget, deviceConcurrency,
  };
}

/** Bootstraps initial provider config, team/Captain Bot, and current model templates on a non-exported ledger. */
export function initializeHostLedger(
  ledger: HostLedger,
  options: BotOptions,
  models: Readonly<Record<string, BotExecutionTemplate>>,
  configuration: ProviderConfiguration | undefined,
  now: () => number,
): void {
  ledger.transaction(s => {
    const state = stateOf(s.application);
    if (configuration) (state.providers ??= {}).configuration = structuredClone(configuration);
    if (options.team === 'external') {
      state.team.external ??= { revision: 0, ...(options.persona === 'external' ? { persona: true as const } : {}) };
    } else if (!state.team.bots[options.botId]) {
      // ADR-057 D1, D10: first-run Main Bot is Captain with a coordinator persona and its `main` thread.
      addBot(state, {
        id: options.botId, name: 'Captain', role: 'Coordinator',
        persona: "You are Captain, the owner's coordinator. Understand goals, talk through options, dispatch execution to threads or team Bots, and track progress.",
        model: Object.keys(models)[0]!, mainBot: true, archived: false, autonomy: DEFAULT_AUTONOMY,
        revision: options.execution.payload.agentRef.profileRevision, readyRevision: options.execution.payload.agentRef.profileRevision,
        execution: composeBotExecution(options.execution, {}),
      }, now());
    }
    applyModels(state, models);
  });
}
