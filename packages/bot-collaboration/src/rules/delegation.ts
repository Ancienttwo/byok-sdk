import type { BotTurnOutcome } from '@byok-sdk/protocol';
import { hash } from '@byok-sdk/server/execution-core/canonical';
import { addTurn, json, newBudget, stampTurnEnded, type Json, type Rejection, type ReplyEntry, type RootBudgetPolicy, type Turn, type TurnsState, type Verdict } from './turn.js';
import { frame, REPLY_META_MAX_BYTES } from './frame.js';
import { observes, type AutonomyGate } from './autonomy.js';
import { inactive } from './team.js';
import { addThread, delegationThreadId, isMainThread, ThreadError } from './threads.js';

/**
 * Cross-Bot delegation as pure rules (#739 D1): per-root duration/cost budget, the batch join, verdicts, cancel arbitration and
 * the Cross-Bot Request. Each function changes only the slice that the caller gives, does no I/O and takes `now`
 * from the caller. The Host gives the K4 intent facts of each Turn, stores the slice and sends each emitted row.
 */
/**
 * Frozen in the arbitration transaction (§8.8). `delivered` turns true after core.cancel. No `reason` means a user cancel.
 * `target_archived` and `target_suspended` (#1319) are the Host cancel when the target Bot is archived or suspended (§8.4).
 * Their verdict is `refused`.
 */
export interface DelegationCancel { requestedAt: number; targetTurnId: string; delivered: boolean;
  reason?: 'initiator_cancelled' | 'main_bot_cancelled' | 'target_archived' | 'target_suspended' }
export interface Delegation {
  id: string; root: string; fromBotId: string; fromTurnId: string; fromTaskId: string; index: number;
  toBotId: string; toAgentRef?: { agentId: string; profileRevision: string }; toDeviceId?: string;
  request: string; hop: number; requestTurnId?: string; chainTurnIds: string[]; batch: string;
  status: 'queued' | 'waiting_device' | 'running' | 'reply_pending' | 'reply_held' | 'uncertain' | 'resolved';
  revision: number; nextCheckAt?: number; checks?: number; pendingSince?: number;
  verdict?: Verdict; reason?: string; reply?: string; continuationRefused?: true; partial?: true; replyTurnId?: string;
  uncertainSince?: number; resolvedAt?: number;
  cancel?: DelegationCancel;
  /** First observed claim of the current chain Turn (§8.3). */
  claimed?: { turnId: string; at: number };
  /** A chain Turn still open at the verdict. Its later terminal goes to audit only. */
  lateTurnId?: string;
  /**
   * The verdict has no reply Turn because the initiator is archived (§8.5) or suspended (#1319), or because the owner closed
   * the thread that started the delegation (ADR-057 D4a).
   */
  undelivered?: 'initiator_archived' | 'initiator_suspended' | 'thread_closed';
}
/**
 * One A outcome. `released` is set at the first report, or when every accepted delegation is uncertain (§3.5).
 */
export interface Batch { id: string; delegationIds: string[]; released?: true }
/**
 * The receipt of one accepted Agent message, written while the Turn still runs. A Host shows a reply only when the intent of
 * `turnId` concluded `succeeded` with this task id (#1762): any other reply was accepted, but its Turn outcome was not applied.
 */
export interface AcceptedReply {
  /** The intent key. For a Bot Turn, it is the Turn id. */
  turnId: string; messageId: string; contentHash: string; contentType: string; acceptedAt: number;
  /** Stored only for delegation chain Turns. */
  body?: string;
}
/** The Bot fields that delegation reads. */
export interface DelegationBot {
  readonly id: string; readonly name: string; readonly archived: boolean; readonly participation?: 'suspended';
  readonly execution: { readonly deviceId: string; readonly payload: { readonly agentRef: { readonly agentId: string; readonly profileRevision: string } } };
}
/** The collaboration rows that delegation reads and changes. */
export interface DelegationState extends TurnsState {
  team: { bots: Readonly<Record<string, DelegationBot>> };
  delegations: Record<string, Delegation>; batches: Record<string, Batch>;
  replies: Record<string, AcceptedReply>; rejected: Rejection[]; audit: string[];
  sequence: number;
}
/** The rows that the Cross-Bot Request and the ContextPack delegation views read. */
export interface DelegationView {
  team: { bots: Readonly<Record<string, { readonly name: string }>> };
  delegations: Record<string, Delegation>; replies: Record<string, AcceptedReply>;
  /** The thread of a delegation is the thread of the Turn that started it (`fromTurnId`). */
  turns: Readonly<Record<string, Pick<Turn, 'botId' | 'threadId'>>>;
}
/** The same values as the K4 intent `Conclusion`. Rules do not import K4 types. */
export type Conclusion = 'succeeded' | 'failed' | 'declined' | 'cancelled' | 'expired' | 'superseded';
/** The current K4 intent of one Turn. */
export interface IntentFact { taskId: string; conclusion?: Conclusion; cancelReason?: 'expired' | 'cancelled' }
/** K4 facts by Turn id. A Turn with no K4 intent has no facts. */
export interface IntentFacts {
  intent(turnId: string): IntentFact | undefined;
  /** An execution of any generation started, or has a terminal that is not a decline. */
  started(turnId: string): boolean;
  /** The decline code of the current execution's terminal, if it is a decline. */
  declineCode(turnId: string): string | undefined;
  /** The device of a delivered offer of an inflight intent that no device has claimed yet. */
  offeredTo(turnId: string): string | undefined;
}

