import { SdkError, StockSDK } from 'stock-sdk';
import * as z from 'zod';
import {
  HISTORY_ROWS_MAX, TIMELINE_ROWS_MAX, MarketDataError, fundNavHistory, fundProfile, intradayTimeline, priceHistory, quoteSnapshot,
  relativeReturns, resolveBenchmark, resolveSecurity,
} from './data.js';
import {
  projectBenchmarkChart, projectFundNavChart, projectPriceTrend, projectQuoteStrip, projectRelativeTrend,
  type MarketWidgets,
} from './snapshots.js';

export { projectBenchmarkChart, projectFundNavChart, projectPriceTrend, projectQuoteStrip, projectRelativeTrend } from './snapshots.js';
export type { MarketWidgets } from './snapshots.js';

const date = z.iso.date().describe('Trading date in YYYY-MM-DD');
const asOf = z.union([date, z.iso.datetime({ offset: true })]).optional();
const instrumentId = z.string().trim().min(1).describe('Canonical instrument ID from resolve_security');
const query = z.string().trim().min(1).describe('Name, ticker or code');
const benchmarkInstrumentId = z.string().trim().min(1).describe('Benchmark ID from resolve_benchmark');
const limit = (max: number) => z.number().int().min(1).max(max).optional();
const range = { from: date, to: date };
const orderedRange = ({ from, to }: { from?: string; to?: string }) => from === undefined || to === undefined || from <= to;
const fundIdentity = {
  instrumentId, asOf,
  exchange: z.enum(['CN_FUND', 'SSE', 'SZSE']).optional(),
  fundType: z.enum(['etf', 'lof', 'mutual_fund', 'unknown']).optional(),
  providerMarket: z.string().optional(),
};
const row = z.strictObject({ date, fields: z.strictObject({
  close: z.number(), drawdown: z.number(), high: z.number(), low: z.number(),
  open: z.number(), return: z.number(), turnover: z.number(), volume: z.number(),
}).partial() });

type Component = keyof MarketWidgets;
export interface MarketToolDescriptor {
  readonly name: MarketToolName;
  readonly description: string;
  readonly inputSchema: Record<string, unknown> & { type: 'object' };
  readonly annotations: { readonly readOnlyHint: true };
}

export type MarketToolOutcome = {
  ok: true;
  result: Record<string, unknown> & { asOf: string | null; status: string };
  widgets: MarketWidgets;
} | {
  ok: false;
  code: MarketDataError['code'] | 'source_busy' | 'unknown_tool';
  message: string;
};

type Result = { asOf: string | null; status: string };

function tool<S extends z.ZodObject, R extends Result>(
  schema: S,
  description: string,
  run: (input: z.output<S>, client: StockSDK) => R | Promise<R>,
  widget?: { component: Component; project: (result: R) => MarketWidgets },
) {
  const { $schema: _, ...inputSchema } = z.toJSONSchema(schema, { target: 'draft-07' });
  return {
    inputSchema: { ...inputSchema, type: 'object' as const },
    description,
    component: widget?.component,
    async call(args: unknown, client: StockSDK): Promise<MarketToolOutcome> {
      const parsed = schema.safeParse(args);
      if (!parsed.success) {
        const issue = parsed.error.issues[0]!;
        const field = issue.path.join('.');
        return { ok: false, code: 'invalid_arguments', message: field ? `${field}: ${issue.message}` : issue.message };
      }
      const result = await run(parsed.data, client);
      return { ok: true, result: { ...result }, widgets: widget?.project(result) ?? {} };
    },
  };
}

