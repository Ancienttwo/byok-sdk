import type { Daemon, RuntimeAdapter, RuntimeAdapterDescriptor } from '@byok-sdk/client';
import { mergeModelProfile, PROVIDER_ENUM_MAX, type ClassifiedModelProfile, type ModelProfileOverlay, type RuntimeCapabilities } from '@byok-sdk/protocol';
import type { ExecutionTemplate, LedgerState } from '@byok-sdk/server/execution-core';
import { hash } from '@byok-sdk/server/execution-core/canonical';
import { intentFor, type CollaborationState, type Turn } from './model.js';
import type { ProviderSummary } from './rules/schema.js';
import type { ResolveTurnExecution } from './rules/sync.js';
import { isMainThread } from './rules/threads.js';
import type { TurnFailure } from './rules/turn.js';
import { composeBotExecution } from './team.js';
import { executorTurn } from './thread-scheduling.js';

export type BotExecutionTemplate = ExecutionTemplate & { readonly logicalModelId?: string };
export interface ProviderSettings {
  readonly coordinator?: string;
  readonly overlays?: Readonly<Record<string, ModelProfileOverlay>>;
}
/**
 * The owner's composer pick for the threads a Bot's main opens (ADR-064 D6): one model inside the harness of the Bot's
 * coordinator, so main's own session and cache never move, and an optional reasoning effort for that model. Absent
 * means "auto": main picks from the whole whitelist. It narrows only the choice offered when a thread opens; threads
 * already open keep their provider.
 */
export interface ThreadModelPick {
  readonly model: string;
  readonly effort?: string;
}
export interface BotProviderSettings extends ProviderSettings {
  readonly threadModel?: ThreadModelPick;
}
export interface ProviderConfiguration extends ProviderSettings {
  readonly bots?: Readonly<Record<string, BotProviderSettings>>;
}

type AccountUsage = Awaited<ReturnType<NonNullable<RuntimeAdapter['accountUsage']>>>;
/** The Host's device runtime registry and existing daemon control path. */
export interface BotRuntimeAccess {
  /** Return the descriptor of this runtime on the currently bound device. */
  describe(deviceId: string, runtimeId: string): RuntimeAdapterDescriptor | undefined;
  turnAdmitted(template: BotExecutionTemplate): boolean;
  /** Delegate to the device daemon's runtime.usage control method. */
  accountUsage?(deviceId: string, runtimeId: string): Promise<AccountUsage>;
  pinReaderSessions?(deviceId: string, ...args: Parameters<Daemon['pinReaderSessions']>): void;
}

/** The runtime facts needed to enumerate executor providers. */
export interface BotProviderRuntimeAccess extends Pick<BotRuntimeAccess, 'turnAdmitted'> {
  describe(deviceId: string, runtimeId: string): {
    readonly readerResourceFolders?: boolean;
    readonly capabilities: Readonly<Pick<RuntimeCapabilities, 'resume' | 'durableLane'>>;
  } | undefined;
}

const HOUR_MS = 3_600_000;
const nextHour = (now: number) => Math.floor(now / HOUR_MS + 1) * HOUR_MS;
type QuotaWindow = Pick<Extract<AccountUsage, { kind: 'available' }>['windows'][number], 'usedRatio' | 'scope' | 'resetsAt'>;
type QuotaRead = { readAt: number } & (
  | { kind: 'available'; rateLimited: boolean; windows: QuotaWindow[] }
  | { kind: 'reauth_required' | 'unavailable' | 'unsupported' | 'read_failed' }
);
interface QuotaMark { deviceId: string; provider: string; until: number; turnId: string; scope?: TurnFailure['scope'] }
export interface ProviderLedger {
  configuration?: ProviderConfiguration;
  usage?: Record<string, QuotaRead>;
  exhausted?: Record<string, QuotaMark>;
}
interface Provider {
  key: string;
  template: BotExecutionTemplate;
  runtimeId: string;
  profile: ClassifiedModelProfile;
}

function own<T>(rows: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  return rows && Object.hasOwn(rows, key) ? rows[key] : undefined;
}

