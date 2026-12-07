/**
 * A downstream template as ADR-059 D5 describes it, bundled by
 * `test/workerd.test.ts` and run in workerd. The one addition is a test-only
 * subclass route, `/__test/due`, reachable only through the Durable Object
 * namespace (never through the Worker's `fetch`): it moves every scheduled
 * check to now and sets the alarm, so the real workerd alarm runs without the
 * test waiting for the calendar.
 */
import { createWatchWorker, jsonNumberSource } from '../../index';
import type { DurableObjectState, WatchWorkerEnv } from '../../worker/cf-types';

const ticker = jsonNumberSource(
  {
    id: 'ticker', label: 'Ticker', unit: 'USD',
    params: { pair: { type: 'string', maxLength: 16 } },
    tz: 'UTC', channel: { mode: 'do_alarm_pull', cadence: '1m',
      calendar: { days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], sessions: [{ from: '00:00', to: '24:00' }] } },
    secrets: ['TICKER_API_KEY'],
  },
  { url: 'https://ticker.example/v1/{pair}', pointer: '/data/price', asOfPointer: '/data/t', asOfUnit: 's', secretHeader: { header: 'x-api-key', secret: 'TICKER_API_KEY' } },
);

const { worker, WatchHub: Hub } = createWatchWorker({ sources: [ticker] });
export default worker;

export class WatchHub extends Hub {
  readonly #ctx: DurableObjectState;
  constructor(ctx: DurableObjectState, env: WatchWorkerEnv) {
    super(ctx, env);
    this.#ctx = ctx;
  }
  override async fetch(request: Request): Promise<Response> {
    if (new URL(request.url).pathname !== '/__test/due') return super.fetch(request);
    const now = Date.now();
    this.#ctx.storage.sql.exec('UPDATE watches SET next_check_at = ? WHERE next_check_at IS NOT NULL', now - 1).toArray();
    await this.#ctx.storage.setAlarm(now);
    return new Response(null, { status: 204 });
  }
}