/** Host cap on a delegated Bot's accepted reply (Q8). consumeMessage checks it too. */
export const BOT_REPLY_MAX_BYTES = 8192;
/** Header, end line and line breaks of one framed block. */
export const FRAME_MAX_BYTES = 96;
/** ADR-057 D5 / ADR-041 §6.2: self-continuation cap per thread and total per root. */
export const THREAD_CONTINUATION_LIMIT = 4;
export const ROOT_CONTINUATION_LIMIT = 16;
/** ADR-041 §6.2: default per-root execution duration cap (2 hours); `maxCost` and `maxTokens` are unset (unlimited) by default. */
export const DEFAULT_ROOT_MAX_DURATION_MS = 2 * 60 * 60 * 1000;
export type { RootBudgetPolicy };
export const DEFAULT_ROOT_BUDGET: RootBudgetPolicy = { maxDurationMs: DEFAULT_ROOT_MAX_DURATION_MS };
/** Validates and normalizes `BotOptions.rootBudget` (ADR-041 §6.2, ADR-0085). */
export function rootBudgetPolicy(options?: RootBudgetPolicy): RootBudgetPolicy {
  if (!options) return DEFAULT_ROOT_BUDGET;
  const maxDurationMs = options.maxDurationMs === undefined ? DEFAULT_ROOT_MAX_DURATION_MS : options.maxDurationMs;
  if (!Number.isFinite(maxDurationMs) || maxDurationMs <= 0) {
    throw new Error('rootBudget.maxDurationMs must be a positive finite number');
  }
  if (options.maxCost !== undefined && (!Number.isFinite(options.maxCost) || options.maxCost <= 0)) {
    throw new Error('rootBudget.maxCost must be a positive finite number');
  }
  if (options.maxTokens !== undefined && (!Number.isFinite(options.maxTokens) || options.maxTokens < 0)) {
    throw new Error('rootBudget.maxTokens must be a non-negative finite number');
  }
  return {
    maxDurationMs,
    ...(options.maxCost === undefined ? {} : { maxCost: options.maxCost }),
    ...(options.maxTokens === undefined ? {} : { maxTokens: options.maxTokens }),
  };
}
/** Validates a per-root budget override persisted on `Budget.policy` (ADR-0085). Absent fields inherit the Host default. */
export function rootBudgetOverride(options: RootBudgetPolicy): RootBudgetPolicy {
  const { maxDurationMs, maxCost, maxTokens } = options;
  if (maxDurationMs === undefined && maxCost === undefined && maxTokens === undefined) {
    throw new Error('Per-root budget override must set at least one limit');
  }
  if (maxDurationMs !== undefined && (!Number.isFinite(maxDurationMs) || maxDurationMs <= 0)) {
    throw new Error('rootBudget.maxDurationMs must be a positive finite number');
  }
  if (maxCost !== undefined && (!Number.isFinite(maxCost) || maxCost <= 0)) {
    throw new Error('rootBudget.maxCost must be a positive finite number');
  }
  if (maxTokens !== undefined && (!Number.isFinite(maxTokens) || maxTokens < 0)) {
    throw new Error('rootBudget.maxTokens must be a non-negative finite number');
  }
  return {
    ...(maxDurationMs === undefined ? {} : { maxDurationMs }),
    ...(maxCost === undefined ? {} : { maxCost }),
    ...(maxTokens === undefined ? {} : { maxTokens }),
  };
}
/** Effective budget policy for `root`: its persisted per-root override merged over the Host default `policy`. */
export function effectiveRootBudget(
  state: Pick<TurnsState, 'budgets'>,
  root: string,
  policy: RootBudgetPolicy = DEFAULT_ROOT_BUDGET,
): RootBudgetPolicy {
  const override = state.budgets[root]?.policy;
  return override ? { ...policy, ...override } : policy;
}
export const HOP_LIMIT = 4;
export const DEFAULT_INSTRUCTION_MAX_BYTES = 65_536;
/** Roster entry: 64-byte id, name <= 40 and role <= 80 code points at 6 bytes each, keys. */
export const ROSTER_ENTRY_MAX_BYTES = 848;
/** historyWindow with its notice, and the keys of truncated arrays. */
export const CONTEXT_FIXED_MAX_BYTES = 1024;
export const REPLY_REQUEST_MAX_BYTES = 2 * (BOT_REPLY_MAX_BYTES + REPLY_META_MAX_BYTES + FRAME_MAX_BYTES);
export const BOT_REQUEST_MAX_BYTES = 4000 + REPLY_META_MAX_BYTES + FRAME_MAX_BYTES;
export const REPLY_RETRY_MAX_MS = 60_000;
export const REPLY_UNCERTAIN_AFTER_MS = 30 * 60_000;
/** §8.3 (Q9): a cancel with no terminal, and a claimed attempt with no terminal, show `uncertain`. */
export const DEFAULT_CANCEL_GRACE_MS = 60_000;
export interface DelegationTimers { cancelGraceMs: number; uncertainAfterMs: number }
const DEFAULT_TIMERS: DelegationTimers = { cancelGraceMs: DEFAULT_CANCEL_GRACE_MS, uncertainAfterMs: REPLY_UNCERTAIN_AFTER_MS };
const TEAM_BOT_LIMIT = 24;
/** §8.8: the Main Bot cancel enum lists at most this many open delegations, newest first. */
export const OPEN_DELEGATIONS_MAX_ITEMS = 24;
const OPEN_REQUEST_MAX_CODE_POINTS = 80;
/** Listed entry: three 64-byte ids, status, request <= 80 code points at 6 bytes each, keys. */
export const OPEN_DELEGATION_ENTRY_MAX_BYTES = 768;
/** The listed entries, the omitted count and its notice, and the keys. */
export const OPEN_DELEGATIONS_MAX_BYTES = OPEN_DELEGATIONS_MAX_ITEMS * OPEN_DELEGATION_ENTRY_MAX_BYTES + 256;

export function isCrossBot(turn: Turn): boolean { return turn.source === 'bot_request' || turn.source === 'bot_reply'; }
/** UTF-8 bytes of the instruction parts around the Request and ContextPack sections. */
export function instructionOverhead(prompt: string): number {
  return Buffer.byteLength(`${prompt}\n\nRequest:\n\n\nContextPack:\n`, 'utf8');
}
/** Construction check (§3.7): P + max(R_reply, R_req) + F_max. A Main Bot reply Turn also lists open delegations (§8.8). */
export function minimumInstructionBytes(prompt: string): number {
  return instructionOverhead(prompt) + Math.max(REPLY_REQUEST_MAX_BYTES, BOT_REQUEST_MAX_BYTES)
    + TEAM_BOT_LIMIT * ROSTER_ENTRY_MAX_BYTES + CONTEXT_FIXED_MAX_BYTES + OPEN_DELEGATIONS_MAX_BYTES;
}

export type Publish = (id: string, value: Json) => void;
const cut = (text: string, codePoints: number) => [...text].slice(0, codePoints).join('');