export function coordinatorKey(state: CollaborationState, botId: string): string | undefined {
  const settings = state.providers?.configuration;
  return own(settings?.bots, botId)?.coordinator ?? settings?.coordinator ?? own(state.team.bots, botId)?.model;
}

export function runtimeIdOf(template: BotExecutionTemplate): string | undefined {
  return template.payload.target.lane === 'harness' ? template.payload.target.harnessId : undefined;
}

export function coordinatorMode(runtime: BotRuntimeAccess | undefined, template: BotExecutionTemplate | undefined) {
  const id = template && runtimeIdOf(template);
  return template && id ? runtime?.describe(template.deviceId, id)?.coordinator : undefined;
}

const EFFORT_TOKEN = /^[\x21-\x7e]{1,64}$/u;

/**
 * Checks the owner's provider configuration against the models this Host lists. `botModel` is each Bot's own model, the
 * coordinator a Bot's `main` runs on when neither its override nor the App default names one ({@link coordinatorKey}),
 * so a composer pick is checked against the harness main actually uses.
 */
export function validateProviderConfiguration(config: ProviderConfiguration, models: Readonly<Record<string, BotExecutionTemplate>>,
  runtime: BotRuntimeAccess | undefined, botModel: (botId: string) => string | undefined = () => undefined): void {
  for (const { coordinator } of [config, ...Object.values(config.bots ?? {})]) {
    if (coordinator !== undefined && !coordinatorMode(runtime, own(models, coordinator))) {
      throw new Error(`Invalid coordinator model: ${coordinator}`);
    }
  }
  for (const [botId, bot] of Object.entries(config.bots ?? {})) {
    const pick = bot.threadModel;
    if (pick === undefined) continue;
    const template = own(models, pick.model);
    const coordinator = bot.coordinator ?? config.coordinator ?? botModel(botId);
    const main = coordinator === undefined ? undefined : own(models, coordinator);
    const runtimeId = template && runtimeIdOf(template);
    // ADR-064 D6: never another harness than main's, so the conversation's session and cache stay where they are.
    if (!template || !main || !runtimeId || runtimeId !== runtimeIdOf(main) || template.deviceId !== main.deviceId) {
      throw new Error(`Invalid thread model: ${pick.model}`);
    }
    if (pick.effort !== undefined && (!EFFORT_TOKEN.test(pick.effort)
      || runtime?.describe(template.deviceId, runtimeId)?.supportsEffort !== true)) {
      throw new Error(`Invalid thread model effort: ${pick.effort}`);
    }
  }
}

/** The owner's composer pick for `botId`'s new threads, when it names a model this Host still lists. */
export function threadModelPick(state: CollaborationState, botId: string,
  models: Readonly<Record<string, BotExecutionTemplate>>): ThreadModelPick | undefined {
  const pick = own(state.providers?.configuration?.bots, botId)?.threadModel;
  return pick && own(models, pick.model) ? pick : undefined;
}

/**
 * The choice a new thread of `botId` gets: only the picked model while it can take work, else the whole list (auto),
 * so a picked model that ran out of quota never leaves main unable to open a thread.
 */
export function threadChoices<P extends { key: string }>(state: CollaborationState, botId: string,
  models: Readonly<Record<string, BotExecutionTemplate>>, providers: readonly P[]): P[] {
  const pick = threadModelPick(state, botId, models);
  const picked = pick && providers.find(provider => provider.key === pick.model);
  return picked ? [picked] : [...providers];
}

function profileFor(state: CollaborationState, botId: string | undefined, key: string, template: BotExecutionTemplate) {
  const config = state.providers?.configuration;
  const local = botId === undefined ? undefined : own(config?.bots, botId);
  return mergeModelProfile(template.logicalModelId, { ...own(config?.overlays, key), ...own(local?.overlays, key) });
}

