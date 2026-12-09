# NSH chat dynamic widgets: research for the spec, rendering and contract

- **Date**: 2026-11-27
- **Baseline**: `main@18b963e8a`
- **NSH pin**: `2964346c285f57004f2531fb768cc9840b8d7ff5` (`examples/desktop-bot-app/scripts/nsh-pin.json`), read from the cargo git checkout of that rev. NSH paths below are written `nsh:<path>:<line>`.
- **Tracking**: research slice [#2553](https://github.com/Ancienttwo/byok-sdk/issues/2553) of parent [#2552](https://github.com/Ancienttwo/byok-sdk/issues/2552). Decision record: [ADR-053](../adr/ADR-0053-chat-dynamic-widgets.md).
- **Inputs**: the parent's fixed constraints, the mock brief `_ops/widget-mock/handoff.md` (ignored local file), [ADR-052](../adr/ADR-0052-desktop-native-ui-nsh-mixed.md), and the owner's artifact export in `_ops/widget-mock/artifact/` (ignored; section 6). The export arrived after the first version of this note. Section 6 and section 9 were updated for it.

Every claim cites a file and line at the baseline or at the NSH pin. Nothing here was rendered on a device. The platform coverage in section 1 rests on the source, not on a run.

## 1. NSH rendering primitives at 2964346 (question 1)

NSH has two native vector layers. A TSX app can use both under the D2 capability set (`{ application, openUrl: https }`).

**`Canvas` (core, no feature gate).** `Canvas` from `nsh` takes `draw(cx, { width, height })` and records a subset of the HTML Canvas 2D API (`nsh:crates/nsh-js/src/canvas.rs:1487`, declarations `:1545-1598`). The subset covers:

- paths: `moveTo`, `lineTo`, curves, `arc`, `rect`, `roundRect`, and `Path2D` from SVG path data (`nsh:website/docs/canvas.md:146`, `:200-202`);
- `fill`, `stroke` and `fillRect`;
- `setLineDash` and `lineDashOffset` (`nsh:website/docs/canvas.md:136`; `nsh:crates/nsh-js/src/canvas.rs:1563`);
- `fillText` and `measureText` (`nsh:website/docs/canvas.md:150`);
- `fontVariantNumeric: "tabular-nums"` (`:141`);
- gradients (`:192`).

`canvas` is a plain module of `nsh-core` (`nsh:crates/nsh-core/src/lib.rs:17`). `canvas` is not behind any cargo feature; the crate's features (`svg`, `animation`, `loader`, `shader`, `websocket`, `updater` and others) gate other modules (`nsh:crates/nsh-core/Cargo.toml:52`).

The recording is replayed by each desktop platform's own 2D engine:

| Platform | Engine | Dashes | Tabular figures |
|---|---|---|---|
| macOS | Core Graphics (`nsh:crates/nsh-platform-macos/src/canvas.rs:1-2`) | `CGContext::set_line_dash` (`:1267`) | `:986` |
| Windows | Direct2D (`nsh:crates/nsh-platform-windows/src/canvas.rs:1`) | `D2D1_DASH_STYLE_CUSTOM` stroke style (`:2239-2262`) | `:1389`, `:3050` |
| Linux | Cairo (`nsh:crates/nsh-platform-linux/src/canvas.rs:1`) | `set_dash` (`:1170`) | `:652`, `:919` |

Drawing needs no capability. The only capability gate on a canvas is the source of an image it draws (`nsh:crates/nsh-core/src/core/mod.rs:5208-5223`).

**`nsh/base/plot` (charts built on the canvas).** `nsh:crates/nsh-base/src/plot/mod.rs:1-27` describes `Plot` with these marks:

- `Line`, `Area`, `Bar`, `Rule`, `Dot`, `Cell`, `Grid`;
- `Pie`, `Arc`, `RadialLine`, `RadialGrid`;
- `Sankey`, `Treemap`;
- `PlotAxis` and `PlotLabel`.

Marks draw on canvases: a line, area or bar mark is a canvas filling the plot, while a pie uses one canvas per slice and a sankey or treemap one per part (`mod.rs:5-13`). Rows are scaled and drawn in Rust, so no JS runs per point. Line, area and grid take `stroke`, `strokeWidth` and `strokeDasharray` (`nsh:website/elements/plot.md:210-212`), so a dashed benchmark line is a prop. A plot has `accessibilityLabel` and `accessibilityValue` (`plot.md:109-110`). The upstream gallery imports the whole set from TSX (`nsh:examples/gallery/demos/Charts.tsx:3`).

`plot` is a cargo feature of `nsh-base` and is in its default set (`nsh:crates/nsh-base/Cargo.toml:15`, `:23`; `nsh:crates/nsh-base/src/lib.rs:54-55`). It is also in the default set of the three desktop app crates (`nsh:crates/nsh-macos-app/Cargo.toml:16`; the same line in the Windows and Linux app crates). `nsh package` keeps a runner feature only when the bundle imports it. `plot` is kept by the `nsh_part_plot` gate (`nsh:crates/nsh-cli/src/native_features.rs:16-21`). nsh-app imports `nsh/base` today but not `nsh/base/plot` (`examples/desktop-bot-app/nsh-app/src/ui/*.tsx`), so the first chart widget adds the feature to the release runner. Its size delta has to be measured when that happens.

**Text.** Text style `fontVariant` takes `["tabular-nums"]` (`nsh:crates/nsh-core/src/style.rs:1947`). Tailwind `tabular-nums` maps to it (`nsh:crates/nsh-core/src/tailwind/utilities.rs:1736`).

**What else exists.** NSH has no standalone `Svg`, `Polyline` or `Shape` element. `Image` and canvas `drawImage` accept `data:image/svg+xml` and rasterize it with resvg (`nsh:website/docs/canvas.md:320`). `data:` URIs are not capability-gated (`nsh:crates/nsh-core/src/access.rs:2233-2238`).

**Conclusion.** Line, area, bars, a dashed line and text labels all render natively on the three desktop platforms through `nsh/base/plot`. A Canvas `draw` function can draw whatever Plot does not cover, such as a fixed-size sparkline. Box-only Views (bars as Views, lines dropped) are not needed. The last fallback is the Data table of the Expand panel (ADR-053 D1).

## 2. Transcript integration (question 2)

**Current shape.**

- `ConversationItem` is a closed union of six kinds (`examples/desktop-bot-app/src/host/conversation/view.ts:37-43`).
- Keys are `e<seq>` for input, reply and clear (`view.ts:112-114`), `t<turnId>` for working and ended, and `q<questionId>` (`view.ts:123-135`).
- `seq` is an `AUTOINCREMENT` column, so keys never collide across kinds (`src/host/store/store.ts:10`).
- Rows sort by a float anchor. Entries sit at their own `seq`. A Turn's status row (working or ended) sits at its input `seq + 0.5`, through `after(seq) = seq + 0.5` (`view.ts:117`, `:123`, `:128`). A question sits at `after(seq) + 0.25`, that is `seq + 0.75` (`view.ts:134`). The reply is a later entry with its own integer `seq`.
- No item carries a revision today. A change arrives as the same key with new fields.
- The Host returns the whole snapshot on every `k8.view` (`src/host/conversation/service.ts:61-90`). A payload-free state hint tells the UI to read it again (`src/host/supervise.ts:37-39`, `src/main/state-hint.ts:9-17`).

**nsh-app List** (`nsh-app/src/features/conversation/Transcript.tsx:209-230`):

- `keyExtractor={(item) => item.key}`;
- `estimatedItemSize={64}`;
- `alignment="bottom"`, `initialScrollAtEnd`;
- `maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 48 }}`.

Each cell mounts an `Each` keyed `${key}:${kind}` (`:226`). A rev replacement keeps the key and the kind, so the row keeps its instance and gets the new item. Local state in a row is lost when the cell recycles. `QuestionRow` keeps its draft answer in a row-local signal (`Transcript.tsx:105-106`). That is exactly the pattern #2552 rules out for widgets.

**NSH List semantics.**

- Unmeasured rows assume `estimatedItemSize` (default 50); rows are measured as they render (`nsh:website/docs/lists.md:141`).
- In TSX, a list matches rows by `keyExtractor` and keeps a row's cell and measured size while its key stays (`lists.md:147-149`).
- A changed item must be a new object (`lists.md:152`).
- Rows inserted above the visible rows never move them (`lists.md:149`, `:502`).
- A row that changes height while entirely above the viewport makes the list scroll by the same delta, so the visible content stays put. A row inside the viewport that changes height is not anchored. See `nsh:crates/nsh-core/src/core/list.rs:1558-1581` (`measured`, `before_viewport_changed`) and the test at `:2283-2292`, where row 0 above the viewport anchors by +30 and row 30 in view anchors by 0.

**Consequences for widgets.**

- A widget is one more `ConversationItem` kind with key `w<widgetId>`. The `w` prefix keeps it disjoint from `e`, `t` and `q`.
- `rev` is an integer stamped by the Host. A newer rev arrives as a new item object under the same key, and the List replaces it in place.
- A widget above the viewport may change height without moving the reader. One in view pushes the rows below it. A rev replacement or a state change moves the reading position whenever the row height changes. So each component keeps one total height in every state: the notice line is reserved in every state (blank when there is no notice), and `loading` takes the body height of `ready`. Acceptance compares the card's and the next row's Y position before and after an in-view state change in a real NSH List. The ADR states this as a restriction (ADR-053 §3).
- `estimatedItemSize` stays one number per list (`nsh:crates/nsh-js/src/list.rs:721`; there is no per-item size prop). 64 stays. Widgets are taller, but a wrong estimate only affects the scroll bar and jumps to far rows before measurement.
- A widget's sort anchor is its Turn's input `seq + 0.625`: after the Turn's status row (`+0.5`), before its question (`+0.75`) and before its reply (a later `seq`). While the Turn works, the order is input, working row, widgets. Once it has replied, the order is input, widgets, reply. Several widgets of one Turn keep the order of their `widgetId`.
- Some Turns have no input entry. The Turn K8 starts after an answer has id `hash(['answer', questionId])` (`packages/bot-collaboration/src/rules/commands.ts:309-311`), and delegated Turns are not recorded through `recordInput` either; their working row falls back to `Number.MAX_SAFE_INTEGER` (`view.ts:128`). So the widget record fixes its anchor base when the first rev is written and never recomputes it: the input `seq` when there is one, otherwise the Bot's highest entry `seq` at that moment.
- Draft state (form values, choice selection, a pending action key) lives in `nsh-app/src/store.ts`, keyed by `widgetId`. This follows `pendingClears`, which keeps an action id per Bot until the Host confirms it (`store.ts:278-290`).

## 3. Spec home (question 3)

| Option | API surface | Consumers | Boundary fit |
|---|---|---|---|
| `@byok-sdk/ui-runtime` | Public and published. Golden `api-surface/ui-runtime.d.ts`, exact `budgetBytes: 625485` (`api-surface/entries.json:3011-3015`). Every spec type grows the budget, and later spec changes become semver changes of an SDK package. | The desktop Host and nsh-app only. | ADR-052 D3 runs ui-runtime only in the Node Host and lets TSX import its types only (ADR-052 §3 table, row 4). ADR-052 §4 keeps desktop UI material out of `packages/*`. |
| New package `packages/widget-spec` | A new public package, a release-graph entry, version authority and an api-surface golden. | Same single consumer. The Electron renderer is deleted at the #2462 cutover. A gpui-kit renderer exists only as the ADR-052 D1 fallback. | Fails the rule that a shared package needs a second independently released consumer. |
| **Desktop app `examples/desktop-bot-app/src/widgets/`** | None. The example is private. | The Host validates. nsh-app and the Electron renderer import types with `import type`, the way nsh-app already imports Host types (`nsh-app/src/store.ts:4-7`). | Keeps the Host/UI split of ADR-052 D3. QuickJS loads no validator code. |

The desktop app wins. The validator runs only in the Host. The Host writes its parameter checks by hand today (`src/host/conversation/service.ts:15-19`, `src/host/activity/domain.ts:14-16`). For a 24-component discriminated union (13 base, 11 finance; section 6), a zod schema is better, because it is one source for both the validator and the JSON Schema of the tool's advertised input (`z.toJSONSchema`). zod `^4.6.6` is already in the workspace (`packages/client/package.json:120`) and already in the Host bundle through `@byok-sdk/client`. The desktop app would list it directly; it has no `zod` entry today.

The renderer-agnostic rule means the spec names no NSH type, class or Plot prop. Semantic `variant` values are mapped to tokens in `nsh-app/src/ui`.

## 4. Bridge contract (question 4)

`bridge-contract.json` is generated from `src/bridge/domains/*.ts` through `buildBridgeContract()` (`src/bridge/protocol.ts:120-139`, `scripts/generate-bridge-contract.mjs:4-20`). The drift gate is `src/bridge/bridge.test.ts:588-598`. The file lists method names only:

- `schemaVersion: 2`, `bridgeVersion: 2` (`bridge-contract.json:2-3`);
- `k8.view` and `k8.answer` under both `rendererMethods` and `hostMethods` (`:13`, `:19`, `:46`, `:52`).

**The widget item kind is not a contract-file change.** It is a type change in `view.ts` (the union) and nothing else. `k8.view`'s result type already points at that union through `ConversationSnapshot` (`src/bridge/domains/k8.ts:12`).

**Today's interaction path.**

- `k8.answer {questionId, answer} → null` carries no client key (`k8.ts:21`).
- The Host passes it to K8 (`service.ts:137-142`).
- K8 dedupes by `questionId`. The same answer again is a no-op, a different answer throws `Answer identity conflict`, an unknown question throws (`packages/bot-collaboration/src/rules/commands.ts:297-311`).
- `k8.send` and `k8.clear` already carry a client `actionId` that is reused on retry (`k8.ts:16-18`). The Host store dedupes a send by that id before K8 sees it (`src/host/k8/conversation.ts:112-118`).
- A send while the Bot's Turn is still open is not refused; it is queued input. The desktop Host builds K8 without a coalescing policy (`src/host/k8/conversation.ts:73-82`), and without one each input becomes its own queued Turn (`packages/bot-collaboration/src/rules/coalesce.ts:131`). Coalescing several inputs into one Turn is an opt-in K8 policy that the desktop Host does not enable.
- K8 identifies an input by its actionId and botId, so it cannot enforce "once per `(widgetId, action)`". The Host does: it writes the `(widgetId, action) → actionKey` binding into the widget record and the input entry in one `store.sqlite` transaction before `bot.input`, and refuses a different key for a bound pair (ADR-053 D4).

**Change.** One method, `k8.act`, replaces `k8.answer` in `K8Methods` and in `K8_DOMAIN.renderer`. The JSON diff is one name in `rendererMethods` and one in `hostMethods`. The full shape is in ADR-053 D4. Both renderers call `k8.answer` today (`nsh-app/src/store.ts:299-301`, `src/renderer/conversation/transcript.tsx:19`). Both move to `k8.act` in the PR that deletes `k8.answer`.

**Versions.**

- `schemaVersion` versions the file's shape. It went 1 → 2 when #2465 added the `shellToHostMethods` key.
- Renaming one method name changes neither key, so `schemaVersion` stays 2.
- `bridgeVersion` (`BRIDGE_VERSION = 2`, `src/bridge/protocol.ts:22`) goes to 3. FORKING.md requires raising it whenever the bridge changes, so that a shell and a Host of different versions refuse each other (`examples/desktop-bot-app/FORKING.md:67`). With equal versions, an old Host and a new shell pass `hello` and fail only at the first `k8.act`; an NSH dev run can also reuse an older Host bundle. #2557 bumps `BRIDGE_VERSION`, the Rust `EXPECTED_BRIDGE_VERSION` (`native/byok-shell/src/contract.rs:15`) and the version fixtures together.

## 5. Host resolution (question 5)

### 5.1 Declaring `render_widget` for every engine

The desktop Host configures no MCP toolset today (no `toolset`/`mcpServers` reference under `examples/desktop-bot-app/src`). The SDK has one documented mechanism for a host-integrated tool, "Task-scoped host MCP toolsets" (`docs/spec.md:2715-2734`):

- `DaemonConfig.mcpToolsets` names stdio servers by toolset id (`packages/client/src/daemon/create-daemon.ts:355`).
- An offer names ids in `requiredToolsets` (`packages/server/src/types.ts:159`). The embedded server forwards it (`packages/server/src/index.ts:616`).
- The daemon resolves the ids before claim (`packages/client/src/daemon/task-runner/offer-admission.ts:168-174`) and mounts the servers for the adapter (`task-runner/offer-runtime.ts:135-163`).

Every adapter advertises `mcpToolsets: true`: claude, codex, pi, antigravity, opencode, dsh, grok (`packages/client/src/adapters/*/*-capabilities.ts`, for example `claude/claude-capabilities.ts:13`, `grok/grok-capabilities.ts:12`). The daemon then advertises `toolset-selection` (`packages/client/src/daemon/create-daemon/support.ts:189-191`). One toolset therefore reaches every engine with no per-adapter code. An engine without `mcpToolsets` is declined at admission, with no tool-less fallback (`docs/spec.md:2733-2734`). Antigravity refuses only entries with `env` or `headers` (`adapters/antigravity/agy-capabilities.ts:9-18`), and a desktop toolset needs neither.

K8 lets a Bot execution name only toolsets the Host declared read-only. That is `BotCollaborationHostOptions.readOnlyToolsets`, enforced by `admitBotToolsets` (`packages/bot-collaboration/src/host.ts:63-64`, `:265-267`; `rules/team.ts:13-18`). `render_widget` writes only the Host's own transcript and reaches no external system, so it meets that contract.

### 5.2 Binding a call to its task (the pressure point)

The parent requires an invalid spec to fail closed *with an error to the model*. So the tool's answer must come from the validator, synchronously. It also must know which task (Turn and Bot) the call belongs to, to resolve `snapshotRef` and to place the widget.

A host toolset server is a child process that the runtime starts. It learns its task only through the task-context lane: the daemon appends a context file, the child exchanges it for a short-lived task assertion through `requestTaskAssertion`, and the Host verifies it (`docs/spec.md:2575-2618`; `packages/client/src/daemon/task-runner/mcp-contexts.ts:116-175`). The daemon mints a nonce only when the deployment declares `host-mcp-task-context` (`docs/spec.md:2609-2618`). The embedded `@byok-sdk/server` builds its declaration with `capabilityDeclarationForPorts(ports)` (`packages/server/src/index.ts:455`). That function never includes `host-mcp-task-context` (`packages/cloud/src/capabilities.ts:191-196`). Cloud can declare it (`includeHostMcpTaskContext`, `capabilities.ts:149`, `:222-223`) and ships the verification (`packages/cloud/src/auth/device-assertion.ts:95`). So in the desktop Host today a widget child would get no nonce, and `requestTaskAssertion` would refuse with `context_token_invalid` (`docs/spec.md:2615-2618`).

The declaration alone is not enough. The desktop daemon config sets no `deviceAssertion.audiences` (`examples/desktop-bot-app/src/host/compose.ts:147-163`). Without it the task-context capability is false (`packages/client/src/daemon/create-daemon/presence.ts:32-36`), `task_assertion.issue` refuses with `assertion_disabled` (`create-daemon/control-methods.ts:565-570`), and the child's context file does not exist, so `requestTaskAssertion` returns `context_token_invalid` (`packages/client/src/daemon/assertion-client.ts:199-203`). The fix is one fixed audience constant, `byok-desktop-widgets`, used in three places: the only entry of the Host's `deviceAssertion.audiences`, the child's `requestTaskAssertion` call, and the Host's verification. A missing context still makes the child refuse.

Verification is per call. Every `tools/call` and every retry takes a fresh assertion with a fresh JTI, and the Host's own cancel or End commit is the point after which no new call is admitted (`docs/spec.md:2590-2595`). The SDK verifier proves only that the claims are authentic and spent once. Whether the task, AgentRef and toolset belong to a still-authorized execution is the host's decision (`docs/spec.md:2597-2607`). #2559 exposes one verification entry that proves both, and #2554 consumes only that entry.

| Path | What changes | Cost |
|---|---|---|
| **A. Host toolset plus the task-context lane** | `@byok-sdk/server` gains an opt-in to declare `host-mcp-task-context` and to verify a task assertion with the composition cloud already ships. The desktop Host adds the `render_widget` toolset: the Host binary in an argv mode as the stdio server, a loopback route that verifies the assertion and answers. | A public `packages/server` change (api-surface golden and budget) on an authentication path. The widget semantics stay in the desktop app. Any embedded host gains the lane. |
| B. SDK-reserved helper on the `submit_result` model | A fifth reserved server in `packages/client/src/sdk-reserved-mcp.ts:30-48`, a helper bin like `bin/agent-result-mcp-server.ts:39-67` that forwards raw arguments over the daemon's control socket, and a `DaemonConfig` port through which the Host validates and resolves. | Needs no capability, because the daemon-local token is enough. But it puts a desktop product tool into the SDK's reserved protocol set, grows the `@byok-sdk/client` surface (`DaemonConfig`, the reserved-name tuple) and adds a second way to declare host tools next to the documented one. |
| C. Host toolset without binding | The child validates locally and the Host projects from the observed `tool_use`. | Cannot resolve `snapshotRef` synchronously. The Host must validate again at projection because a runtime-reported `tool_use` is not proof the child saw it. Rejected. |

The research recommends path A. It reuses the lane the SDK documents for exactly this case and keeps the widget catalog out of `packages/*`. It touches assertion verification, so it went to the owner. The owner chose path A on 2026-11-27 ([decision record](https://github.com/Ancienttwo/byok-sdk/issues/2553#issuecomment-7219557886)). The `@byok-sdk/server` slice is its own High-tier child, [#2559](https://github.com/Ancienttwo/byok-sdk/issues/2559), and it blocks #2554. The audience setting and the single verification entry belong to it.

### 5.3 Where `snapshotRef` resolves

**The model cannot fill the mock's `{ turnId, toolCallId }`.**

- The model never sees a K8 `turnId`. It is a Host-side id (`src/host/conversation/service.ts:72`).
- `toolCallId` is optional on both `tool_use` and `tool_result` (`packages/protocol/src/agent-event.ts:86`, `:97`).
- Every bundled adapter sets it today: claude (`adapters/claude/projection.ts:214`, `:300`), codex (`codex/projection.ts:283`, `:300`), pi (`pi/events.ts:147`, `:154-161`), dsh (`dsh/projection.ts:98`, `:108`) and opencode (`opencode/projection.ts:55`, `:66`) in their own projections, grok and antigravity through the shared `adapters/acp-turn-buffer.ts:45-56`. So the Host can pair a `tool_use` with its `tool_result`.
- The id is runtime metadata, though. No engine contract puts it in front of the model as something to copy.

**What the model can name** is the tool it called and the arguments it passed. v1 shape (ADR-053 D5; the owner accepted it as O2):

```ts
snapshotRef: { server: string; tool: string; input: Record<string, unknown>; pointer?: string }
```

**The adapters project MCP tool events differently**, so the resolver needs one canonical observation:

1. **Identity.** Both events carry `mcp: {server, tool}`, and `server` is a server of the task's frozen `requiredToolsets`. It is the adapter's configured identity, not the model-visible tool name.
2. **Arguments.** `tool_use.input` is the raw MCP arguments object.
3. **Success.** `tool_result.isError !== true` and protocol-level success.
4. **Payload.** `tool_result.output` is the MCP `CallToolResult` `{ content, structuredContent? }`. Take `structuredContent` when present. Otherwise there must be exactly one `text` content item, parsed as JSON.

What each adapter emits today:

| Adapter | Identity | Arguments | Result | Canonical? |
|---|---|---|---|---|
| claude | yes (`claude/projection.ts:213-214`) | raw `block.input` | `{ content }` (`:294-302`) | yes |
| antigravity | yes (`antigravity/projection.ts:58-59`) | mapped by `toolInput` | `{ content, exitCode? }` (`acp-turn-buffer.ts:63`) | to verify |
| pi | yes (`pi/events.ts:146-147`) | raw `msg.args` | `{ result }` (`pi/events.ts:154-161`); `structuredContent` re-serialized as an extra text block (`pi/mcp-tools.ts:96-97`) | no |
| codex | yes (`codex/projection.ts:278-280`) | nested `{ server, tool, arguments }` (`:271-276`) | `{ result, error, status }` (`:296-297`) | no |
| grok | no (`grok/projection.ts:78-80` passes no `mcp`) | | | no |
| dsh | no (`dsh/projection.ts:92-110`) | | | no |
| opencode | no (`opencode/projection.ts:51-68`) | | | no |

The projection is owned by the adapters in `packages/client`. A Host that decoded each adapter's shape would become a second projection authority. Bringing pi, codex, grok, dsh and opencode to the canonical shape, and checking antigravity, is a new SDK adapter child. It is not part of #2554 or #2559, and it must check the other consumers of those fields. Until it lands, the resolver accepts only canonical events and answers `snapshot_ref_unavailable` for the rest. Finance widgets therefore fail closed on those engines. Base widgets have no `snapshotRef` and are unaffected.

The Host resolves a ref inside the same task:

1. Take the canonical `tool_use` whose identity is `{server, tool}` and whose arguments deep-equal `input`.
2. There must be exactly one. Zero is `snapshot_ref_unresolved`; more than one is `snapshot_ref_ambiguous`. Two calls with identical arguments in one task are always ambiguous; #2554 adds a golden fixture for that case.
3. Pair it with its `tool_result` by `toolCallId`. A missing id, a failed result or a spilled output is `snapshot_ref_unavailable`.
4. Apply `pointer` (RFC 6901, root by default) to the decoded payload, then validate against the component's snapshot schema. Any failure is `snapshot_invalid`. The snapshot fields are copied unchanged.

A possible follow-up, not a v1 decision: a compatibility test in which a Host-controlled data tool puts a Host-issued handle in its model-visible result, to see whether each engine keeps it and can select the second of two same-argument results.

Only host toolset (MCP) results qualify, so figures come only from Host-declared data tools, never from a native tool such as a shell command.

**The record.** The SDK already keeps each task's events. `server.tasks.activity(taskId)` returns the retained activity tail (`packages/server/src/index.ts:263-269`). The Host's activity cards already read it (`src/host/activity/domain.ts:64`). Its bounds are 1000 entries and 4 MiB, kept 10 minutes after the task ends (`packages/cloud/src/activity.ts:8-10`). An event above the inline limit is replaced by a spill preview (`packages/client/src/daemon/event-spill.ts:238`). The limit defaults to 64 KiB (`event-spill.ts:15`), capped by the server's activity budget (`packages/client/src/daemon/task-runner.ts:663`), and it measures the whole serialized event, wrappers and metadata included (`event-spill.ts:231-238`). A data-tool result whose event exceeds it can never be a snapshot source. This is part of the data-tool contract (O4).

**Ordering.** The daemon sends progress in batches flushed every 250 ms (`packages/client/src/daemon/progress-batcher.ts:65`). The runtime may call `render_widget` before the data tool's `tool_result` reaches the server. So the Host waits on `server.tasks.events(taskId)` for the matching pair, bounded at 5 s, before it answers `snapshot_ref_unresolved`. A first miss is not final. Commits in the instance wake that feed (`packages/server/src/index.ts:275-280`).

`render_widget` runs inside the Turn that called the data tool, so the result is normally still retained when it resolves. Retention is bounded even while the task runs: the store evicts the oldest entries at the count and byte caps and moves the tail's `floor` (`packages/server/src/stores/sqlite/activity.ts:204-212`). If one of two equal calls was evicted, the other would look unique. So once a task's tail has evicted anything, the resolver cannot prove uniqueness and answers `snapshot_ref_unavailable`; the model fetches again and renders in a fresh task. The Host therefore adds no tool-result table: it resolves from that one source. It copies only the validated snapshot into the widget record, which is the authority for the widget item (Host store, one row per `widgetId` with its current `rev`). The tail expires 10 minutes after the task, and the widget must outlive it.

A reference to an earlier Turn's result would read a tail that may already be gone. v1 resolves within the calling task only (O3, accepted by the owner).

### 5.4 Size limits and error codes

The precedent is `submit_result`. A rejection is a tool *result* with `isError: true` and a bounded issue list, so the model can correct itself. A transport or authentication fault is a JSON-RPC error (`packages/client/src/bin/agent-result-mcp-server.ts:39-67`). Its rejection body is `{ error, reason, issues, truncated }` with issues `{ pointer, keyword, message }` (`agent-result-mcp-server.ts:60-66`, `packages/client/src/daemon/control-protocol.ts:603-617`), and its outcome ceiling is 64 KiB (`docs/spec.md:4262`). ADR-053 D6 adopts that body and fixes the values and codes.

## 6. Spec v1 (question 6)

### 6.1 The export and how it was read

`_ops/widget-mock/artifact/` (ignored) holds three files: `chat-widget-spec-v1-bundle.html`, `spec-v1-page.html` and `widget-renderer-page.html`. Each is a self-unpacking page: a `__bundler/manifest` script carries base64, optionally gzipped, resources, and a `__bundler/template` script carries the page. The decoder used here, `decode_bundle.py`, is not part of the export; it came from the orchestrator's working directory, which also holds a copy of the three files. All three copies are byte-identical to the export (`cmp`). Decoding shows:

- The bundle contains exactly the two other pages, byte-identical to them (`cmp`).
- In each page, the app code is the template's `<script type="text/x-dc">`. The other resources are React, ReactDOM and the page runtime.
- The spec page embeds the renderer page. The template logic and the `<script type="text/x-dc">` code are the same in both copies; the differences are serialization. The standalone page writes camelCase attributes in the runtime's `sc-camel-*` form (`sc-camel-on-click` for `onClick`, `sc-camel-view-box` for the SVG `viewBox`, `sc-camel-tab-index` for `tabIndex`). It loads the runtime from its bundled resource id instead of `./support.js`. It serializes the doctype, the `<html>`/`<head>`/`<body>` wrapper and the `data-props` quoting differently.

The pages were read as data. Nothing was executed or opened in a browser, so every outcome below is a static trace of the page code.

**Spec page constructs.** `LIMITS`; `BASE` (13 names) and `FINANCE` (11); mock data tools on server `findata`, registered with `setResult` into `TOOL_RESULTS` and keyed by `keyOf` (server, tool and canonical JSON of the input); `TURNS`, 7 turns declaring w01–w31, each widget as `{ args, host }`; `validateArgs`, `checkStrings`, `checkCounts`, `validateSnapshot`, `resolve`, `finish`; `buildInitial`, which produces the transcript and the fixture report; `liveStep`, the `replaces` demo; `FIXTURE_DOC`; `TYPES`, the TypeScript of the spec as a string; and `QUESTIONS`, 18 open questions.

**Renderer page constructs.** `FIN` (11 finance builders) and `BASEB` (12 base builders, no `tabs`); `Component.build`, which has a `tabs` branch; `renderVals`; `linkVm` with `LINK_ALLOWLIST`; `actionKey`; the `METRICS` dictionary (11 ids, each with a kind); `UNIT_MULT`.

### 6.2 What the trace shows

- **Envelope.** `TYPES.SnapshotRef` is `{ server, tool, input, pointer? }`, the shape the owner accepted as O2. `ArgsCommon` adds optional `specVersion` and `replaces`. The host item adds `specVersion`, `page` and, on `UnsupportedItem`, `requestedSpecVersion`. `RenderWidgetResult` is `{ ok, id, rev }` or `{ ok: false, error, detail }`.
- **Scripted and derived states.** w06 `degraded`, w10 `loading` and w29 `unavailable` are literal `TURNS[].host.state` values, and their notices are literal `host.notice` strings. `resolve` copies them, and for `loading` and `unavailable` it skips the pointer and the shape check. `source` is scripted the same way through `src(call, date)`. `resolve` derives `partial` (a `table` with `total > rows.length`, which also writes `page`), `empty` (an empty `list` or `table`; this check runs after the `partial` one, so an empty table with a positive `total` ends up `empty` with `page` still set), `failed` (a pointer miss or a failed `validateSnapshot`) and `upgrade_required` (an unknown component or `specVersion > 1`). Nulls in w08 and w09 leave them `ready`.
- **Counts.** 31 declared widgets. `validateArgs` rejects w23 with `JSON depth 9 > 8`. The message carries no location; a static trace of `depth()` puts the first level-9 node at `/props/tabs/0/blocks/0/props/rows/0`, and `buildInitial` leaves rejected entries out of `FIXTURE_DOC.widgets`. So 30 `{ args, item }` pairs are exported: 21 `ready`, one each of `degraded`, `loading`, `empty`, `partial` and `unavailable`, and two each of `upgrade_required` and `failed`. `FIXTURE_DOC` adds two `liveUpdate` revisions (w05 and w22) and one `rejected` case (`replaces: 'w99'`).
- **Cross-turn references.** `buildInitial` accumulates `called` over the whole conversation. w28 points at turn 2's `get_daily_bars` call. It is never resolved only because the `specVersion` check comes first.
- **Limits.** Every `LIMITS` value equals ADR-053 D6. Enforcement is selective. The 8-per-turn limit is only reported. The 250-point cap is checked on `price_chart.points` and `price_trend.bars` only. The option cap applies to `choice` but not to select options. `checkStrings` caps strings by key name, so `description`, `detail`, `body`, string values in `key_value` and `url` are unchecked.
- **Failed items in the renderer.** `renderVals` tries to build `failed` items. w30 keeps its snapshot; `FIN.financial_trend` maps the `"n/a"` revenue to null and builds, so the card shows the fallback table. w31 has a null snapshot; `FIN.statement_chart` throws, `renderVals` catches it, and the card shows the no-data message with no table. The chart and its table come from one builder, so a drawing error loses both.
- **Tabs.** `renderVals` computes `known` from `FIN` and `BASEB`. `BASEB` has no `tabs`, so a tabs item would show the unsupported card, and the `tabs` branch in `build` is never reached.
- **Card shell.** The template mounts the notice line only when `hasNotice` is true, the Expand button only when `canExpand` (a table exists, the component is known and the state is not `loading`), the Chart tab only for chart blocks, and the source footer only when `source` exists. ADR-053 D2's reserved notice line and D1's Data tab are requirements on the product renderer. The mock does not implement them.
- **Formatting.** `FIN.relative_trend` uses each series' first numeric value as its base. The `price_trend` Data table lists only the first two moving averages (`mas.slice(0, 2)`). `f.kind` treats an unknown metric id as an amount: it scales the value by `unit` and shows the raw id as the label.
- **Links.** `linkVm` has four refusal branches: invalid URL (`new URL` throws), not https, scheme not allowed, origin not on the allowlist. w12 exercises the last three; no fixture has an invalid URL. The product predicate `parseAllowedExternalUrl` returns only allowed or refused (`nsh-app/src/links.ts:10-22`), and `brand.externalOrigins` is empty by default (`examples/desktop-bot-app/brand.config.ts:35`).
- **Actions.** `emitAction` sends `{ widgetId, actionId, actionKey, values }`. `actionKey` builds `s = widgetId|rev|actionId|canon(values)` and returns `'ak_' + fnv(s) + fnv('#' + s).slice(0, 4)`: an FNV hash of `s` plus the first four hex characters of a second FNV hash of `'#' + s`. `BASEB.choice` sends `{ choice }` or `{ choices }` in option order. `BASEB.form` sends every toggle as a boolean and a select only once it has a value. `BASEB.confirm_action` always asks first and sends `{}`.

### 6.3 Where it lands

ADR-053 D7 is the spec v1. It holds the full types (envelope, all 24 components, form fields, table rows, action values, snapshots with alignment, nullability, units and caps), the producer of each state, the interaction rules, the limit check, the rulings on all 18 questions and the fixture inventory with each fixture's artifact and v1 outcome. Where the mock disagrees with D3, D5 and D6, the ADR keeps its own rules:

- An unknown component, a newer `specVersion`, a pointer miss, a failed shape check and a missing or failed data-tool result are tool rejections. None of them is written as an item.
- `failed` and `upgrade_required` are renderer projections.
- `loading` and `unavailable` have no producer in v1.

Under those rules the 31 inputs give 24 items and 7 rejections. `replaces` is recorded with a recommendation and stays an owner decision (O5).

## 7. Security (question 7)

| Threat | Where it could enter | What stops it |
|---|---|---|
| Secret input (I1) | A `form` field | A type enum cannot stop a plain text field labelled "API key"; the value would reach the Bot through the K8 send (`src/host/k8/conversation.ts:112-118`). So a model-defined `form` carries only predefined-choice fields (`select`, `toggle`), and its submitted values must be listed options. Free-entry fields (`text`, `number`, `date`) and their labels come only from Host-owned, non-secret form definitions that the model references by id; v1 defines none. Credentials stay in the Keys flow. This narrows the handoff's field list (`text \| number \| select \| toggle \| date`). nsh-app's `ui/Input` `masked` variant stays reachable only from the keys screens (ADR-052 D2, Plan A). |
| Non-allowlisted link | A link prop, or a link inside `text` markdown | A check on press alone would still leave a focusable control for a refused URL. So the shared predicate `parseAllowedExternalUrl` (`https:` and an origin in `brand.externalOrigins`, `nsh-app/src/links.ts:10-22`) runs before a link control is built: an allowed `{label, url}` becomes `LinkText` whose press goes to `openAllowedExternalUrl` (`links.ts:28-38`); a refused one is plain text. The `text` component passes `links: false` to `TextView` (`nsh:website/elements/text-view.md:650`), so markdown never builds a link control. The allowlist is empty by default (`brand.config.ts:16`). `nsh.json` grants `openUrl` for `https` only (`nsh-app/nsh.json:9-11`). |
| Script | Any string | QuickJS evaluates nothing from data. The catalog is fixed code that switches on `component` (#2552). The spec has no expression, template or code member. |
| Markup and images | `text` markdown, or any image-like prop | `TextView` reads raw HTML and images by default: `html: true` and `images: true` (`nsh:website/elements/text-view.md:648`, `:651`). Markdown images become `Inline::Image` with the model's `src` (`nsh:crates/nsh-base/src/text_view/markdown/mod.rs:930-935`). A `data:image/svg+xml` source is not capability-gated (`nsh:crates/nsh-core/src/access.rs:2233-2238`) and would be rasterized by resvg inside the process that holds spawn and custody. So the spec has no image member. The catalog's `text` renderer passes `options={{ html: false, images: false, links: false }}`, which shows HTML as text, images as their alt text and links as text. The Host does not parse markdown. A second markdown parser would be a shadow parser. |
| Colours, fonts and styles | Any prop | The spec carries only `variant` (`default \| muted \| positive \| negative \| warning`), `size` and a layout hint (`handoff.md`, Hard rules). Literals are rejected by the schema. |

Pre-existing, not changed here: the conversation `MarkdownView` renders Bot replies with `TextView`'s default `html` and `images` (`nsh-app/src/ui/MarkdownView.tsx:24-39`). A reply can carry a `data:` image today. ADR-052 D2 accepted the parser attack surface. Whether replies should also turn the two options off is a separate decision for the NSH UI owner.

## 8. Order against the #2462 Electron cutover

The cutover PR deletes `src/main/**`, `src/preload/**` and `src/renderer/**`. It waits for four conditions: #2458 PASS, #2461 S6 evidence, three-OS Mixed release CI and #2479 closed. Until then no desktop release artifact is produced (#2462 body, "Cutover PR"). The desktop CI job packages Electron for its runner and smoke-checks it, and nothing is uploaded (`.github/workflows/ci.yml:2416-2420`); the throwaway certificate is a Windows-only signing pass (`:2456-2469`). The widget children do not need to wait for it.

- **#2554 touches Electron.** The Electron `Row` switches on `item.kind` with no default (`src/renderer/conversation/transcript.tsx:38-55`) and imports the Host union directly (`:2`). The root tsconfig is `strict` without `noImplicitReturns` (`tsconfig.json:9`), so a new `widget` kind compiles and renders *nothing*. That is a silent drop, which #2552 forbids. #2554 adds one `case 'widget'` that renders the explicit unsupported text, the same meaning as the NSH `upgrade_required` card. The cutover deletes it with the rest of `src/renderer/**`.
- **#2557 needs no stub**, but it migrates one Electron call. Deleting `k8.answer` breaks the Electron `QuestionCard`, which calls it (`transcript.tsx:19`). #2557 changes that call to `k8.act` in the same PR. Electron never sends a widget action, because it shows no widget controls.
- The merge order is 2553, 2559, 2554, 2557, 2555, 2556; #2559 came out of O1 and blocks #2554. A cutover that lands before #2554 or #2557 only removes their Electron lines.

## 9. Owner questions and decisions

The owner decided O1–O4 on 2026-11-27 ([decision record](https://github.com/Ancienttwo/byok-sdk/issues/2553#issuecomment-7219557886)).

1. **O1, task binding (decided: path A).** `@byok-sdk/server` gets an explicit switch that declares `host-mcp-task-context` and verifies task assertions with the existing cloud verifier. The widget toolset child proves its task to the Host over loopback. The slice is [#2559](https://github.com/Ancienttwo/byok-sdk/issues/2559), which blocks #2554.
2. **O2, `snapshotRef` shape (accepted).** `{server, tool, input, pointer?}` replaces the mock's `{turnId, toolCallId}` (section 5.3).
3. **O3, cross-Turn references (accepted).** v1 resolves a `snapshotRef` only inside the calling task.
4. **O4, data-tool output contract (decided).** The downstream finance data tools will be adapted to return snapshot-shaped JSON under the 64 KiB inline limit. The Host copies and never maps.
5. **O5 (open, owner decision only), updating a widget in place.** The artifact has been compared. It defines `replaces` and shows it in `resolve`, `liveStep` and `FIXTURE_DOC.rejected` (section 6.2). ADR-053 §5 records that behavior and recommends adopting `replaces` for model-initiated revisions, without a Host-side refresh. Only the owner's decision is pending.
6. **Q6 (answered).** Section 6 traces the artifact. ADR-053 D7 holds the spec v1.
