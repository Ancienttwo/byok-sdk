# D13 real-model report checks: harness and first measurements

- **Date**: 2026-12-04
- **Baseline**: byok-sdk `claude/hopeful-darwin-lo5l1n @ 888704059`.
- **Tracking**: D13 on [#2704](https://github.com/Ancienttwo/byok-sdk/issues/2704). Acceptance item: [ADR-056](../adr/ADR-0056-desktop-dynamic-reports.md) D14 slice 4.
- **Status**: the harness, the `tools/list` measurement and a scripted dry run are done. First real runs on 2026-12-04 (§6, §9): pi ran the full set; claude was blocked by a product bug (§9.2); codex did not run (expired OpenAI key). Rerun after the slice-4 fixes (§10): claude and pi ran the full set and formed a report in 16 of 16 Turns; codex still did not run (same expired key). Neither engine used its vendor's own model: both ran z.ai's `glm-5.4` (§6.1). Final run with `glm-5.3-flash` (§11): claude and pi formed a report in 16 of 16 Turns; codex and Anthropic models are out of scope by the user's decision. Confirming run after the §11.3 fixes (§12): claude and pi formed a report in 16 of 16 Turns; no §11.3 a–d refusal recurred.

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

2026-12-06 (#2798, ADR-056 D16): the report filter (`filter_bar`, `visibleWhen`) and its steer in the description grow `compose_report` to 7,210 entry bytes (`inputSchema` 6,209 with `visibleWhen` as one `$defs` entry; `description` 944), so its budget is now 7,931. `render_widget` with the two new finance components (D15) measures 21,669, inside its budget.

The budgets follow the api-surface rule (ADR-056 D2). `scripts/report-checks/report-checks.test.ts` measures the live server on every `bun run test` and fails if an entry passes its budget; `TOOL_ENTRY_BUDGET_BYTES` in `tools-list.ts` is the one place the numbers live.

## 5. Dry run with a scripted engine

The same test runs `dashboard-extension` in `zh-Hans` through the harness on a real Host, with the real widget and fixture MCP children, and a scripted engine in place of a model. The scripted engine emits canonical `tool_use`/`tool_result` events with `mcp` identity, as claude, codex and pi do. It proves the harness reads what a real run produces:

- Turn 1: two data calls and two `render_widget` calls, then a `compose_report` whose narrative contains `9.9%`, refused with `REPORT_NARRATIVE_UNSUPPORTED_NUMBER` at `/elements/4/props/markdown`, token `9.9%`. The retry forms report r1: layout `report`, subjects `PRLR.FIX`, 2 ready blocks.
- Turn 2: one `render_widget` with root pointer `""` is refused `SNAPSHOT_INVALID`; one `compose_report` that cites a Turn 1 widget is refused `REPORT_SPEC_INVALID`, rule `block_ref_other_turn`, at `/blocks/0/binding`. The retry forms r2: layout `dashboard`, 4 ready blocks.
- Summary: 8.5 tool calls per report (3 data, 3.5 `render_widget`, 2 `compose_report`); refusal rates 0.25 for the narrative number check, 0.14 for `SNAPSHOT_INVALID`, 0.25 for `block_ref_other_turn`.

These numbers describe the script, not a model.

## 6. Engine results

Only engines whose events carry canonical MCP identity, raw input and `{content, structuredContent}` output feed the observation index that `snapshotRef` resolves from (ADR-053). claude, codex and pi do; grok has no `mcp` identity, dsh and opencode had none in the 2026-11-27 research, antigravity is unverified. Finance blocks, and so reports, fail closed on those engines, which is why D14 names these three.

Runner at `claude/d13-slice4-real-model-runs`, which includes `47de81b62` (the Turn-end fix). One pass per engine, no retries, default Turn timeout (900 s).

| Engine | Version | Model (endpoint) | Scenarios × locales | Turns run | Reports formed | Calls per report | `render_widget` ok / refused / error | `compose_report` ok / refused / error | Allow-list refusals (`REPORT_NARRATIVE_UNSUPPORTED_NUMBER`) | Other refusals |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| pi | 1.7.0 (verdict allow) | `glm-5.4`, Pi's `zai` provider (`api.z.ai/api/coding/paas/v4`) | 3 × en, zh-Hans | 8 / 8 | 8 / 8 Turns | 12.5 (3.5 data, 5.38 `render_widget`, 3.63 `compose_report`) | 39 / 0 / 4 | 8 / 19 / 2 | 11 of 29 `compose_report` calls (0.38) | `REPORT_SPEC_INVALID` 8 (0.28): `root_not_report_root` 6, `depth` 1, `block_ref_model_filled` 1 |
| claude | Claude Code 2.1.336 (verdict allow; qualified 2.1.326) | `glm-5.4` via `ANTHROPIC_BASE_URL=https://api.z.ai/api/anthropic` | `single-subject`/en only; stopped (§9.2) | 1 / 8 | 0 (Turn timed out at 901 s) | — | 0 / 9 / 0 | 0 / 0 / 0 | — (no `compose_report` call) | `SNAPSHOT_REF_UNAVAILABLE` 7, `SNAPSHOT_REF_AMBIGUOUS` 1, `SNAPSHOT_REF_UNRESOLVED` 1 (9 of 9 `render_widget` calls) |
| codex | 0.169.0 (verdict allow, login present) | — | not run | 0 | — | — | — | — | — | — |

codex: the preflight passed (`codex login --with-api-key` in a temporary `CODEX_HOME`), but `api.openai.com` answers `401 expired_secret_key` to the environment's key, so no Turn was started.

### 6.1 Run conditions (environmental, not product)

- The Anthropic API was not usable: a cloud session's proxy cannot inject a key for `api.anthropic.com`. Both engines therefore ran z.ai's GLM endpoints with one z.ai key, and both used `glm-5.4`, the newest model in Pi 1.7.0's `zai` catalog. The claude figures measure Claude Code with a GLM model, not Claude; the pi figures measure Pi with a GLM model, not the Anthropic provider the brief named.
- Each engine ran with a temporary `HOME` whose `.bash_profile` is the login-shell environment the Host captures: `PATH` (Node 24, the temp codex prefix, a `claude` link), the proxy and CA variables, a fresh `CLAUDE_CONFIG_DIR`, placeholder keys that the network proxy replaces, `NODE_USE_ENV_PROXY=1` and `IS_SANDBOX=1`. The container runs as root; Claude Code refuses `--dangerously-skip-permissions` as root unless `IS_SANDBOX=1`, so this was set, with the user's approval. Without `NODE_USE_ENV_PROXY=1`, Pi inside the Host resolved `api.z.ai` directly (`getaddrinfo ENOTFOUND`) and its first Turn failed, while the standalone Pi CLI used the proxy. A desktop without a mandatory proxy does not need either variable.
- A claude check with `claude -p ... --output-format json` in that environment reported `modelUsage: {"glm-5.4": ...}` before the full run.
- A provider-key placeholder shorter than 20 characters makes the Host's claude detection fail, and the runner then reports "Missing binary for claude" (§9.4).

### 6.2 Per Turn (pi)

| Scenario | Locale | Turn | Elapsed | MCP calls | Data | `render_widget` ok/refused | `compose_report` ok/refused | Report | Refusals (in order) |
| --- | --- | --- | ---: | ---: | ---: | --- | --- | --- | --- |
| single-subject | en | 1 | 87 s | 11 | 3 | 4/0 | 1/2 | `report`, 4/4 blocks ready | `root_not_report_root`; unsupported `13.6%` |
| single-subject | zh-Hans | 1 | 126 s | 11 | 3 | 4/0 | 1/2 | `report`, 4/4 | `root_not_report_root`; unsupported `4.4%` |
| two-subjects | en | 1 | 282 s | 16 | 4 | 6/0 | 1/2 | `report`, 6/6 | `root_not_report_root`; unsupported `60` |
| two-subjects | zh-Hans | 1 | 272 s | 15 | 4 | 6/0 | 1/4 | `report`, 6/6 | `root_not_report_root`; `depth`; unsupported `25.36%`; unsupported `12` |
| dashboard-extension | en | 1 | 158 s | 8 | 2 | 3/0 | 1/2 | `report`, 3/3 | `root_not_report_root`; unsupported `8.7%` |
| dashboard-extension | en | 2 | 242 s | 14 | 5 | 6/0 | 1/2 | `dashboard`, 6/6 | unsupported `60`; unsupported `0.35` |
| dashboard-extension | zh-Hans | 1 | 179 s | 10 | 2 | 4/0 | 1/3 | `report`, 3/3 | `root_not_report_root`; `block_ref_model_filled`; unsupported `13,900` |
| dashboard-extension | zh-Hans | 2 | 131 s | 15 | 5 | 6/0 | 1/2 | `dashboard`, 6/6 | unsupported `60`; unsupported `0.35` |

Six calls ended with `isError` and no Host refusal body (4 `render_widget`, 2 `compose_report`; the ok/refused columns leave them out). The harness keeps a result body only when it parses as JSON, so their text is not in the records. Every Turn concluded `replied`, and every observation index was complete.

### 6.3 The 11 allow-list refusals (pi)

| Token | Where | What the model wrote | Classification |
| --- | --- | --- | --- |
| `13.6%` | narrative citing income + summary | "Operating profit grew 13.6% (8,640 → 9,815)" | Model-computed, shown by no block |
| `4.4%` | narrative citing two summaries | "下滑约 4.4%（推算）" | Model-computed, marked by the model as an estimate |
| `8.7%` | narrative citing amounts + ratios | "implied net margin to roughly 8.7%" | Model-computed |
| `25.36%` | narrative citing the metric table | prior-year growth "25.36% → 10.43%" | Real fixture value, shown by a block the narrative did not cite |
| `60` (×3) | report subtitle, section descriptions (uncited text) | "60-session share-price performance", "近 60 个交易日" | True count of price points (`SESSIONS = 60`); the price chart shows the points, not the number 60 |
| `0.35` (×2) | narrative / callout citing the corporate-actions block | "final dividend of HK$0.35 per share" | Shown by the cited `event_timeline` block; the default evidence has no numbers for that kind (§9.3) |
| `12` | narrative citing relative performance + metric table | "10 月 12 日触及区间低点" | A date with spaces; L1's date exemption does not match it (§9.3) |
| `13,900` | narrative citing the financial trend | "FY2021 的 13,900 百万港元" | Correct (13,900 million = the trend's `revenue` 1.39e10); L1 has no `百万` scale word (§9.3) |

4 of 11 are refusals the rule is meant to make (3 model-computed numbers, 1 number from an uncited block). 7 of 11 are false refusals from evidence or comparator gaps. Each refused Turn still formed a report on a later call, after the model rewrote the text.

## 7. What each engine needs

The Host runs engines with the user's login-shell environment, so a key must be exported by the login shell's rc files, not only by the shell that starts the runner. The runner's check reports the binary, its version verdict and whether the engine's login is present.

| Engine | Binary | Credential | Model API host |
| --- | --- | --- | --- |
| claude | `claude` (Claude Code) on the login-shell `PATH`, or `BYOK_CLAUDE_BIN`. Qualified 2.1.326. | `claude auth login`, or `ANTHROPIC_API_KEY` in the login shell | `api.anthropic.com`, or `ANTHROPIC_BASE_URL` when the login shell sets it |
| codex | `codex` 0.48.0 or later on the login-shell `PATH`, or `BYOK_CODEX_BIN`. Qualified 0.169.0. | `codex login`, or `OPENAI_API_KEY` in the login shell | `chatgpt.com` with a ChatGPT login, `api.openai.com` with an API key |
| pi | `@earendil-works/pi-coding-agent` 1.7.0, installed with `@byok-sdk/client`, or `BYOK_PI_BIN` | Pi's own login: `~/.pi/agent/auth.json`, or the provider key in the login shell, with `defaultProvider` and `defaultModel` in `~/.pi/agent/settings.json` | The chosen provider's API |

The runner uses the desktop `pi` model, which is Pi's device default. Keys profiles (`pi:<ref>`) need the packaged Host launcher and are out of the runner's scope.

## 8. Open

- Run codex (needs a valid OpenAI key) and claude (after §9.2), both locales, and add their rows to §6.
- Run claude and pi on Anthropic models when an Anthropic key can reach the engines; §6 measured GLM only.
- Keep the text of `isError` results that carry no JSON refusal body in the run records, so `error` outcomes can be classified.

## 9. Findings

Facts from the 2026-12-04 records. The raw records (≈380 KB) are not committed; the tables above carry their content.

### 9.1 Allow-list refusals and O4

- pi: 11 of 29 `compose_report` calls (0.38) were refused `REPORT_NARRATIVE_UNSUPPORTED_NUMBER`, in 8 of 8 Turns at least once before the report formed. Without the 7 false refusals in §6.3 the rate would have been 4 of 29 (0.14).
- None of the 11 tokens appears in any base widget the model rendered in that Turn (checked against every `render_widget` input without `snapshotRef`). Counting model-written base-widget numbers as evidence would have changed no outcome. **These records do not argue for reopening O4.** They argue for fixing the comparator and evidence gaps in §9.3, which are product changes outside this slice.
- claude produced no `compose_report` call, so it has no allow-list rate.

### 9.2 Product bug: claude MCP results are never snapshot evidence with Claude Code 2.1.336

Claude Code 2.1.336 omits `is_error` on successful MCP `tool_result` blocks; a direct `claude -p --output-format stream-json` run over the fixture server shows `is_error` absent, with `tool_use_result` keys `content` and `structuredContent`. `projectClaudeMcpToolResult` (`packages/client/src/adapters/claude/projection.ts`) passes `isError` through as `undefined` when the block has none. `decodePayload` (`examples/desktop-bot-app/src/host/widgets/snapshot.ts`) refuses unless `isError === false`. So every `snapshotRef` in a claude task resolves to `SNAPSHOT_REF_UNAVAILABLE`, no finance block forms, and no report forms. In the one claude Turn the model retried `render_widget` 9 times and re-called data tools until the 900 s timeout. The rest of the claude set was stopped because the outcome is deterministic. Claude Code 2.1.336 is newer than the qualified 2.1.326 and passes the version policy as `allow`.

Fixed in #2704: the claude adapter projects an MCP result with a payload and no `is_error` as `isError: false` (`docs/spec.md`, tool outcome authority).

### 9.3 Product bugs: evidence and comparator gaps (7 of 11 pi refusals)

- `event_timeline` contributes no evidence: `snapshotEvidence` in `examples/desktop-bot-app/src/host/reports/defaults.ts` has `case 'event_timeline': break`. A narrative that cites the corporate-actions block cannot state the dividend that block displays (`HK$0.35 per share` in `terms`). Fixed in #2704: the default evidence reads the numbers in each event's `title` and `terms`; the link label names a source and is not evidence (ADR-056 D3).
- L1's date exemption (`packages/protocol/src/report-layout-numbers.ts`, `/\d{1,2}月\d{1,2}日/`) does not match dates with spaces (`10 月 12 日`) or day ranges (`11 月 18–19 日`); both leave the month and day as numbers that need evidence. Fixed in #2704 (L1 date exemption, `docs/spec.md`), together with English month-name dates and day ranges (`Oct 12`, `Nov 18–19`, `3 December`).
- L1 has no `百万` (or English `million`) scale word: `13,900 百万港元` and `HKD 13,900 million` are refused against evidence `1.39e10`, while `13,900m` and `139亿` pass. Fixed in #2704: `百万`, `mn`, `thousand`, `million` and `billion` are scale words.
- A count of periods in uncited text (`60 sessions`, `近 60 个交易日`) is not exempt and is not evidence: the price chart shows 60 points, not the number. The exemptions cover the count of subjects only. Fixed in #2704: an integer count of periods is exempt in text that cites no block (the Owner kept it evidence-bound in narratives and callouts).

### 9.4 Other observations

- `root_not_report_root`: in 6 of 8 pi Turns the first `compose_report` set `root` to a new id, not the `report_root` element's id. The model fixed it on the next call each time.
- pi `render_widget` had no refusals in 43 calls (39 ok, 4 `error` without a body). `SNAPSHOT_*` refusals occurred only on claude (§9.2).
- Runner diagnostics: when the Host's claude detection fails for a reason other than a missing binary (e.g. `requireRuntimeApiKey` rejecting a provider key shorter than 20 characters), `preflight` reports "Missing binary for claude". Engines that miss a key or fail their first Turn are reported with the credential hint even when the cause is the network (pi `ENOTFOUND`) or the OS user (claude as root).

## 10. Rerun after the slice-4 fixes

Runner at `claude/d13-slice4-real-model-runs @ 6d47b0081`, which carries the claude adapter fix (`0517c8593`: a payload without `is_error` is `isError: false`), timeline evidence from title and terms (`31286fd`), and the L1 comparator fixes for spaced zh dates and ranges, English month dates, `百万`/`mn`/`million`, and uncited period counts (`0fbfd7819`, `6d47b0081`). Same scenarios, both locales, one pass per engine, default Turn timeout. Same run conditions as §6.1.

- The keys were reported renewed. `api.openai.com` still answers `401 expired_secret_key` to the environment's key, after a retry a minute later. `api.anthropic.com` answers `401 invalid x-api-key`: the proxy injects no key for Anthropic's hosts, and no `ANTHROPIC_API_KEY` variable is set in this session. So codex did not run, and claude ran `glm-5.4` via z.ai again, not an Anthropic model.
- The first rerun attempt failed in its first pi Turn with `connect ECONNREFUSED 127.0.0.1:39441`. The isolated profile held the proxy address captured before a worker restart; the restarted session's proxy listens on another port. The profile was refreshed from the live environment, and both engines were run again from the start. Only that second attempt is recorded.

### 10.1 Results

| Engine | Version | Model | Turns | Reports formed | Calls per report | `render_widget` ok / refused / error | `compose_report` ok / refused / error | Allow-list refusals | Other refusals |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | Claude Code 2.1.336 | `glm-5.4` (z.ai Anthropic endpoint) | 8 (7 `replied`, 1 `failed`) | 8 / 8 Turns | 10.63 (3.5 data, 5.88 `render_widget`, 1.25 `compose_report`) | 38 / 9 / 0 | 8 / 2 / 0 | 1 of 10 `compose_report` calls (0.10) | `WIDGET_INVALID` `schema-mismatch` 9 (`/props/asOf` 4, `/props/metrics` 5); `REPORT_SPEC_INVALID` `root_not_report_root` 1 |
| pi | 1.7.0 | `glm-5.4` (Pi `zai` provider) | 8 (8 `replied`) | 8 / 8 Turns | 12.38 (3.63 data, 5.88 `render_widget`, 2.88 `compose_report`) | 39 / 4 / 4 | 8 / 11 / 4 | 7 of 23 `compose_report` calls (0.30) | `WIDGET_INVALID` `schema-mismatch` 4 (`/props/metrics`); `REPORT_SPEC_INVALID` 4 (`unknown_child` 2, `root_not_report_root` 2) |
| codex | 0.169.0 | — | 0 | — | — | — | — | — | not run: `401 expired_secret_key` |

No `SNAPSHOT_*` refusal on either engine: every claude `snapshotRef` resolved after the adapter fix. The `error` outcomes are `isError` results with no JSON body, whose text the harness does not keep (§8).

Per Turn, elapsed:

| Scenario | Locale | Turn | claude | pi |
| --- | --- | --- | --- | --- |
| single-subject | en | 1 | 539 s, replied, `report` 4/4 ready | 209 s, replied, `report` 5/5 |
| single-subject | zh-Hans | 1 | 494 s, **failed** `result_not_submitted`, `report` 4/4 | 194 s, replied, `report` 4/4 |
| two-subjects | en | 1 | 312 s, replied, `report` 6/6 | 251 s, replied, `report` 6/6 |
| two-subjects | zh-Hans | 1 | 676 s, replied, `report` 6/6 | 341 s, replied, `report` 6/6 |
| dashboard-extension | en | 1 | 429 s, replied, `report` 3/3 | 93 s, replied, `report` 3/3 |
| dashboard-extension | en | 2 | 436 s, replied, `dashboard` 6/6 | 251 s, replied, `dashboard` 6/6 |
| dashboard-extension | zh-Hans | 1 | 872 s, replied, `report` 3/3 | 129 s, replied, `report` 3/3 |
| dashboard-extension | zh-Hans | 2 | 560 s, replied, `dashboard` 6/6 | 138 s, replied, `dashboard` 6/6 |

The failed claude Turn formed its report, then ended without the `submit_result` outcome that the Turn's result contract (`bot-turn-outcome.v1`) requires, so K8 concluded it `failed`. The model did not call the tool; the Host enforced the contract as written.

### 10.2 Remaining allow-list refusals

| Engine | Token | What the model wrote | Classification |
| --- | --- | --- | --- |
| pi | `1.36` | "Gross margin rose 1.36 pp (37.93% → 39.29%)" | Model error: a computed difference no block shows |
| pi | `2.4x` | "~2.4x Kowloon Neon by market cap" | Model error: a computed ratio |
| pi | `2.1 倍` | "分别约为 KWNE … 的 2.1 倍与 3.6 倍" | Model error: a computed ratio |
| pi | `24,141.34` | "FIX Composite 期初 24,731.05，期末 24,141.34" | Model error: misquoted; the cited relative-performance block ends at 24,149.34 |
| pi | `13,900` (en) | "Revenue rose every year from 13,900 to 17,480 (14,870 → …)" | Model error: no unit anywhere; the trend block holds 1.39e10 and draws bars, it does not show 13,900 |
| pi | `14.87` | "from HKD 13.90bn to 17.48bn … (14.87 → 15.42 → 16.21bn …)" | Product gap: the scale word on the last number of a chain is not applied to the earlier ones |
| pi | `13,900` (zh) | "**五年走势（单位：百万港元）** - 营收从 FY2021 的 13,900 …" | Product gap: a unit stated once in a heading is not applied to the numbers under it |
| claude | `13,900` (zh) | "FY2021 至 FY2025 分别为 13,900、14,870、15,420、16,210、17,480 百万港元" | Product gap: the scale word after the last item of a list is not applied to the earlier items |

5 of 8 are model errors that the rule exists to catch, one of them a misquoted figure. 3 of 8 are one remaining product gap, below. No refusal from the §9.3 gaps recurred: no timeline dividend, spaced date, `百万` directly after a number, or period count was refused.

### 10.3 Findings

- Allow-list refusal rate: claude 1 of 10 `compose_report` calls (0.10), pi 7 of 23 (0.30), against pi's 11 of 29 (0.38) before the fixes. Without the shared-unit gap: claude 0 of 10, pi 5 of 23 (0.22). Every Turn still formed its report after the model rewrote the text.
- O4: none of the 8 tokens appears in a model-written base widget of its Turn (pi rendered base widgets in no rerun Turn with a refusal; claude's one refused Turn had none). The records still do not argue for reopening O4.
- **New product gap: a scale word written once for several numbers.** L1 reads a scale word only on the number it follows (`packages/protocol/src/report-layout-numbers.ts`, `TOKEN`). A unit written once for a list (`13,900、…、17,480 百万港元`) or a chain (`14.87 → 15.42 → 16.21bn`), or once in a heading (`单位：百万港元`), leaves the other numbers unscaled, and they fail against evidence in base units. This was 3 of the 8 refusals, on both engines, in zh and en. Fixed in #2704 for lists and chains: a scale word after the last number applies to every bare number joined to it by a list or chain separator, so the claude list and the pi chain now pass. A unit stated in a heading still does not apply to the text under it (Owner decision): the heading and the narrative are separate fields, and the pi zh `13,900` stays refused.
- `WIDGET_INVALID` `schema-mismatch` is now the most common refusal on claude (9 of 47 `render_widget` calls: `/props/asOf` 4 in one Turn, `/props/metrics` 5) and occurs on pi (4 of 47, `/props/metrics`). Both models corrected the input on a later call in the same Turn.
- `result_not_submitted` (claude, 1 of 8 Turns) is a model omission under the existing Turn contract, not a reporting-path failure: the report formed.

## 11. Rerun with `glm-5.3-flash`

The user ruled `glm-5.4` out and asked for the 5.3 flash model; codex and a real Anthropic model are out of scope for this slice. Runner at `claude/d13-slice4-real-model-runs @ f7021d0b0`, which adds the list/chain scale-word fix (a trailing scale word applies to every bare number joined by `、 , ， → ~ ～ – — to 至 到`; a heading unit still does not). Same scenarios, both locales, one pass per engine, default Turn timeout, same isolation as §6.1 (proxy address refreshed from the live session).

Model id: `glm-5.3-flash`, listed by `GET api.z.ai/api/coding/paas/v4/models` (next to `glm-5.3`, `glm-5.3-flashx` and `glm-5.4`) and in Pi 1.7.0's `zai` catalog. It answered a probe on both the Anthropic-compatible and the OpenAI-compatible endpoint, and a standalone `claude -p --output-format json` in the isolated profile reported `modelUsage: {"glm-5.3-flash": ...}`.

### 11.1 Results

| Engine | Version | Model | Turns | Reports formed | Calls per report | `render_widget` ok / refused / error | `compose_report` ok / refused / error | Allow-list refusals | Other refusals |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude | Claude Code 2.1.336 | `glm-5.3-flash` (z.ai Anthropic endpoint) | 8 (8 `replied`) | 8 / 8 Turns | 12.38 (3.5 data, 5.88 `render_widget`, 3.0 `compose_report`) | 30 / 17 / 0 | 8 / 16 / 0 | 7 of 24 `compose_report` calls (0.29) | `WIDGET_INVALID` `schema-mismatch` 17 (`/props/asOf` 13, `/props/metrics` 4); `REPORT_SPEC_INVALID` 9 (`schema` 7, `root_not_report_root` 1, `unknown_child` 1) |
| pi | 1.7.0 | `glm-5.3-flash` (Pi `zai` provider) | 8 (8 `replied`) | 8 / 8 Turns | 13.5 (3.5 data, 5.63 `render_widget`, 4.38 `compose_report`) | 28 / 11 / 6 | 8 / 18 / 9 | 8 of 35 `compose_report` calls (0.23) | `WIDGET_INVALID` 11 (`schema-mismatch` `/props/metrics` 6, `component-mismatch` 5); `REPORT_SPEC_INVALID` 10 (`unknown_child` 5, `block_ref_kind_mismatch` 3, `root_not_report_root` 2) |

No `SNAPSHOT_*` refusal on either engine; every observation index was complete. claude's 13 `/props/asOf` mismatches are the model putting `props.asOf` on snapshot-bound finance widgets. The `error` outcomes (pi only) are `isError` results with no JSON body (§8).

Per Turn, elapsed and the report formed (ready / total blocks):

| Scenario | Locale | Turn | claude | pi |
| --- | --- | --- | --- | --- |
| single-subject | en | 1 | 62 s, `report` 3/3 | 237 s, `report` 3/3 |
| single-subject | zh-Hans | 1 | 56 s, `report` 3/3 | 232 s, `report` 3/3 |
| two-subjects | en | 1 | 168 s, `report` 4/4 | 237 s, `report` 4/4 |
| two-subjects | zh-Hans | 1 | 145 s, `report` 4/4 | 306 s, `report` 4/4 |
| dashboard-extension | en | 1 | 155 s, `report` 2/2 | 166 s, `report` 2/2 |
| dashboard-extension | en | 2 | 194 s, `dashboard` 5/5 | 351 s, `dashboard` 5/5 |
| dashboard-extension | zh-Hans | 1 | 314 s, `report` 3/3 | 226 s, `report` 2/2 |
| dashboard-extension | zh-Hans | 2 | 271 s, `dashboard` 6/6 | 332 s, `dashboard` 5/5 |

Every Turn concluded `replied`. Reports held 2–6 blocks, against 3–6 with `glm-5.4` (§10.1).

### 11.2 Remaining allow-list refusals

| Engine | Token | Text | Where | Classification |
| --- | --- | --- | --- | --- |
| claude | `5.9%` | "revenue compounded at roughly **5.9% a year**" | narrative | Model error: a computed growth rate |
| claude | `13,900` | "收入自 **13,900** 增至 **17,480** 百万港元" | narrative | Product gap: `增至` and bold markdown (§11.3 a, b) |
| claude | `13,900` | "收入 13,900→17,480、净利 980→1,520" | narrative | Model error: no unit; the trend block holds base units |
| claude | `60` | "近 60 个交易日股价…" | narrative (cited) | Period count in cited text (§11.3 e) |
| claude | `9` | "自 9/7 的 14.70 回落至 10/2 低点 13.63" | narrative | Product gap: month/day slash date (§11.3 d) |
| claude | `60` | "Over the 60 sessions to 2026-11-27" | narrative (cited) | Period count in cited text (§11.3 e) |
| claude | `60` | "的60个交易日里" | narrative (cited) | Period count in cited text (§11.3 e) |
| pi | `+13.3%` | "HKD 1,930m from HKD 1,702m (+13.3%)" | narrative | Model error: a computed change |
| pi | `60` | "close the 60-session window at HKD 14.38" | narrative (cited) | Period count in cited text (§11.3 e) |
| pi | `1.27 倍` | "约为净利润的 1.27 倍" | narrative | Model error: a computed ratio |
| pi | `980` | "净利润由 980 增至 1520 百万港元" | narrative | Product gap: `增至` (§11.3 a) |
| pi | `13.6%` | "operating profit grew 13.6%" | narrative | Model error: a computed change |
| pi | `60` | "60 trading sessions to 2026-11-27" | section description (uncited) | Product gap: `trading sessions` (§11.3 c) |
| pi | `60` | "近 60 个交易日相对股价表现" | narrative (cited) | Period count in cited text (§11.3 e) |
| pi | `9310` | "经营现金流由 9310 降至 8904" | callout citing the metric table and relative trend | Model error: no unit, and the figure is in a summary block the callout does not cite |

Totals: claude 7 = 2 model errors, 2 product gaps, 3 cited period counts; pi 8 = 4 model errors, 2 product gaps, 2 cited period counts. No refused token appears in a model-written base widget of its Turn, so O4 would have changed nothing.

### 11.3 New product gaps

Each was checked against `findUnsupportedReportNumber` at `f7021d0b0` with the fixture evidence:

- **a. A verb before 至 breaks the list.** `收入自 13,900 至 17,480 百万港元` passes; `收入自 13,900 增至 17,480 百万港元` and `净利润由 980 增至 1520 百万港元` refuse the first number. `增至`, `升至`, `降至`, `跌至` are the common zh forms of "rose/fell to".
- **b. Bold markdown breaks the list.** `收入自 **13,900** 至 **17,480** 百万港元` refuses `13,900`, while the same text without `**` passes. Both models bold key figures.
- **c. `trading sessions` is not a period word.** `PERIOD_AFTER` lists `sessions` and `trading days`, so `60 sessions` passes and `60 trading sessions` is refused in uncited text.
- **d. Month/day slash dates are not exempt.** `9/7 的 14.70` refuses `9`. L1 exempts `YYYY/MM(/DD)`, `YYYY-MM-DD` and the zh forms, not `M/D`.
- **e. Period counts in cited text.** The exemption applies only to uncited text (`cited: false`), by design in `f7021d0b0`. 5 of the 15 refusals are a period count in a cited narrative (`近 60 个交易日`, `the 60 sessions`). The number is true (60 price points) but no block displays it. Whether a cited narrative may state the window length is a decision for the Owner, not a defect in the comparator.

Fixed in #2704 after this run, per the Owner: a–d. L1 now reads a direction verb before `至`/`到` (`增至`, `降至`, `升至`, `减至`, `涨至`, `跌至`) as a chain separator, ignores markdown emphasis (`**`, `*`, `__`) around numbers, counts `trading sessions` as a period word, and exempts month/day slash dates (`9/7`, month 1–12, day 1–31). The Owner kept e: a cited narrative or callout still needs evidence for a period count; the window length belongs in the title, a heading or a description.

### 11.4 Findings

- Allow-list refusal rate: claude 7 of 24 (0.29), pi 8 of 35 (0.23). Excluding the four comparator gaps (a–d): claude 5 of 24, pi 6 of 35. Also excluding cited period counts (e): claude 2 of 24 (0.08), pi 4 of 35 (0.11), all model errors the rule is meant to catch.
- With `glm-5.3-flash`, schema refusals outnumber allow-list refusals on both engines: claude 17 `WIDGET_INVALID` + 9 `REPORT_SPEC_INVALID`, pi 11 + 10, against 7 and 8 allow-list refusals. Both engines still formed every report.
- O4: the records still do not argue for reopening it.

## 12. Confirming run after the §11.3 fixes

Runner at `claude/d13-slice4-real-model-runs @ f001f09`. It has the comparator fixes a–d (`cac9975`), the rule kept for e, the per-rule `compose_report` layout messages (`c7ac8dc`), and the runner keeping the text of an `error` result (`bd74c35`). Same model (`glm-5.3-flash`), scenarios, locales, isolation and Turn timeout as §11, one pass per engine.

### 12.1 Results

| Engine | Turns | Reports formed | Calls per report | `render_widget` ok / refused / error | `compose_report` ok / refused / error | Allow-list refusals | Other refusals |
| --- | --- | --- | --- | --- | --- | --- | --- |
| claude (Claude Code 2.1.336) | 8 (8 `replied`) | 8 / 8 Turns | 11.5 (3.5 data, 5.0 `render_widget`, 3.0 `compose_report`) | 28 / 12 / 0 | 8 / 16 / 0 | 5 of 24 `compose_report` calls (0.21) | `WIDGET_INVALID` `schema-mismatch` 12 (`/props/asOf` 11, `/props/metrics` 1); `REPORT_SPEC_INVALID` 11 (`schema` 10, `root_not_report_root` 1) |
| pi 1.7.0 | 8 (6 `replied`, 2 `failed`) | 8 / 8 Turns | 13.0 (3.5 data, 6.38 `render_widget`, 3.13 `compose_report`) | 30 / 10 / 11 | 8 / 11 / 6 | 8 of 25 `compose_report` calls (0.32) | `WIDGET_INVALID` `schema-mismatch` 8 (`/props/metrics` 4, `/props/action` 3, `/props/asOf` 1); `SNAPSHOT_REF_UNRESOLVED` 2; `REPORT_SPEC_INVALID` 3 (`unknown_child`, `block_ref_kind_mismatch`, `root_not_report_root`, 1 each) |

The two failed pi Turns (`single-subject` en and zh-Hans) formed their report and then ended with `result_not_submitted`: the model did not call `submit_result`, which the Turn contract `bot-turn-outcome.v1` requires (§10.1 saw the same once on claude).

Per Turn, elapsed and the report formed (ready / total blocks):

| Scenario | Locale | Turn | claude | pi |
| --- | --- | --- | --- | --- |
| single-subject | en | 1 | 115 s, `report` 3/3 | 238 s, **failed** `result_not_submitted`, `report` 3/3 |
| single-subject | zh-Hans | 1 | 87 s, `report` 3/3 | 267 s, **failed** `result_not_submitted`, `report` 3/3 |
| two-subjects | en | 1 | 164 s, `report` 4/4 | 249 s, `report` 4/4 |
| two-subjects | zh-Hans | 1 | 336 s, `report` 4/4 | 258 s, `report` 4/4 |
| dashboard-extension | en | 1 | 91 s, `report` 2/2 | 441 s, `report` 2/2 |
| dashboard-extension | en | 2 | 81 s, `dashboard` 5/5 | 411 s, `dashboard` 5/5 |
| dashboard-extension | zh-Hans | 1 | 356 s, `report` 2/2 | 155 s, `report` 2/2 |
| dashboard-extension | zh-Hans | 2 | 111 s, `dashboard` 5/5 | 179 s, `dashboard` 5/5 |

**The `error` outcomes, now with their text.** All 17 (pi only) are Pi's own argument validation against the tool's `inputSchema`, before the call reaches the Host: `Validation failed for tool "mcp__byok-desktop-widgets__render_widget"` (11) and `… compose_report` (6). For `render_widget`, Pi reports `props.description: missing` and `props.action: missing` (with `props.metrics: unknown field` in 4), which are fields of another component than the one the model named. For `compose_report`, it reports an unknown element `type`, `citations` or `columns` outside `props`, and similar.

### 12.2 Remaining allow-list refusals

| Engine | Token | Text | Where | Classification |
| --- | --- | --- | --- | --- |
| claude | `13,900` | "收入自 13,900 逐年增至 17,480 百万港元" | narrative | Product gap: an adverb before `增至` (§12.3) |
| claude | `48%` | "trading at a ~48% P/E premium" | narrative | Model error: a computed ratio |
| claude | `60` | "The 60-session tape agrees with the fundamentals" | narrative (cited) | Kept rule: a period count in cited text needs evidence |
| claude | `+0.4` | "毛利率 31.4%（同比 +0.4 个百分点）" | narrative | Model error: a computed difference |
| claude | `60` | "近 60 个交易日：HBLH 收盘价由期初 33.66 升至 36.91" | narrative (cited) | Kept rule |
| pi | `60` | "the last 60 trading sessions" | narrative (cited) | Kept rule |
| pi | `-2.2%` | "closed at HK$14.38 on 2026-11-27, -2.2% over the window" | narrative | Model error: a computed change |
| pi | `13.4%` | "经营现金流 19.3 亿港元、同比增长约 13.4%" | narrative | Model error: a computed change |
| pi | `4.4%` | "Operating cash flow slipped 4.4% to HKD 8,904m" | narrative | Model error: a computed change |
| pi | `11.3%` | "毛利与经营利润分别增长约 11.3% 与 13.6%" | narrative | Model error: a computed change |
| pi | `60` | "Over the 60 sessions to 27 Nov 2026" | narrative (cited) | Kept rule |
| pi | `2.1 倍` | "约为 KWNE（22,650 百万港元）的 2.1 倍" | narrative | Model error: a computed ratio |
| pi | `60` | "近 60 个交易日，HBLH 由 33.66 港元升至 36.91 港元" | narrative (cited) | Kept rule |

Totals: claude 5 = 2 model errors, 2 under the kept rule, 1 product gap; pi 8 = 5 model errors, 3 under the kept rule. No refusal from §11.3 a–d recurred. No refused token appears in a model-written base widget of its Turn.

### 12.3 Product gaps (not fixed)

- **An adverb before a verb of change breaks the chain.** `收入自 13,900 逐年增至 17,480 百万港元` refuses `13,900`: the separator accepts one direction verb before `至`/`到` (`[增降升减涨跌]?[至到]`), not `逐年增至`, `逐步升至` or `大幅降至`.
- **A `schema` refusal names one field and no reason.** L1 reports only the first zod issue's path, and the Host's message for `schema` is generic ("does not match the compose_report input schema"). In `dashboard-extension`/zh-Hans Turn 1, claude made 9 refused `compose_report` calls in a row: 8 `schema` (`/elements/1/props/citations` 5 times, `/elements/1/type`, `/elements/3/props/emphasis` 2 times) and 1 allow-list. It moved `citations` and `emphasis` between the element and its `props` and dropped `type` once, before one call passed. The issue list (which fields are missing, which are unknown) never reached the model. Pi's own validation shows that list (§12.1) and pi did not loop like this.
- **Pi's validation of `render_widget` names fields of another component.** `render_widget`'s `inputSchema` is one union over components; Pi's validator reports the missing fields of one branch (`description`, `action`) for a call that named a finance component. These 11 calls never reached the Host's own validator, whose messages name the component's own fields.

### 12.4 Findings

- Allow-list refusal rate: claude 5 of 24 (0.21), pi 8 of 25 (0.32). Under the kept rule, 5 of the 13 are a true period count (`60`) written in a cited narrative; the Host's message for them names the token, and the models still repeat the form across runs. Without those and the one adverb gap: claude 2 of 24 (0.08), pi 5 of 25 (0.20), all model-computed numbers.
- O4: none of the 13 tokens is in a model-written base widget. The records do not argue for reopening it.
- Layout and argument errors now cost more calls than the allow-list: claude spent 10 of its 16 refused `compose_report` calls on `schema`, 8 of them in one Turn. Pi had 17 calls stopped by its own validation. A `schema` refusal that carries the full issue list is the change these records point to (§12.3), alongside the open `props.asOf` item in #2722.
- `result_not_submitted` after a formed report: pi 2 of 8 Turns here, claude 1 of 8 in §10. The report path is not involved; the Turn's result contract is.

## 13. Rerun on main after #2786

Runner at `origin/main @ fb52fc6ea`, which includes #2786. On 2026-12-06 the dispatcher ran `examples/desktop-bot-app/scripts/report-checks/run.mjs` on the Mac outside the sandbox, one pass per engine, with the same scenarios in `en` and `zh-Hans`. The three engines ran in parallel, each with its own `/tmp` Host data root, product id `byok-report-checks` and in-memory device enrollment. The models below are the run labels. The per-scenario JSON and engine summaries are under `/Volumes/D/byok-accept/d13-rerun/<engine>/`, with a sibling `<engine>.log` for each run.

### 13.1 Results

| Engine | Model | Turns | Reports formed | Calls per report | `render_widget` ok / refused / error | `compose_report` ok / refused / error | Allow-list refusals | Other refusals |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude (Claude Code 2.1.337) | `opus` (Claude Code default) | 8 (8 `replied`) | 8 / 8 Turns | 9.0 (3.5 data, 4.0 `render_widget`, 1.5 `compose_report`) | 32 / 0 / 0 | 8 / 4 / 0 | 4 of 12 `compose_report` calls (0.33) | None |
| codex (codex-cli 0.174.0) | `gpt-6.2-sol` (reasoning high) | 8 (8 `replied`) | 7 / 8 Turns | 12.0 (3.57 data, 6.43 `render_widget`, 2.0 `compose_report`) | 27 / 26 / 0 | 7 / 7 / 0 | 2 of 14 `compose_report` calls (0.14) | `SNAPSHOT_REF_UNRESOLVED` 25 and `SNAPSHOT_REF_AMBIGUOUS` 1 (all `/snapshotRef`); `REPORT_SPEC_INVALID` `schema` 5 (`/elements/0/children/0` 2, `/elements/0/children/3`, `/elements/1/children/0`, `/elements/1/children/1` 1 each) |
| pi 1.8.0 | `magpie/group/deepseek-v4.1-flash` | 8 (8 `replied`) | 8 / 8 Turns | 11.0 (3.63 data, 5.0 `render_widget`, 2.38 `compose_report`) | 30 / 8 / 2 | 8 / 7 / 4 | 6 of 19 `compose_report` calls (0.32) | `SNAPSHOT_INVALID` `schema-mismatch` 8 (empty JSON pointer); `REPORT_SPEC_INVALID` `unknown_child` 1 (`/elements/2/children/0`) |

Calls per report use the engine summary's denominator and include calls from Turns that formed a report. The tool outcome columns cover all Turns. Every observation index was complete.

Per Turn, elapsed and the report formed (ready / total blocks):

| Scenario | Locale | Turn | claude | codex | pi |
| --- | --- | --- | --- | --- | --- |
| single-subject | en | 1 | 48 s, `report` 3/3 | 77 s, `report` 3/3 | 74 s, `report` 3/3 |
| single-subject | zh-Hans | 1 | 50 s, `report` 3/3 | 73 s, no report | 108 s, `report` 3/3 |
| two-subjects | en | 1 | 73 s, `report` 4/4 | 121 s, `report` 4/4 | 118 s, `report` 4/4 |
| two-subjects | zh-Hans | 1 | 96 s, `report` 4/4 | 105 s, `report` 4/4 | 166 s, `report` 4/4 |
| dashboard-extension | en | 1 | 55 s, `report` 3/3 | 63 s, `report` 2/2 | 96 s, `report` 2/2 |
| dashboard-extension | en | 2 | 53 s, `dashboard` 6/6 | 66 s, `dashboard` 5/5 | 77 s, `dashboard` 5/5 |
| dashboard-extension | zh-Hans | 1 | 76 s, `report` 3/3 | 82 s, `report` 3/3 | 92 s, `report` 2/2 |
| dashboard-extension | zh-Hans | 2 | 72 s, `dashboard` 6/6 | 61 s, `dashboard` 6/6 | 74 s, `dashboard` 5/5 |

The codex `single-subject`/zh-Hans Turn fetched all three fixture datasets. It made eight `render_widget` calls, all refused: seven unresolved references using server names with underscores or an MCP prefix, and one ambiguous reference with the correct server name after it fetched the same financial summary twice. It made no `compose_report` call. The Turn concluded `replied`, with a reply saying the report had been deferred to a follow-up Turn.

### 13.2 Remaining allow-list refusals

All are `REPORT_NARRATIVE_UNSUPPORTED_NUMBER`. Each affected Turn formed its report after a later call.

| Engine | Token | Text | Where | Classification |
| --- | --- | --- | --- | --- |
| claude | `60` | "Over the last 60 sessions" | narrative (cited) | Kept rule for period counts in cited text |
| claude | `10` | "10 月中旬回调后一路上行" | narrative | Month and part of month, outside the date forms in §11.3 |
| claude | `0.4` | "提升 0.4 个百分点" | narrative | Model error: a computed margin difference |
| claude | `60` | "近 60 个交易日先跌后涨再回落" | narrative (cited) | Kept rule for period counts in cited text |
| codex | `60` | "60 closing-price observations through 27 November 2026" | section description (uncited) | Period count phrased as a count of observations |
| codex | `60` | "The share price ended the 60-session window at HK$14.38" | narrative (cited) | Kept rule for period counts in cited text |
| pi | `4.4%` | "operating cash flow **fell 4.4%**" | narrative | Model error: a computed change |
| pi | `2.4 倍` | "约为 KWNE 64,300 的 2.4 倍" | narrative | Model error: a computed ratio |
| pi | `10` | "两者在 10 月中旬同步见底" | narrative | Month and part of month, outside the date forms in §11.3 |
| pi | `5.9%` | "roughly **5.9% CAGR**" | narrative | Model error: a computed growth rate |
| pi | `9.51%` | "Earnings growth was slower in FY2025 (9.51%)" | narrative citing the financial trend | The summary reports the growth rate. The narrative cites only the trend block. |
| pi | `13,900` | "收入从 **13,900** 一路抬到 **17,480** 百万港元" | narrative | Shared-unit chain with intervening words, like the gap in §12.3 |

### 13.3 Schema, snapshot and argument refusals

- **`WIDGET_INVALID`.** Zero on all engines. The `/props/asOf`, `/props/metrics` and `/props/action` paths from §12 did not recur.
- **`SNAPSHOT_REF_UNRESOLVED` and `SNAPSHOT_REF_AMBIGUOUS`.** All 25 unresolved references used `report_fixture_data` or `mcp__report_fixture_data` in `snapshotRef.server`. The fixture calls and all successful codex references used `report-fixture-data`. The one ambiguous reference followed the duplicate fetch in §13.1.
- **`SNAPSHOT_INVALID`.** Pi omitted `snapshotRef.pointer` in seven calls and recovered with `/snapshot`. The eighth used `price_trend` with `/snapshot` on a price-history result and passed on retry as `price_chart`.
- **`REPORT_SPEC_INVALID`.** All five codex `schema` refusals named a child id containing a hyphen and gave the expected pattern, `/^[a-z][a-z0-9_]{0,47}$/`. Pi's one `unknown_child` named a block id (`b_hblh_summary`) where the layout expected an element id. Claude had no layout refusals.
- **Pi argument validation.** The six `error` outcomes were stopped by Pi before reaching the Host. Both `render_widget` calls had unknown `props.codes`. The four `compose_report` errors were an unknown `elements.5.props.title`, a props mismatch on `elements.6` (missing `blockId` and `emphasis`, unknown `citations`, `markdown` and `type`), a callout body over the 400-character limit at `elements.10.props.body`, and unknown `children` on `elements.2`, `elements.5`, `elements.7` and `elements.9`.

### 13.4 Findings

- `result_not_submitted` after a formed report occurred in 0 of 23 Turns with a report, against 2 of 16 in §12. All 24 Turns here concluded `replied`.
- Codex is new to the matrix and formed a report in 7 of 8 Turns. Its most frequent refusal was snapshot lookup, with 25 of 53 `render_widget` calls unresolved. All 23 reports across the matrix had every block ready.
- Claude and Pi again formed every report. Claude's allow-list rate was 4 of 12 (0.33), against 5 of 24 (0.21) in §12. Pi's was 6 of 19 (0.32), against 8 of 25 (0.32), and its argument-validation errors fell from 17 to 6. The engine versions and models changed, so the records measure the combined rerun conditions.
- O4: the Turns with allow-list refusals made no `render_widget` call without a `snapshotRef`.

## 14. Codex rerun with the compose_report number steer (#2798)

Runner at branch `agy/codex-2798-compose-steer @ 7dd4ebec9` (origin/main `8178b12c7` plus the steer). The steer puts one sentence in the `compose_report` input schema description and repeats it in the tool description: "In cited text, use only numbers a cited block shows. Show changes, ratios and growth rates in widgets. Do not compute them in prose." `tools/list` grew from 5511 to 5743 bytes for `compose_report`. On 2026-12-06 the dispatcher ran the codex cell only, outside the sandbox, with the same scenarios, locales and setup as §13. The per-scenario JSON and summary are under `/Volumes/D/byok-accept/d14-codex/codex/`, with `codex.log` beside it.

### 14.1 Results

| Engine | Model | Turns | Reports formed | Calls per report | `render_widget` ok / refused / error | `compose_report` ok / refused / error | Allow-list refusals | Other refusals |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| codex (codex-cli 0.174.0) | `gpt-6.2-sol` | 8 (8 `replied`) | 8 / 8 Turns | 12.0 (3.5 data, 6.5 `render_widget`, 2.0 `compose_report`) | 32 / 20 / 0 | 8 / 8 / 0 | 2 of 16 `compose_report` calls (0.13) | `SNAPSHOT_REF_UNRESOLVED` 20 (all `/snapshotRef`); `REPORT_SPEC_INVALID` `schema` 6 |

Against §13: reports formed 8 / 8 instead of 7 / 8; `SNAPSHOT_REF_UNRESOLVED` 20 of 52 `render_widget` calls instead of 25 of 53; `SNAPSHOT_REF_AMBIGUOUS` 0 instead of 1; allow-list refusals 2 of 16 `compose_report` calls instead of 2 of 14. Every observation index was complete.

Per Turn (elapsed, `render_widget` calls, unresolved references, blocks in the accepted layout):

| Scenario | Locale | Turn | Elapsed | `render_widget` | Unresolved | Blocks |
| --- | --- | --- | --- | --- | --- | --- |
| single-subject | en | 1 | 77 s | 6 | 3 | 3 |
| single-subject | zh-Hans | 1 | 86 s | 6 | 3 | 3 |
| two-subjects | en | 1 | 89 s | 8 | 4 | 4 |
| two-subjects | zh-Hans | 1 | 95 s | 8 | 4 | 4 |
| dashboard-extension | en | 1 | 74 s | 6 | 3 | 3 |
| dashboard-extension | en | 2 | 76 s | 6 | 0 | 6 |
| dashboard-extension | zh-Hans | 1 | 76 s | 6 | 3 | 3 |
| dashboard-extension | zh-Hans | 2 | 86 s | 6 | 0 | 6 |

### 14.2 Refusals

- **`SNAPSHOT_REF_UNRESOLVED`.** All 20 used `report_fixture_data`; all 32 accepted references used `report-fixture-data`. The pattern is the same in every first Turn: one wrong reference per dataset, then the refusal lists the usable ids (`"byok-desktop-widgets", "report-fixture-data"`) and every retry resolves. No Turn gave up, unlike the §13 `single-subject`/zh-Hans Turn. Second Turns of `dashboard-extension` had none. The id list shortens recovery; it does not stop the first wrong guess.
- **Allow-list.** Both `REPORT_NARRATIVE_UNSUPPORTED_NUMBER`, both in second Turns, both recovered:
  - `60` in "The share price ended the 60-session window at HK$14.38" (en): the period-count rule kept since §11, same text as §13.
  - `11` in "收盘价在 11 月初触及图中高点" (zh-Hans): a month with a part of the month (`月初`). This form is outside the §11.3 date forms and outside the `上旬/中旬/下旬` forms proposed on `agy/codex-2722-number-forms`.
- **Computed numbers.** None in this run, as in codex's §13 run. The computed-number refusals in §13.2 were all from Pi, so this run cannot show whether the steer reduces them; a Pi rerun would.
- **`REPORT_SPEC_INVALID`.** All six `schema` refusals named an id with a hyphen (`/root` 3, `/elements/1/children/0` 3), e.g. `pearl-river-report`, `comparison-report`, `summary-widget`. Each Turn's next call passed.

### 14.3 Findings

- The steer did not cost codex anything measurable: 8 / 8 reports, the same 12.0 calls per report, the same allow-list refusal count.
- Snapshot references are now the largest codex refusal source by count but no longer lose a report. Hyphenated ids are the second.
- `月初` (and likely `月底`/`月末`) is a remaining date form gap for the number allow-list.

## 15. Patch-report real-model checks (ADR-062 D8 slice 3, #2798)

Runner at branch `agy/agy-2798-patch-slice3` (based on `origin/main @ e568b136d`, plus `scenarios.json` revision 2 and the harness `patch_report` / `read_report` outcome counting). `dashboard-extension` Turn 2 asks the model to update Turn 1's report (`{{reportId}}`, interpolated by `runScenario` as `r1` in `en` and `r2` in `zh-Hans`) in place with `patch_report` (`read_report` as needed) instead of composing a new report. On 2026-12-06 the runner ran `dashboard-extension` in `en` and `zh-Hans` on this Mac outside the sandbox across `claude`, `codex` and `pi` in parallel, each with its own `/tmp` Host data root, product id `byok-report-checks` and in-memory device enrollment. The per-scenario JSON, `tools-list.json` and engine summaries are under `/Volumes/D/byok-accept/slice3/<engine>/`, with a sibling `/Volumes/D/byok-accept/slice3/<engine>.log` for each run.

### 15.1 `tools/list` byte cost

Measured identically on all three engines from the live `byok-desktop-widgets` server probe (compact JSON-RPC wire bytes):

| Tool | Entry bytes | `inputSchema` | `description` | Budget (1.1×, rounded up) |
| --- | ---: | ---: | ---: | ---: |
| `render_widget` | 21,669 | 20,915 | 698 | 21,695 |
| `compose_report` | 7,380 | 6,358 | 965 | 7,931 |
| `patch_report` | 1,702 | 847 | 800 | 1,873 |
| `read_report` | 435 | 201 | 180 | 479 |
| Whole response line | 31,235 | | | |

`patch_report` and `read_report` together add 2,137 entry bytes (2,139 wire bytes including the two JSON array commas), or 6.8% of the 31,235-byte `tools/list` line. Every tool entry is within `TOOL_ENTRY_BUDGET_BYTES`.

### 15.2 Results

| Engine | Model | Turns | Reports formed / patched | Calls per report | `render_widget` ok / refused / error | `compose_report` ok / refused / error | `read_report` ok / refused / error | `patch_report` ok / `REPORT_PATCH_INVALID` / `REPORT_REV_CONFLICT` / other | Patch calls per Turn (T1 / T2) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| claude (Claude Code 2.1.337) | `opus` | 4 (4 `replied`) | 4 / 4 Turns | 8.25 (2.5 data, 3.0 `render_widget`, 0.5 `compose_report`, 1.5 `patch_report`, 0.75 `read_report`) | 12 / 0 / 0 | 2 / 0 / 0 | 3 / 0 / 0 | 3 / 0 / 0 / 3 (`REPORT_SPEC_INVALID` `schema` 1, `REPORT_NARRATIVE_UNSUPPORTED_NUMBER` 2) | en `0 / 2`, zh-Hans `0 / 4` (avg 1.5 all Turns, 3.0 Turn 2) |
| codex (codex-cli 0.174.0) | `gpt-6.2-sol` | 4 (4 `replied`) | 4 / 4 Turns | 9.25 (2.5 data, 3.0 `render_widget`, 0.75 `compose_report`, 1.5 `patch_report`, 1.5 `read_report`) | 12 / 0 / 0 | 2 / 1 / 0 | 6 / 0 / 0 | 2 / 2 (`schema` 2) / 0 / 2 (`REPORT_NARRATIVE_UNSUPPORTED_NUMBER` 2) | en `0 / 2`, zh-Hans `0 / 4` (avg 1.5 all Turns, 3.0 Turn 2) |
| pi 1.8.0 | `magpie/group/deepseek-v4.1-flash` | 4 (4 `replied`) | 4 / 4 Turns | 9.25 (2.5 data, 4.0 `render_widget`, 0.75 `compose_report`, 0.75 `patch_report`, 1.25 `read_report`) | 13 / 2 / 1 | 2 / 0 / 1 | 5 / 0 / 0 | 2 / 0 / 0 / 1 (`REPORT_NARRATIVE_UNSUPPORTED_NUMBER` 1) | en `0 / 1`, zh-Hans `0 / 2` (avg 0.75 all Turns, 1.5 Turn 2) |

Every Turn concluded `replied`, every observation index was complete, and all 6 Turn-2 runs extended Turn 1's report in place with zero Turn-2 `compose_report` calls and all Turn-1 blocks retained and ready.

Per Turn (elapsed, `read_report` / `patch_report` calls with op counts, and resulting report id, rev, layout and ready/total blocks):

| Locale | Turn | claude | codex | pi |
| --- | --- | --- | --- | --- |
| en | 1 | 45 s, 0 read / 0 patch, `r1` rev 1 `report` 3/3 | 129 s, 1 read / 0 patch, `r1` rev 1 `report` 3/3 | 89 s, 1 read / 0 patch, `r1` rev 1 `report` 3/3 |
| en | 2 | 63 s, 2 read / 2 patch (13 refused, 13 ok), `r1` rev 2 `report` 6/6 | 80 s, 2 read / 2 patch (17 refused, 14 ok), `r1` rev 2 `dashboard` 6/6 | 105 s, 2 read / 1 patch (15 ok), `r1` rev 2 `dashboard` 6/6 |
| zh-Hans | 1 | 55 s, 0 read / 0 patch, `r2` rev 1 `report` 3/3 | 70 s, 1 read / 0 patch, `r2` rev 1 `report` 3/3 | 70 s, 0 read / 0 patch, `r2` rev 1 `report` 2/2 |
| zh-Hans | 2 | 122 s, 1 read / 4 patch (15 refused ×2, 15 ok, 1 ok), `r2` rev 3 `report` 6/6 | 114 s, 2 read / 4 patch (18 refused, 16 refused ×2, 16 ok), `r2` rev 2 `dashboard` 6/6 | 103 s, 2 read / 2 patch (14 refused, 14 ok), `r2` rev 2 `dashboard` 5/5 |

In `zh-Hans` Turn 2, claude applied two accepted patches in sequence: `baseRev: 1` (15 ops, adding the 3 new blocks/sections and updating root props and the data-scope callout) to `rev 2`, then `baseRev: 2` (1 op, `replace /elements/2/props`) to update the opening executive-summary narrative to `rev 3`. In both locales claude kept `layout: "report"` on `report_root` (`en` replaced only `subtitle` and `children`; `zh-Hans` replaced `props` with `"layout": "report"` while updating the title/subtitle to "看板"), even though both replies described the result as a dashboard.

### 15.3 Refusals, errors and `visibleWhen` attempts

- **`REPORT_PATCH_INVALID` rule spread.** 2 of 15 `patch_report` calls, both `rule: "schema"` at `/ops` (`expected at most 16 items`), both on codex:
  - `schema`: 2 (`codex/en` Turn 2 sent 17 ops; `codex/zh-Hans` Turn 2 sent 18 ops, both updating root props field-by-field and appending each section individually with `/elements/0/children/-`). On the next call codex compacted to whole-object `replace /elements/0/props` and/or whole-list `replace /elements/0/children` (14 ops in `en`, 16 ops in `zh-Hans`).
  - `patch_bytes`, `path_forbidden`, `root_remove_forbidden`, `path_not_found`, `index_out_of_bounds`, `block_id_reused`: 0 each across all three engines.
- **`REPORT_REV_CONFLICT`.** 0 of 15 `patch_report` calls across all three engines. Every engine called `read_report` before patching (14 of 14 `read_report` calls `ok`, 0 refusals, 0 errors), and claude's follow-up patch in `zh-Hans` used `baseRev: 2`.
- **Other `patch_report` refusals (6 of 15 calls; 0 client errors).**
  - `REPORT_SPEC_INVALID` (`schema`): 1 (`claude/en` Turn 2, `/elements/0/props/subtitle` was 166 characters vs the 140-character limit; recovered by shortening the subtitle).
  - `REPORT_NARRATIVE_UNSUPPORTED_NUMBER`: 5 (all in `zh-Hans` Turn 2; every Turn recovered on retry):

| Engine | Token | Text | Where | Classification |
| --- | --- | --- | --- | --- |
| claude | `60` | "近 60 个交易日收盘价" | callout body (cited) | Kept rule for period counts in cited text |
| claude | `11` | "11 月的回落没有对应的公司事件，短线走势偏弱。" | narrative | Bare Chinese month without day or `上旬/中旬/下旬/初/底/末` (`10 月上旬` and `11 月 2 日` in the same paragraph passed) |
| codex | `2.2%` | "收盘价由区间首日的 14.70 港元降至 14.38 港元，累计下跌约 2.2%。" | narrative | Model error: computed percentage change |
| codex | `10` | "10 月披露深圳新站点启用" | narrative | Bare Chinese month without day or part-of-month |
| pi | `60` | "最近 60 个交易日里，股价走的是…" | narrative (cited) | Kept rule for period counts in cited text |

- **Non-patch refusals and client errors (Turn 1).**
  - `codex`: 1 `compose_report` `REPORT_SPEC_INVALID` `schema` (`summary-grid` hyphenated id at `/elements/1/children/0` in `en`). Zero `render_widget` refusals (0 `SNAPSHOT_REF_UNRESOLVED`, vs 20/52 in §14 and 25/53 in §13).
  - `pi`: 2 `render_widget` `SNAPSHOT_INVALID` `schema-mismatch` (omitted `snapshotRef.pointer` in `zh-Hans`) and 2 Pi client-side schema validation `error` outcomes before reaching the Host (`render_widget` with 6 items in `props.metrics` > max 3 in `en`, where Pi also used `replaces` twice to refine `w2`/`w3`; `compose_report` citing `b1`/`b2` instead of `^b_[a-z0-9_]{1,46}$` in `zh-Hans`).
  - `claude`: 0 Turn-1 refusals or errors.
- **`visibleWhen` attempts.** Zero across all 3 engines and all 12 Turns (checked every MCP call input and reply across all 6 run records). No model added a `filter_bar` in Turn 1 or attempted to add, replace or remove `visibleWhen` in Turn 2; the grammar's omission of `/elements/<i>/visibleWhen` was never hit, and no model needed a workaround for it.

### 15.4 Findings

- **In-place patching succeeded on every engine and locale.** All 6 Turn-2 runs read the Turn-1 report with `read_report` and extended it in place with `patch_report` (0 Turn-2 `compose_report` calls, 0 `REPORT_REV_CONFLICT`, 0 path/index/block-reuse patch errors, all Turn-1 blocks preserved). Compared to §13's `dashboard-extension` Turn 2 (which re-fetched Turn-1 datasets and rendered 5–6 widgets), every engine fetched only the 3 new datasets and rendered only 3 new widgets.
- **ADR-062 §6 O4 (`maxOpsPerPatch = 16`).** Accepted 3-block dashboard extensions used 13–16 ops (claude 13 and 15 + 1; codex 14 and 16; pi 15 and 14), and both codex Turn-2 runs initially attempted 17 and 18 ops before compacting root `props`/`children` edits. `16` is tight for a 3-block extension: models recover cleanly via compaction or a second patch, but raising `maxOpsPerPatch` (e.g. to 24) would avoid those first-attempt `schema` refusals if single-call 3-block edits without compaction are desired.
- **Bare Chinese month names (`10 月`, `11 月`).** Two of the five `patch_report` allow-list refusals (claude `11`, codex `10`) were standalone Chinese months without a day or `上旬/中旬/下旬/初/底/末` (`10 月上旬`, `10 月初`, `11 月初` and `11 月 2 日` all passed under the existing exemption). No base widget without `snapshotRef` was rendered in any Turn (ADR-056 O4 unchanged).
- **Cross-Turn report id discovery.** Codex omitted `r1`/`r2` from both of its Turn-1 replies. Because K8 runs each Turn in a fresh session with only prior prompts and plaintext replies in `ContextPack`, and `read_report` requires `reportId`, Turn 2 relied on the prompt naming `{{reportId}}`. Without either surfacing visible report ids in `ContextPack` or offering a report-listing surface, a follow-up Turn whose Turn-1 reply omitted the id cannot discover it on its own.

## 16. Report id discovery rerun (#2798, scenarios revision 3)

Runner at branch `agy/codex-2798-report-list` (`780489338`, based on `origin/main @ 730c5a1d5`). On that branch `read_report` with `reportId` omitted lists the visible reports in the calling Turn's thread (`docs/researches/2026-12-07-report-id-discovery.md` §4, O1–O6 as recommended). `scenarios.json` revision 3 removes `{{reportId}}`: Turn 2 of `dashboard-extension` now only asks to update "the PRLR.FIX report" in place, with no report id and no tool names. On 2026-12-07 the dispatcher ran `dashboard-extension` in `en` and `zh-Hans` on the Mac outside the sandbox, one pass per engine, in parallel: claude (Claude Code 2.1.337, `opus`), codex (codex-cli 0.174.0, `gpt-6.2-sol`) and pi 1.8.0 (`magpie/group/deepseek-v4.1-flash`). Records are under `/Volumes/D/byok-accept/d13-report-list/<engine>/`.

### 16.1 `tools/list` byte cost

| Tool | Entry bytes | `inputSchema` | `description` | Budget |
| --- | ---: | ---: | ---: | ---: |
| `patch_report` | 1,726 | 847 | 824 | 1,873 |
| `read_report` | 390 | 177 | 159 | 479 |
| Whole response line | 31,214 | | | |

`render_widget` and `compose_report` are unchanged from §15.1.

### 16.2 Results

| Engine | Locale | Turn 1 | Turn 2 | Turn 2 first call | Turn 2 `read_report` (list / by id) | `compose_report` in Turn 2 | Report after Turn 2 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| claude | en | 43 s, `r1` rev 1 | 69 s | `read_report {}` | 1 / 2 | 0 | `r1` rev 2, 6 blocks |
| claude | zh-Hans | 48 s, `r2` rev 1 | 116 s | `read_report {}` | 1 / 2 | 0 | `r2` rev 4, 6 blocks |
| codex | en | 61 s, `r1` rev 1 | 71 s | `read_report {}` | 1 / 2 | 0 | `r1` rev 2, 6 blocks |
| codex | zh-Hans | 84 s, `r2` rev 2 | 71 s | a fixture data call, then `read_report {}` | 1 / 2 | 0 | `r2` rev 3, 6 blocks |
| pi | en | 89 s, `r1` rev 1 | 72 s | `read_report {}` | 1 / 2 | 0 | `r1` rev 2, 6 blocks |
| pi | zh-Hans | 74 s, `r2` rev 1 | 88 s | `read_report {}` | 1 / 2 | 0 | `r2` rev 2, 6 blocks |

All 12 Turns concluded `replied`; every observation was complete.

- **Discovery works without the id in the prompt.** In all six runs Turn 2 called `read_report` without an id exactly once, got the one report in the thread, read it by id, and extended the same report in place (Turn-1 key kept, rev raised, 3 → 6 blocks). No Turn-2 `compose_report`, no `REPORT_REV_CONFLICT`. All 23 `read_report` calls across both Turns succeeded.
- **`patch_report` outcomes.** claude 9 calls / 4 ok, codex 3 / 3, pi 3 / 2. Refusals were `REPORT_NARRATIVE_UNSUPPORTED_NUMBER` (claude 3, pi 1: the §13/§15 allow-list class, unrelated to discovery). The two claude zh-Hans `error` outcomes carry `__unparsedToolInput`: Claude Code could not parse the model's tool input JSON, so the call never reached the Host. pi Turn 1 `en` also had 2 `SNAPSHOT_INVALID` refusals on `render_widget`, as in §13.
- O5 (`replaces` discovery for widgets) stays out of scope.
