# ADR-068 S0b Notes: Effective Desktop Catalog, Strict O1 (a) Projection, Bytes, and Strict Acceptance

- **Issue**: [aimpact-inc/byok-sdk#2973](https://github.com/aimpact-inc/byok-sdk/issues/2973) (Phase 1 claim `#issuecomment-7550971137`, Phase 2 decision `#issuecomment-7551639482`, Option 1A + 2B)
- **Branch**: `spike/2968-s0b-model-surface` (spike only, never merged)
- **Pinned A2UI v1.0 schema**: `a2ui-project/a2ui@5086aa3822426e875ad2951a2c8e1a272e01f581` (`spec/catalog_definition.json`, `spec/common_types.json`)
- **Format reference**: `aimpact-inc/gen-ui#5` (`com_aimpact_genui` declaration) and `aimpact-inc/gen-ui#7` (`standard`, `fin-ui` fixtures)
- **Layout**: `examples/desktop-bot-app/test/s0b/**` (`catalog.json`, `validate-catalog.ts`, `projection.ts`, `byte-count.ts`, `stub-mcp-server.ts`, `glm-strict-check.ts`, `s0b.test.ts`, `evidence/glm-*.json`, `NOTES.md`). Moved from `scripts/s0b/` (`schemas/` -> `spec/`) per coordinator Option 1A so PR CI's `select-impact.mjs` selects `examples/desktop-bot-app` + `desktop` with zero CI or config edits.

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

## 5. Phase 2 Strict-Mode Acceptance (GLM Complete; OpenAI & Anthropic Pending)

### GLM (`glm-5.3-flash`, `https://api.z.ai/api/coding/paas/v4/chat/completions`, `strict: true`, `max_tokens: 1`)

All 4 requests executed once via `glm-strict-check.ts` using `ZAI_API_KEY`; sanitized requests and responses (keys and `authorization` headers removed) are archived under `examples/desktop-bot-app/test/s0b/evidence/`:

| Tool | HTTP | Verdict | `finish_reason` | Prompt / completion tokens | Request ID | Archive |
| --- | ---: | --- | --- | ---: | --- | --- |
| `create_surface` | 200 | accepted | `length` | 5,298 / 1 | `20261209210238c342ae7e69df4d46` | `evidence/glm-create_surface.json` |
| `edit_surface` | 200 | accepted | `length` | 5,285 / 1 | `20261209210239019c4ca8ded04815` | `evidence/glm-edit_surface.json` |
| `read_surface` | 200 | accepted | `length` | 225 / 1 | `2026120921024172337f06cc9449c2` | `evidence/glm-read_surface.json` |
| `list_surfaces` | 200 | accepted | `length` | 231 / 1 | `20261209210242cca1824108364ebe` | `evidence/glm-list_surfaces.json` |

### Pending Strict-Mode Requests (8 of 12, waiting on owner keys)

- **OpenAI** (4 requests; `OPENAI_API_KEY` unset): `create_surface`, `edit_surface`, `read_surface`, `list_surfaces` (`strict: true`).
- **Anthropic** (4 requests; `ANTHROPIC_API_KEY` unset): `create_surface`, `edit_surface`, `read_surface`, `list_surfaces` (`strict: true`).

## 6. Pending Owner-Approved Phases

- **Phase 2 remaining**: OpenAI (4 requests) and Anthropic (4 requests) strict-mode checks once keys are exported.
- **Phase 3 (Two-round real-model smoke)**: run `claude`, `codex`, and `pi` (`en` and `zh-Hans`) against the baseline cohorts in `docs/researches/2026-12-04-d13-real-model-checks.md` (§13.1, §15.2, §16.2).
- **Closeout (docs PR + `#2968` decision comment)**: archive measurements in `docs/researches/2026-12-xx-2968-s0b-model-surface.md` and record O1 `(a)` vs `(b)`.
