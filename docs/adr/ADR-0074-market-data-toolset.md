---
schemaVersion: archcontext.adr/v1
title: Device-local market data toolset
decidedAt: 2026-12-11
appliesTo:
  - module.sdk.market-data
  - component.desktop.host
---

# ADR-074 Device-local market data toolset

The owner approved the first slice in [#3063](https://github.com/aimpact-inc/byok-sdk/issues/3063) on 2026-12-11.

`@byok-sdk/market-data` owns the argument schemas, tool execution, normalized
market results, and finance snapshot projections. It uses `stock-sdk` 2.5.0
for public quotes, bars, search, and fund data. `@aimpact-inc/fin-ui-spec` owns
the snapshot types, limits, and validation. The Desktop Host owns the stdio
role, toolset admission and per-Bot selection. The [widget trust boundary](ADR-0053-chat-dynamic-widgets.md)
and its [successor](ADR-0068-gen-ui-a2ui.md) use a direct, same-task result
reference.

Requests go from the user's device to the quote provider. Cloudflare Workers
and watches do not fetch through this package. The owner approved personal use
on the user's device without data-licensing acknowledgements or opt-in prompts.

The tool names shared with AiphaBee are `resolve_security`,
`get_quote_snapshot`, `get_price_history`, `resolve_benchmark`,
`get_benchmark_price_history`, `calculate_relative_returns`,
`get_intraday_timeline`, `get_fund_nav_history`, and `get_fund_profile`.
AiphaBee switches these tools upstream after the BYOK change merges and removes
its duplicate implementation.
