# A2UI as the protocol for a reusable NSH generative UI package

- **Date**: 2026-12-09
- **Tracking**: [#2968](https://github.com/aimpact-inc/byok-sdk/issues/2968). Contracts evaluated: [ADR-053](../adr/ADR-0053-chat-dynamic-widgets.md), [ADR-056](../adr/ADR-0056-desktop-dynamic-reports.md), [ADR-062](../adr/ADR-0062-report-patches.md).
- **Baselines**:
  - byok-sdk `main @ 2baa92121`.
  - A2UI `a2ui-project/a2ui @ 5086aa3`, cited as `a2ui:` below. Spec v1.0 is "current" per `specification/versions.json`, and the library tested is `@a2ui/web_core` 0.17.0.
  - json-render `vercel-labs/json-render @ ad36ed1`, with `@json-render/core` 0.24.0.
  - NSH CLI 0.9.0 (`24aaed6`).
- **Package home**: [aimpact-inc/gen-ui](https://github.com/aimpact-inc/gen-ui), created by the owner on 2026-12-09 and licensed Apache-2.0. The owner's projects default to Apache-2.0 from that date. A2UI and NSH are both Apache-2.0.

## Summary

Recommendation: **build gen-ui on A2UI v1.0**, with a host-binding profile (§3) on top. Use A2UI for the wire format between host and renderer, for the catalog format, and for renderer conformance. Keep three things on the host side, where byok-sdk has them today: the model-facing tools, data binding, and evidence guards.

The byok-sdk desktop app moves to gen-ui only through a new ADR, agreed with AiphaBee. That ADR supersedes the wire and layout parts of ADR-053 and ADR-056, and the move ships as one work package with no dual path.

- **First proof point.** gen-ui renders a `fin-ui` catalog and an `@iching/bazi-ui` catalog from A2UI messages in NSH. Host-bound props refuse model literals, and the A2UI adapter conformance subset passes.
- **Falsifier.** If report semantics we need cannot be carried as catalog props, data-model state or host rules, keep our own contracts for gen-ui. The semantics at risk are citations, per-block attempts and retry, and `upgrade_required`. Failing to carry them would mean forking A2UI semantics.

json-render is the weaker fit (§4). Its value is mostly in renderers for JS frameworks, which NSH cannot use. Adopting it would mean adopting only its spec format.

## 1. Contract mapping

Sources are `a2ui:specification/v1_0/docs/a2ui_protocol.md` (P), `a2ui:specification/v1_0/json/` (J) and `a2ui:catalogs/basic/v1/catalog.json` (B).

| Ours | A2UI v1.0 | Fit |
|---|---|---|
| Widget or report per Turn | Surface: `createSurface`, `updateComponents`, `updateDataModel`, `deleteSurface` (J/agent_to_renderer.json:7-14) | Clean |
| L1 flat `elements` + `root` (`report-layout.ts:154-182`) | Flat adjacency list mounted from `root` under `Surface`; children by id or a template (P:781-787) | Clean |
| `report_root` / `section` / `grid` / `tabs` / `tab_panel` | `Column`, `Row`, `Card`, `Tabs`, `List` (B) | Clean. The column count and the `report` / `dashboard` layouts become catalog props |
| `narrative` / `callout` with `citations` (1–8 block ids) | `Text` with a Markdown subset (B:16-19). No citation concept | Custom catalog component with a `citations` prop |
| 13 base widgets (`spec.ts:191-249`) | `Text`, `List`, `Tabs`, `ChoicePicker`, `CheckBox`, `Button` cover part of it | `table`, `key_value`, `metric_tiles`, `badge`, `status`, `progress`, `link` and `confirm_action` need a custom catalog |
| 13 finance widgets (`spec.ts:325-476`) | None | A `fin-ui` catalog (§7) |
| `snapshotRef` host binding | `{"@path": …}` into a model that the agent writes (P:921-930) | Needs the host-binding profile (§2, §3) |
| `w<n>` id + `rev`, `replaces` | Component replaced whole by id (P:1682); no rev | Rev stays a host concept; renderers see only the latest state |
| `patch_report` with `baseRev` (ADR-062) | No optimistic concurrency | Stays on the model-facing tool side, which the renderer wire never sees |
| Per-block attempts, retry, `binding_unavailable` (`report-layout.ts:204-224,711-744`) | None | Block status becomes data-model state at a host-owned path; retry is an action handled by the host |
| `upgrade_required` card | Unknown component → `UNKNOWN_COMPONENT_TYPE`, renders nothing (`web_core/src/resolution/node-resolver.ts:334`); unknown catalog → `CATALOG_NOT_FOUND` | The renderer draws our card for both cases. A renderer may choose this |
| D6 limits (`limits.ts:7-49`), `REPORT_LIMITS` | No wire limits in the spec; web_core has depth 50 and array index 10000 | Ours stay as host rules |
| D8 safety: closed objects, link allowlist, inert Markdown | Remote `$ref` never fetched (P:601); media scheme allowlist; Markdown subset renders raw HTML as text | Compatible. Our stricter rules stay in the catalog and the host |
| Actions: `thread.act` with an idempotent `actionKey` | `action {name, surfaceId, sourceComponentId, timestamp, context}` (J/renderer_to_agent.json:13-55) | Clean. Idempotence stays a host rule |

## 2. Data binding and evidence guards

This is the deciding question.

**What A2UI allows.**
- Nearly every value can be a literal. `DynamicNumber` is `oneOf[number, DataBinding, FunctionCall]` (J/common_types.json, verified).
- The agent writes the data model through `updateDataModel` and `createSurface.dataModel`.
- The spec has no per-path write authority and no provenance, so it cannot tell a model write from a tool write.
- web_core's `ValidationConfig.allowedMessages` limits message *types* per processor, not paths (`web_core/src/validation/integrity-checker.ts:206`).

**What A2UI does let a catalog say.**
- A prop's type may be `DataBinding` alone. `DataBinding` is `{"@path": string}` with `additionalProperties: false`, and the spec permits it as a `$ref` target (P:586-601).
- No shipped catalog does this, but the probe (§3) shows web_core refusing a literal where the catalog demands a binding.

**Conclusion.** A2UI can carry our guarantee, but only with a host rule that A2UI does not define. The guarantee has two parts:
1. Data props in host-bound catalogs are binding-only.
2. The model channel may emit only `createSurface` (without `dataModel`) and `updateComponents`. The host alone writes the data model, from MCP observations, which is what `snapshotRef` resolves today (`app/src/host/widgets/snapshot.ts:87-100`). No catalog function may write the data model from literals; for example, the MCP catalog's `updateDataModel` function is excluded.

This is the split byok-sdk already has: the model chooses structure and references, and the host supplies the numbers. The narrative number check (`report-layout-numbers.ts:186-217`) and the forbidden-term check run on the host before anything reaches the renderer. They do not depend on the wire format.

## 3. NSH runtime fit (probe)

Both libraries were bundled into minimal NSH TSX apps and run with `nsh test`. Release hardening applies there: no `eval`, the `Function` constructor throws, and prototypes are frozen. Packages were installed with `bun add --ignore-scripts`. The probe sources are in the appendix.

| | `@a2ui/web_core` 0.17.0 | `@json-render/core` 0.24.0 |
|---|---|---|
| `nsh test` | Pass: `A2UI_OK errors=0 root=Column title=Hello NSH hasPrice=true literalRejected=true badCode=VALIDATION_FAILED` | Pass: `JR_OK issues=0 root=Column price=123.45 literalRejected=true` |
| Release bundle (`nsh build --release`) | 331.5 KB JS (an empty app is 349 B) | 106.7 KB JS |
| Includes | zod 3, zod-to-json-schema, @preact/signals-core; no Lit (`grep` of the bundle) | zod 4 |
| Literal refused for a binding-only prop | By the library: `processMessagesWithErrors` returns `VALIDATION_FAILED` | Only by the probe's own zod schema; `validateSpec` checks structure, not props |

Notes:
- **DOM code.** web_core keeps it under `src/universal/**`, and the root entry does not import it. `openUrl` uses `window` behind a `typeof window` guard and does nothing without it (`src/common/basic_functions.ts:730-753`), so gen-ui provides its own. `structuredClone` sits in a try/catch (`src/state/surface-model.ts:832`).
- **Two copies of zod.** web_core pins zod 3, while byok-sdk ships zod 4 through `@byok-sdk/protocol`. A desktop bundle would carry both. Options: ask upstream for zod 4, use only the subpaths gen-ui needs, or write a small v1.0 message parser in gen-ui against the JSON Schemas and the conformance suite.
- **Binding syntax.** The probe used a bare `{path}` binding object of its own. The v1.0 syntax is `{"@path": …}`, and web_core also accepts a bare `path` (`src/types/common-types.ts:48-56`), which the spec treats as a literal (P:1266). gen-ui should accept only `@path`.

## 4. Renderer cost

- **Model to follow: the Swift renderer** (`a2ui:swift/`). It has a core layer (message processor, surface group, node resolver, data model) and an adapter layer: one view builder per component over a resolved `Node`, with `EmptyView` for non-resolved nodes. The adapter depends only on `SurfaceModel` and the Node API (`blueprints/modules/a2ui_framework_adapter.blueprint.md:58-84`).
- **What gen-ui writes.** The NSH adapter (node → NSH component, data subscriptions, actions) and the basic catalog's 18 components in NSH TSX. Domain catalogs bring their own component implementations: `fin-ui`, and the custom base set from §1.
- **What byok-sdk already has.** Our 3,363-line renderer is widgets 1,738, reports 1,532 and finance 93, excluding tests and fixtures. Its component bodies become catalog implementations. What does not move is its coupling to the app: `store.ts`, `brand.config.ts`, `i18n.ts`, the app `ui/`, and the mutual imports between `widgets/` and `reports/`.
- **Conformance.**
  - A renderer runs `core/adapter_conformance.yaml` (22 `render_surface` cases at `5086aa3`) and `core/accessibility.yaml`, after the core harnesses pass.
  - The `axeCore` checks need a DOM, so an NSH harness lists them as unsupported. `allowed_skips.yaml` would need an NSH key.
  - The suite has 1,975 YAML cases, of which about 482 core cases target 1.0. They are case data that a harness can run under `nsh test`.
- **No Rust SDK exists** in the repo. An NSH Rust host would use the TS core through QuickJS, or wait for one.
- **json-render.** It needs the same adapter work. Its React, Vue and Svelte renderers do not apply (`react` is in `FORBIDDEN_BUNDLE_PACKAGES`, `examples/desktop-bot-app/scripts/nsh.mjs`). It has no conformance suite and no native-platform renderers.

## 5. Migration cost for byok-sdk

The cutover is a separate work package after an ADR. It touches:
- **Host tools and validators.** The input shapes of `render_widget`, `compose_report` and `patch_report` move to A2UI `updateComponents` payloads under the host-binding profile. `snapshotRef` becomes a catalog prop on data components.
- **`@byok-sdk/protocol/report-layout`.** L1 is replaced by A2UI plus our catalogs, or shrinks to the host-side rules: limits, number evidence and retry. This affects api-surface budgets, `upgrade-manifest.json` and the golden fixtures.
- **Host store.** A one-shot, operator-invoked migration of stored widgets and reports, or a clean cut by store schema version.
- **nsh-app.** The renderer is replaced by gen-ui plus app-side catalog wiring.
- **AiphaBee.** The cloud `/ask` and the custom desktop build both consume L1 (ADR-056 D2, ADR-062 D7). They need the same ADR.

## 6. Package boundary

- **Location.** gen-ui lives in `aimpact-inc/gen-ui`, outside byok-sdk `packages/*` (ADR-052 §4, ADR-053 D3). It is consumed as an NSH package through a `github` dependency in `nsh.json`, like `fin-ui`.
- **Consumers.**
  - The byok-sdk desktop app.
  - AstroZi's 命理 apps. Their NSH components are `@iching/ui` and `@iching/bazi-ui`, now in `astrozi-ai/bazi` and moving to `astrozi-ai/mingli-ui` and `astrozi-ai/fengshui-ui`. Charts come from deterministic engines (`@iching/bazi`, with MCP server `@astrozi/bazi-mcp`).

  This is two independent consumers, which ADR-056 D1 requires.
- **Generic, in gen-ui.** A2UI message processing, the NSH adapter, layout components, the host-binding profile's renderer side (binding-only props, refusing protocol-level data writes from the model channel), the block-status and retry UI, `upgrade_required`, and the catalog registration API.
- **Per app.** Host data binding (`snapshotRef` resolution), evidence guards and forbidden terms, i18n, brand tokens, link allowlist origins, and the domain catalogs.

## 7. Pluggable component packages

- **How A2UI catalogs work.** Each catalog has a `catalogId` and declares components (a JSON Schema per component, `allowedParents` and `allowedChildren`), functions, and LLM-facing `instructions` (`a2ui:specification/v1_0/json/catalog_definition.json`). Catalogs are versioned apart from the protocol. One surface may mix catalogs per component through `@catalogId` (P:513-522). `vegachart/v1` is a one-component domain catalog.
- **`fin-ui` as a catalog.** Each of the 13 finance components is declared with binding-only data props plus enum options; today's props are closed objects with no numeric members (`spec.ts:478-511`). The host fills the bound paths from the MCP snapshot.
- **`@iching/bazi-ui` as a catalog.** The 排盘 sheet and the 大运/流年 table bind to engine output, and only the interpretation text is model-written. This is the same split as the finance data.
- **The host-bound marking.** Today `ReportBlockRegistry.kindClass` marks a kind `host_bound` or `model_filled` (`app/src/host/reports/defaults.ts:38`). Under A2UI, the marking becomes the catalog schema itself: binding-only props mean host-bound. The host enforces the channel rule from §2.
- **Unknown catalog or version.** `CATALOG_NOT_FOUND` and `UNKNOWN_COMPONENT_TYPE` are drawn as our `upgrade_required` card.

## Open questions for the ADR

1. **Model-facing shape.** Should the model emit A2UI `updateComponents` directly, with the host validating through the same core, or keep tool-specific shapes that the host translates? Direct emission gives one validator, and catalog `instructions` can drive the prompts.
2. **Library or parser.** Take a dependency on web_core (zod 3, 331 KB), or write a gen-ui v1.0 parser checked against the JSON Schemas and conformance cases?
3. **AiphaBee's timing for leaving L1.**

## Appendix: probe source

The A2UI probe (`probe.ts`) was imported by `App.tsx` and `App.test.tsx`. It was run with `nsh test .` and built with `nsh build . --release`. `nsh.json` was `{ "name": "A2UI Probe", "id": "dev.probe.a2ui" }`.

```ts
import { Catalog, MessageProcessor } from "@a2ui/web_core";
import { z } from "zod";

const Dyn = z.union([z.string(), z.object({ path: z.string() })]);
const TextApi = { name: "Text", schema: z.object({ text: Dyn }).strict() };
const ColumnApi = { name: "Column", schema: z.object({ children: z.array(z.string()) }).strict() };
const QuoteApi = { name: "Quote", schema: z.object({ price: z.object({ path: z.string() }).strict() }).strict() };
const CATALOG_ID = "https://example.dev/nsh-probe/catalog.json";

export function runProbe(): string {
  const proc = new MessageProcessor([new Catalog(CATALOG_ID, "1.0", [TextApi, ColumnApi, QuoteApi] as any) as any]);
  const errors = proc.processMessagesWithErrors([
    { version: "1.0", createSurface: { surfaceId: "s1", catalogId: CATALOG_ID } },
    { version: "1.0", updateComponents: { surfaceId: "s1", components: [
      { id: "root", component: "Column", children: ["title", "q"] },
      { id: "title", component: "Text", text: "Hello NSH" },
      { id: "q", component: "Quote", price: { path: "/quote/price" } },
    ] } },
    { version: "1.0", updateDataModel: { surfaceId: "s1", path: "/quote", value: { price: 123.45 } } },
  ]);
  // A literal where Quote demands a binding: expected VALIDATION_FAILED.
  const bad = proc.processMessagesWithErrors([
    { version: "1.0", updateComponents: { surfaceId: "s1", components: [{ id: "q", component: "Quote", price: 999 }] } },
  ]);
  // ...reports errors.length, root type, title text, dataModel.hasPath("/quote/price"), bad.length > 0
}
```

The json-render probe compiled a four-line JSONL spec stream with `compileSpecStream`, then ran `validateSpec` and resolved `{"$state": "/quote/price"}` with `resolveDynamicValue`.