const TOOLS = {
  resolve_security: tool(z.strictObject({
    query, asOf, market: z.enum(['CN', 'BSE', 'HK', 'US', 'FUND', 'OF', 'CN_FUND']).optional(),
    asset_type: z.enum(['fund', 'security']).optional(),
  }), 'Find a CN, HK or US security, ETF or Chinese fund by name or code. Use the returned instrumentId in market data tools.',
  (args, client) => resolveSecurity(client, args)),
  get_quote_snapshot: tool(z.strictObject({
    instrumentId, asOf: asOf.describe('Optional reference date. This tool always returns the latest available quote.'),
    fields: z.array(z.string()).optional(), mode: z.enum(['close', 'delayed']).optional(),
  }), 'Read the latest available delayed quote or fund net asset value. Use the result asOf when citing it.',
  (args, client) => quoteSnapshot(client, args), { component: 'kpi_strip', project: projectQuoteStrip }),
  get_price_history: tool(z.strictObject({
    instrumentId, ...range, limit: limit(HISTORY_ROWS_MAX), fields: z.array(z.string()).optional(),
    period: z.enum(['daily', 'weekly', 'monthly']).optional(),
    adjustment: z.enum(['provider_qfq', 'provider_hfq', 'raw']).optional(),
  }).refine(orderedRange, 'from must be on or before to'), `Read up to ${HISTORY_ROWS_MAX} dated OHLCV bars for a CN, HK or US security.`,
  (args, client) => priceHistory(client, args.instrumentId, args), { component: 'price_trend', project: projectPriceTrend }),
  resolve_benchmark: tool(z.strictObject({ query, asOf }), 'Find a mainland China or Hong Kong index in the built-in benchmark list.',
    args => resolveBenchmark(args.query)),
  get_benchmark_price_history: tool(z.strictObject({
    benchmarkInstrumentId, ...range, limit: limit(HISTORY_ROWS_MAX),
  }).refine(orderedRange, 'from must be on or before to'), 'Read dated, unadjusted daily closes for a CN or HK benchmark.',
  (args, client) => priceHistory(client, args.benchmarkInstrumentId, { ...args, adjustment: 'raw', fields: ['close'] }, true),
  { component: 'price_chart', project: projectBenchmarkChart }),
  calculate_relative_returns: tool(z.strictObject({
    instrumentId, benchmarkInstrumentId, ...range, securityRows: z.array(row).max(HISTORY_ROWS_MAX), benchmarkRows: z.array(row).max(HISTORY_ROWS_MAX),
  }).refine(orderedRange, 'from must be on or before to'),
  'Compare returns over shared trading dates. Pass weekly or daily history rows with matching periods and use the returned asOf.',
  relativeReturns, { component: 'relative_trend', project: projectRelativeTrend }),
  get_intraday_timeline: tool(z.strictObject({ instrumentId, limit: limit(TIMELINE_ROWS_MAX) }),
    'Read the latest one-minute session timeline for a CN, HK or US security.', (args, client) => intradayTimeline(client, args)),
  get_fund_nav_history: tool(z.strictObject({ ...fundIdentity, from: date.optional(), to: date.optional(), limit: limit(HISTORY_ROWS_MAX) })
    .refine(orderedRange, 'from must be on or before to'), 'Read the published NAV history of a Chinese mutual fund.',
  (args, client) => fundNavHistory(client, args), { component: 'price_chart', project: projectFundNavChart }),
  get_fund_profile: tool(z.strictObject(fundIdentity), 'Read the current profile of a Chinese mutual fund.',
    (args, client) => fundProfile(client, args)),
};

export type MarketToolName = keyof typeof TOOLS;
export const MARKET_TOOL_CATALOG: readonly MarketToolDescriptor[] = Object.freeze((Object.keys(TOOLS) as MarketToolName[]).map(name => {
  const { inputSchema, description } = TOOLS[name];
  return Object.freeze({ name, description, inputSchema, annotations: { readOnlyHint: true as const } });
}));

export function marketWidgetPointer(name: MarketToolName) {
  const component = TOOLS[name].component;
  return component === undefined ? undefined : { component, pointer: `/widgets/${component}` };
}

/** Execute one tool on the caller's device. Cancellation is scoped to this call's stock-sdk client. */
export async function callMarketTool(name: string, args: unknown, signal?: AbortSignal): Promise<MarketToolOutcome> {
  if (!Object.hasOwn(TOOLS, name)) return { ok: false, code: 'unknown_tool', message: 'Unknown market data tool.' };
  signal?.throwIfAborted();
  try {
    const client = new StockSDK({ signal, timeout: 8_000, retry: { maxRetries: 1 } });
    return await TOOLS[name as MarketToolName].call(args, client);
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof MarketDataError) return { ok: false, code: error.code, message: error.message };
    if (error instanceof SdkError) {
      if (error.status === 429 || error.status === 514 || error.code === 'RATE_LIMITED' || error.code === 'CIRCUIT_OPEN') {
        return { ok: false, code: 'source_busy', message: 'The market data source is busy. Wait a moment and try again.' };
      }
      if (error.code === 'NOT_FOUND' || error.code === 'INVALID_SYMBOL') {
        return { ok: false, code: 'not_found', message: 'No market data was found for that instrument.' };
      }
    }
    return { ok: false, code: 'source_unavailable', message: 'The market data source is unavailable. Try again shortly.' };
  }
}