function modelsOnDevice(state: CollaborationState, botId: string, models: Readonly<Record<string, BotExecutionTemplate>>): Provider[] {
  const bot = own(state.team.bots, botId);
  if (!bot) return [];
  return Object.entries(models).flatMap(([key, template]) => {
    const profile = profileFor(state, botId, key, template), runtimeId = runtimeIdOf(template);
    return template.deviceId === bot.execution.deviceId && runtimeId && profile.status === 'classified'
      ? [{ key, template, runtimeId, profile }] : [];
  });
}

const usageKey = (deviceId: string, runtimeId: string) => hash([deviceId, runtimeId]);
const markKey = (deviceId: string, provider: string) => hash([deviceId, provider]);

function usesSubscription({ profile, template }: Provider): boolean {
  const { target } = template.payload;
  if (profile.quotaAccount?.value === 'api_key') return false;
  return profile.quotaAccount !== undefined || target.lane === 'harness' && target.selection.mode === 'subscription';
}

function matchingWindows(provider: Provider, read: QuotaRead & { kind: 'available' }): QuotaWindow[] {
  const { target } = provider.template.payload;
  const model = target.lane === 'harness' && 'modelId' in target.selection ? target.selection.modelId : undefined;
  return read.windows.filter(window => window.scope === undefined || window.scope.kind === 'account' || window.scope.name === model);
}

function polledExhaustion(provider: Provider, read: QuotaRead, now: number): number | undefined {
  if (read.kind !== 'available') return undefined;
  const windows = matchingWindows(provider, read);
  const exhausted = windows.filter(window => window.usedRatio >= 1);
  const reset = (window: QuotaWindow) => window.resetsAt === undefined ? nextHour(read.readAt) : Date.parse(window.resetsAt);
  const limiting = exhausted.length ? exhausted : read.rateLimited ? windows : [];
  const until = limiting.length ? Math.max(...limiting.map(reset)) : read.rateLimited ? nextHour(read.readAt) : 0;
  return until > now ? until : undefined;
}

export function providerExhaustion(state: CollaborationState, deviceId: string, key: string, now: number): QuotaMark | undefined {
  const mark = state.providers?.exhausted?.[markKey(deviceId, key)];
  return mark && mark.until > now ? mark : undefined;
}

export function availableProviderModels(state: CollaborationState, botId: string,
  models: Readonly<Record<string, BotExecutionTemplate>>, runtime: BotProviderRuntimeAccess | undefined, now: number,
  bound: (deviceId: string) => boolean): Provider[] {
  const selected = modelsOnDevice(state, botId, models).filter(provider => {
    const { key, template: { deviceId }, runtimeId, profile } = provider;
    if (!profile.enabled || profile.unavailable || !bound(deviceId) || !runtime?.turnAdmitted(provider.template)) return false;
    const descriptor = runtime.describe(deviceId, runtimeId);
    if (!descriptor?.readerResourceFolders || !descriptor.capabilities.resume || descriptor.capabilities.durableLane) return false;
    if (providerExhaustion(state, deviceId, key, now)) return false;
    const usage = usesSubscription(provider) ? state.providers?.usage?.[usageKey(deviceId, runtimeId)] : undefined;
    if (usesSubscription(provider) && usage === undefined) return false;
    return usage?.kind !== 'reauth_required' && usage?.kind !== 'unavailable' && usage?.kind !== 'read_failed'
      && (!usage || polledExhaustion(provider, usage, now) === undefined);
  });
  return selected.sort((a, b) => (a.profile.priority ?? Number.MAX_SAFE_INTEGER) - (b.profile.priority ?? Number.MAX_SAFE_INTEGER));
}

