import { HostLedger, project, type ApplicationRows, type LedgerState } from '@byok-sdk/server/execution-core';
import { stateOf, type CollaborationState } from '../model.js';
import type { CheckedOffer } from '../schema.js';
import { cardRunning, CONNECTOR_OUTCOME_UNKNOWN, endCardRun, settleCardCall, settleCardRun, type CommandPorts } from '../rules/commands.js';
import { claimCardRuns, type CardConnector, type CardStart } from '../commit.js';
import type { CardSettle, CardSettleResult } from '../rules/cards.js';
import { settleWatchCardInLedger, type WatchOptions } from '../watches.js';
import { settleWatchCheck, type WatchContext } from '../rules/watches.js';

export interface HostCardsWatchesContext {
  ledger: HostLedger;
  runs: Map<string, AbortController>;
  connector: CardConnector;
  connectorStartTimeoutMs: number;
  watch: WatchOptions | undefined;
  isClosed: () => boolean;
  now: () => number;
  offer: () => CheckedOffer;
  snapshot: () => CollaborationState;
  write: <T>(apply: (state: LedgerState, rows: ApplicationRows) => T) => T;
  exclusive: <T>(work: () => Promise<T>) => Promise<T>;
  deliverPort: (state: CollaborationState, taskId: string) => Pick<CommandPorts, 'deliver' | 'promote'>;
  watchContext: () => WatchContext | undefined;
  process: () => Promise<void>;
}

export function reapCardRuns(ctx: Pick<HostCardsWatchesContext, 'runs' | 'snapshot'>): void {
  const cards = ctx.snapshot().cards;
  for (const [id, controller] of ctx.runs) {
    const card = cards[id];
    if (card && cardRunning(card)) continue;
    ctx.runs.delete(id);
    if (!card || card.runEnd) controller.abort(new Error(CONNECTOR_OUTCOME_UNKNOWN));
  }
}

export function startCardRun(ctx: HostCardsWatchesContext, card: CardStart): void {
  const controller = new AbortController();
  ctx.runs.set(card.id, controller);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'late'>(resolve => { timer = setTimeout(() => resolve('late'), ctx.connectorStartTimeoutMs); });
  void Promise.race([Promise.resolve().then(() => ctx.connector.start(card, controller.signal)), late]).then(
    value => value === 'late' ? { end: 'start_timeout' as const } : undefined, (error: unknown) => ({ error })).then(failure => {
    clearTimeout(timer);
    if (!failure || ctx.isClosed()) return;
    return ctx.exclusive(async () => {
      ctx.write(s => {
        const row = stateOf(s.application).cards[card.id];
        if (!row || !cardRunning(row)) return;
        if ('end' in failure) endCardRun(row, failure.end); else settleCardCall(row, { error: failure.error });
      });
      // Commit the start timeout before aborting so a settle triggered by abort finds the run ended and is refused.
      if ('end' in failure) controller.abort(new Error(CONNECTOR_OUTCOME_UNKNOWN));
      await ctx.process();
    });
  }).catch(() => {});
}

export function flushCardRuns(ctx: HostCardsWatchesContext, startCard: (card: CardStart) => void): void {
  reapCardRuns(ctx);
  const starts = claimCardRuns(ctx.ledger, ctx.offer(), ctx.now(), id => ctx.runs.has(id));
  for (const card of starts) startCard(card);
}

export async function settleCardInHost(
  ctx: Pick<HostCardsWatchesContext, 'now' | 'write' | 'process'>,
  cardId: string,
  outcome: CardSettle,
): Promise<CardSettleResult> {
  const result = ctx.write(s => {
    const card = stateOf(s.application).cards[cardId], now = ctx.now(), settled = settleCardRun(card, outcome, now);
    // ADR-059 D9: a watch card's success writes its watch row in the settle transaction.
    if (settled.outcome === 'settled') settleWatchCardInLedger(s, card!, now);
    return settled;
  });
  await ctx.process();
  return result;
}

/**
 * ADR-059 D9: each `watch_create` and `watch_update` proposal runs its dry run on the Worker outside any transaction, then
 * one transaction makes its card or records `watch_dry_run_failed:<code>` in the proposing thread.
 */
export async function flushPendingWatchChecks(
  ctx: Pick<HostCardsWatchesContext, 'watch' | 'snapshot' | 'write' | 'watchContext' | 'now' | 'deliverPort'>,
): Promise<void> {
  const options = ctx.watch;
  if (!options) return;
  for (const check of Object.values(ctx.snapshot().watches?.checks ?? {})) {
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
      result = {
        ok: false,
        code: typeof code === 'string' && /^[a-z_]{1,64}$/.test(code) ? code
          : error instanceof Error && error.message === 'watch_dry_run_timeout' ? 'watch_dry_run_timeout' : 'watch_unreachable',
      };
    } finally { clearTimeout(timer); }
    ctx.write(s => {
      const state = stateOf(s.application);
      const card = settleWatchCheck(state, check.id, result, ctx.watchContext(), ctx.now(), (key, value) => project(s, key, value));
      if (card) ctx.deliverPort(state, check.taskId).deliver?.(state.turns[card.turnId]!, `card:${card.id}`, card.action.summary, false);
    });
  }
}
