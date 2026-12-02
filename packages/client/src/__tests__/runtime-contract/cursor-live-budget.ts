import type { RuntimeTaskInput, Session } from '../../types';

export const CURSOR_LIVE_CONTRACT_ENV = 'BYOK_CURSOR_LIVE_CONTRACT';
export const CURSOR_TURN_BUDGET_ENV = 'BYOK_CURSOR_TURN_BUDGET';
export const MAX_CURSOR_LIVE_TURNS = 12;

/**
 * Validate the opt-in live Cursor gate and return the integer turn ceiling (`1..12`).
 * Fails closed unless `BYOK_CURSOR_LIVE_CONTRACT=1` and `BYOK_CURSOR_TURN_BUDGET` is in range.
 */
export function readCursorLiveBudgetLimit(
  env: Readonly<Record<string, string | undefined>> = process.env,
): number {
  if (env[CURSOR_LIVE_CONTRACT_ENV] !== '1') {
    throw new Error(
      `${CURSOR_LIVE_CONTRACT_ENV}=1 is required to run the budgeted live Cursor contract`,
    );
  }
  const raw = env[CURSOR_TURN_BUDGET_ENV]?.trim() ?? '';
  if (!/^\d+$/.test(raw)) {
    throw new Error(
      `${CURSOR_TURN_BUDGET_ENV} must be an integer between 1 and ${MAX_CURSOR_LIVE_TURNS} (got ${JSON.stringify(env[CURSOR_TURN_BUDGET_ENV])})`,
    );
  }
  const limit = Number(raw);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_CURSOR_LIVE_TURNS) {
    throw new Error(
      `${CURSOR_TURN_BUDGET_ENV} must be an integer between 1 and ${MAX_CURSOR_LIVE_TURNS} (got ${limit})`,
    );
  }
  return limit;
}

/** Fail-closed per-run live turn counter checked before any `prompt` or `followUp` dispatch. */
export class CursorTurnBudget {
  readonly limit: number;
  #used = 0;

  constructor(limit: number) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_CURSOR_LIVE_TURNS) {
      throw new Error(
        `Cursor turn budget must be an integer between 1 and ${MAX_CURSOR_LIVE_TURNS} (got ${String(limit)})`,
      );
    }
    this.limit = limit;
  }

  get used(): number {
    return this.#used;
  }

  get remaining(): number {
    return this.limit - this.#used;
  }

  consume(label: string): number {
    if (label.trim().length === 0) {
      throw new Error('Cursor turn budget consume() requires a non-empty label');
    }
    if (this.#used >= this.limit) {
      throw new Error(
        `Cursor live turn budget exhausted (${this.#used}/${this.limit} turns used) before ${JSON.stringify(label)}`,
      );
    }
    this.#used += 1;
    return this.#used;
  }

  async prompt<T>(label: string, dispatch: () => Promise<T>): Promise<T> {
    this.consume(label);
    return dispatch();
  }

  async followUp(
    session: Pick<Session, 'followUp'>,
    task: RuntimeTaskInput,
    label = 'followUp',
  ): Promise<void> {
    this.consume(label);
    await session.followUp(task);
  }
}

export function createCursorLiveBudget(
  env: Readonly<Record<string, string | undefined>> = process.env,
): CursorTurnBudget {
  return new CursorTurnBudget(readCursorLiveBudgetLimit(env));
}
