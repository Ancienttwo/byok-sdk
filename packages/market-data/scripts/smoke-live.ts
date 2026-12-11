import { callMarketTool } from '../src/index.js';

if (process.argv[2] !== '--live') {
  console.error('This smoke contacts public data sources. Pass --live to run it.');
  process.exit(1);
}

for (const [name, args] of [
  ['resolve_security', { query: '600519', market: 'CN' }],
  ['get_quote_snapshot', { instrumentId: 'eq_cn_sh_600519' }],
  ['get_price_history', { instrumentId: 'eq_cn_sh_600519', from: '2025-10-09', to: '2025-10-13', adjustment: 'raw' }],
  ['get_fund_nav_history', { instrumentId: 'fund_cn_000001', limit: 3 }],
] as const) {
  const result = await callMarketTool(name, args, AbortSignal.timeout(20_000));
  if (result.ok) console.log(name, result.result.asOf, Object.keys(result.widgets));
  else {
    console.error(name, result.message);
    process.exitCode = 1;
  }
}
