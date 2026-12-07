import type { Daemon, RuntimeAdapter, RuntimeAdapterDescriptor } from '@byok-sdk/client';
import { mergeModelProfile, PROVIDER_ENUM_MAX, type ClassifiedModelProfile, type ModelProfileOverlay } from '@byok-sdk/protocol';
import type { ExecutionTemplate, LedgerState } from '@byok-sdk/server/execution-core';
import { hash } from '@byok-sdk/server/execution-core/canonical';
import { intentFor, type CollaborationState } from './model.js';
import type { ProviderSummary } from './rules/schema.js';
import type { TurnFailure } from './rules/turn.js';

export type BotExecutionTemplate = ExecutionTemplate & { readonly logicalModelId?: string };
export interface ProviderSettings {
  readonly coordinator?: string;
  readonly overlays?: Readonly<Record<string, ModelProfileOverlay>>;
}
export interface ProviderConfiguration extends ProviderSettings {
  readonly bots?: Readonly<Record<string, ProviderSettings>>;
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
  return own(settings?.bots, botId)?.coordinator ?? settings?.coordinator;
}

export function runtimeIdOf(template: BotExecutionTemplate): string | undefined {
  return template.payload.target.lane === 'harness' ? template.payload.target.harnessId : undefined;
}

export function coordinatorMode(runtime: BotRuntimeAccess | undefined, template: BotExecutionTemplate | undefined) {
  const id = template && runtimeIdOf(template);
  return template && id ? runtime?.describe(template.deviceId, id)?.coordinator : undefined;
}

export function validateProviderConfiguration(config: ProviderConfiguration, models: Readonly<Record<string, BotExecutionTemplate>>,
  runtime: BotRuntimeAccess | undefined): void {
  for (const { coordinator } of [config, ...Object.values(config.bots ?? {})]) {
    if (coordinator !== undefined && !coordinatorMode(runtime, own(models, coordinator))) {
      throw new Error(`Invalid coordinator model: ${coordinator}`);
    }
  }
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

export function availableProviders(ledger: LedgerState, state: CollaborationState, botId: string,
  models: Readonly<Record<string, BotExecutionTemplate>>, runtime: BotRuntimeAccess | undefined, now: number,
  bound: (deviceId: string) => boolean, limit = PROVIDER_ENUM_MAX): Array<Provider & { summary: ProviderSummary }> {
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
  selected.sort((a, b) => (a.profile.priority ?? Number.MAX_SAFE_INTEGER) - (b.profile.priority ?? Number.MAX_SAFE_INTEGER));
  const sourced = (field: { value: string; source: string }) => `${field.value} (${field.source})`;
  return selected.slice(0, limit).map((provider, index) => {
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
