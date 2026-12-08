# D13 dynamic reports: AiphaBee's answers, as evidence for ADR-056

- **Date**: 2026-12-04
- **Baseline**: byok-sdk `claude/hopeful-darwin-lo5l1n @ 4fc4895` (PR #2705). AiphaBee `main @ 2075fd1`.
- **Tracking**: D13 on [#2704](https://github.com/Ancienttwo/byok-sdk/issues/2704) (parent [#2694](https://github.com/Ancienttwo/byok-sdk/issues/2694)). Decision record: [ADR-056](../adr/ADR-0056-desktop-dynamic-reports.md).
- **Sources**, all from the AiphaBee coordination session `session_01A6GxnNXMCt6PcCjJGovqwH`, relayed into this repo's ignored `_ops/d13/`:
  1. AiphaBee's RFC v3 for its cloud product (`rfc-v3.md`, approved 2026-12-03). Not copied here; only the parts byok-sdk relies on are cited.
  2. AiphaBee's answer to byok-sdk (`aiphabee-reply.md`, 2026-12-04), based on AiphaBee `main @ 2075fd1` and its execution plan `docs/plans/dynamic-report-genui.md` in Ancienttwo/aiphabee#2448. Summary on #2704: [comment 7399539745](https://github.com/Ancienttwo/byok-sdk/issues/2704#issuecomment-7399539745).
  3. AiphaBee's correction (`aiphabee-correction.md`, same day, same session). It replaces answers 3, 4, 6, 7 and conclusion 1 of source 2, and adds the block identity and retry rules of the execution plan's new §3.5.
- **byok-sdk Owner decision**: 2026-12-04, "同意" to the correction, and L1 placed in `@byok-sdk/protocol` under `./report-layout` ([comment 7399706040](https://github.com/Ancienttwo/byok-sdk/issues/2704#issuecomment-7399706040)).

## 1. What byok-sdk relies on

**Roles (correction, AiphaBee D3 decided 2026-12-04).** AiphaBee builds its own device app on the BYOK Bots public desktop app. byok-sdk is upstream: AiphaBee consumes `@byok-sdk/*` 0.48.0 through `packages/byok-host` into `apps/local-agent`, `packages/agent-runtime` and `packages/local-agent-release`, and its Worker reaches byok-sdk through `agent-runtime`.

- The public app implements the layout layer L1 (`dynamic_report.v1`), rendering, and single-block retry.
- The public app makes four things replaceable: the block registry, the number-whitelist evidence, the banned-word list, and the report storage outlet.
- AiphaBee's build plugs its blocks, guards and storage into those points. It writes reports to its own `BotConversationDO.turns.template` (through `POST /local/bots/:botId/chat/turns/:turnId/reply`), with a payload cap of `min(REPORT_LIMITS.maxPayloadBytes, 128 KiB)`. AiphaBee Phase 3 and its spec §9.15 #4 bind that build, not the public app.

**Three layers (answer 2).** A product-neutral layout layer (zod only), a per-host block registry, and per-host evidence guards. The public app keeps its own ADR-053 blocks (13 base + 11 finance).

**L1 delivery (correction, AiphaBee D8).** byok-sdk publishes L1; AiphaBee depends on it and keeps no copy. AiphaBee hands over a draft and golden fixtures covering: the schema and JSON Schema snapshot, `REPORT_LIMITS`, `validateReportLayout` with its rule enum and error codes, the number-whitelist comparator, the envelope, and the block failure format. L1 freezes when AiphaBee Phase 1a lands. Phase 0b (case set, fixtures, telemetry baseline, budget fix, GLM rerun) and AiphaBee's D1/D2 come first; no date yet.

**Draft limits (answer 4).** `maxElements` 40, `maxDepth` 4, `maxBlocks` 8, `maxSpecBytes` 16 KiB, `maxPayloadBytes` 64 KiB, `maxEnvelopeBytes` 2 KiB. They may change after Phase 0b.

**Error codes (answer 4).**
- Report level, fixed: `REPORT_SPEC_INVALID { field, rule }`, `REPORT_NARRATIVE_UNSUPPORTED_NUMBER { field, token }`, `REPORT_PAYLOAD_LIMIT`, `REPORT_NO_READY_BLOCK`.
- Block level: L1 fixes only the format `{ status: "failed" | "unavailable", code }` with `code` matching `/^[A-Z][A-Z0-9_]{2,63}$/`. Each host owns its code table, and a reader shows a generic failure for an unknown code.

**Number whitelist (answer 4).** Round to the decimals written; convert `%`, 倍, x, 万, 亿, bn, m, k; exempt dates and years, period labels, cited instrument codes, and ordinals. The host supplies the evidence; for byok-sdk it is the numbers in its own MCP observations that the model saw. The model may not derive new numbers. The banned-word list is a product rule, not part of L1.

**Tool contract (answer 1).** AiphaBee's cloud tool choice (§8.1 options A, B, C) is open. The execution plan adds and recommends (D): `compose_report` carries only the layout, and each block references a successful `render_widget` result (`widgetId`) from the same turn; `render_widget` is unchanged. Cost: one `render_widget` call per block. If (C) were chosen, `render_widget` would take `{ schemaVersion, root, elements[], blocks[] }` and return a report envelope, published as a version bump of the widget event schema, not changed in place.

**Block identity and retry (correction, execution plan §3.5).**
- The host gives each block a stable `blockId`. A block keeps its original binding and `attempts[]`; each attempt records status and failure code; only a successful attempt carries `widgetId` and the snapshot digest.
- A block that fails on its first attempt still enters the report as `failed`, keeping its binding for retry. A block that never got data is `unavailable`.
- Single-block retry: the host re-runs the original binding and appends an attempt, replacing only that block's current attempt. `blockId`, the layout, the other blocks and the text stay; `digest` is recomputed. Under (D) this is re-running that block's one `render_widget` binding.
- The L1 golden fixtures will cover: one block succeeds and one fails, the report is still produced, only the failed block is retried, the successful block and the layout do not change.
- Generic `patch_report` (RFC 6902, one row at a time) is AiphaBee Phase 2 and open.

**Versioning (correction, answer 6).** `LOCAL_BOT_MIN_AGENT_BUILD` (currently 128; latest build 131) gates only AiphaBee's build. The public app keeps its own gate. For an older desktop AiphaBee suggests ADR-053's `upgrade_required` card for an unknown schema version or kind.

**Visual invariants (answer 7, correction).** AiphaBee's web summary card and canvas are not designed yet. Platform-neutral invariants: model text (`narrative`, `callout`) labelled "AI 解读" and kept apart from verified blocks; missing values blank, not `—` or `N/A`; "Data as of" at report and block level, stale data still shown; failed blocks in muted states, not red. The "AI 解读" semantic token lives in the public app and the customised build re-themes it. Its name follows AiphaBee D5, set when their owner reviews the design.

**Open on AiphaBee's side.** D1 (A–D), D2, limits after Phase 0b, D5 (token role name), D7 (whether their build uses the 6 device-template `ResearchWidgetKind`s, our 11 finance components, or a merged set; leaning to the 6 first), and the date of Phase 1a.

## 2. Where the answers do not fit ADR-053 or the code

Line numbers are at the baseline above, after this change's in-place edits to ADR-053.

1. **A failed `render_widget` call cannot be cited under (D).** §3.5 has a first-attempt failure enter the report with its binding. In byok-sdk a refused `render_widget` writes no item and returns no id: ADR-053 D7.1 (`docs/adr/ADR-0053-chat-dynamic-widgets.md:194`), D7.2 (`:222`), `examples/desktop-bot-app/src/widgets/types.ts:59-67` (`WidgetFailure` has no id), `src/host/store/store.ts:454-501` (a refusal writes nothing). The model also cannot copy a `toolCallId` (ADR-053 D5, `:82`), which AiphaBee's cloud can use to name a failed call.
2. **A binding cannot be re-run after the turn.** Finance bindings resolve only inside the calling task, from the in-process observation index, which teardown clears: ADR-053 D5 "记录位置" (`:123`), O3 (`:559`), `docs/spec.md:3007-3009`, `src/host/widgets/service.ts:112-121` (inactive task → `widget_task_inactive`; resolution reads `readTaskMcpObservations`). ADR-053 Q1 (`:406`) rejects Host-side refresh, and the Host never calls data tools itself. So "re-run the `render_widget` binding" only works while the originating task is alive, and a report is usually composed at the end of the turn. ADR-056 D4 records this and §5 O3 asks the Owner.
3. **Missing values.** ADR-053 shows `—` for a null (D7.2 `:220`, D7.3 `:251`, D7.4 `:351`); the renderer does the same (`nsh-app/src/features/conversation/widgets/data.ts:34`, `nsh-app/src/features/conversation/finance/format.ts:25`, `nsh-app/src/features/conversation/finance/data.ts:17`). AiphaBee's invariant is blank. ADR-056 §5 O7.
4. **Block failure codes.** ADR-053 D6 codes are lower snake case (`:145-151`; `src/widgets/types.ts:47-57`) and do not match L1's `/^[A-Z][A-Z0-9_]{2,63}$/`. ADR-056 D3 upper-cases them.
5. **Evidence from base widgets.** Base widget numbers are model-written (`snapshot: null`, `src/widgets/types.ts:22`), so they cannot be whitelist evidence, or a made-up number could be laundered through a `key_value`. AiphaBee's RFC assumes every block is host-bound (RFC v3 G2). ADR-056 D3 and §5 O4.
6. **Misquote.** The correction says L1 upstream "fits ADR-053 D3「规格不依赖 AiphaBee 包」". ADR-053 D3 had no such sentence and does not mention AiphaBee; it rejected SDK packages for the widget spec, with a second-independent-consumer condition. This change rewrites D3 to the Owner's invariant instead.
7. **"Old desktops receive a report"** cannot happen in the public app: shell and Host ship together and refuse a different bridge version (`src/bridge/protocol.ts:22`, `native/byok-shell/src/contract.rs:15`), and an older Host refuses a newer store (`src/host/store/store.ts:91-98`). `upgrade_required` covers a renderer that lags its own Host or a downstream block registry.
8. **Limits coupling.** Under (D) each block uses one of the turn's 8 widgets (`src/widgets/limits.ts:77`); the draft `maxBlocks` 8 matches. If `maxPayloadBytes` 64 KiB counts block data, one full finance item (64 KiB cap, ADR-053 D6 `:132`, `limits.ts:76`) fills it. ADR-056 D6 and §5 O6.
9. **Unrelated, found while reading:** ADR-053 §3 says `k8.answer` removal raises `bridgeVersion` "到 3" (`:542`), but D4 says 6 → 7 (`:70`) and the code is at 8. Not changed here.
