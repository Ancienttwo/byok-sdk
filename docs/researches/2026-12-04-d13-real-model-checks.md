# D13 real-model report checks: harness and first measurements

- **Date**: 2026-12-04
- **Baseline**: byok-sdk `claude/hopeful-darwin-lo5l1n @ 888704059`.
- **Tracking**: D13 on [#2704](https://github.com/Ancienttwo/byok-sdk/issues/2704). Acceptance item: [ADR-056](../adr/ADR-056-desktop-dynamic-reports.md) D14 slice 4.
- **Status**: the harness, the `tools/list` measurement and a scripted dry run are done. No engine has run yet: the machine that built the harness has no engine credentials. Every engine row below is open.

## 1. Method

The runner is `examples/desktop-bot-app/scripts/report-checks/run.mjs`. It composes the desktop Host with `composeHost` (embedded server, daemon, K8, Host store, the widget toolset and the real runtime adapters) in a new temporary data root. It attaches one more toolset, the fixture data server, to a new Bot per run, and sends each Turn through `k8.send`. It reads the result back from the Host's own surfaces:

- `k8.view`: the Turn's conclusion, the reply, the widgets and the report items.
- `k8.report`: each new report's layout, subjects and blocks (kind, status), and the narrative length.
- The daemon's task observations: every MCP `tool_use` and `tool_result` of the Turn, paired by tool call id. A widget-toolset refusal is parsed into its code, `rule`, JSON pointer and the unsupported-number token.

The engine is found the way the app finds it: the Host's `settings.device({ checkAuth: true })` detection with the login-shell runtime environment, and the `k8.view` model choice. The runner sets and reads no credential. It stops before any Turn, with exit code 3, when the binary is missing, the version is blocked, or the engine's login is absent, and names what is missing. Without `--execute` it composes the Host, measures `tools/list`, checks the engine and prints the plan; no model request is made.

Each run writes `<engine>-<scenario>-<locale>.json` (`format: "byok-report-check/v1"`): engine, version and verdict, scenario and revision, locale, per Turn the conclusion, elapsed time, MCP calls with outcomes, call counts, refusals, widgets and reports. `<engine>-summary.json` gives tool calls per report and, per tool, each refusal code with its count, its rate over that tool's calls, the rules and the tokens.

```sh
cd examples/desktop-bot-app
bun run build                                   # once, at the repo root
node scripts/report-checks/run.mjs --engine pi  # check only
node scripts/report-checks/run.mjs --engine claude --execute --out ../../_ops/report-checks/claude \
  --locale en --locale zh-Hans --label model=<the engine's default model>
```

## 2. Fixture data

**The data is canned and fictional.** `scripts/report-checks/fixture-mcp.ts` is a stdio MCP server over `fixture-data.ts`. Its four companies (Harbourline Holdings, Kowloon Neon, Pearl River Logistics, Lantau Utilities, codes ending `.FIX`) and every figure are invented for this check. Each result carries `dataset: "report-checks fixture: fictional companies and figures, not market data"`, and every tool description says so. The results are deterministic: the same input gives the same bytes.

Nine read-only tools each return a `snapshot` that fits one finance component, so the model can pin it with `snapshotRef` pointer `/snapshot`: `get_financial_summary` (metric_compare), `get_income_statement` (statement_chart), `get_financial_trend` (financial_trend), `get_price_history` (price_chart), `get_peer_comparison` (peer_comparison), `get_metric_table` (metric_table), `get_relative_performance` (relative_trend), `get_shareholders` (shareholding), `get_corporate_actions` (event_timeline). A test checks every tool's output through the widget validator and `buildWidgetItem`.

## 3. Scenarios

`scripts/report-checks/scenarios.json`, revision 1, each prompt in `en` and `zh-Hans`:

| Scenario | Turns | Asks for |
| --- | --- | --- |
| `single-subject` | 1 | A report on HBLH.FIX: summary, income statement, peers |
| `two-subjects` | 1 | HBLH.FIX against KWNE.FIX: both summaries, a metric table, relative performance |
| `dashboard-extension` | 2 | PRLR.FIX: a summary and trend report, then in the same Bot a dashboard adding price, shareholders and corporate actions |

## 4. `tools/list` bytes

Measured from the widget MCP server's own `tools/list` response line after `initialize`, from a probe with no task context, which is the answer the daemon's admission probe and the engines' MCP clients receive. The measurement fails unless the line is compact JSON, so each per-tool number is an exact slice of the wire bytes. Each engine re-encodes these tools for its model API, so these are MCP wire bytes, not model request bytes.

| Tool | Entry bytes | `inputSchema` | `description` | Budget (1.1×, rounded up) |
| --- | ---: | ---: | ---: | ---: |
| `render_widget` | 19,722 | 19,538 | 128 | 21,695 |
| `compose_report` | 5,232 | 4,740 | 435 | 5,756 |
| Whole response line | 25,001 | | | |

The budgets follow the api-surface rule (ADR-056 D2). `scripts/report-checks/report-checks.test.ts` measures the live server on every `bun run test` and fails if an entry passes its budget; `TOOL_ENTRY_BUDGET_BYTES` in `tools-list.ts` is the one place the numbers live.

## 5. Dry run with a scripted engine

The same test runs `dashboard-extension` in `zh-Hans` through the harness on a real Host, with the real widget and fixture MCP children, and a scripted engine in place of a model. The scripted engine emits canonical `tool_use`/`tool_result` events with `mcp` identity, as claude, codex and pi do. It proves the harness reads what a real run produces:

- Turn 1: two data calls and two `render_widget` calls, then a `compose_report` whose narrative contains `9.9%`, refused with `REPORT_NARRATIVE_UNSUPPORTED_NUMBER` at `/elements/4/props/markdown`, token `9.9%`. The retry forms report r1: layout `report`, subjects `PRLR.FIX`, 2 ready blocks.
- Turn 2: one `render_widget` with root pointer `""` is refused `SNAPSHOT_INVALID`; one `compose_report` that cites a Turn 1 widget is refused `REPORT_SPEC_INVALID`, rule `block_ref_other_turn`, at `/blocks/0/binding`. The retry forms r2: layout `dashboard`, 4 ready blocks.
- Summary: 8.5 tool calls per report (3 data, 3.5 `render_widget`, 2 `compose_report`); refusal rates 0.25 for the narrative number check, 0.14 for `SNAPSHOT_INVALID`, 0.25 for `block_ref_other_turn`.

These numbers describe the script, not a model.

## 6. Engine results

| Engine | Version | Scenarios × locales | Calls per report | Unsupported-number refusals | Other refusals | Reports formed |
| --- | --- | --- | --- | --- | --- | --- |
| claude | | | | not run yet — needs claude credentials | | |
| codex | | | | not run yet — needs codex credentials | | |
| pi | | | | not run yet — needs pi credentials | | |

Only engines whose events carry canonical MCP identity, raw input and `{content, structuredContent}` output feed the observation index that `snapshotRef` resolves from (ADR-053). claude, codex and pi do; grok has no `mcp` identity, dsh and opencode had none in the 2026-11-27 research, antigravity is unverified. Finance blocks, and so reports, fail closed on those engines, which is why D14 names these three.

## 7. What each engine needs

The Host runs engines with the user's login-shell environment, so a key must be exported by the login shell's rc files, not only by the shell that starts the runner. The runner's check reports the binary, its version verdict and whether the engine's login is present.

| Engine | Binary | Credential | Model API host |
| --- | --- | --- | --- |
| claude | `claude` (Claude Code) on the login-shell `PATH`, or `BYOK_CLAUDE_BIN`. Qualified 2.1.326. | `claude auth login`, or `ANTHROPIC_API_KEY` in the login shell | `api.anthropic.com`, or `ANTHROPIC_BASE_URL` when the login shell sets it |
| codex | `codex` 0.48.0 or later on the login-shell `PATH`, or `BYOK_CODEX_BIN`. Qualified 0.169.0. | `codex login`, or `OPENAI_API_KEY` in the login shell | `chatgpt.com` with a ChatGPT login, `api.openai.com` with an API key |
| pi | `@earendil-works/pi-coding-agent` 1.7.0, installed with `@byok-sdk/client`, or `BYOK_PI_BIN` | Pi's own login: `~/.pi/agent/auth.json`, or the provider key in the login shell, with `defaultProvider` and `defaultModel` in `~/.pi/agent/settings.json` | The chosen provider's API |

The runner uses the desktop `pi` model, which is Pi's device default. Keys profiles (`pi:<ref>`) need the packaged Host launcher and are out of the runner's scope.

## 8. Open

- Run all three engines over the three scenarios in both locales and fill §6.
- If unsupported-number refusals are frequent, take the records to the Owner to reopen O4, as D14 slice 4 says.
