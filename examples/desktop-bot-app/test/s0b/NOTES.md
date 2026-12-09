# ADR-068 S0b Notes: Effective Desktop Catalog, O1 (a) Projection, Bytes, and Smoke Readiness

- **Issue**: [aimpact-inc/byok-sdk#2973](https://github.com/aimpact-inc/byok-sdk/issues/2973) (Phase 1 claim `#issuecomment-7550971137`, Phase 2 decision `#issuecomment-7551639482`, Option 1A + 2B, owner strict-mode decision [`#issuecomment-7552776715`](https://github.com/aimpact-inc/byok-sdk/issues/2973#issuecomment-7552776715), smoke run 2 result [`#issuecomment-7558522866`](https://github.com/aimpact-inc/byok-sdk/issues/2973#issuecomment-7558522866))
- **Branch**: `spike/2968-s0b-model-surface` (spike only, never merged)
- **Pinned A2UI v1.0 schema**: `a2ui-project/a2ui@5086aa3822426e875ad2951a2c8e1a272e01f581` (`spec/catalog_definition.json`, `spec/common_types.json`)
- **Format reference**: `aimpact-inc/gen-ui#5` (`com_aimpact_genui` declaration) and `aimpact-inc/gen-ui#7` (`standard`, `fin-ui` fixtures)
- **Layout**: `examples/desktop-bot-app/test/s0b/**` (`catalog.json`, `validate-catalog.ts`, `projection.ts`, `byte-count.ts`, `stub-mcp-server.ts`, `glm-strict-check.ts`, `strict-check.ts`, `s0b.test.ts`, `evidence/{glm,anthropic-claude-haiku-4-5,anthropic-claude-opus-5-5,openai}-*.json`, `NOTES.md`). Moved from `scripts/s0b/` (`schemas/` -> `spec/`) per coordinator Option 1A so PR CI's `select-impact.mjs` selects `examples/desktop-bot-app` + `desktop` with zero CI or config edits.

---

## 1. Effective Desktop Catalog (`catalog.json`)

- **Catalog ID**: `aimpact-inc/byok-desktop/effective/v1` (`protocolVersion: "1.0"`).
- **Components**: **33** model-creatable components covering 100% of today's `render_widget` (`examples/desktop-bot-app/src/widgets/spec.ts`) and `compose_report` / `patch_report` / `read_report` (`packages/protocol/src/report-layout.ts`):
  - **12 card-only base widgets**: `Text`, `KeyValue`, `Table`, `ItemList`, `Badge`, `Status`, `Progress`, `MetricTiles`, `LinkList`, `Choice`, `Form`, `ConfirmAction`.
  - **2 shared tab components**: `Tabs` (unifies widget `tabs` and report `tabs`; `allowedChildren: ["TabPanel"]`) and `TabPanel` (`allowedParents: ["Tabs"]`). Because A2UI uses a flat component adjacency list, `Tabs` references child IDs instead of re-embedding the 9-component `BLOCK_PROPS` union (the main cause of `render_widget`'s 21,669 B size today).
  - **6 report-only layout / commentary / filter components**: `ReportRoot` (`allowedParents: ["Surface"]`), `Section`, `Grid`, `Narrative`, `Callout`, `FilterBar` (`allowedParents: ["ReportRoot"]`).
  - **13 Host-bound finance components** (`card` and `report`): `MetricCompare`, `StatementChart`, `PriceChart`, `PriceTrend`, `RelativeTrend`, `FinancialTrend`, `Shareholding`, `PeerComparison`, `MetricTable`, `EventTimeline`, `ChangeList`, `KpiStrip`, `ValuationSensitivity`.
    - In `report` presentation, finance components mount directly in `ReportRoot` / `Section` / `Grid` / `TabPanel` with optional `emphasis: "primary" | "compact"` and `visibleWhen`, eliminating the L1 `data_block` indirection wrapper.
    - Every Host-bound component declares closed `metadata.extensions.com_aimpact_genui = { hostBound: true, dataProp: "snapshot", evidence: [...], citable: true, asOf: "/asOf" }` with evidence JSON Pointers matching `examples/desktop-bot-app/src/host/reports/defaults.ts:86-160`.
    - Per ADR-068 D3.5, model-supplied `code` and `asOf` props are absent from all 13 Host-bound components (subject identity and `asOf` come from the verified snapshot).
  - **`UpgradeRequired` (ADR-068 D4)**: Host-substituted on read when a renderer lacks a domain catalog; never authored by the model, so omitted from the model-facing catalog.
- **D4 Desktop Policy Exclusions**:
  - Excluded components: `TextField`, `NumberInput`, `DateTimeInput`, `Slider`, `Image`, `Video`, `AudioPlayer`.
  - Catalog functions disabled: `"functions": {}` and `"$defs": { ..., "anyFunction": { "not": {} } }`.
  - Template children (`ChildList` object form) and `functionCall` actions excluded by projection and admission.
- **Table row representation**: `Table.rows` is defined as positional `TableCell[][]` aligned to `columns` (instead of legacy `Record<columnKey, cell>[]`), removing an open-key map that strict mode rejects while preserving `string | number | null` cell semantics.

---

## 2. O1 (a) Toolset Surface (`projection.ts`)

Four tools, each with a closed object root (`type: "object"`, `additionalProperties: false`, never a root union):

1. **`create_surface`**: `{ presentation: "card" | "report", components: Component[], bindings: BindingEntry[] }`
2. **`edit_surface`**: `{ surfaceId, baseRev, upsertComponents: Component[], deleteComponentIds: string[], addBindings: BindingEntry[], deleteBindingNames: string[] }`
   - Keyed by component `id` and binding `name` (no positional JSON Patch indices).
   - Uses flat typed arrays instead of an `ops` union wrapper so object nesting depth stays at 5 (identical to `create_surface`) and avoids outer-union byte overhead.
3. **`read_surface`**: `{ surfaceId }` -> model-safe summary carrying `surfaceId`, `rev`, `presentation`, `title`, component summaries (`id`, `component`, `bindingName`, `blockStatus`, `attempts`, `children`, `citations`, `visibleWhen`), and binding summaries (`name`, `componentId`, `component`, `status`, `attempts`, `asOf`). **Never returns `snapshotRoot` or `dataModel`.**
4. **`list_surfaces`**: `{ presentation?: "card" | "report" }` -> model-safe list carrying `surfaceId`, `rev`, `presentation`, `title`, `componentIds`, `componentTypes`, and `bindings[{ name, component, status }]`. **Never returns raw snapshot values.**

---

## 3. Projection Encoding Analysis

### Post-Strict Update (Smoke Run 3)

In Phase 1/2, the projection lowered every optional property to required+nullable (`anyOf: [T, { type: "null" }]` with all keys in `required`) solely for OpenAI/Anthropic/GLM `strict: true` compatibility (`31,092 B` total). After Anthropic rejected `create_surface` and `edit_surface` in strict mode (`compiled grammar is too large`) on both Haiku and Opus, the owner dropped strict mode ([`#issuecomment-7552776715`](https://github.com/aimpact-inc/byok-sdk/issues/2973#issuecomment-7552776715)), making the Host catalog validator the single validation authority.

In smoke run 2 ([`#issuecomment-7558522866`](https://github.com/aimpact-inc/byok-sdk/issues/2973#issuecomment-7558522866)), 48 of 53 `codex` refusals traced to `ReportRoot`: omitting `subtitle` (only required because of strict-mode lowering) triggered a retry chain that sent `layout: null` (confusing `ReportRoot`'s required `report|dashboard` enum with child components' formerly nullable `layout`). To match the dropped-strict decision, `projection.ts` now:

- **Keeps the catalog's own `required` list** on every component and nested object: optional catalog properties stay optional and non-nullable (`nullablePrimitives`, `wrapNullable`, and `stripNullObjectProperties` removed).
- Keeps `binding.pointer`, `Action.event.userMessage`, and `list_surfaces.presentation` optional and non-nullable.
- **Keeps `additionalProperties: false`** and every other projection rule unchanged (`ReportRoot.layout` stays required `["report", "dashboard"]`, closed object roots, `anyOf` + `enum`, `DynamicString` -> `string`, `ChildList` -> `string[]`, `Action` -> `event`-only without `context`, flat `bindings[]` + `inputJson`, and lossless `$defs` CSE).

### Phase 1 Provider Strict-Mode Intersection (Historical Reference)

The Phase 1/2 strict-mode target (archived in `evidence/*.json`, superseded by [`#issuecomment-7552776715`](https://github.com/aimpact-inc/byok-sdk/issues/2973#issuecomment-7552776715)) targeted the documented strict-tool intersection of OpenAI, Anthropic, and GLM (`additionalProperties: false`, all keys in `required` with optional keys nullable via `anyOf`, `oneOf` -> `anyOf`, `const` -> `enum`, acyclic `#/$defs/<k>`, facets dropped). All rules except required+nullable lowering remain active in the current non-strict projection.

### Per-Construct `oneOf` and Schema Comparison vs `gen-ui` Admission

Below, **"admission"** refers to `gen-ui` strict v1.0 admission (`aimpact-inc/gen-ui#5`) with the ADR-068 D3 host-binding profile and D4 desktop policy enabled.

| Construct (A2UI / Catalog) | Source Schema Shape | Projected Encoding (Non-Strict) | Relation vs `gen-ui` Admission (Desktop D3 + D4) | Notes / Boundary Adapter |
| --- | --- | --- | --- | --- |
| Root tool input | Object envelope (`create`/`edit`/`read`/`list`) | Closed `object` (`additionalProperties: false`; `list_surfaces.presentation` optional) | **Wider** on `(presentation, component)` pairing | Same root-object trade-off as `spec.ts:541-543`: `create_surface` cannot condition component branches on `presentation` without a root union; admission rejects card-only components in `report` and report-only components in `card`. |
| `$defs/anyComponent` (`oneOf` + `discriminator`) | 33 component schemas in `oneOf`, combined with `ComponentCommon` via `allOf` + `unevaluatedProperties: false` | 23-branch `anyOf` of closed objects (`id` merged; 11 identical finance components collapsed into one `component.enum` branch; `const` -> `enum`; catalog `required` preserved) | **Exact** on branch exclusivity, deduplication, and required/optional keys; **Wider** on dropped facets; **Narrower** on omitting `ComponentCommon` optional `@`-members | Pairwise-disjoint `component` enums keep `anyOf` exact vs `oneOf`. Optional catalog properties stay optional and non-nullable (no null-stripping needed). `@catalogId`, `@accessibility`, `@metadata`, `@checks` are omitted (D3.2/D3.4 desktop policy; narrower than generic A2UI admission). |
| `common_types#/$defs/DynamicString` | `oneOf[string, DataBinding, FunctionCall]` (used on `Text.markdown`, `Action.event.userMessage`) | `{ "type": "string" }` (optional when catalog prop is optional) | **Exact** under D3.5 + D4; **Narrower** than hostless generic A2UI | D3.5 rejects `@path` and `@call` (`text_not_string`) on checked text props; D4 installs zero functions. |
| `common_types#/$defs/ChildList` | `oneOf[ComponentId[], { componentId, path }]` (containers) | `{ "type": "array", "items": { "type": "string" } }` | **Exact** under D4 on shape (**Wider** on `minItems`/`maxItems`/tree/parent-child rules); **Narrower** than generic A2UI | D4 forbids template children. Tree integrity (`root`, no cycles/orphans, depth <= 4, `allowedParents`/`allowedChildren`) stays in admission. |
| `common_types#/$defs/Action` | `oneOf[{ event: { name, userMessage?, context? } }, { functionCall }]` (on `ActionSpec`) | `{ event: { name: string, userMessage?: string } }` (closed; no `functionCall`; no `event.context`) | **Exact** on dropping `functionCall` (D3.4/D4) and optional `userMessage`; **Narrower** on omitting `event.context` | `event.context` is an open map (`additionalProperties: DynamicValue`); desktop `Choice`/`Form`/`ConfirmAction` read user values from `/ui/` bindings on `thread.act` rather than model-authored `event.context`. |
| `common_types#/$defs/DataBinding` | `{ "@path": string }` (`additionalProperties: false`) | Identical closed `{ "@path": string }` | **Exact** on object shape (rejects bare `{ path }` and extra keys); **Wider** on path value | Admission enforces exact `/bindings/^[A-Za-z0-9_-]{1,64}$` on Host-bound `snapshot` and `/ui/<key>` on input `value`. |
| `common_types#/$defs/DynamicNumber`, `DynamicBoolean`, `DynamicStringList` | `oneOf[literal, DataBinding, FunctionCall]` | Not used in desktop catalog (`projection.ts` lowers them to `anyOf[literal, DataBinding]` if present in another catalog) | **N/A** for desktop catalog (**Exact** under D4 / **Narrower** than generic A2UI by dropping `FunctionCall`) | D3.1 forbids `DynamicNumber` on Host-bound components; base widget numbers/booleans are literals. |
| `common_types#/$defs/DynamicValue` | `oneOf[string, number, boolean, array, plainObject, DataBinding, FunctionCall]` | Unused in desktop catalog | **Excluded** | Desktop catalog exposes typed props only. |
| `common_types#/$defs/FunctionCall`, `CheckRule.condition` | `allOf`/`oneOf` over catalog functions | Excluded completely (`functions: {}`, `@checks` omitted) | **Exact** under D3.4 + D4 (**Narrower** than generic A2UI) | Desktop policy installs zero functions and disallows `@checks`. |
| `KeyValueCell` (`KeyValue.rows[].value`) | `oneOf[string (<=200), number]` | `anyOf[{ type: "string" }, { type: "number" }]` | **Exact** on type union; **Wider** on string `maxLength` | Disjoint primitive types (`string` vs `number`). |
| `TableCell` (`Table.rows[][]`) | `oneOf[string (<=200), number, null]` | `anyOf[{ type: "string" }, { type: "number" }, { type: "null" }]` | **Exact** on cell type union; **Wider** on string `maxLength`, row width alignment, and per-column cell type | Positional `rows[][]` avoids open-key `Record<colKey, cell>`; sole legitimate `null` in the projected schema. |
| `FormField` (`Form.fields[]`) | `oneOf[SelectField, ToggleField]` (`type: const "select" | "toggle"`) | `anyOf` of two closed objects (`type: enum["select"]` vs `enum["toggle"]`; catalog `required` preserved) | **Exact** on branch exclusivity and required/optional keys; **Wider** on dropped length/count/unique-id/default-in-options rules | Disjoint `type` enum values preserve `oneOf` exclusivity. |
| `Grid.columns` | `integer`, `enum: [2, 3]` | `{ "type": "integer", "enum": [2, 3] }` | **Exact** | Replaces `z.union([z.literal(2), z.literal(3)])`. |
| Optional properties (all objects) | Absent when omitted | Optional key, non-nullable (`additionalProperties: false` preserved) | **Exact** on presence/absence and non-nullability | Matches catalog `required` lists directly; explicit `null` is rejected by schema validation. |
| `bindings` table | `Record<bindingName, SnapshotRef>` (open-key map) | `Array<{ name, server, tool, inputJson, pointer? }>` | **Shape-adapted**; **Wider** on duplicate `name` entries and `name` regex | Boundary adapter converts array -> map and fails closed on duplicate or invalid `name`. |
| `SnapshotRef.input` | `Record<string, unknown>` (open-key map) | `inputJson: string` | **Shape-adapted**; **Wider** (schema accepts any string) | Boundary adapter parses JSON and fails closed unless the result is a plain object. |

---

## 4. In-Process & Wire Byte Counts (`byte-count.ts`)

Computed identically to `examples/desktop-bot-app/scripts/report-checks/tools-list.ts:38,63`: UTF-8 bytes of compact `JSON.stringify({ name, description, inputSchema })`.

### Projected O1 (a) Toolset vs 31,978 B Legacy Budget (Current Non-Strict Projection)

| Tool | Entry bytes | `inputSchema` | `description` | Audit | Max obj depth | `anyOf` branches | `$defs` | Delta vs strict Phase 1/2 |
| --- | ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: |
| `create_surface` | 13,547 | 12,710 | 772 | pass | 5 | 23 | 10 | -1,615 B |
| `edit_surface` | 13,425 | 12,862 | 508 | pass | 5 | 23 | 10 | -1,615 B |
| `read_surface` | 444 | 116 | 273 | pass | 1 | 0 | 0 | 0 B |
| `list_surfaces` | 362 | 119 | 187 | pass | 1 | 0 | 0 | -84 B |
| **Total** | **27,778** | **25,807** | **1,740** | **pass** | | | | **-3,314 B** |

- **Legacy 4-tool budget**: **31,978 B** (`render_widget` 21,695 + `compose_report` 7,931 + `patch_report` 1,873 + `read_report` 479).
- **Delta**: **-4,200 B** (**86.9%** of budget; **4,200 B / 13.1% headroom**; **within budget**).
- Note on MCP wire envelope: in `tools/list`, JSON-RPC framing (`{"jsonrpc":"2.0","id":2,"result":{"tools":[...]}}` + 3 commas) adds ~49 B to `responseBytes`, which is outside the per-entry sum (matching `tools-list.ts:31-36` and `report-checks.test.ts:43`).

### MCP-Wire Byte Parity (Draft PR `#2979`)

`s0b.test.ts` runs `measureToolsList` against `stub-mcp-server.ts` in PR CI and asserts exact byte parity (`wire.tools === inProcess.tools`):

| Tool | Phase 1/2 strict CI wire (`run 48308297787`) | Current non-strict in-process & wire | Delta vs strict |
| --- | ---: | ---: | ---: |
| `create_surface` | 15,162 | 13,547 | -1,615 B |
| `edit_surface` | 15,040 | 13,425 | -1,615 B |
| `read_surface` | 444 | 444 | 0 B |
| `list_surfaces` | 446 | 362 | -84 B |
| **Sum of tool entries** | **31,092** | **27,778** | **-3,314 B** |
| Whole JSON-RPC `tools/list` line (`responseBytes`) | 31,141 | 27,827 (+49 B framing) | -3,314 B |

### Lossless Encoding Sensitivity (All 33 Components, Zero Props Dropped)

| Projection Variant | Total Entry Bytes | Delta vs 31,978 B | Within Budget |
| --- | ---: | ---: | --- |
| **Default** (catalog `required` + CSE compact `$defs` + identical-component branch dedup) | **27,778** | **-4,200 B** | **yes** |
| Verbose `$defs` names (catalog `required` + CSE + branch dedup) | 28,878 | -3,100 B | yes |
| Without identical-component branch deduplication (33 branches instead of 23) | 34,738 | +2,760 B | no |

### Structural Takeaway & Headroom

1. **Single-tool efficiency**: `create_surface` alone is **13,547 B** for all 33 components—**16,079 B smaller** than legacy `render_widget` + `compose_report` budgets (`21,695 + 7,931 = 29,626 B`), primarily because A2UI's flat adjacency list eliminates `Tabs`'s duplicate 9-block union and `data_block` indirection.
2. **Double-schema cost of `edit_surface`**: Because MCP `tools/list` requires each tool to carry a self-contained `inputSchema`, typing `edit_surface.upsertComponents` duplicates the 12.7 KB component schema a second time (legacy `patch_report` stayed at 1,873 B only because `ops[].value` was untyped `{}`).
3. **Headroom after dropping required+nullable lowering (4,200 B / 13.1%)**:
   - Dropping required+nullable lowering removed `3,314 B` (`-1,615 B` each on `create_surface` and `edit_surface`, `-84 B` on `list_surfaces`) and cut `$defs` from 13 to 10 (eliminating all `Opt*` wrapper defs and trimming every component's `required` list to catalog-required keys only).
   - Even verbose `$defs` keys (`28,878 B`) now sit `3,100 B` below the `31,978 B` budget; only disabling identical-component branch deduplication (`34,738 B`) exceeds it.

---

## 5. Phase 2 Strict-Mode Acceptance & Recorded Decision

All requests below tested the Phase 1/2 strict-mode projection (`31,092 B`) one tool per request (`strict: true`, prompt `"Reply with OK only. Do not call any tool."`, smallest output limit `max_tokens: 1` / `max_completion_tokens: 1`, zero retries). All 16 redacted archives (keys and auth headers stripped) are committed under `examples/desktop-bot-app/test/s0b/evidence/`.

### Owner Decision ([`#2973#issuecomment-7552776715`](https://github.com/aimpact-inc/byok-sdk/issues/2973#issuecomment-7552776715))

- **Surface tools are sent without strict mode**; the **Host catalog validator** is the single validation authority (validates every surface tool input against `catalog.json` and returns D6 error codes on failure).
- **O1 stays `(a)`**. The projected `inputSchema` serves as a model-facing contract rather than a provider decoding grammar constraint.
- **Byte criterion unchanged** (`31,978 B` ceiling; current non-strict projection measures `27,778 B`, down from `31,092 B`).
- **OpenAI strict rerun no longer needed for the gate** (12 of 16 approved strict-check requests used across GLM + Anthropic Haiku + Anthropic Opus; OpenAI 401 calls failed auth before schema compilation).
- **Follow-up**: the research note (`docs/researches/`) and in-place ADR-068 S0b criterion rewrite land in a separate docs PR; the real-model smoke gate stays a criterion.

### Cross-Provider Summary

| Provider | Model | Timestamp (UTC) | `read_surface` | `list_surfaces` | `create_surface` | `edit_surface` |
| --- | --- | --- | --- | --- | --- | --- |
| **GLM** | `glm-5.3-flash` | `2026-12-09T13:02Z` | HTTP 200 accepted | HTTP 200 accepted | HTTP 200 accepted | HTTP 200 accepted |
| **Anthropic** | `claude-haiku-4-5` | `2026-12-09T13:30Z` | HTTP 200 accepted | HTTP 200 accepted | **HTTP 400 rejected** (compiled grammar too large) | **HTTP 400 rejected** (compiled grammar too large) |
| **Anthropic** | `claude-opus-5-5` | `2026-12-09T13:34Z` | HTTP 200 accepted | HTTP 200 accepted | **HTTP 400 rejected** (compiled grammar too large) | **HTTP 400 rejected** (compiled grammar too large) |
| **OpenAI** | `gpt-4.1-mini` | `2026-12-09T13:30Z` | HTTP 401 `expired_secret_key` | HTTP 401 `expired_secret_key` | HTTP 401 `expired_secret_key` | HTTP 401 `expired_secret_key` |

### GLM (`glm-5.3-flash`, `https://api.z.ai/api/coding/paas/v4/chat/completions`, `strict: true`, `max_tokens: 1`)

Executed via `glm-strict-check.ts` (`2026-12-09T13:02Z`):

| Tool | HTTP | Verdict | `finish_reason` | Prompt / completion tokens | Request ID | Archive |
| --- | ---: | --- | --- | ---: | --- | --- |
| `create_surface` | 200 | accepted | `length` | 5,298 / 1 | `9251f07d-9115-43cb-ba54-1bd489649c24` (`20261209210238c342ae7e69df4d46`) | `evidence/glm-create_surface.json` |
| `edit_surface` | 200 | accepted | `length` | 5,285 / 1 | `20261209210239019c4ca8ded04815` | `evidence/glm-edit_surface.json` |
| `read_surface` | 200 | accepted | `length` | 225 / 1 | `9ee5af68-946f-44af-94c0-5dea0f30f08f` (`2026120921024172337f06cc9449c2`) | `evidence/glm-read_surface.json` |
| `list_surfaces` | 200 | accepted | `length` | 231 / 1 | `e8b4a303-ce10-4fec-8a49-07cf1faaf39f` (`20261209210242cca1824108364ebe`) | `evidence/glm-list_surfaces.json` |

### Anthropic (`claude-haiku-4-5`, `https://api.anthropic.com/v1/messages`, `strict: true`, `max_tokens: 1`)

Executed by the owner in their terminal via `strict-check.ts` at `454eb3de` (`2026-12-09T13:30Z`):

| Tool | HTTP | Verdict | `stop_reason` / error | Input / output tokens | Request ID | Archive |
| --- | ---: | --- | --- | ---: | --- | --- |
| `create_surface` | 400 | **rejected** | `invalid_request_error`: `"The compiled grammar is too large, which would cause performance issues. Simplify your tool schemas or reduce the number of strict tools."` | — | `req_011ChrEX2wRuLdSg2d448EdJ` | `evidence/anthropic-claude-haiku-4-5-create_surface.json` |
| `edit_surface` | 400 | **rejected** | `invalid_request_error`: `"The compiled grammar is too large, which would cause performance issues. Simplify your tool schemas or reduce the number of strict tools."` | — | `req_011ChrEX4iayY5ohWiagbbTz` | `evidence/anthropic-claude-haiku-4-5-edit_surface.json` |
| `read_surface` | 200 | accepted | `max_tokens` | 637 / 1 | `req_011ChrEX67BA9xozzVCELp4Q` (`msg_011ChrEX6FN1rK24DnymDoba`) | `evidence/anthropic-claude-haiku-4-5-read_surface.json` |
| `list_surfaces` | 200 | accepted | `max_tokens` | 638 / 1 | `req_011ChrEXnUoW9JfMGsd5EnSV` (`msg_011ChrEXndVB3NHr43t2okQj`) | `evidence/anthropic-claude-haiku-4-5-list_surfaces.json` |

### Anthropic (`claude-opus-5-5`, `https://api.anthropic.com/v1/messages`, `strict: true`, `max_tokens: 1`)

Executed by the owner in their terminal via `strict-check.ts` at `454eb3de` (`2026-12-09T13:34Z`); identical verdicts confirm the compiled-grammar limit does not depend on model generation:

| Tool | HTTP | Verdict | `stop_reason` / error | Input / output tokens | Request ID | Archive |
| --- | ---: | --- | --- | ---: | --- | --- |
| `create_surface` | 400 | **rejected** | `invalid_request_error`: `"The compiled grammar is too large, which would cause performance issues. Simplify your tool schemas or reduce the number of strict tools."` | — | `req_011ChrEpKZXkJVu4ZJd7iYvE` | `evidence/anthropic-claude-opus-5-5-create_surface.json` |
| `edit_surface` | 400 | **rejected** | `invalid_request_error`: `"The compiled grammar is too large, which would cause performance issues. Simplify your tool schemas or reduce the number of strict tools."` | — | `req_011ChrEpLvdnmkQMpWoik1EX` | `evidence/anthropic-claude-opus-5-5-edit_surface.json` |
| `read_surface` | 200 | accepted | `max_tokens` | 481 / 1 | `req_011ChrEpNHjUpiSFJiZXBVRy` (`msg_011ChrEpNUtvCLkX1XNeod6Z`) | `evidence/anthropic-claude-opus-5-5-read_surface.json` |
| `list_surfaces` | 200 | accepted | `max_tokens` | 492 / 1 | `req_011ChrEpUvM7KRer8vFmtbV1` (`msg_011ChrEpV52U4oy21xWuoapo`) | `evidence/anthropic-claude-opus-5-5-list_surfaces.json` |

### OpenAI (`gpt-4.1-mini`, `https://api.openai.com/v1/chat/completions`, `strict: true`, `max_completion_tokens: 1`)

Executed by the owner in their terminal via `strict-check.ts` at `454eb3de` (`2026-12-09T13:30Z`). All 4 calls failed authentication before schema compilation; under decision [`#issuecomment-7552776715`](https://github.com/aimpact-inc/byok-sdk/issues/2973#issuecomment-7552776715), an OpenAI strict rerun is no longer needed for the gate:

| Tool | HTTP | Verdict | Error | Request ID | Archive |
| --- | ---: | --- | --- | --- | --- |
| `create_surface` | 401 | no verdict (auth error) | `invalid_request_error` (`expired_secret_key`): `"Your API key has expired. Create a new API key to continue."` | `req_a605ff26d65145dbb741a5bd082938fc` | `evidence/openai-create_surface.json` |
| `edit_surface` | 401 | no verdict (auth error) | `invalid_request_error` (`expired_secret_key`): `"Your API key has expired. Create a new API key to continue."` | `req_72da6ec394af4194a7d6a2b5303def6a` | `evidence/openai-edit_surface.json` |
| `read_surface` | 401 | no verdict (auth error) | `invalid_request_error` (`expired_secret_key`): `"Your API key has expired. Create a new API key to continue."` | `req_af912d6880754b1395676eaa3df741c7` | `evidence/openai-read_surface.json` |
| `list_surfaces` | 401 | no verdict (auth error) | `invalid_request_error` (`expired_secret_key`): `"Your API key has expired. Create a new API key to continue."` | `req_92416a65d8444ec9b529c84f18657d43` | `evidence/openai-list_surfaces.json` |

---

## 6. Smoke Runs & Follow-Up

- **Smoke run 2 (`3cdf3bdb3`, [`#2973#issuecomment-7558522866`](https://github.com/aimpact-inc/byok-sdk/issues/2973#issuecomment-7558522866))**: ran on the strict-lowered `31,092 B` surface — `claude` PASS (`32/32`, 1.00), `codex` FAIL (`44/97`, 0.45; 48/53 refusals on `ReportRoot` `subtitle`/`layout`), `pi` NOT RUN (tool-name collision between inline `byok-subagents` and global `pi-subagents`, filed as `#2990`).
- **Smoke run 3 (pending)**: rerun on the non-strict `27,778 B` projection (catalog `required` lists preserved, optional properties optional and non-nullable).
- **Docs PR (pending)**: record final S0b measurements in `docs/researches/` and rewrite the ADR-068 S0b criterion in place once all three engines have verdicts on one surface.