// Per-root duration and cost budget ledger (ADR-041 §6.2). Each execution moves active -> settled or active -> released.
function budget(state: Pick<TurnsState, 'budgets'>, root: string) {
  return state.budgets[root] ??= newBudget();
}
/** Reserves an active execution run against `root` so in-flight elapsed duration/cost counts immediately. Idempotent by `executionId`. */
export function reserveRootBudget(state: Pick<TurnsState, 'budgets'>, root: string, executionId: string, startedAt: number, estimatedCost?: number): void {
  const row = budget(state, root);
  if (row.settled?.[executionId] || row.active?.[executionId]) return;
  (row.active ??= {})[executionId] = { startedAt, ...(estimatedCost === undefined ? {} : { estimatedCost }) };
}
/** Releases an active reservation that never ran (e.g., cancelled before claim or declined without execution). */
export function releaseRootBudget(state: Pick<TurnsState, 'budgets'>, root: string, executionId: string): void {
  const row = state.budgets[root];
  if (!row?.active || !Object.hasOwn(row.active, executionId)) return;
  delete row.active[executionId];
  if (!Object.keys(row.active).length) delete row.active;
}
/** Settles observed duration, cost, and tokens of one execution into `budgets[root]`. Idempotent by `executionId`. */
export function settleRootBudget(
  state: Pick<TurnsState, 'budgets'>,
  root: string,
  executionId: string,
  usage: { readonly durationMs?: number; readonly cost?: number; readonly tokens?: number; readonly endedAt?: number },
): void {
  const row = budget(state, root);
  if (row.settled?.[executionId]) return;
  const active = row.active && Object.hasOwn(row.active, executionId) ? row.active[executionId] : undefined;
  if (active) {
    delete row.active![executionId];
    if (!Object.keys(row.active!).length) delete row.active;
  }
  const durationMs = usage.durationMs !== undefined && Number.isFinite(usage.durationMs) && usage.durationMs >= 0
    ? usage.durationMs
    : active && usage.endedAt !== undefined ? Math.max(0, usage.endedAt - active.startedAt) : 0;
  const cost = usage.cost !== undefined && Number.isFinite(usage.cost) && usage.cost >= 0 ? usage.cost : 0;
  const tokens = usage.tokens !== undefined && Number.isFinite(usage.tokens) && usage.tokens >= 0 ? usage.tokens : 0;
  row.spentDurationMs += durationMs;
  row.spentCost += cost;
  row.spentTokens += tokens;
  (row.settled ??= {})[executionId] = true;
}
/** Cumulative spent + live active duration, cost, and tokens for `root` at `now` (ADR-041 §6.2, ADR-0085). */
export function rootBudgetSpent(state: Pick<TurnsState, 'budgets'>, root: string, now: number): {
  durationMs: number; cost: number; tokens: number; settledDurationMs: number; settledCost: number; settledTokens: number;
} {
  const row = state.budgets[root];
  if (!row) return { durationMs: 0, cost: 0, tokens: 0, settledDurationMs: 0, settledCost: 0, settledTokens: 0 };
  let activeDurationMs = 0;
  let activeCost = 0;
  for (const run of Object.values(row.active ?? {})) {
    activeDurationMs += Math.max(0, now - run.startedAt);
    if (run.estimatedCost !== undefined && Number.isFinite(run.estimatedCost) && run.estimatedCost > 0) activeCost += run.estimatedCost;
  }
  return {
    durationMs: row.spentDurationMs + activeDurationMs,
    cost: row.spentCost + activeCost,
    tokens: row.spentTokens,
    settledDurationMs: row.spentDurationMs,
    settledCost: row.spentCost,
    settledTokens: row.spentTokens,
  };
}
/** Whether `root` has reached its effective `maxDurationMs`, `maxCost`, or `maxTokens` limit at `now` (ADR-041 §6.2, ADR-0085). */
export function rootBudgetExhausted(state: Pick<TurnsState, 'budgets'>, root: string, policy: RootBudgetPolicy = DEFAULT_ROOT_BUDGET, now = 0): boolean {
  const effective = effectiveRootBudget(state, root, policy);
  const spent = rootBudgetSpent(state, root, now);
  return (effective.maxDurationMs !== undefined && spent.durationMs >= effective.maxDurationMs)
    || (effective.maxCost !== undefined && spent.cost >= effective.maxCost)
    || (effective.maxTokens !== undefined && spent.tokens >= effective.maxTokens);
}

function publish(d: Delegation, emit: Publish): void {
  d.revision++;
  emit(`delegation:${d.id}:${d.revision}`, json({ id: d.id, revision: d.revision, root: d.root, fromBotId: d.fromBotId, toBotId: d.toBotId,
    request: d.request, status: d.status, verdict: d.verdict, reason: d.reason, replyTurnId: d.replyTurnId, undelivered: d.undelivered }));
}
function close(d: Delegation, verdict: Verdict, now: number, reason?: string, reply?: string): void {
  d.verdict = verdict; d.status = 'resolved'; d.resolvedAt = now;
  if (reason) d.reason = reason;
  if (reply) d.reply = reply;
  delete d.nextCheckAt;
}
function entry(d: Delegation): ReplyEntry {
  return { delegationId: d.id, from: d.toBotId, request: d.request, verdict: d.verdict!,
    ...(d.reason ? { reason: d.reason } : {}), ...(d.reply ? { reply: d.reply } : {}),
    ...(d.continuationRefused ? { continuationRefused: true as const } : {}), ...(d.partial ? { partial: true as const } : {}) };
}
/**
 * Delivery (§8.2, §6.2): one reply Turn per report. Accepted delegations always deliver a runnable reply Turn (I8).
 * A refusal-only report runs A's model when the root budget is not exhausted; when exhausted it records `delivery only`.
 */
