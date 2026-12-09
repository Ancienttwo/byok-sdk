# ADR-068 S0b Notes: Effective Desktop Catalog, Strict O1 (a) Projection, Bytes, and Strict Acceptance

- **Issue**: [aimpact-inc/byok-sdk#2973](https://github.com/aimpact-inc/byok-sdk/issues/2973) (Phase 1 claim `#issuecomment-7550971137`, Phase 2 decision `#issuecomment-7551639482`, Option 1A + 2B)
- **Branch**: `spike/2968-s0b-model-surface` (spike only, never merged)
- **Pinned A2UI v1.0 schema**: `a2ui-project/a2ui@5086aa3822426e875ad2951a2c8e1a272e01f581` (`spec/catalog_definition.json`, `spec/common_types.json`)
- **Format reference**: `aimpact-inc/gen-ui#5` (`com_aimpact_genui` declaration) and `aimpact-inc/gen-ui#7` (`standard`, `fin-ui` fixtures)
- **Layout**: `examples/desktop-bot-app/test/s0b/**` (`catalog.json`, `validate-catalog.ts`, `projection.ts`, `byte-count.ts`, `stub-mcp-server.ts`, `glm-strict-check.ts`, `strict-check.ts`, `s0b.test.ts`, `evidence/{glm,anthropic,openai}-*.json`, `NOTES.md`). Moved from `scripts/s0b/` (`schemas/` -> `spec/`) per coordinator Option 1A so PR CI's `select-impact.mjs` selects `examples/desktop-bot-app` + `desktop` with zero CI or config edits.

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
4. **`list_surfaces`**: `{ presentation: "card" | "report" | null }` -> model-safe list carrying `surfaceId`, `rev`, `presentation`, `title`, `componentIds`, `componentTypes`, and `bindings[{ name, component, status }]`. **Never returns raw snapshot values.**

---

## 3. Strict-Mode Encoding Analysis (Published Docs Only; No API Calls)

### Provider Intersection Target

Based solely on published strict-tool / structured-outputs documentation (no live requests made in Phase 1):

| Constraint | OpenAI (`strict: true`) | Anthropic (`strict: true`) | GLM (OpenAI-compatible `strict: true`) | Chosen Projection Intersection |
| --- | --- | --- | --- | --- |
| Root type | Closed `object` only (no root union) | Closed `object` only | Closed `object` only | Closed `object` |
| `additionalProperties: false` | Required on every object (no open maps) | Required on every object (no open maps) | Follows OpenAI strict subset | `additionalProperties: false` on every object |
| `required` | Every property in `properties` required; use nullable for optional | Allows optional properties, accepts nullable-required | Follows OpenAI strict subset | All properties in `required`; optional fields nullable |
| Unions | `anyOf` supported; `oneOf`, `allOf`, `not`, `discriminator` unsupported | `anyOf` supported; `oneOf`, `not`, `discriminator` unsupported | `anyOf` supported; `oneOf` undocumented/avoided | `anyOf` only |
| Nullable encoding | `type: ["T","null"]` and `anyOf: [{type:"T"},{type:"null"}]` | Both supported | `anyOf` standard across OpenAI-compat/Zod/Pydantic; `type` array doc coverage sparser | `anyOf: [{type:"T"},{type:"null"}]` hoisted via `$defs` (smaller than `type` array AND avoids multi-type arrays!) |
| Single literal (`const`) | Not listed in supported keywords (use single-element `enum`) | Supported | `enum` universally supported | `type` + single-element `enum: [v]` |
| `$defs` / `$ref` | Supported (no sibling keywords on `$ref`) | Supported | Already used by `compose_report` (`#/$defs/visibleWhen`); Phase 2 will confirm multi-def strict behavior | Acyclic `#/$defs/<k>` with zero sibling keywords |
| Validation facets (`minLength`, `maxLength`, `minItems`, `maxItems`, `minimum`, `maximum`, `format`, `pattern`, `uniqueItems`) | `minLength`/`maxLength`/`uniqueItems` unsupported | `minLength`/`maxLength`/`minimum`/`maximum`/`maxItems`/`minItems>1`/`uniqueItems` unsupported | Undocumented in strict mode | Dropped from tool schema; enforced by `gen-ui` admission / Host |
| Complexity limits | <= 5,000 properties; nesting depth <= 10 (historically 5) | Grammar state budget; all-required avoids exponential optional blowup | Undocumented limits (verify in Phase 2) | 291–294 props, max object depth **5**, 23 `anyOf` branches |

> **Doc-coverage gap for Phase 2**: GLM's published strict-tool docs are less explicit than OpenAI's and Anthropic's regarding multi-entry `$defs`/`$ref` resolution, 23-branch `anyOf` unions, and exact depth/grammar limits on `api.z.ai` vs `open.bigmodel.cn`. Phase 2 live strict-mode requests must verify all three providers directly.

### Per-Construct `oneOf` and Schema Comparison vs `gen-ui` Admission

Below, **"admission"** refers to `gen-ui` strict v1.0 admission (`aimpact-inc/gen-ui#5`) with the ADR-068 D3 host-binding profile and D4 desktop policy enabled.

| Construct (A2UI / Catalog) | Source Schema Shape | Strict-Mode Projected Encoding | Relation vs `gen-ui` Admission (Desktop D3 + D4) | Notes / Boundary Adapter |
| --- | --- | --- | --- | --- |
| Root tool input | Object envelope (`create`/`edit`/`read`/`list`) | Closed `object` (`additionalProperties: false`, all keys required) | **Wider** on `(presentation, component)` pairing | Same root-object trade-off as `spec.ts:541-543`: `create_surface` cannot condition component branches on `presentation` without a root union; admission rejects card-only components in `report` and report-only components in `card`. |
| `$defs/anyComponent` (`oneOf` + `discriminator`) | 33 component schemas in `oneOf`, combined with `ComponentCommon` via `allOf` + `unevaluatedProperties: false` | 23-branch `anyOf` of closed objects (`id` merged; 11 identical finance components collapsed into one `component.enum` branch; `const` -> `enum`) | **Exact** on branch exclusivity & deduplication; **Wider** on dropped facets & nullable optionals; **Narrower** on requiring explicit `null` keys and omitting `ComponentCommon` optional `@`-members | Pairwise-disjoint `component` enums keep `anyOf` exact vs `oneOf`. Tool boundary strips `null` on optional object keys (`stripNullObjectProperties`). `@catalogId`, `@accessibility`, `@metadata`, `@checks` are omitted (D3.2/D3.4 desktop policy; narrower than generic A2UI admission). |
| `common_types#/$defs/DynamicString` | `oneOf[string, DataBinding, FunctionCall]` (used on `Text.markdown`, `Action.event.userMessage`) | `{ "type": "string" }` (or `anyOf[string, null]` when optional) | **Exact** under D3.5 + D4 (modulo `null` normalization when optional); **Narrower** than hostless generic A2UI | D3.5 rejects `@path` and `@call` (`text_not_string`) on checked text props; D4 installs zero functions. |
| `common_types#/$defs/ChildList` | `oneOf[ComponentId[], { componentId, path }]` (containers) | `{ "type": "array", "items": { "type": "string" } }` | **Exact** under D4 on shape (**Wider** on `minItems`/`maxItems`/tree/parent-child rules); **Narrower** than generic A2UI | D4 forbids template children. Tree integrity (`root`, no cycles/orphans, depth <= 4, `allowedParents`/`allowedChildren`) stays in admission. |
| `common_types#/$defs/Action` | `oneOf[{ event: { name, userMessage?, context? } }, { functionCall }]` (on `ActionSpec`) | `{ event: { name: string, userMessage: string | null } }` (closed; no `functionCall`; no `event.context`) | **Exact** on dropping `functionCall` (D3.4/D4); **Narrower** on omitting `event.context` (and **Wider** on `userMessage: null`) | `event.context` is an open map (`additionalProperties: DynamicValue`) forbidden in strict mode; desktop `Choice`/`Form`/`ConfirmAction` read user values from `/ui/` bindings on `thread.act` rather than model-authored `event.context`. |
| `common_types#/$defs/DataBinding` | `{ "@path": string }` (`additionalProperties: false`) | Identical closed `{ "@path": string }` | **Exact** on object shape (rejects bare `{ path }` and extra keys); **Wider** on path value | Admission enforces exact `/bindings/^[A-Za-z0-9_-]{1,64}$` on Host-bound `snapshot` and `/ui/<key>` on input `value`. |
| `common_types#/$defs/DynamicNumber`, `DynamicBoolean`, `DynamicStringList` | `oneOf[literal, DataBinding, FunctionCall]` | Not used in desktop catalog (`projection.ts` lowers them to `anyOf[literal, DataBinding]` if present in another catalog) | **N/A** for desktop catalog (**Exact** under D4 / **Narrower** than generic A2UI by dropping `FunctionCall`) | D3.1 forbids `DynamicNumber` on Host-bound components; base widget numbers/booleans are literals. |
| `common_types#/$defs/DynamicValue` | `oneOf[string, number, boolean, array, plainObject, DataBinding, FunctionCall]` | Not representable faithfully in strict mode; unused in desktop catalog | **Excluded** (open `plainObject` with `propertyNames`/`not` and untyped `array` violate strict mode) | Relevant constraint for `gen-ui#5` (`catalogComponentSchema`): any catalog exposing `DynamicValue` cannot project cleanly to OpenAI/Anthropic strict mode. |
| `common_types#/$defs/FunctionCall`, `CheckRule.condition` | `allOf`/`oneOf` over catalog functions | Excluded completely (`functions: {}`, `@checks` omitted) | **Exact** under D3.4 + D4 (**Narrower** than generic A2UI) | Desktop policy installs zero functions and disallows `@checks`. |
| `KeyValueCell` (`KeyValue.rows[].value`) | `oneOf[string (<=200), number]` | `anyOf[{ type: "string" }, { type: "number" }]` | **Exact** on type union; **Wider** on string `maxLength` | Disjoint primitive types (`string` vs `number`). |
| `TableCell` (`Table.rows[][]`) | `oneOf[string (<=200), number, null]` | `anyOf[{ type: "string" }, { type: "number" }, { type: "null" }]` | **Exact** on cell type union; **Wider** on string `maxLength`, row width alignment, and per-column cell type | Positional `rows[][]` avoids open-key `Record<colKey, cell>`; `stripNullObjectProperties` preserves `null` inside arrays. |
| `FormField` (`Form.fields[]`) | `oneOf[SelectField, ToggleField]` (`type: const "select" | "toggle"`) | `anyOf` of two closed objects (`type: enum["select"]` vs `enum["toggle"]`) | **Exact** on branch exclusivity; **Wider** on dropped length/count/unique-id/default-in-options rules & nullable optionals; **Narrower** on explicit `null` keys | Disjoint `type` enum values preserve `oneOf` exclusivity. |
| `Grid.columns` | `integer`, `enum: [2, 3]` | `{ "type": "integer", "enum": [2, 3] }` | **Exact** | Replaces `z.union([z.literal(2), z.literal(3)])`. |
| Optional properties (all objects) | Absent when omitted | Required key with `anyOf[T, null]` | **Wider** (admits explicit `null`) & **Narrower** (forbids omitting key) | Boundary adapter strips `null` on object properties before admission; only `Table.rows` array elements use `null` meaningfully. |
| `bindings` table | `Record<bindingName, SnapshotRef>` (open-key map) | `Array<{ name, server, tool, inputJson, pointer }>` | **Shape-adapted**; **Wider** on duplicate `name` entries and `name` regex | Strict mode forbids `additionalProperties: <schema>`. Boundary adapter converts array -> map and fails closed on duplicate or invalid `name`. |
| `SnapshotRef.input` | `Record<string, unknown>` (open-key map) | `inputJson: string` | **Shape-adapted**; **Wider** (schema accepts any string) | Arbitrary MCP tool inputs (objects, arrays, numbers, booleans) cannot be typed as open objects in strict mode. Boundary adapter parses JSON and fails closed unless the result is a plain object. |

---

## 4. In-Process Byte Counts (`byte-count.ts`)

Computed identically to `examples/desktop-bot-app/scripts/report-checks/tools-list.ts:38,63`: UTF-8 bytes of compact `JSON.stringify({ name, description, inputSchema })`.

### Projected O1 (a) Toolset vs 31,978 B Legacy Budget

| Tool | Entry bytes | `inputSchema` | `description` | Strict audit | Max obj depth | `anyOf` branches | `$defs` |
| --- | ---: | ---: | ---: | --- | ---: | ---: | ---: |
| `create_surface` | 15,162 | 14,316 | 781 | pass | 5 | 23 | 13 |
| `edit_surface` | 15,040 | 14,468 | 517 | pass | 5 | 23 | 13 |
| `read_surface` | 444 | 116 | 273 | pass | 1 | 0 | 0 |
| `list_surfaces` | 446 | 175 | 211 | pass | 1 | 0 | 0 |
| **Total** | **31,092** | **29,075** | **1,782** | **pass** | | | |

- **Legacy 4-tool budget**: **31,978 B** (`render_widget` 21,695 + `compose_report` 7,931 + `patch_report` 1,873 + `read_report` 479).
- **Delta**: **-886 B** (**97.2%** of budget; **within budget**).
- Note on MCP wire envelope: in `tools/list`, JSON-RPC framing (`{"jsonrpc":"2.0","id":2,"result":{"tools":[...]}}` + 3 commas) adds ~49 B to `responseBytes`, which is outside the per-entry sum (matching `tools-list.ts:31-36` and `report-checks.test.ts:43`).

### CI-Measured MCP-Wire Byte Parity (Draft PR `#2979`)

Measured via `stub-mcp-server.ts` + `measureToolsList` in PR CI ([run `48308297787`](https://github.com/aimpact-inc/byok-sdk/actions/runs/48308297787), job [`Affected workspace checks` (`148318527411`)](https://github.com/aimpact-inc/byok-sdk/actions/runs/48308297787/job/148318527411), `test/s0b/s0b.test.ts` 10/10 passed):

| Tool | In-process entry bytes | CI wire entry bytes | Delta |
| --- | ---: | ---: | ---: |
| `create_surface` | 15,162 | 15,162 | 0 B |
| `edit_surface` | 15,040 | 15,040 | 0 B |
| `read_surface` | 444 | 444 | 0 B |
| `list_surfaces` | 446 | 446 | 0 B |
| **Sum of tool entries** | **31,092** | **31,092** | **0 B** |
| Whole JSON-RPC `tools/list` line (`responseBytes`) | — | **31,141** | +49 B framing |

### Lossless Encoding Sensitivity (All 33 Components, Zero Props Dropped)

| Projection Variant | Total Entry Bytes | Delta vs 31,978 B | Within Budget |
| --- | ---: | ---: | --- |
| **Default** (`anyOf` nullable + CSE compact `$defs` + identical-component branch dedup) | **31,092** | **-886 B** | **yes** |
| `type: ["T","null"]` nullable + CSE compact `$defs` + branch dedup | 30,896 | -1,082 B | yes |
| Verbose `$defs` names (`anyOf` nullable + CSE + branch dedup) | 33,114 | +1,136 B | no |
| Without identical-component branch deduplication (33 branches instead of 23) | 39,092 | +7,114 B | no |

### Structural Takeaway & Headroom Risk

1. **Single-tool efficiency**: `create_surface` alone is **15,162 B** for all 33 components—**14,464 B smaller** than legacy `render_widget` + `compose_report` budgets (`21,695 + 7,931 = 29,626 B`), primarily because A2UI's flat adjacency list eliminates `Tabs`'s duplicate 9-block union and `data_block` indirection.
2. **Double-schema cost of `edit_surface`**: Because MCP `tools/list` requires each tool to carry a self-contained `inputSchema`, strictly typing `edit_surface.upsertComponents` duplicates the 14.3 KB component schema a second time (legacy `patch_report` stayed at 1,873 B only because `ops[].value` was untyped `{}`).
3. **Tight headroom (886 B / 2.8%)**:
   - Adding another Host-bound component that shares the standard finance prop signature (`{ snapshot, title, size, layout, emphasis, visibleWhen }`) adds only ~30 B total (one enum string in `create_surface` and `edit_surface`).
   - Adding a single new component with a *distinct* prop shape costs ~900–1,400 B across `create_surface` + `edit_surface`, which would exceed 31,978 B unless budgets grow with multi-domain catalogs or `edit_surface` changes encoding.
   - Both identical-component branch deduplication (`-8,000 B`) and compact internal `$defs` keys (`-2,022 B`) are required for the full 33-component strict O1 (a) toolset to stay under 31,978 B.

---

## 5. Phase 2 Strict-Mode Acceptance (GLM & Anthropic Measured; OpenAI Key Expired)

All requests sent one tool per request (`strict: true`, prompt `"Reply with OK only. Do not call any tool."`, smallest output limit `max_tokens: 1` / `max_completion_tokens: 1`, zero retries). Redacted archives (keys and auth headers stripped) are committed under `examples/desktop-bot-app/test/s0b/evidence/`.

### Cross-Provider Summary

| Provider | Model | Timestamp (UTC) | `create_surface` | `edit_surface` | `read_surface` | `list_surfaces` |
| --- | --- | --- | --- | --- | --- | --- |
| **GLM** | `glm-5.3-flash` | `2026-12-09T13:02Z` | HTTP 200 accepted | HTTP 200 accepted | HTTP 200 accepted | HTTP 200 accepted |
| **Anthropic** | `claude-opus-5-5` (also `claude-haiku-4-5` at `13:30Z`, same verdict) | `2026-12-09T13:34Z` | **HTTP 400 rejected** (compiled grammar too large) | **HTTP 400 rejected** (compiled grammar too large) | HTTP 200 accepted | HTTP 200 accepted |
| **OpenAI** | `gpt-4.1-mini` | `2026-12-09T13:30Z` | HTTP 401 `expired_secret_key` (no verdict) | HTTP 401 `expired_secret_key` (no verdict) | HTTP 401 `expired_secret_key` (no verdict) | HTTP 401 `expired_secret_key` (no verdict) |

> **Budget tracking**: 4 of the 12 approved Phase 2 strict requests remain reserved for the owner's OpenAI rerun with a valid key.

### GLM (`glm-5.3-flash`, `https://api.z.ai/api/coding/paas/v4/chat/completions`, `strict: true`, `max_tokens: 1`)

Executed via `glm-strict-check.ts` (`2026-12-09T13:02Z`):

| Tool | HTTP | Verdict | `finish_reason` | Prompt / completion tokens | Request ID | Archive |
| --- | ---: | --- | --- | ---: | --- | --- |
| `create_surface` | 200 | accepted | `length` | 5,298 / 1 | `9251f07d-9115-43cb-ba54-1bd489649c24` (`20261209210238c342ae7e69df4d46`) | `evidence/glm-create_surface.json` |
| `edit_surface` | 200 | accepted | `length` | 5,285 / 1 | `20261209210239019c4ca8ded04815` | `evidence/glm-edit_surface.json` |
| `read_surface` | 200 | accepted | `length` | 225 / 1 | `9ee5af68-946f-44af-94c0-5dea0f30f08f` (`2026120921024172337f06cc9449c2`) | `evidence/glm-read_surface.json` |
| `list_surfaces` | 200 | accepted | `length` | 231 / 1 | `e8b4a303-ce10-4fec-8a49-07cf1faaf39f` (`20261209210242cca1824108364ebe`) | `evidence/glm-list_surfaces.json` |

### Anthropic (`claude-opus-5-5`, `https://api.anthropic.com/v1/messages`, `strict: true`, `max_tokens: 1`)

Executed by the owner in their terminal via `strict-check.ts` at `454eb3de`. The owner first ran `claude-haiku-4-5` (`13:30Z`) and then reran `claude-opus-5-5` (`13:34Z`), overwriting `evidence/anthropic-*.json`; **both models returned identical verdicts** (confirming the grammar-size limit is not specific to Haiku):

| Tool | HTTP | Verdict | `stop_reason` / error | Input / output tokens | Request ID | Archive |
| --- | ---: | --- | --- | ---: | --- | --- |
| `create_surface` | 400 | **rejected** | `invalid_request_error`: `"The compiled grammar is too large, which would cause performance issues. Simplify your tool schemas or reduce the number of strict tools."` | — | `req_011ChrEpKZXkJVu4ZJd7iYvE` | `evidence/anthropic-create_surface.json` |
| `edit_surface` | 400 | **rejected** | `invalid_request_error`: `"The compiled grammar is too large, which would cause performance issues. Simplify your tool schemas or reduce the number of strict tools."` | — | `req_011ChrEpLvdnmkQMpWoik1EX` | `evidence/anthropic-edit_surface.json` |
| `read_surface` | 200 | accepted | `max_tokens` | 481 / 1 | `req_011ChrEpNHjUpiSFJiZXBVRy` (`msg_011ChrEpNUtvCLkX1XNeod6Z`) | `evidence/anthropic-read_surface.json` |
| `list_surfaces` | 200 | accepted | `max_tokens` | 492 / 1 | `req_011ChrEpUvM7KRer8vFmtbV1` (`msg_011ChrEpV52U4oy21xWuoapo`) | `evidence/anthropic-list_surfaces.json` |

### OpenAI (`gpt-4.1-mini`, `https://api.openai.com/v1/chat/completions`, `strict: true`, `max_completion_tokens: 1`)

Executed by the owner in their terminal via `strict-check.ts` at `454eb3de` (`2026-12-09T13:30Z`). All 4 calls failed authentication before schema compilation; **no OpenAI strict-mode verdict exists yet**:

| Tool | HTTP | Verdict | Error | Request ID | Archive |
| --- | ---: | --- | --- | --- | --- |
| `create_surface` | 401 | no verdict (auth error) | `invalid_request_error` (`expired_secret_key`): `"Your API key has expired. Create a new API key to continue."` | `req_a605ff26d65145dbb741a5bd082938fc` | `evidence/openai-create_surface.json` |
| `edit_surface` | 401 | no verdict (auth error) | `invalid_request_error` (`expired_secret_key`): `"Your API key has expired. Create a new API key to continue."` | `req_72da6ec394af4194a7d6a2b5303def6a` | `evidence/openai-edit_surface.json` |
| `read_surface` | 401 | no verdict (auth error) | `invalid_request_error` (`expired_secret_key`): `"Your API key has expired. Create a new API key to continue."` | `req_af912d6880754b1395676eaa3df741c7` | `evidence/openai-read_surface.json` |
| `list_surfaces` | 401 | no verdict (auth error) | `invalid_request_error` (`expired_secret_key`): `"Your API key has expired. Create a new API key to continue."` | `req_92416a65d8444ec9b529c84f18657d43` | `evidence/openai-list_surfaces.json` |

---

## 6. Offline Grammar-Size Driver Analysis & Candidate Shapes (O1 Decision Input)

All numbers below were measured offline against `projection.ts` + `catalog.json` at `454eb3de` (zero live provider requests). **No shape is selected here**—choosing among these shapes is the O1 decision.

### 6.1 What Drives the Compiled Grammar Size of `create_surface` and `edit_surface`

Crucial empirical constraint: Anthropic rejected `create_surface` **alone** (1 tool in `tools[]`) and `edit_surface` **alone** (1 tool in `tools[]`). Therefore, removing the duplicate component schema from `edit_surface` halves combined multi-tool grammar and wire bytes, **but does not fix single-tool `create_surface`**.

#### Baseline Per-Tool & Combined Structural Footprint (`454eb3de`)

| Tool | Entry B | Compact schema B | Expanded (inlined `$ref`) B | `$defs` | `$ref` sites (root + def) | DAG objects / props | Expanded objects / props | DAG `anyOf`s (branches) | Expanded `anyOf`s (branches) | Expanded JSON nodes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `create_surface` | 15,162 | 14,316 | 20,753 (`1.45x`) | 13 | 126 (121 + 5) | 43 / 246 | **65 / 291** | 19 (60) | **121 (264)** | 587 |
| `edit_surface` | 15,040 | 14,468 | 20,949 (`1.45x`) | 13 | 128 (123 + 5) | 43 / 249 | **65 / 294** | 19 (60) | **121 (264)** | 592 |
| `read_surface` | 444 | 116 | 116 | 0 | 0 | 1 / 1 | 1 / 1 | 0 (0) | 0 (0) | 2 |
| `list_surfaces` | 446 | 175 | 175 | 0 | 0 | 1 / 1 | 1 / 1 | 1 (2) | 1 (2) | 5 |
| **All 4 combined** | **31,092** | **29,075** | **41,993** | **26** | **254** | **88 / 497** | **132 / 587** | **39 (122)** | **243 (530)** | **1,186** |

#### Driver 1 — `$ref` Fan-Out & Nullable `anyOf` Multiplication

`create_surface` hoists 13 `$defs` referenced **126 times** (121 root sites + 5 nested sites inside `$defs`); `edit_surface` references them **128 times** (123 + 5, adding 2 `StrList` refs for `deleteComponentIds` and `deleteBindingNames`). Inlining `$ref` multiplies `anyOf` nodes **6.4×** (`19 -> 121` per write tool; `60 -> 264` total branches) and adds 22 object copies (primarily `OptVisibleWhen` ×8, `DataBinding` ×6, `ActionSpec` 708 B ×3, `BadgeItem` ×2, `OptionList` ×2):

| `$defs` key (`create_surface`) | Role | Call sites (`create` / `edit`) | Notes |
| --- | --- | ---: | --- |
| `b` | `OptStr` (`anyOf[string, null]`) | 52 / 52 | Largest single `anyOf` multiplier |
| `d` | `OptLayoutMode` (`anyOf[enum, null]`) | 16 / 16 | Repeated across card & report components |
| `e` | `OptSize` (`anyOf[enum, null]`) | 16 / 16 | Repeated across card & report components |
| `h` / `g` (`edit`) | `StrList` (`string[]`) | 9 / 11 | Extra 2 in `edit_surface` for delete lists |
| `c` | `OptVisibleWhen` (`anyOf[object, null]`) | 8 / 8 | 8 expanded object + `anyOf` copies |
| `f` | `DataBinding` (`{ "@path": string }`) | 6 / 6 | 6 expanded object copies |
| `a` | `ActionSpec` (708 B nested object + `OptStr`) | 3 / 3 | 3 heavy nested object copies (`Choice`, `Form`, `ConfirmAction`) |
| `j`, `k`, `l`, `m` | `Variant`, `OptEmphasis`, `OptBool`, `OptInt` | 3 each | 9 nullable `anyOf`s + 3 enum refs |
| `g` (`create`) / `h` (`edit`), `i` | `BadgeItem`, `OptionList` | 2 each | Nested object array items |

- Stripping **all** `anyOf[T, null]` wrappers (native optional keys; OpenAI-incompatible unless projected per-provider) drops `create_surface` from **121 expanded `anyOf`s (264 branches)** to **4 expanded `anyOf`s (30 branches)** at `16,477 B` expanded, while keeping `65` objects / `291` properties. (Anthropic's structured-outputs documentation warns that objects with many optional properties can still expand grammar state space, so removing `anyOf` alone without reducing properties is unverified live.)

#### Driver 2 — Component-Group Mass Inside `create_surface`

Partitioning the 33 components (23 `anyOf` branches) in `create_surface.properties.components.items.anyOf` into disjoint groups shows that the **12 card-only base widgets** account for **~72% of compact schema bytes and ~75% of expanded `anyOf`s** (or ~80% together with `Tabs`/`TabPanel`), whereas the 13 Host-bound finance components and 6 report-only components are each compact:

| Disjoint Component Group | Components / `anyOf` branches | Standalone `create_surface` compact schema B | Expanded branch B | Expanded objects | Expanded props | Expanded `anyOf`s (branches)* | Branch `$ref` sites |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **12 card-only base widgets** (`Text`, `KeyValue`, `Table`, `ItemList`, `Badge`, `Status`, `Progress`, `MetricTiles`, `LinkList`, `Choice`, `Form`, `ConfirmAction`) | 12 / 12 | 9,490 | 13,006 | 39 | 185 | 90 (193) | 81 |
| **2 shared tab components** (`Tabs`, `TabPanel`) | 2 / 2 | 1,595 | 1,125 | 3 | 16 | 6 (14) | 8 |
| **6 report-only layout / commentary / filter** (`ReportRoot`, `Section`, `Grid`, `Narrative`, `Callout`, `FilterBar`) | 6 / 6 | 3,073 | 3,132 | 12 | 46 | 6 (18) | 12 |
| **13 Host-bound finance** (11 collapsed into 1 branch + `MetricCompare` + `ValuationSensitivity`) | 13 / 3 | 2,782 | 2,994 | 9 | 36 | 17 (37) | 19 |
| *Outer `create_surface` envelope (`root` + `bindings[]` + shared `components.items.anyOf` wrapper)* | — | — | 496 | 2 | 8 | 2 (2)* | 1 (+5 in `$defs`) |
| **Total (`create_surface`)** | **33 / 23** | **14,316** | **20,753** | **65** | **291** | **121 (264)** | **126** |

*\*Inner `anyOf` counts exclude the single shared outer 23-branch `components.items.anyOf` wrapper (counted once in the envelope row); total expanded `anyOf`s = `90 + 6 + 6 + 17 + 1 (outer components.items) + 1 (bindings[].pointer) = 121`, total branches = `193 + 14 + 18 + 37 + 2 = 264`.*

- **Grouped presentation totals**:
  - All **21 report-eligible components** (6 report-only + 2 shared + 13 finance, 11 branches): `5,786 B` compact schema / `7,758 B` expanded, `26` expanded objects, `106` props, `31` expanded `anyOf`s (`71` branches), `40` `$ref` sites.
  - All **27 card-eligible components** (12 card-only + 2 shared + 13 finance, 16 branches): `12,161 B` compact schema / `17,632 B` expanded, `53` expanded objects, `245` props, `115` expanded `anyOf`s (`246` branches), `113` `$ref` sites.
- **Heaviest individual component schemas inside base widgets**: `baseCommon`'s 5 optional properties (`title`, `code`, `size`, `layout`, `asOf`) repeated across 13 base widgets contribute **65 nullable `anyOf`s** alone; the heaviest single branches are `MetricTiles` (997 B), `Choice` (823 B), `FormField` (772 B), `Table` (768 B), and `ActionSpec` (708 B × 3).

#### Driver 3 — Repeated Full Component Schema in `edit_surface`

When all 4 tools are registered together in one request, duplicating the 23-branch component union inside `edit_surface.upsertComponents` **doubles** the combined grammar (`65 -> 132` expanded objects, `291 -> 587` props, `121 -> 243` expanded `anyOf`s, `20,753 B -> 41,993 B` expanded, `15,162 B -> 31,092 B` wire entries).

---

### 6.2 Concrete Candidate Shapes & Measured Byte Costs (No Selection Made)

Each candidate below was constructed and measured offline against the exact `tools-list.ts` UTF-8 compact JSON formula (using the same `read_surface` 444 B and `list_surfaces` 446 B entries where applicable). **None has been submitted to Anthropic's or OpenAI's live strict-mode compiler yet.**

| Candidate Shape | Tools | Entry bytes per tool | Total entry B (vs 31,978 B) | Largest write tool: compact / expanded schema B | Largest write tool: exp objs / props / exp `anyOf`s (branches) / `$ref`s | Schema vs Admission Trade-off |
| --- | ---: | --- | ---: | ---: | --- | --- |
| **Baseline** (`454eb3de`, O1 (a) `anyOf` nullable) | 4 | `create` 15,162 · `edit` 15,040 · `read` 444 · `list` 446 | **31,092** (-886 B) | 14,316 / 20,753 (`edit`: 14,468 / 20,949) | 65 / 291 / 121 (264) / 126 | **Measured fail on Anthropic** (`create_surface` and `edit_surface` individually HTTP 400). |
| **Shape A** — `type: ["T","null"]` for primitive optionals | 4 | `create` 15,064 · `edit` 14,942 · `read` 444 · `list` 446 | **30,896** (-1,082 B) | 14,218 / 19,518 (`edit`: 14,370 / 19,714) | 65 / 291 / **56 (134)** / 120 | Cuts expanded `anyOf`s by **54%** (`121 -> 56`) losslessly while keeping all 23 component branches & 65 objects; still duplicates schema in `edit_surface`. |
| **Shape B1** — Extract `baseCommon` (`title`,`code`,`size`,`layout`,`asOf`) to a single `CardFrame` wrapper (`type`-array nullable) | 4 | `create` 13,092 · `edit` 12,970 · `read` 444 · `list` 446 | **26,952** (-5,026 B) | 12,246 / 16,130 | 66 / **234** / **32 (87)** / **60** | Cuts `create_surface` props by 20%, `$ref`s by 52%, and expanded `anyOf`s by **74%** losslessly; introduces a 1-level `CardFrame` wrapper in card trees. |
| **Shape B2** — Same `CardFrame` wrapper, keeping `anyOf` nullable | 4 | `create` 13,190 · `edit` 13,068 · `read` 444 · `list` 446 | **27,148** (-4,830 B) | 12,344 / 16,681 | 66 / **234** / 61 (145) / 66 | Same wrapper change as B1 without relying on `type: ["T","null"]`. |
| **Shape C1** — Remove duplicate schema from `edit_surface` (`upsertComponentsJson: string`) | 4 | `create` 15,162 · `edit` 1,332 · `read` 444 · `list` 446 | **17,384** (-14,594 B) | `create`: 14,316 / 20,753 (`edit`: **760** / 760) | `create`: unchanged (`edit`: **2 / 11 / 1 (2) / 1**) | Halves total wire bytes & combined multi-tool grammar, matching legacy `patch_report`'s untyped patch value; **does not shrink `create_surface` alone** (must pair with another reduction for Anthropic). |
| **Shape C2** — Merge `create_surface` + `edit_surface` into one `write_surface` (3 tools) | 3 | `write` 15,432 · `read` 444 · `list` 446 | **16,322** (-15,656 B) | 14,587 / 21,068 | 65 / 295 / 122 (266) / 128 | Eliminates duplicate schema in strict mode with zero JSON-string escape hatch, **but single-tool `write_surface` is slightly larger than `create_surface`** (cannot fix single-tool Anthropic rejection alone). |
| **Shape D** — Split `create_report_surface` (21 report comps, 11 branches) + `create_card_surface` (27 card comps, 16 branches), `type`-array nullable + JSON `edit_surface` | 5 | `create_report` 6,620 · `create_card` 12,914 · `edit` 1,332 · `read` 444 · `list` 446 | **21,756** (-10,222 B) | `create_report`: **5,767 / 7,587** · `create_card`: 12,063 / 16,435 | `report`: **26 / 106 / 22 (53) / 40** · `card`: 53 / 245 / 52 (120) / 107 | Report tool becomes tiny and enforces `(presentation, component)` pairing structurally; however, registering both `create_*` tools strict in the same Anthropic turn still sums their grammars (and card alone still carries 53 objects / 245 props). |
| **Shape E** — Flat typed component envelope with JSON props (`{ id, component: enum[33], propsJson: string }`) | 4 | `create` 1,975 · `edit` 1,897 · `read` 444 · `list` 446 | **4,762** (-27,216 B) | `create`: **1,129 / 1,129** · `edit`: **1,325 / 1,325** | **3 / 11 / 1 (2) / 0** (`edit`: 3 / 14 / 1 (2) / 0) | Trivial compiled grammar and scales to any catalog size; moves all per-component prop-shape validation out of provider strict mode into `gen-ui` Host admission (model relies on descriptions/examples or retry feedback for prop shapes). |
| **Shape F** — Union-free single closed component object (39 distinct nullable props; 7 shared names `title`, `layout`, `columns`, `rows`, `items`, `value`, `description` unified) | 4 | `create` 9,278 · `edit` 9,200 · `read` 444 · `list` 446 | **19,368** (-12,610 B) | `create`: **8,432 / 8,432** · `edit`: **8,628 / 8,628** | **26 / 115 / 46 (92) / 0** (`edit`: 26 / 118 / 46 / 0) | Eliminates the 23-branch component `anyOf` and all `$ref`s while keeping prop shapes typed; requires the model to emit ~39 `null` fields per component (output token overhead) and loses per-component prop-ownership checks in schema (enforced in admission). |
| **Shape G** — Non-strict write tools (`strict: false` on `create_surface`/`edit_surface`) **or** O1 (b) legacy 4 tools | 4 | O1 (a) non-strict: **31,092** · O1 (b) legacy: `render_widget` 21,695 · `compose_report` 7,931 · `patch_report` 1,873 · `read_report` 479 | **31,092** (-886 B) / **<= 31,978** | N/A (zero strict grammar compiled on write tools) | 0 strict grammar states | Today's `render_widget` already runs non-strict (`additionalProperties: <schema>`, `propertyNames`); bypasses provider grammar limits entirely, at the cost of relaxing S0b's strict-mode gate on write tools (or selecting O1 (b)). |

---

## 7. Pending Owner-Approved Phases

- **Phase 2 remaining**: Owner rerun of OpenAI strict-mode check (4 reserved requests) with a valid `OPENAI_API_KEY`; any follow-up strict check on an alternative shape if requested after O1 review.
- **Phase 3 (Two-round real-model smoke)**: run `claude`, `codex`, and `pi` (`en` and `zh-Hans`) against the baseline cohorts in `docs/researches/2026-12-04-d13-real-model-checks.md` (§13.1, §15.2, §16.2).
- **Closeout (docs PR + `#2968` decision comment)**: archive measurements in `docs/researches/2026-12-xx-2968-s0b-model-surface.md` and record O1 `(a)` vs `(b)`.
