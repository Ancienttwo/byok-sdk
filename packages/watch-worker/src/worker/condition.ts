import { watchDurationMinutes, type WatchCondition, type WatchConfig } from '@byok-sdk/protocol/watch';

/**
 * The condition state of one watch (ADR-059 D2), kept in its row's runtime
 * JSON so a check is one row write (D5). Reset by a new version; kept by pause
 * and resume.
 */
export interface WatchConditionState {
  /** A hit may fire. False after a hit until the condition fails `sustain` checks in a row. */
  readonly armed: boolean;
  /** Consecutive checks with the predicate true. */
  readonly streak: number;
  /** Consecutive checks with the predicate false while disarmed. */
  readonly rearmStreak: number;
  /** Epoch ms before which no hit fires; 0 when none. */
  readonly cooldownUntil: number;
  /** The previous reading's value: the `changes` and `pctMove`/`check` base and a hit's `previous`. */
  readonly last: number | null;
  /** Local trading date of `dayBase` (`pctMove`/`day` only). */
  readonly dayKey: string | null;
  /** First reading of `dayKey`: the `pctMove`/`day` base. */
  readonly dayBase: number | null;
}

/** The state of a new version. `crosses` starts disarmed: it must first be seen on the other side for `sustain` checks (D2). */
export function initialConditionState(condition: WatchCondition): WatchConditionState {
  return { armed: condition.op !== 'crosses', streak: 0, rearmStreak: 0, cooldownUntil: 0, last: null, dayKey: null, dayBase: null };
}

/** Whether the `pctMove`/`day` base applies, so the caller computes the local date only for those watches (CPU budget, D5). */
export function needsLocalDate(condition: WatchCondition): boolean {
  return condition.op === 'pctMove' && condition.window === 'day';
}

export interface WatchConditionStep {
  readonly state: WatchConditionState;
  /** Present when this reading fires: its value and the reading before it. */
  readonly hit: { readonly value: number; readonly previous: number | null } | null;
}

/**
 * One successful reading through the D2 state machine. Pure: the vectors in
 * `condition-vectors.test-support.ts` pin it.
 *
 * - Predicate: `lt`/`lte`/`gt`/`gte` on the value; `crosses` is `value < threshold`
 *   (down) or `> threshold` (up); `changes` needs a previous value and
 *   `|v − last| ≥ minDelta`; `pctMove` needs a nonzero base and
 *   `|v − base| / |base| · 100 ≥ pct`, the base being `last` (`check`) or the
 *   day's first reading (`day`, re-based when `localDate` changes).
 * - True: `streak + 1`, `rearmStreak = 0`; a hit fires when armed, the streak
 *   reached `sustain` and the cooldown is over, which disarms and starts the
 *   cooldown. A hit held back by the cooldown stays armed and fires on the
 *   first true check after it (edge triggering, D2).
 * - False: `streak = 0`; when disarmed, `rearmStreak + 1`, re-arming at `sustain`.
 *
 * `localDate` is the watch's local trading date of `now` for `pctMove`/`day`
 * (see {@link needsLocalDate}) and null otherwise.
 */
export function stepCondition(
  config: Pick<WatchConfig, 'condition' | 'sustain' | 'cooldown'>,
  state: WatchConditionState,
  value: number,
  now: number,
  localDate: string | null,
): WatchConditionStep {
  const { condition, sustain } = config;
  let { dayKey, dayBase } = state;
  if (condition.op === 'pctMove' && condition.window === 'day' && localDate !== dayKey) {
    dayKey = localDate;
    dayBase = value;
  }
  const previous = state.last;
  const satisfied = predicate(condition, value, previous, dayBase);
  let { armed, streak, rearmStreak, cooldownUntil } = state;
  let hit: WatchConditionStep['hit'] = null;
  if (satisfied) {
    streak += 1;
    rearmStreak = 0;
    if (armed && streak >= sustain && now >= cooldownUntil) {
      hit = { value, previous };
      armed = false;
      cooldownUntil = now + watchDurationMinutes(config.cooldown) * 60_000;
    }
  } else {
    streak = 0;
    if (!armed) {
      rearmStreak += 1;
      if (rearmStreak >= sustain) { armed = true; rearmStreak = 0; }
    }
  }
  return { state: { armed, streak, rearmStreak, cooldownUntil, last: value, dayKey, dayBase }, hit };
}

/** The D2 predicate of one reading. */
function predicate(condition: WatchCondition, value: number, last: number | null, dayBase: number | null): boolean {
  switch (condition.op) {
    case 'lt': return value < condition.value;
    case 'lte': return value <= condition.value;
    case 'gt': return value > condition.value;
    case 'gte': return value >= condition.value;
    case 'crosses': return condition.direction === 'down' ? value < condition.value : value > condition.value;
    case 'changes': return last !== null && Math.abs(value - last) >= condition.minDelta;
    case 'pctMove': {
      const base = condition.window === 'check' ? last : dayBase;
      return base !== null && base !== 0 && (Math.abs(value - base) / Math.abs(base)) * 100 >= condition.pct;
    }
  }
}

/** Whether one reading alone meets the condition: the dry run's `satisfied`. Conditions that need history are false (D9). */
export function satisfiedOnce(condition: WatchCondition, value: number): boolean {
  switch (condition.op) {
    case 'lt': case 'lte': case 'gt': case 'gte': return predicate(condition, value, null, null);
    default: return false;
  }
}
