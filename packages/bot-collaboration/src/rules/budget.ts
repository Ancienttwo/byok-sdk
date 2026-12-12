import { newBudget, type TurnsState } from './turn.js';

/**
 * Per-root continuation and duration/cost budget rules (ADR-057 D5, ADR-0083).
 * Each function changes only the slice that the caller gives and does no I/O.
 */

/** Per-thread and per-root self-continuation (`continue_thread`) caps. */
export const THREAD_CONTINUATION_LIMIT = 4;
export const ROOT_CONTINUATION_LIMIT = 16;

/** Default per-root execution duration cap (2 hours); `maxCost` is unset (unlimited) by default. */
export const DEFAULT_ROOT_MAX_DURATION_MS = 2 * 60 * 60 * 1000;

/** User-adjustable per-root duration and cost caps. Absent `maxCost` means no cost cap. */
export interface RootBudgetPolicy {
  readonly maxDurationMs?: number;
  readonly maxCost?: number;
}

export const DEFAULT_ROOT_BUDGET: RootBudgetPolicy = { maxDurationMs: DEFAULT_ROOT_MAX_DURATION_MS };

/** Validates and normalizes `BotOptions.rootBudget`. */
export function rootBudgetPolicy(options?: RootBudgetPolicy): RootBudgetPolicy {
  if (!options) return DEFAULT_ROOT_BUDGET;
  const maxDurationMs = options.maxDurationMs === undefined ? DEFAULT_ROOT_MAX_DURATION_MS : options.maxDurationMs;
  if (!Number.isFinite(maxDurationMs) || maxDurationMs <= 0) {
    throw new Error('rootBudget.maxDurationMs must be a positive finite number');
  }
  if (options.maxCost !== undefined && (!Number.isFinite(options.maxCost) || options.maxCost <= 0)) {
    throw new Error('rootBudget.maxCost must be a positive finite number');
  }
  return options.maxCost === undefined ? { maxDurationMs } : { maxDurationMs, maxCost: options.maxCost };
}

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

/** Settles observed duration and cost of one execution into `budgets[root]`. Idempotent by `executionId`. */
export function settleRootBudget(
  state: Pick<TurnsState, 'budgets'>,
  root: string,
  executionId: string,
  usage: { readonly durationMs?: number; readonly cost?: number; readonly endedAt?: number },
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
  row.spentDurationMs += durationMs;
  row.spentCost += cost;
  (row.settled ??= {})[executionId] = true;
}

/** Cumulative spent + live active duration and cost for `root` at `now`. */
export function rootBudgetSpent(state: Pick<TurnsState, 'budgets'>, root: string, now: number): {
  durationMs: number; cost: number; settledDurationMs: number; settledCost: number;
} {
  const row = state.budgets[root];
  if (!row) return { durationMs: 0, cost: 0, settledDurationMs: 0, settledCost: 0 };
  let activeDurationMs = 0;
  let activeCost = 0;
  for (const run of Object.values(row.active ?? {})) {
    activeDurationMs += Math.max(0, now - run.startedAt);
    if (run.estimatedCost !== undefined && Number.isFinite(run.estimatedCost) && run.estimatedCost > 0) activeCost += run.estimatedCost;
  }
  return {
    durationMs: row.spentDurationMs + activeDurationMs,
    cost: row.spentCost + activeCost,
    settledDurationMs: row.spentDurationMs,
    settledCost: row.spentCost,
  };
}

/** Whether `root` has reached its configured `maxDurationMs` or `maxCost` limit at `now`. */
export function rootBudgetExhausted(state: Pick<TurnsState, 'budgets'>, root: string, policy: RootBudgetPolicy = DEFAULT_ROOT_BUDGET, now = 0): boolean {
  const spent = rootBudgetSpent(state, root, now);
  return (policy.maxDurationMs !== undefined && spent.durationMs >= policy.maxDurationMs)
    || (policy.maxCost !== undefined && spent.cost >= policy.maxCost);
}