export function availableProviders(ledger: LedgerState, state: CollaborationState, botId: string,
  models: Readonly<Record<string, BotExecutionTemplate>>, runtime: BotProviderRuntimeAccess | undefined, now: number,
  bound: (deviceId: string) => boolean, limit = PROVIDER_ENUM_MAX): Array<Provider & { summary: ProviderSummary }> {
  const sourced = (field: { value: string; source: string }) => `${field.value} (${field.source})`;
  return threadChoices(state, botId, models, availableProviderModels(state, botId, models, runtime, now, bound)).slice(0, limit).map((provider, index) => {
    const { key, template: { deviceId }, runtimeId, profile } = provider;
    const read = usesSubscription(provider) ? state.providers?.usage?.[usageKey(deviceId, runtimeId)] : undefined;
    const windows = read?.kind === 'available' ? matchingWindows(provider, read) : undefined;
    const activeThreads = Object.values(state.turns).filter(turn => turn.provider === key && !turn.conclusion
      && intentFor(ledger, turn.id)?.execution.deviceId === deviceId
      && intentFor(ledger, turn.id)?.phase === 'inflight').length;
    const summary: ProviderSummary = {
      key, priority: index + 1, activeThreads, tier: sourced(profile.tier), capabilities: profile.capabilities.map(sourced),
      ...(profile.logicalModelId === undefined ? {} : { logicalModelId: profile.logicalModelId }),
      ...(profile.bestFor === undefined ? {} : { bestFor: sourced(profile.bestFor) }),
      ...(profile.note === undefined ? {} : { note: sourced(profile.note) }),
      quota: read?.kind ?? (usesSubscription(provider) ? 'not_read' : 'unsupported'),
      ...(read === undefined ? {} : { quotaReadAt: read.readAt }),
      ...(windows === undefined ? {} : { quotaWindows: windows.map(({ usedRatio, resetsAt }) => ({ usedRatio, ...(resetsAt === undefined ? {} : { resetsAt }) })) }),
    };
    return { ...provider, summary };
  });
}

/** ADR-064 D4: an open executor thread without a provider takes the first available model in user order. */
export function assignThreadProviders(state: CollaborationState, providersFor: (botId: string) => readonly Provider[]): void {
  const firstByBot = new Map<string, Provider | undefined>();
  for (const thread of Object.values(state.threads)) {
    if (thread.state !== 'open' || thread.origin === 'main' || thread.provider !== undefined) continue;
    if (!firstByBot.has(thread.botId)) firstByBot.set(thread.botId, providersFor(thread.botId)[0]);
    const first = firstByBot.get(thread.botId);
    if (first) thread.provider = first.key;
  }
}

export function resolveTurnExecution(state: CollaborationState, turn: Turn, models: Readonly<Record<string, BotExecutionTemplate>>,
  runtime: BotRuntimeAccess | undefined, providersFor: (botId: string) => readonly Provider[]): ReturnType<ResolveTurnExecution<ExecutionTemplate>> {
  const bot = state.team.bots[turn.botId]!;
  const main = isMainThread(state, bot.id, turn.threadId), reader = !main && executorTurn(turn);
  if (!main && !reader) {
    return own(models, bot.model) ? { execution: bot.execution } : { reason: `Unavailable model: ${bot.model}` };
  }
  const thread = reader ? state.threads[turn.threadId!] : undefined;
  const key = reader ? thread?.provider : coordinatorKey(state, bot.id);
  const model = key === undefined ? undefined : main ? own(models, key) : providersFor(bot.id).find(provider => provider.key === key)?.template;
  if (key === undefined || !model) return { reason: main && key !== undefined ? `Unavailable coordinator model: ${key}`
    : main ? 'Unavailable coordinator model' : 'Provider unavailable' };
  const execution = composeBotExecution(model, bot);
  // The Bot's Agent home stays on its bound device when App coordinator settings change.
  execution.deviceId = bot.execution.deviceId;
  if (main && runtime !== undefined && !coordinatorMode(runtime, execution)) return { reason: 'Unavailable coordinator runtime' };
  const pick = reader ? threadModelPick(state, bot.id, models) : undefined;
  if (pick?.model === key && pick.effort !== undefined && execution.payload.target.lane === 'harness') {
    execution.payload.target.effort = pick.effort;
  }
  execution.payload.agentRef = { agentId: bot.id, profileRevision: bot.revision };
  if (reader) {
    execution.payload.homeAccess = 'memory-reader';
    if (execution.payload.agentMemory === 'read-write' || execution.payload.agentMemory === 'read-write-if-admitted') {
      execution.payload.agentMemory = 'read-if-admitted';
    }
    delete execution.payload.agentMemoryCommit;
  } else {
    delete execution.payload.homeAccess;
  }
  if (!thread || turn.sealedRoutine) return { execution, provider: key };
  const prior = thread.session;
  const sessionReset = turn.sessionReset === 'resume_failed' ? 'resume_failed'
    : !prior ? undefined : prior.provider !== key ? 'retarget'
    : prior.runtimeId !== runtimeIdOf(model) ? 'runtime_changed'
    : prior.profileRevision !== bot.revision ? 'profile_changed' : undefined;
  const session = prior && !sessionReset
    ? { mode: 'resume' as const, sessionRef: prior.sessionRef } : { mode: 'fresh' as const };
  return { execution, provider: key, session, sessionReset };
}