function report(state: DelegationState, _batch: Batch, rows: Delegation[], id: string, refusalReport: boolean, now: number,
  rootBudget: RootBudgetPolicy): void {
  const origin = state.turns[rows[0]!.fromTurnId]!;
  const initiator = inactive(state.team.bots[origin.botId]);
  if (initiator) {
    // §8.5: the verdict stays in the ledger, with no reply Turn. The projection shows why.
    for (const row of rows) row.undelivered = `initiator_${initiator}`;
  } else if (origin.threadId !== undefined && state.threads[origin.threadId]?.state === 'closed') {
    // ADR-057 D4a: a reply to a closed thread is recorded, and starts no Turn.
    for (const row of rows) row.undelivered = 'thread_closed';
  } else {
    const deliveryOnly = refusalReport && rootBudgetExhausted(state, origin.root, rootBudget, now);
    const replies = rows.map(entry);
    const turn = addTurn(state, { id, root: origin.root, source: 'bot_reply', botId: origin.botId, threadId: origin.threadId!, hop: origin.hop,
      authority: origin.authority ?? 'bot', replies, ...(refusalReport ? { refusalReport } : {}),
      request: `Delegation replies: ${replies.map(r => `${r.from} ${r.verdict}${r.reason ? ` (${r.reason})` : ''}`).join('; ')}` });
    if (deliveryOnly) {
      turn.status = 'delivered';
      turn.conclusion = 'delivered';
      stampTurnEnded(state, turn, now);
    }
    for (const row of rows) row.replyTurnId = id;
  }
}
/**
 * Fan-in join (§3.5). The first report waits until every accepted delegation of
 * the batch has a verdict or is uncertain. It carries every verdict so far,
 * apply-time refusals included. With every accepted delegation uncertain there
 * is no batch Turn. After the release, each verdict reports in its own Turn.
 * `d` is the delegation that just got its verdict. Returns the reported rows.
 */
function deliver(state: DelegationState, batch: Batch, now: number, d?: Delegation, rootBudget: RootBudgetPolicy = DEFAULT_ROOT_BUDGET): Delegation[] {
  const rows = batch.delegationIds.map(id => state.delegations[id]!);
  const accepted = rows.filter(row => row.requestTurnId);
  const unreported = rows.filter(row => row.verdict && !row.replyTurnId && !row.undelivered);
  if (!batch.released) {
    if (accepted.some(row => !row.verdict && row.status !== 'uncertain')) return [];
    batch.released = true;
    if (accepted.length && !accepted.some(row => row.verdict)) return [];
    // A batch of one keeps the single key `H('bot_reply', delegationId)`.
    report(state, batch, unreported, hash(['bot_reply', accepted.length === 1 ? accepted[0]!.id : batch.id]), !accepted.length, now, rootBudget);
    return unreported;
  }
  if (!d || d.replyTurnId) return [];
  const late = [d, ...unreported.filter(row => row !== d && !row.requestTurnId)];
  report(state, batch, late, hash(['bot_reply', d.id]), false, now, rootBudget);
  return late;
}
/** Set the verdict once, then deliver it through the batch join. */
export function resolveDelegation(state: DelegationState, d: Delegation, verdict: Verdict, now: number, emit: Publish,
  reason?: string, reply?: string, rootBudget: RootBudgetPolicy = DEFAULT_ROOT_BUDGET): boolean {
  if (d.verdict) return false;
  close(d, verdict, now, reason, reply);
  for (const row of new Set([d, ...deliver(state, state.batches[d.batch]!, now, d, rootBudget)])) publish(row, emit);
  return true;
}

/**
 * Apply every delegate item of one outcome (§3.1). Self items keep the continuation path (<= 4 per thread, <= 16 per root).
 * The accepted cross-Bot items form one batch (§3.5) subject to `rootBudget` (ADR-041 §6.2) and `HOP_LIMIT` (4).
 * #1229: an observing Bot records a cross-Bot item as would-do: no delegation row, no bot_request Turn.
 */
export function applyDelegate(state: DelegationState, turn: Turn, taskId: string, outcome: BotTurnOutcome,
  now: number, emit: Publish, accept: (action: string, work: () => void) => void, gate: AutonomyGate,
  rootBudget: RootBudgetPolicy = DEFAULT_ROOT_BUDGET): { successor: boolean } {
  let successor = false;
  const rows: Delegation[] = [];
  const accepted: Delegation[] = [];
  const titles = new Map<string, string>();
  // ADR-057 D4a: a Turn of a closed thread delegates nothing.
  if (outcome.delegate?.length && turn.threadId !== undefined && state.threads[turn.threadId]?.state === 'closed') {
    for (const _ of outcome.delegate) accept('delegate', () => { throw new ThreadError('thread_closed', 'The thread is closed'); });
    return { successor };
  }
  const main = isMainThread(state, turn.botId, turn.threadId);
  outcome.delegate?.forEach((action, index) => {
    const id = hash([taskId, 'delegate', index]);
    if (action.to === turn.botId) {
      accept('delegate', () => {
        if (main || turn.source === 'watch') {
          throw new Error(main ? 'Coordinator main Turn cannot self-continue' : 'This Turn cannot self-continue');
        }
        if (state.turns[id]) { successor = true; return; }
        const limits = budget(state, turn.root);
        const threadId = turn.threadId!;
        const threadCont = limits.threadContinuations?.[threadId] ?? 0;
        if (threadCont >= THREAD_CONTINUATION_LIMIT) throw new Error(`Continuation budget is ${THREAD_CONTINUATION_LIMIT}`);
        if (limits.continuation >= ROOT_CONTINUATION_LIMIT) throw new Error(`Root continuation budget is ${ROOT_CONTINUATION_LIMIT}`);
        if (rootBudgetExhausted(state, turn.root, rootBudget, now)) throw new Error('budget_exhausted');
        limits.continuation++;
        (limits.threadContinuations ??= {})[threadId] = threadCont + 1;
        // A continuation keeps the thread, hop, authority and the open delegation of its parent.
        addTurn(state, { id, root: turn.root, source: 'continuation', request: action.request, botId: turn.botId, threadId, hop: turn.hop,
          authority: turn.authority ?? 'bot', ...(turn.delegationId ? { delegationId: turn.delegationId } : {}) });
        if (turn.delegationId) state.delegations[turn.delegationId]!.chainTurnIds.push(id);
        successor = true;
      });
      return;
    }
    if (state.delegations[id]) return;
    const roleRefusal = !main || turn.source === 'watch' ? 'not_main_thread' : undefined;
    if (!roleRefusal && observes(gate)) { gate.record('delegate', index, json(action)); return; }
    const target = inactive(state.team.bots[action.to]);
    const row: Delegation = { id, root: turn.root, fromBotId: turn.botId, fromTurnId: turn.id, fromTaskId: taskId, index,
      toBotId: action.to, request: action.request, hop: turn.hop + 1, chainTurnIds: [], batch: taskId, status: 'queued', revision: 0 };
    titles.set(id, action.title);
    const reason = roleRefusal ?? (target ? `target_${target}` : row.hop > HOP_LIMIT ? 'hop_limit' : undefined);
    state.delegations[id] = row;
    rows.push(row);
    if (reason) close(row, 'refused', now, reason);
    else accepted.push(row);
  });
  if (!rows.length) return { successor };
  // Root duration/cost admission (ADR-041 §6.2): refuse from the last index when exhausted.
  while (accepted.length && rootBudgetExhausted(state, turn.root, rootBudget, now)) {
    close(accepted.pop()!, 'refused', now, 'budget_exhausted');
  }
  const batch: Batch = state.batches[taskId] = { id: taskId, delegationIds: rows.map(row => row.id) };
  for (const row of rows) {
    if (row.verdict) state.rejected.push({ botId: turn.botId, threadId: turn.threadId, taskId, action: 'delegate', reason: row.reason! });
  }
  for (const row of accepted) {
    const target = state.team.bots[row.toBotId]!;
    Object.assign(row, { toAgentRef: { ...target.execution.payload.agentRef },
      toDeviceId: target.execution.deviceId, requestTurnId: row.id, chainTurnIds: [row.id] });
    // ADR-057 D8: on B, the delegation is a thread named by the delegate title. A's side opens no thread.
    const thread = addThread(state, { id: delegationThreadId(row.id), botId: target.id, title: titles.get(row.id)!, origin: 'delegation', createdAt: now });
    addTurn(state, { id: row.id, root: turn.root, source: 'bot_request', request: row.request, botId: target.id, threadId: thread.id,
      hop: row.hop, authority: 'bot', delegationId: row.id });
  }
  deliver(state, batch, now, undefined, rootBudget);
  for (const row of rows) publish(row, emit);
  return { successor };
}

