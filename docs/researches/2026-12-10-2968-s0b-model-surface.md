# ADR-068 S0b: catalog-projected model surface measurement

- **Date**: 2026-12-10
- **Tracking**: [#2973](https://github.com/aimpact-inc/byok-sdk/issues/2973) (parent [#2968](https://github.com/aimpact-inc/byok-sdk/issues/2968), [ADR-068](../adr/ADR-0068-gen-ui-a2ui.md) §6 O1).
- **Authoritative decisions**:
  - No-strict decision (2026-12-09): [#2973#issuecomment-7552776715](https://github.com/aimpact-inc/byok-sdk/issues/2973#issuecomment-7552776715)
  - Smoke gate definition (2026-12-09): [#2973#issuecomment-7553024297](https://github.com/aimpact-inc/byok-sdk/issues/2973#issuecomment-7553024297)
  - Run 3 approval (2026-12-10): [#2973#issuecomment-7558568058](https://github.com/aimpact-inc/byok-sdk/issues/2973#issuecomment-7558568058)
  - O1 = (b) ruling (2026-12-10): [#2968#issuecomment-7564692347](https://github.com/aimpact-inc/byok-sdk/issues/2968#issuecomment-7564692347)
- **Spike branch (kept as archive; draft PR [#2979](https://github.com/aimpact-inc/byok-sdk/pull/2979) closed unmerged)**: `spike/2968-s0b-model-surface`
  - `5ff94e1e75621e364ac6434bf3c3f393e9fb55e6` (`5ff94e1e7`): pre-fix surface smoke runner (Run 1; strict-shaped projection).
  - `3cdf3bdb3d686878f58e887d388e15001088b1d4` (`3cdf3bdb3`): strict-shaped projection and fixed smoke runner (Run 2).
  - `6f79a84ce9d880e71d762c2476ef114edfe6724f` (`6f79a84ce`): non-strict projection keeping catalog `required` lists and dropping nullable lowering (Run 3).
  - `f002832c89673d171d33c1c54cfec2a194515789` (`f002832c8`): archive head on `spike/2968-s0b-model-surface` (`examples/desktop-bot-app/test/s0b/**` identical to `6f79a84ce`).
- **Baselines**:
  - `tools/list` budget: `31,978 B` in `examples/desktop-bot-app/scripts/report-checks/tools-list.ts:31-36` (`origin/main @ 8242e7203`).
  - Real-model baseline: [2026-12-04-d13-real-model-checks.md](./2026-12-04-d13-real-model-checks.md) §13 (`origin/main @ fb52fc6ea`).

## Verdict

**FAIL.** Both catalog-projected surfaces fit inside the `31,978 B` `tools/list` budget (`31,092 B` strict-shaped at `3cdf3bdb3`, `27,778 B` non-strict at `6f79a84ce`), and strict mode was dropped by owner decision on 2026-12-09 after Anthropic rejected both write tools with HTTP 400 (`compiled grammar is too large`). In the real-model smoke gate, `claude` (`opus`) passed on both surfaces (`1.00` vs `1.00`), while `codex` (`gpt-6.2-sol`) failed below its §13 baseline (`0.93`) on both surfaces: `44/97 = 0.45` (`0.4536`, first call `6/16`) on `3cdf3bdb3` and `43/81 = 0.53` (`0.5309`, first call `5/16`) on `6f79a84ce`. `pi` was not run ([#2990](https://github.com/aimpact-inc/byok-sdk/issues/2990)), and the verdict does not depend on it.

Per ADR-068 D8 ("S0b 不通过：只把 O1 退回 (b)，线路与渲染层照旧采用 A2UI") and [#2968#issuecomment-7564692347](https://github.com/aimpact-inc/byok-sdk/issues/2968#issuecomment-7564692347), **O1 returns to (b)**. The model keeps today's four tools (`render_widget`, `compose_report`, `patch_report`, `read_report`); the Host translates them into an A2UI component array and binding table for `gen-ui` Host-entry admission, and the A2UI wire and `gen-ui` renderer stay.

## 1. Effective catalog and projection

All S0b catalog and projection code lives on the unmerged spike branch `spike/2968-s0b-model-surface`:

- **Effective desktop catalog**: `examples/desktop-bot-app/test/s0b/catalog.json` (unchanged across `3cdf3bdb3d686878f58e887d388e15001088b1d4`, `6f79a84ce9d880e71d762c2476ef114edfe6724f`, and `f002832c89673d171d33c1c54cfec2a194515789`). `catalogId: "aimpact-inc/byok-desktop/effective/v1"`, `protocolVersion: "1.0"`, 33 components (20 non-Host-bound base/report components and 13 Host-bound finance components), validated against pinned A2UI v1.0 schemas from `a2ui-project/a2ui@5086aa3822426e875ad2951a2c8e1a272e01f581` under `examples/desktop-bot-app/test/s0b/spec/`.
- **Projection**: `examples/desktop-bot-app/test/s0b/projection.ts`:
  - **Strict-shaped (`3cdf3bdb3d686878f58e887d388e15001088b1d4`)**: lowers every optional property to required+nullable (`anyOf[T, null]`) and closes every object (`additionalProperties: false`).
  - **Non-strict (`6f79a84ce9d880e71d762c2476ef114edfe6724f`)**: drops required+nullable lowering, preserves each component's catalog `required` list, keeps `additionalProperties: false` and closed object roots, and updates tool descriptions to omit unused optional fields.
- **Stub MCP server and catalog validator**: `examples/desktop-bot-app/test/s0b/stub-mcp-server.ts` and `examples/desktop-bot-app/test/s0b/validate-catalog.ts`.
- **Four advertised tool names**: `create_surface`, `edit_surface`, `read_surface`, `list_surfaces`.

## 2. MCP `tools/list` byte measurements

Legacy four-tool budget (`examples/desktop-bot-app/scripts/report-checks/tools-list.ts:31-36`): `render_widget` `21,695 B` + `compose_report` `7,931 B` + `patch_report` `1,873 B` + `read_report` `479 B` = **`31,978 B`**.

Measured on the MCP wire (`measureToolsList`) and recorded in the owner's local smoke snapshots `/tmp/s0b-surface-smoke-run2/claude/tools-list.json` (strict-shaped, `3cdf3bdb3`) and `/tmp/s0b-surface-smoke/claude/tools-list.json` (non-strict, `6f79a84ce`):

| Tool | Strict-shaped `3cdf3bdb3` `toolBytes` (`inputSchema` / `description`) | Non-strict `6f79a84ce` `toolBytes` (`inputSchema` / `description`) | Delta (`6f79a84ce` vs `3cdf3bdb3`) |
| --- | ---: | ---: | ---: |
| `create_surface` | 15,162 B (14,316 / 781) | 13,547 B (12,710 / 772) | -1,615 B |
| `edit_surface` | 15,040 B (14,468 / 517) | 13,425 B (12,862 / 508) | -1,615 B |
| `read_surface` | 444 B (116 / 273) | 444 B (116 / 273) | 0 B |
| `list_surfaces` | 446 B (175 / 211) | 362 B (119 / 187) | -84 B |
| **Sum of `toolBytes`** | **31,092 B** (29,075 / 1,782) | **27,778 B** (25,807 / 1,740) | **-3,314 B** |
| **vs `31,978 B` budget** | **-886 B (97.2%) — PASS** | **-4,200 B (86.9%) — PASS** | |
| **Whole line (`responseBytes`)** | **31,141 B** (+49 B JSON-RPC framing) | **27,827 B** (+49 B JSON-RPC framing) | **-3,314 B** |

## 3. Strict-mode acceptance and owner decision

Strict-mode requests (`strict: true`, 1 tool per request, output limit `1`, zero retries) were sent against the strict-shaped projection (identical `projection.ts` from `24d49e1db3a3c758c43d4f6ad02ef0a41dc4a5a8` through `3cdf3bdb3d686878f58e887d388e15001088b1d4`; 16 redacted request/response files archived on `spike/2968-s0b-model-surface` under `examples/desktop-bot-app/test/s0b/evidence/`):

| Provider / model | `read_surface` | `list_surfaces` | `create_surface` | `edit_surface` | Result |
| --- | --- | --- | --- | --- | --- |
| GLM `glm-5.3-flash` | HTTP 200 | HTTP 200 | HTTP 200 | HTTP 200 | Accepted (4/4) |
| Anthropic `claude-haiku-4-5` | HTTP 200 | HTTP 200 | HTTP 400 (`compiled grammar is too large`) | HTTP 400 (`compiled grammar is too large`) | Rejected on write tools |
| Anthropic `claude-opus-5-5` | HTTP 200 | HTTP 200 | HTTP 400 (`compiled grammar is too large`) | HTTP 400 (`compiled grammar is too large`) | Rejected on write tools |
| OpenAI `gpt-4.1-mini` | HTTP 401 (`expired_secret_key`) | HTTP 401 (`expired_secret_key`) | HTTP 401 (`expired_secret_key`) | HTTP 401 (`expired_secret_key`) | Not measured (not a verdict) |

- Anthropic returned HTTP 400 `invalid_request_error` on both `claude-haiku-4-5` and `claude-opus-5-5` for `create_surface` and `edit_surface`: `"The compiled grammar is too large, which would cause performance issues. Simplify your tool schemas or reduce the number of strict tools."`
- OpenAI (`gpt-4.1-mini`) failed authentication with HTTP 401 (`expired_secret_key`) on all four requests and is recorded as **not measured**, not a schema verdict.
- **Owner decision (2026-12-09, [#2973#issuecomment-7552776715](https://github.com/aimpact-inc/byok-sdk/issues/2973#issuecomment-7552776715))**: the four surface tools are sent without strict mode, and the Host catalog validator (`examples/desktop-bot-app/test/s0b/validate-catalog.ts`) became the only validation authority for the gate. Strict mode was dropped as an S0b criterion, and an OpenAI strict rerun was no longer needed.

## 4. Real-model smoke

### 4.1 Gate definition and §13 baselines

Fixed before any smoke run in [#2973#issuecomment-7553024297](https://github.com/aimpact-inc/byok-sdk/issues/2973#issuecomment-7553024297):

- **Scope**: 3 scenarios (`single-subject`, `two-subjects`, `dashboard-extension`) × 2 locales (`en`, `zh-Hans`) × 2 rounds = 12 runs / 16 Turns per engine (48 Turns across 3 engines).
- **Gate**: per engine, the per-call validation pass rate across the four surface tools — judged solely by `validate-catalog.ts` on non-strict schemas, excluding allow-list and snapshot-reference refusals — must be at least that engine's ADR-056 D14 §13 baseline. First surface-tool call per Turn is recorded as data without a baseline or gate.
- **§13 baselines** ([2026-12-04-d13-real-model-checks.md](./2026-12-04-d13-real-model-checks.md) §13.1, `origin/main @ fb52fc6ea`, recomputed over `render_widget` + `compose_report` excluding allow-list and snapshot-reference refusals):
  - `claude` (`opus`, Claude Code `2.1.337`): `44/44 = 1.00` (0 validation failures of 44 calls).
  - `codex` (`gpt-6.2-sol`, `codex-cli 0.174.0`): `62/67 = 0.93` (exact `0.9254`; 5 validation failures of 67 calls).
  - `pi` (`magpie/group/deepseek-v4.1-flash`, `pi 1.8.0`): `44/59 = 0.75` (exact `0.7458`; 15 validation failures of 59 calls).

### 4.2 Run 1 — pre-fix runner (`5ff94e1e75621e364ac6434bf3c3f393e9fb55e6`, strict-shaped `31,092 B`)

Local records: `/tmp/s0b-surface-smoke-pre-fix/<engine>/` (before the `thread_closed` and effects-toolsets fixes in `7aa77314d` / `8f34b6acf` / `3cdf3bdb3`):

- **`claude` (`opus`, Claude Code `2.1.337`)**: 4 recorded Turn files (`claude-r1-single-subject-en.json`, `claude-r1-single-subject-zh-Hans.json`, `claude-r1-two-subjects-en.json`, `claude-r1-two-subjects-zh-Hans.json`) — 4 recorded Turns (`replied`), 7 `create_surface` calls (4 + 1 + 1 + 1), all `ok` (0 refusals). No `claude-summary.json` or `surface-summary.json` was written because the runner crashed on `dashboard-extension` with `thread_closed` after `claude` emitted `resolve_thread` at the end of Turn 1 before Turn 2; **the `claude` `dashboard-extension` Turns that crashed left no record**.
- **`codex` (`gpt-6.2-sol`, `codex-cli 0.174.0`)**: 1 recorded Turn file (`codex-r1-single-subject-en.json`; summary `turns: 1`, `calls.total: 0`, `conclusions.failed: 1`) — failed before any model call with `codex_mcp_server_name_collision: user MCP servers share a name with task servers: cua-driver`.
- **`pi` (`magpie/group/deepseek-v4.1-flash`, `pi 1.8.0`)**: 1 recorded Turn file (`pi-r1-single-subject-en.json`; summary `turns: 1`, `calls.total: 0`, `conclusions.declined: 1`) — declined before any model call with `required MCP toolset server "agent-browser" could not be observed`.
- **Recorded Turns in Run 1**: `6` (`4` claude + `1` codex pre-model failure + `1` pi pre-model decline; crashed `claude` `dashboard-extension` Turn(s) left no record).

### 4.3 Run 2 — strict-shaped projection (`3cdf3bdb3d686878f58e887d388e15001088b1d4`, `31,092 B`)

Local summaries: `/tmp/s0b-surface-smoke-run2/<engine>/surface-summary.json`. Result comment: [#2973#issuecomment-7558522866](https://github.com/aimpact-inc/byok-sdk/issues/2973#issuecomment-7558522866).

| Engine | Recorded Turns | Calls (ok / catalog refusals) | Per-call pass rate | First-call pass | §13 baseline | Verdict |
| --- | ---: | --- | ---: | ---: | ---: | --- |
| `claude` `opus` (Claude Code `2.1.337`) | 16 | 32 (32 / 0) | 1.00 | 16/16 (1.00) | 1.00 | PASS |
| `codex` `gpt-6.2-sol` (`codex-cli 0.174.0`) | 16 | 97 (44 / 53) | 0.45 (`0.4536`) | 6/16 (`0.375`) | 0.93 | FAIL |
| `pi` `magpie/group/deepseek-v4.1-flash` (`pi 1.8.0`) | 1 (`failed`, 0 calls) | 0 | n/a | n/a | 0.75 | NOT RUN (environment, [#2990](https://github.com/aimpact-inc/byok-sdk/issues/2990)) |

- **Per-tool calls**:
  - `claude`: `create_surface` 12/12 ok, `edit_surface` 4/4 ok, `read_surface` 11/11 ok, `list_surfaces` 5/5 ok.
  - `codex`: `create_surface` 12 ok / 41 refused (53), `edit_surface` 5 ok / 12 refused (17), `read_surface` 21/21 ok, `list_surfaces` 6/6 ok.
- **`codex` refusal breakdown (53 `SURFACE_INVALID` refusals)**:
  - **48 of 53 hit `ReportRoot`** in a repeated 3-refusal chain across all 16 write attempts (12 `create_surface` + 4 `edit_surface`):
    - 16 missing required-nullable `subtitle` (`12` `create_surface` at `/components/0/subtitle`, `4` `edit_surface` at `/upsertComponents/0/subtitle`);
    - 16 `type` refusals on `layout: null` (`12` `create_surface` at `/components/0/layout`, `4` `edit_surface` at `/upsertComponents/0/layout`);
    - 16 `enum` refusals on values outside `["report", "dashboard"]` (`12` `create_surface`: `"stack"` ×10, `"probe"` ×1, `"single"` ×1; `4` `edit_surface`: `"stack"` ×4), after which the fourth call passed with `"report"` or `"dashboard"`.
  - Remaining **5**: 4 `anyOf` misses on a component (`create_surface` at `/components/{1,2,4,5}`) and 1 missing `markdown` (`create_surface` at `/components/3/markdown`).
- **Recorded Turns in Run 2**: `33` (`16` claude + `16` codex + `1` pi failed at session start before any model call).
- Because `3cdf3bdb3` still lowered optional properties to required+nullable for strict mode, the owner approved a 48-Turn rerun ([#2973#issuecomment-7558568058](https://github.com/aimpact-inc/byok-sdk/issues/2973#issuecomment-7558568058)) against a non-strict projection (`6f79a84ce`).

### 4.4 Run 3 — non-strict projection (`6f79a84ce9d880e71d762c2476ef114edfe6724f`, `27,778 B`)

Local summaries: `/tmp/s0b-surface-smoke/<engine>/surface-summary.json`. Result comment: [#2973#issuecomment-7561057605](https://github.com/aimpact-inc/byok-sdk/issues/2973#issuecomment-7561057605).

| Engine | Recorded Turns | Calls (ok / catalog refusals) | Per-call pass rate | First-call pass | §13 baseline | Verdict |
| --- | ---: | --- | ---: | ---: | ---: | --- |
| `claude` `opus` (Claude Code `2.1.337`) | 16 | 36 (36 / 0) | 1.00 | 16/16 (1.00) | 1.00 | PASS |
| `codex` `gpt-6.2-sol` (`codex-cli 0.174.0`) | 16 | 81 (43 / 38) | 0.53 (`0.5309`) | 5/16 (`0.3125`) | 0.93 | FAIL |
| `pi` | 0 (not run) | — | — | — | 0.75 | NOT RUN (verdict independent; [#2990](https://github.com/aimpact-inc/byok-sdk/issues/2990)) |

- **Per-tool calls**:
  - `claude`: `create_surface` 12/12 ok, `edit_surface` 6/6 ok, `read_surface` 11/11 ok, `list_surfaces` 7/7 ok.
  - `codex`: `create_surface` 12 ok / 32 refused (44), `edit_surface` 5 ok / 6 refused (11), `read_surface` 21/21 ok, `list_surfaces` 5/5 ok.
- **`codex` refusal breakdown (38 `SURFACE_INVALID` refusals)**:
  - **28 of 38 hit `ReportRoot.layout`**:
    - 16 omit the catalog-required `layout` (`12` `create_surface` at `/components/0/layout`, `4` `edit_surface` at `/upsertComponents/0/layout`);
    - 12 send a value outside `["report", "dashboard"]` (`11` `create_surface`: `"stack"` ×6, `"single"` ×2, `"vertical"` ×2, `"flow"` ×1; `1` `edit_surface`: `"stack"` ×1).
  - Remaining **10**: 3 missing `markdown` (`create_surface`), 3 disallowed `citations` (`additionalProperties`: 2 `create_surface`, 1 `edit_surface`), 2 missing `children` (`create_surface`), and 2 `anyOf` misses (`create_surface`).
- **Recorded Turns in Run 3**: `32` (`16` claude + `16` codex; `pi` not run, `0` Turns spent out of the 48 approved for this round).

### 4.5 Turn spend and why `pi` was not run

- **Recorded Turn spend across Runs 1–3** (counted strictly from Turn files and `surface-summary.json`):
  - Run 1 (`5ff94e1e7`): `6` recorded Turns (`4` claude + `1` codex pre-model failure + `1` pi pre-model decline; crashed claude `dashboard-extension` Turn(s) left no record).
  - Run 2 (`3cdf3bdb3`): `33` recorded Turns (`16` claude + `16` codex + `1` pi pre-model failure).
  - Run 3 (`6f79a84ce`): `32` recorded Turns (`16` claude + `16` codex; `0` pi).
- **Why `pi` was not run ([#2990](https://github.com/aimpact-inc/byok-sdk/issues/2990))**: on the owner's machine (`pi 1.8.0`), `byok-pi-rpc` registers an inline `byok-subagents` extension (`packages/client/src/adapters/pi/subagents.ts`) whose tool names (`subagent`, `contact_supervisor`, `subagent_launch`, `bg_wait`, `subagents_enable`) collide with the globally installed `pi-subagents` npm package (`~/.pi/agent/npm/node_modules/pi-subagents/bundle/index.js`). `pi` exits with code 1 at session start before any model call. This is a product defect outside S0b tracked in [#2990](https://github.com/aimpact-inc/byok-sdk/issues/2990). In Run 3, `pi` was skipped and its 16 approved Turns were not spent because `codex` had already failed S0b on both surfaces.

## 5. Finding for S1/S4: `layout` property name collision

In `examples/desktop-bot-app/test/s0b/catalog.json`, the single property name `layout` carries two distinct meanings:

1. On `ReportRoot`, `layout` is a **required** enum (`["report", "dashboard"]`) selecting the document layout mode.
2. On 26 child components (all 13 base widgets including `Tabs`, plus all 13 Host-bound finance components), `layout` is an **optional** property (`$ref: #/$defs/LayoutMode`, enum `["compact", "full"]`), which was additionally lowered to required-nullable in the strict-shaped projection (`3cdf3bdb3`).

Dropping required+nullable lowering in Run 3 removed all `subtitle` refusals (`16 -> 0`), but `codex` still conflated the two `layout` definitions in **28 of 38 refusals** (16 omitted `layout` + 12 invalid enum values outside `report|dashboard`; compared with 32 of 53 in Run 2). Any model-facing schema or catalog that reuses one property name for two different meanings repeats this failure mode. Per [#2968#issuecomment-7564692347](https://github.com/aimpact-inc/byok-sdk/issues/2968#issuecomment-7564692347), this finding goes into the catalog authoring rules in `gen-ui` S1a.

## 6. Evidence location

- **Archived in git on `spike/2968-s0b-model-surface` (never merged; draft PR [#2979](https://github.com/aimpact-inc/byok-sdk/pull/2979) closed unmerged)**:
  - Commits:
    - `5ff94e1e75621e364ac6434bf3c3f393e9fb55e6` (pre-fix runner, Run 1)
    - `3cdf3bdb3d686878f58e887d388e15001088b1d4` (strict-shaped projection and fixed runner, Run 2)
    - `6f79a84ce9d880e71d762c2476ef114edfe6724f` (non-strict projection, Run 3)
    - `f002832c89673d171d33c1c54cfec2a194515789` (branch tip / archive head)
  - Paths verified via `git ls-tree` at `3cdf3bdb3d686878f58e887d388e15001088b1d4`, `6f79a84ce9d880e71d762c2476ef114edfe6724f`, and `f002832c89673d171d33c1c54cfec2a194515789`:
    - `examples/desktop-bot-app/test/s0b/catalog.json`
    - `examples/desktop-bot-app/test/s0b/projection.ts`
    - `examples/desktop-bot-app/test/s0b/validate-catalog.ts`
    - `examples/desktop-bot-app/test/s0b/stub-mcp-server.ts`
    - `examples/desktop-bot-app/test/s0b/byte-count.ts`
    - `examples/desktop-bot-app/test/s0b/glm-strict-check.ts`
    - `examples/desktop-bot-app/test/s0b/strict-check.ts`
    - `examples/desktop-bot-app/test/s0b/s0b.test.ts`
    - `examples/desktop-bot-app/test/s0b/NOTES.md`
    - `examples/desktop-bot-app/test/s0b/spec/catalog_definition.json`
    - `examples/desktop-bot-app/test/s0b/spec/common_types.json`
    - Redacted strict-mode provider archives (16 files under `examples/desktop-bot-app/test/s0b/evidence/`):
      - `examples/desktop-bot-app/test/s0b/evidence/anthropic-claude-haiku-4-5-create_surface.json`
      - `examples/desktop-bot-app/test/s0b/evidence/anthropic-claude-haiku-4-5-edit_surface.json`
      - `examples/desktop-bot-app/test/s0b/evidence/anthropic-claude-haiku-4-5-list_surfaces.json`
      - `examples/desktop-bot-app/test/s0b/evidence/anthropic-claude-haiku-4-5-read_surface.json`
      - `examples/desktop-bot-app/test/s0b/evidence/anthropic-claude-opus-5-5-create_surface.json`
      - `examples/desktop-bot-app/test/s0b/evidence/anthropic-claude-opus-5-5-edit_surface.json`
      - `examples/desktop-bot-app/test/s0b/evidence/anthropic-claude-opus-5-5-list_surfaces.json`
      - `examples/desktop-bot-app/test/s0b/evidence/anthropic-claude-opus-5-5-read_surface.json`
      - `examples/desktop-bot-app/test/s0b/evidence/glm-create_surface.json`
      - `examples/desktop-bot-app/test/s0b/evidence/glm-edit_surface.json`
      - `examples/desktop-bot-app/test/s0b/evidence/glm-list_surfaces.json`
      - `examples/desktop-bot-app/test/s0b/evidence/glm-read_surface.json`
      - `examples/desktop-bot-app/test/s0b/evidence/openai-create_surface.json`
      - `examples/desktop-bot-app/test/s0b/evidence/openai-edit_surface.json`
      - `examples/desktop-bot-app/test/s0b/evidence/openai-list_surfaces.json`
      - `examples/desktop-bot-app/test/s0b/evidence/openai-read_surface.json`
- **Smoke records (local only, not in repository)**:
  - The per-Turn JSON records, `tools-list.json` measurements, and `surface-summary.json` files from Runs 1, 2, and 3 (`/tmp/s0b-surface-smoke-pre-fix/`, `/tmp/s0b-surface-smoke-run2/`, `/tmp/s0b-surface-smoke/`) are local to the owner's machine and are not committed to the repository.