export function dueQuotaReads(state: CollaborationState, models: Readonly<Record<string, BotExecutionTemplate>>, now: number) {
  const reads = new Map<string, { deviceId: string; runtimeId: string }>();
  for (const [key, template] of Object.entries(models)) {
    const runtimeId = runtimeIdOf(template);
    if (!runtimeId) continue;
    const { deviceId } = template;
    const users = [undefined, ...Object.keys(state.team.bots)];
    if (!users.some(botId => {
      const profile = profileFor(state, botId, key, template);
      return profile.enabled && profile.status === 'classified' && usesSubscription({ key, template, runtimeId, profile });
    })) continue;
    const id = usageKey(deviceId, runtimeId), last = state.providers?.usage?.[id];
    if (!last || nextHour(last.readAt) <= now) reads.set(id, { deviceId, runtimeId });
  }
  return reads;
}

export function recordQuotaRead(state: CollaborationState, id: string, usage: AccountUsage | undefined, now: number): void {
  const data = state.providers ??= {};
  (data.usage ??= {})[id] = usage?.kind === 'available' ? {
    kind: 'available', readAt: now, rateLimited: usage.rateLimited,
    windows: usage.windows.map(({ usedRatio, resetsAt, scope }) => ({
      usedRatio, ...(scope === undefined ? {} : { scope }), ...(resetsAt === undefined ? {} : { resetsAt }),
    })),
  } : { kind: usage?.kind ?? 'read_failed', readAt: now };
}

export function quotaDue(state: CollaborationState, now: number): number[] {
  const provider = state.providers;
  return [
    ...Object.values(provider?.usage ?? {}).flatMap(read => [
      nextHour(Math.max(now, read.readAt)),
      ...(read.kind === 'available' ? read.windows.flatMap(window => window.resetsAt ? [Date.parse(window.resetsAt)] : []) : []),
    ]),
    ...Object.values(provider?.exhausted ?? {}).map(mark => mark.until),
  ].filter(due => due > now);
}

export function markQuotaFailure(state: CollaborationState, models: Readonly<Record<string, BotExecutionTemplate>>,
  turn: { id: string; botId: string; provider: string }, deviceId: string, failure: TurnFailure, now: number): void {
  const providers = modelsOnDevice(state, turn.botId, models);
  const account = providers.find(row => row.key === turn.provider)?.profile.quotaAccount?.value;
  const keys = new Set([turn.provider]);
  if (failure.scope === 'account' && account !== undefined && account !== 'api_key') {
    for (const row of providers) if (row.profile.quotaAccount?.value === account) keys.add(row.key);
  }
  const reset = failure.resetsAt === undefined ? 0 : Date.parse(failure.resetsAt);
  const until = reset > now ? reset : nextHour(now);
  const data = state.providers ??= {}, marks = data.exhausted ??= {};
  for (const provider of keys) {
    const id = markKey(deviceId, provider);
    if ((marks[id]?.until ?? 0) > until) continue;
    marks[id] = { deviceId, provider, until, turnId: turn.id, ...(failure.scope === undefined ? {} : { scope: failure.scope }) };
  }
}

export function clearQuotaFailure(state: CollaborationState, deviceId: string, provider: string): void {
  const marks = state.providers?.exhausted;
  if (marks) delete marks[markKey(deviceId, provider)];
}