/** Claim (reserves live execution against root budget), the claim time of a chain Turn, and queued -> running. */
export function observeStart(state: DelegationState, turn: Turn, now: number, emit: Publish, taskId?: string): void {
  reserveRootBudget(state, turn.root, taskId ?? turn.id, now);
  const d = turn.delegationId ? state.delegations[turn.delegationId] : undefined;
  if (!d || d.verdict) return;
  const fresh = d.claimed?.turnId !== turn.id;
  if (fresh) d.claimed = { turnId: turn.id, at: now };
  // A successor that starts after an uncertain claim runs again (§8.3: a later terminal gives the normal verdict).
  if (d.status === 'queued' || d.status === 'waiting_device' || fresh && d.status === 'uncertain' && !d.cancel) { d.status = 'running'; publish(d, emit); }
}
/** Presence is display evidence only. It never controls submit, expiry, or a verdict. */
export function observeDevices(state: DelegationState, facts: IntentFacts, devices: ReadonlyMap<string, boolean>, emit: Publish): void {
  for (const d of Object.values(state.delegations)) {
    if (d.verdict || d.cancel || d.status !== 'queued' && d.status !== 'waiting_device') continue;
    const key = d.chainTurnIds.at(-1) ?? '', intent = facts.intent(key);
    // Persona waits and FIFO waits remain queued. Only a delivered, unclaimed offer waits for a device.
    const device = intent && !intent.conclusion ? facts.offeredTo(key) : undefined;
    if (device === undefined) continue;
    const connected = devices.get(device);
    if (connected === undefined) continue;
    const status = connected ? 'queued' : 'waiting_device';
    if (d.status !== status) { d.status = status; publish(d, emit); }
  }
}
/** Display only (§8.3). An uncertain delegation no longer holds back its batch. */
function uncertain(state: DelegationState, d: Delegation, now: number, emit: Publish, rootBudget: RootBudgetPolicy = DEFAULT_ROOT_BUDGET): void {
  d.status = 'uncertain'; d.uncertainSince = now; publish(d, emit);
  for (const row of deliver(state, state.batches[d.batch]!, now, undefined, rootBudget)) publish(row, emit);
}
/**
 * Cancel verdict. A reply accepted before the cancel rides along as partial (§8.8).
 * An archived or suspended target gives `refused`, and its accepted reply is audit only (§8.4).
 */
function resolveCancel(state: DelegationState, d: Delegation, taskId: string | undefined, now: number, emit: Publish,
  rootBudget: RootBudgetPolicy = DEFAULT_ROOT_BUDGET): void {
  const reply = taskId !== undefined && state.replies[taskId]?.body !== undefined ? taskId : undefined;
  const reason = d.cancel!.reason;
  if (reason === 'target_archived' || reason === 'target_suspended') {
    if (reply) state.audit.push(`Delegation reply after ${reason === 'target_archived' ? 'archive' : 'suspension'}: ${d.id} ${reply}`);
    resolveDelegation(state, d, 'refused', now, emit, reason, undefined, rootBudget);
    return;
  }
  if (reply) d.partial = true;
  resolveDelegation(state, d, 'cancelled', now, emit, d.cancel!.reason ?? 'user_cancelled', reply, rootBudget);
}
const CANCELLABLE = new Set<Delegation['status']>(['queued', 'waiting_device', 'running', 'reply_pending']);
/**
 * The result of an owner cancel (#1405). `cancelled` confirms the cancel committed, not necessarily its settlement.
 * Turn/delegation replays that return `cancel_pending` or `already_settled` write nothing and send no cancel.
 */
export type CancelOutcome = 'cancelled' | 'cancel_pending' | 'already_settled';
export interface TurnCancelResult { turnId: string; result: CancelOutcome; conclusion?: string }
export interface DelegationCancelResult { delegationId: string; result: CancelOutcome; verdict?: Verdict }
/**
 * `cancelTurn` refuses with `cancelDelegation`'s codes on a chain Turn, and `cancelDelegation` with `unknown_delegation` or with
 * `not_cancellable` for a delegation whose state a cancel cannot act on: end a `reply_held` or `uncertain` one with
 * `abandonDelegation` (#1405). `key` is the delegation id. A delegation is no intent key, so this is not a `HostIntentError`.
 */
