/**
 * The data sources of this app's watch Worker template (ADR-059 D4, D5). The descriptors are the catalog the Host loads;
 * the read code runs only in the Worker. Both come from this one file, so the Host's catalog and the deployed template
 * cannot drift apart within one build: the template's `templateDigest` covers the bytes built from it.
 *
 * The sources are public reference APIs read 2026-12-04:
 * - Finnhub quote, `GET https://finnhub.io/api/v1/quote?symbol=` with the `X-Finnhub-Token` header; `c` is the current
 *   price and `t` its epoch-second timestamp (https://finnhub.io/docs/api/quote).
 * - Frankfurter v2 rate, `GET https://api.frankfurter.dev/v2/rate/{base}/{quote}`, no key; `{ date, base, quote, rate }`,
 *   ECB reference rates published on TARGET working days around 16:00 CET (https://frankfurter.dev/,
 *   https://api.frankfurter.dev/v2/openapi.json).
 * - NYSE full-day closures 2026–2027 from NYSE Group's calendar announcement (ir.theice.com, 2025-12-23). Early closes are
 *   not modelled: a check in the closed afternoon reads the closing price again.
 * - TARGET2 closing days (New Year, Good Friday, Easter Monday, 1 May, 25 and 26 December), ECB.
 *
 * Both holiday tables end with 2027: from 2028 their watches stop with `calendar_expired` until an app update brings
 * the next table and the owner upgrades the Worker (D4). Nothing guesses holidays.
 */
import { jsonNumberSource, type WatchSource } from '@byok-sdk/watch-worker';
import type { WatchCatalog } from '@byok-sdk/protocol/watch';

const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri'] as const;

/** Finnhub's API key: a data-source secret the owner gives custody and custody writes into the Worker (ADR-058 D7). */
export const FINNHUB_SECRET = 'FINNHUB_API_KEY';

const usStock = jsonNumberSource(
  {
    id: 'us-stock', label: 'US stock price (Finnhub)', unit: 'USD',
    params: { symbol: { type: 'string', maxLength: 12, description: 'Ticker symbol, for example AAPL' } },
    cadence: '1m',
    calendar: {
      tz: 'America/New_York', days: WEEKDAYS, sessions: [{ from: '09:30', to: '16:00' }],
      holidays: {
        through: 2027,
        dates: [
          '2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25', '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25',
          '2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31', '2027-06-18', '2027-07-05', '2027-09-06', '2027-11-25', '2027-12-24',
        ],
      },
    },
    secrets: [FINNHUB_SECRET],
  },
  {
    url: 'https://finnhub.io/api/v1/quote?symbol={symbol}', pointer: '/c', asOfPointer: '/t', asOfUnit: 's',
    secretHeader: { header: 'X-Finnhub-Token', secret: FINNHUB_SECRET },
  },
);

const CURRENCIES = ['EUR', 'USD', 'GBP', 'JPY', 'CNY', 'HKD', 'CHF', 'AUD', 'CAD', 'SGD'];

const fxRate = jsonNumberSource(
  {
    id: 'fx-rate', label: 'ECB reference exchange rate (Frankfurter)', unit: '',
    params: {
      base: { type: 'string', maxLength: 3, enum: CURRENCIES, description: 'Currency priced' },
      quote: { type: 'string', maxLength: 3, enum: CURRENCIES, description: 'Currency it is priced in' },
    },
    cadence: 'daily', release: '16:30',
    calendar: {
      tz: 'Europe/Berlin', days: WEEKDAYS, sessions: [{ from: '00:00', to: '24:00' }],
      holidays: {
        through: 2027,
        dates: ['2026-01-01', '2026-04-03', '2026-04-06', '2026-05-01', '2026-12-25', '2026-12-26', '2027-01-01', '2027-03-26', '2027-03-29', '2027-05-01', '2027-12-25', '2027-12-26'],
      },
    },
    secrets: [],
  },
  { url: 'https://api.frankfurter.dev/v2/rate/{base}/{quote}', pointer: '/rate', asOfPointer: '/date', asOfUnit: 'iso' },
);

/** The template's sources, in catalog order. */
export const WATCH_SOURCES: readonly WatchSource[] = [usStock, fxRate];

/** The catalog the Host loads: the descriptors of {@link WATCH_SOURCES}. */
export const WATCH_CATALOG: WatchCatalog = WATCH_SOURCES.map(source => source.descriptor);

/** Every data-source secret the catalog names, in catalog order. */
export const WATCH_SOURCE_SECRETS: readonly string[] = [...new Set(WATCH_CATALOG.flatMap(source => source.secrets))];