export class DelegationError extends Error {
  constructor(readonly key: string, readonly code: 'unknown_delegation' | 'not_cancellable', message: string) {
    super(message); this.name = 'DelegationError';
  }
}
/**
 * A refused intent key. `cancelHostIntent` (#1320): `unknown_intent` for a key with no Host intent, or `not_host_intent` for a
 * Bot Turn. `failStuckIntent` (#1405): `unknown_intent` for a key with no K4 intent, `already_settled`, or `not_stuck` for an
 * intent whose terminal K8 did not refuse. `cancelHostIntents` (#2003) also refuses `inflight`, and `rejected` lists every
 * refused key in input order. `key` and `code` name the first refusal.
 */
export class HostIntentError extends Error {
  readonly rejected: readonly { key: string; code: HostIntentError['code'] }[];
  constructor(readonly key: string, readonly code: 'unknown_intent' | 'not_host_intent' | 'already_settled' | 'not_stuck' | 'inflight', message: string,
    rejected: readonly { key: string; code: HostIntentError['code'] }[] = [{ key, code }]) {
    super(message); this.name = 'HostIntentError'; this.rejected = rejected;
  }
}
/**
 * `cancelled`: the intent was not submitted and its cancel committed. `conclusion` is optional: a `drainError` or
 * `wakePending` result can precede settlement, which waits for a later successful drain. Replay then returns
 * `already_settled` with the conclusion. `cancel_pending`: the SDK cancel was requested and K4 awaits its terminal;
 * `conclusion` is absent until settlement. `already_settled`: no cancel was sent; `conclusion` is the earlier one.
 */
export interface IntentCancelResult<C extends string> { key: string; result: CancelOutcome; conclusion?: C }
/**
 * The answer of a Host intent cancel that sends nothing, or `undefined` when the cancel goes to K4 (#1320). `intent` is the
 * open or settled intent of a key that has a Host intent record, or `undefined`. Refuses a Bot Turn key and an unknown key.
 */
export function hostIntentCancelAnswer<C extends string>(key: string, turn: boolean, intent: { conclusion?: C } | undefined):
  Omit<IntentCancelResult<C>, 'key'> | undefined {
  if (turn) throw new HostIntentError(key, 'not_host_intent', 'The key is a Bot Turn: use cancelTurn');
  if (!intent) throw new HostIntentError(key, 'unknown_intent', 'No Host intent has this key');
  return intent.conclusion ? { result: 'already_settled', conclusion: intent.conclusion } : undefined;
}
/**
 * The answer of a delegation cancel that writes nothing, or `undefined` when the cancel commits. Refuses before any write what
 * `arbitrateCancel` would refuse, with a code.
 */
export function delegationCancelAnswer(state: DelegationState, id: string): Omit<DelegationCancelResult, 'delegationId'> | undefined {
  const d = Object.hasOwn(state.delegations, id) ? state.delegations[id]! : undefined;
  if (!d) throw new DelegationError(id, 'unknown_delegation', 'Delegation not found');
  if (d.verdict) return { result: 'already_settled', verdict: d.verdict };
  if (d.cancel) return { result: 'cancel_pending' };
  if (!cancellable(d.status)) throw new DelegationError(id, 'not_cancellable', 'Delegation cannot be cancelled in this state; use abandonDelegation');
  return undefined;
}
/**
 * The answer of a Turn cancel that writes nothing, or `undefined` when the cancel commits. It follows the `cancel_turn` rule:
 * a chain Turn with no verdict is its delegation's cancel, an input names its batch, and an open batch commits its seal.
 * A missing Turn commits, so the rule refuses it. `intents` holds the K4 intent of the Turn that the cancel targets.
 */
export function turnCancelAnswer(state: DelegationState & { inputs?: Record<string, { batchId: string }>; inputBatches?: Record<string, { id: string; state: string }> },
  intents: Pick<IntentFacts, 'intent'>, id: string): Omit<TurnCancelResult, 'turnId'> | undefined {
  const chain = state.turns[id]?.delegationId;
  if (chain && !state.delegations[chain]!.verdict) return delegationCancelAnswer(state, chain);
  const input = state.inputs?.[id], batch = input && state.inputBatches![input.batchId]!;
  if (batch?.state === 'open') return undefined;
  const target = batch ? batch.id : id, turn = state.turns[target], intent = intents.intent(target);
  if (!turn) return undefined;
  if (intent) return intent.conclusion ? { result: 'already_settled', conclusion: intent.conclusion } : intent.cancelReason ? { result: 'cancel_pending' } : undefined;
  return turn.conclusion ? { result: 'already_settled', conclusion: turn.conclusion } : undefined;
}
/** A delegation status that a cancel can act on (§8.8). The owner cancel refuses another one with a code before it commits (#1405). */
export function cancellable(status: Delegation['status']): boolean { return CANCELLABLE.has(status); }
/**
 * Open delegations that `turn` can cancel (ADR-041 §8.8, ADR-057 D10): no verdict, no cancel yet, and a cancellable state.
 * Always includes this Bot's own open delegations started in `turn.threadId`. When `teamWide` is true (Main Bot on an
 * owner-authority `main` Turn), also includes other Bots' open delegations. Newest first; the rest are only counted.
 */
export function openDelegations(
  state: Pick<DelegationView, 'delegations' | 'turns'>,
  turn: Pick<Turn, 'botId' | 'threadId'>,
  teamWide = false,
): { items: Delegation[]; omitted: number } {
  const ownThread = (d: Delegation) => d.fromBotId === turn.botId
    && Object.hasOwn(state.turns, d.fromTurnId) && state.turns[d.fromTurnId]!.threadId === turn.threadId;
  const scoped = (d: Delegation) => ownThread(d) || (teamWide && d.fromBotId !== turn.botId);
  const open = Object.values(state.delegations).filter(d => !d.verdict && !d.cancel && CANCELLABLE.has(d.status) && scoped(d)).reverse();
  return { items: open.slice(0, OPEN_DELEGATIONS_MAX_ITEMS), omitted: Math.max(0, open.length - OPEN_DELEGATIONS_MAX_ITEMS) };
}
/** ContextPack view of the cancel enum. The enum is never cut without this notice. */
export function openDelegationsContext(
  state: Pick<DelegationView, 'delegations' | 'turns'>,
  turn: Pick<Turn, 'botId' | 'threadId'>,
  teamWide = false,
) {
  const { items, omitted } = openDelegations(state, turn, teamWide);
  return { items: items.map(d => ({ id: d.id, from: d.fromBotId, to: d.toBotId, status: d.status, request: cut(d.request, OPEN_REQUEST_MAX_CODE_POINTS) })),
    omitted, notice: omitted ? `${omitted} more open delegations are not listed. The owner can cancel them.` : null };
}
/**
 * Arbitration transaction (§8.8). Freeze the cancel fact on the current chain
 * Turn. That closes its first acceptance and blocks new successors. Without a
 * K4 intent, close queue eligibility and set the verdict now. Returns true when
 * core.cancel must still deliver the cancel. An archived or suspended target is
 * cancelled in every open state (§8.4).
 */
export function arbitrateCancel(state: DelegationState, facts: Pick<IntentFacts, 'intent'>, d: Delegation, now: number, emit: Publish,
  reason?: DelegationCancel['reason'], rootBudget: RootBudgetPolicy = DEFAULT_ROOT_BUDGET): boolean {
  if (d.verdict) throw new Error('Delegation already resolved');
  if (d.cancel) return !d.cancel.delivered;
  if (reason !== 'target_archived' && reason !== 'target_suspended' && !CANCELLABLE.has(d.status)) throw new Error('Delegation cannot be cancelled in this state; use abandonDelegation');
  const target = state.turns[d.chainTurnIds.at(-1)!]!, intent = facts.intent(target.id);
  d.cancel = { requestedAt: now, targetTurnId: target.id, delivered: !intent || !!intent.conclusion, ...(reason ? { reason } : {}) };
  if (!intent) {
    target.status = 'failed'; target.conclusion = 'cancelled'; target.cancelReason = 'cancelled';
    stampTurnEnded(state, target, now);
    releaseRootBudget(state, target.root, target.id);
    delete target.blockedReason;
    emit(`bot-turn:${target.id}`, json({ owner: target.botId, ...target }));
    target.reported = true;
    resolveCancel(state, d, undefined, now, emit, rootBudget);
  } else if (intent.conclusion) resolveCancel(state, d, intent.taskId, now, emit, rootBudget);
  return !d.cancel.delivered;
}

/** B chain end after a success terminal: the Host acceptance record is the body authority (§3.3). */
export function endChain(state: DelegationState, turn: Turn, taskId: string, proposedSelf: boolean, now: number, emit: Publish,
  rootBudget: RootBudgetPolicy = DEFAULT_ROOT_BUDGET): void {
  const d = state.delegations[turn.delegationId!]!;
  if (proposedSelf) d.continuationRefused = true;
  if (state.replies[taskId]?.body !== undefined) { resolveDelegation(state, d, 'answered', now, emit, undefined, taskId, rootBudget); return; }
  Object.assign(d, { status: 'reply_pending', pendingSince: now, nextCheckAt: now, checks: 0 });
  publish(d, emit);
}

const BUSY = new Set(['agent_home_writer_busy', 'agent_home_reader_busy']);
/** §8.1: K4 conclusion of a chain end that did not succeed -> verdict. */
function failure(facts: IntentFacts, key: string, intent: IntentFact | undefined, conclusion: Conclusion): { verdict: Verdict; reason?: string } {
  if (conclusion === 'cancelled') {
    // A Host cancel with reason expired: the claim raced the wait deadline (WO-05 ruling).
    return intent?.cancelReason === 'expired' ? { verdict: 'expired', reason: 'claim_raced_deadline' } : { verdict: 'cancelled', reason: 'user_cancelled' };
  }
  if (conclusion === 'expired') return { verdict: 'expired' };
  if (conclusion === 'declined') {
    const code = intent && facts.declineCode(key);
    return { verdict: 'failed', reason: !code || BUSY.has(code) ? 'busy' : code };
  }
  return { verdict: 'failed' };
}
/**
 * Claims, cancels, uncertain states, and verdicts of chain ends that did not succeed. Runs inside sync.
 * A decline terminal is not a run.
 */
export function settleDelegations(state: DelegationState, facts: IntentFacts, now: number, emit: Publish,
  timers: DelegationTimers = DEFAULT_TIMERS, rootBudget: RootBudgetPolicy = DEFAULT_ROOT_BUDGET): void {
  for (const d of Object.values(state.delegations)) {
    if (d.lateTurnId && facts.intent(d.lateTurnId)?.conclusion) {
      // A terminal after the verdict is audit only. It never reaches the initiator (§4.3).
      state.audit.push(`Delegation terminal after verdict: ${d.id} ${facts.intent(d.lateTurnId)!.taskId}`);
      delete d.lateTurnId;
    }
    if (d.verdict || !d.chainTurnIds.length) continue;
    const last = state.turns[d.chainTurnIds.at(-1)!]!, intent = facts.intent(last.id);
    if (facts.started(last.id)) observeStart(state, last, now, emit, intent?.taskId);
    // §8.4: archiving or suspending the target is a Host cancel of its current chain Turn. deliverCancels sends it.
    const target = inactive(state.team.bots[d.toBotId]);
    if (!d.cancel && target) arbitrateCancel(state, facts, d, now, emit, `target_${target}`, rootBudget);
    if (d.verdict) continue;
    if (d.cancel) {
      const target = state.turns[d.cancel.targetTurnId]!, cancelled = facts.intent(target.id);
      if (cancelled?.conclusion || !cancelled && target.conclusion) resolveCancel(state, d, cancelled?.taskId, now, emit, rootBudget);
      else if (d.status !== 'uncertain' && now - d.cancel.requestedAt >= timers.cancelGraceMs) uncertain(state, d, now, emit, rootBudget);
      continue;
    }
    if (d.nextCheckAt !== undefined) {
      if (intent && state.replies[intent.taskId]?.body !== undefined) resolveDelegation(state, d, 'answered', now, emit, undefined, intent.taskId, rootBudget);
      continue;
    }
    const conclusion = intent?.conclusion ?? (last.conclusion as Conclusion | undefined);
    if (!conclusion) {
      // Display only: no resubmit and no new generation (§8.3).
      if (d.status !== 'uncertain' && d.claimed?.turnId === last.id && now - d.claimed.at >= timers.uncertainAfterMs) uncertain(state, d, now, emit, rootBudget);
      continue;
    }
    if (conclusion === 'succeeded') continue;
    const mapped = failure(facts, last.id, intent, conclusion);
    resolveDelegation(state, d, mapped.verdict, now, emit, mapped.reason, undefined, rootBudget);
  }
}
/** "End" (§8.3). An attempt that can still run gets a K4 cancel. Its later terminal goes to audit only. */
export function abandonDelegation(state: DelegationState, facts: Pick<IntentFacts, 'intent'>, d: Delegation, now: number, emit: Publish,
  rootBudget: RootBudgetPolicy = DEFAULT_ROOT_BUDGET): boolean {
  if (d.status !== 'reply_held' && d.status !== 'uncertain') throw new Error('Delegation cannot be ended in this state');
  const last = d.chainTurnIds.at(-1)!, intent = facts.intent(last);
  if (intent && !intent.conclusion) {
    d.cancel ??= { requestedAt: now, targetTurnId: last, delivered: false };
    d.lateTurnId = last;
  }
  resolveDelegation(state, d, 'abandoned', now, emit, d.status === 'reply_held' ? 'reply_held' : undefined, undefined, rootBudget);
  return !!d.cancel && !d.cancel.delivered;
}
/** Next time a delegation timer can change state without other events. */
export function delegationDue(state: Pick<DelegationState, 'delegations'>, timers: DelegationTimers = DEFAULT_TIMERS): number[] {
  return Object.values(state.delegations).filter(d => !d.verdict).flatMap(d => [
    ...(d.nextCheckAt !== undefined ? [d.nextCheckAt] : []),
    ...(d.status !== 'uncertain' && d.cancel ? [d.cancel.requestedAt + timers.cancelGraceMs] : []),
    ...(d.status === 'running' && !d.cancel && d.claimed && d.claimed.turnId === d.chainTurnIds.at(-1) ? [d.claimed.at + timers.uncertainAfterMs] : []),
  ]);
}

/** SDK readback for a reply_pending delegation without a Host record (§3.3). */
export function reconcileReply(state: DelegationState, d: Delegation, readback: { disposition?: { outcome: string } } | undefined,
  now: number, emit: Publish, uncertainAfterMs = REPLY_UNCERTAIN_AFTER_MS, rootBudget: RootBudgetPolicy = DEFAULT_ROOT_BUDGET): void {
  if (d.verdict || d.nextCheckAt === undefined) return;
  if (!readback || readback.disposition?.outcome === 'refused') { resolveDelegation(state, d, 'failed', now, emit, 'no_reply', undefined, rootBudget); return; }
  if (readback.disposition?.outcome === 'held') {
    d.status = 'reply_held'; delete d.nextCheckAt; publish(d, emit); return;
  }
  // Pending, or accepted without a Host record: the Host alone authors the reply body.
  retryReply(state, d, now, emit, uncertainAfterMs, rootBudget);
}
export function retryReply(state: DelegationState, d: Delegation, now: number, emit: Publish,
  uncertainAfterMs = REPLY_UNCERTAIN_AFTER_MS, rootBudget: RootBudgetPolicy = DEFAULT_ROOT_BUDGET): void {
  if (d.verdict) return;
  d.checks = (d.checks ?? 0) + 1;
  d.nextCheckAt = now + Math.min(REPLY_RETRY_MAX_MS, 1000 * 2 ** (d.checks - 1));
  if (d.status !== 'uncertain' && now - (d.pendingSince ?? now) >= uncertainAfterMs) uncertain(state, d, now, emit, rootBudget);
}

/** The SDK reply readback that `reconcileReply` reads (`tasks.agentMessage`). */
export type ReplyReadback = { disposition?: { outcome: string } } | undefined;
/**
 * One reply check of a delegation's chain end (§3.10). `taskId` is the chain end's task when it has an intent. The check
 * `failed` when the chain end has no intent, or when the SDK read threw.
 */
export type ReplyCheck = { taskId?: string; failed: true } | { taskId: string; failed: false; readback: ReplyReadback };
/** A delegation whose reply check is due at `now`: it has no verdict, and its check time has come. */
export function replyCheckDue(d: Delegation, now: number): boolean {
  return !d.verdict && d.nextCheckAt !== undefined && d.nextCheckAt <= now;
}
/**
 * The decision of one reply check (§3.10). A reply body that the Host holds answers the delegation; a failed read retries;
 * otherwise the readback decides.
 */
export function checkReply(state: DelegationState, d: Delegation, check: ReplyCheck, now: number, emit: Publish,
  uncertainAfterMs = REPLY_UNCERTAIN_AFTER_MS, rootBudget: RootBudgetPolicy = DEFAULT_ROOT_BUDGET): void {
  if (check.taskId !== undefined && state.replies[check.taskId]?.body !== undefined) {
    resolveDelegation(state, d, 'answered', now, emit, undefined, check.taskId, rootBudget);
  } else if (check.failed) retryReply(state, d, now, emit, uncertainAfterMs, rootBudget);
  else reconcileReply(state, d, check.readback, now, emit, uncertainAfterMs, rootBudget);
}

function sender(state: Pick<DelegationView, 'team'>, botId: string) {
  return { botId, name: cut(state.team.bots[botId]?.name ?? '', 40) };
}
/** B's delegation block. It is metadata only: the request text stays in the Request section. */
export function delegationBlock(state: Pick<DelegationView, 'team' | 'delegations'>, turn: Turn) {
  const d = state.delegations[turn.delegationId!]!;
  return { delegationId: d.id, from: sender(state, d.fromBotId), hop: d.hop };
}
/**
 * Request section of a Cross-Bot Turn (§3.7). Request text and reply bodies
 * appear once as raw UTF-8 in length-framed blocks, with no second JSON encoding.
 */
export function crossBotRequest(state: DelegationView, turn: Turn): string {
  if (turn.source === 'bot_request') return frame('request', delegationBlock(state, turn), turn.request);
  return (turn.replies ?? []).map((reply, index) => frame(`reply ${index + 1}`, {
    delegationId: reply.delegationId, from: sender(state, reply.from), request: cut(reply.request, 200), verdict: reply.verdict,
    ...(reply.reason ? { reason: reply.reason } : {}), ...(reply.continuationRefused ? { continuationRefused: true } : {}),
    ...(reply.partial ? { partial: true } : {}),
  }, reply.reply ? state.replies[reply.reply]?.body ?? '' : '')).join('\n');
}
