---
schemaVersion: archcontext.adr/v1
title: Desktop Host Bridge Domains for Connect Apps, Usage, and Origin-Scoped Permission Rules
decidedAt: 2026-12-07
appliesTo:
  - capability.sdk.sdk-root
  - module.sdk.ui-runtime
  - module.sdk.protocol
---

# ADR-065: Desktop Host Bridge Domains — Connect Apps, Usage, and Permission Rules

> **Origin & Tracking**: [#2692](https://github.com/Ancienttwo/byok-sdk/issues/2692) (deferred bridge domains from [#2551](https://github.com/Ancienttwo/byok-sdk/issues/2551), including the 2026-12-07 AiphaBee requirements comment); follows [#2707](https://github.com/Ancienttwo/byok-sdk/issues/2707).
> **Builds on**: [ADR-040](./ADR-040-byok-mcp-server-external-bot-beta.md) (Streamable HTTP MCP server & external caller keys), [ADR-043](./ADR-043-explicit-file-scope.md) (per-Bot file scopes), [ADR-045](./ADR-045-hosted-wire-e2ee.md) (hosted wire E2EE), [ADR-052](./ADR-052-desktop-native-ui-nsh-mixed.md) (NSH Mixed, S2 `bridge-contract.json`, `capabilities`, Scheme A credential lifecycle, https `openUrl`), [ADR-055](./ADR-055-nsh-badge-and-clipboard-capabilities.md) (`clipboard` & `notifications` capabilities), [ADR-056](./ADR-056-desktop-dynamic-reports.md) (Host extension points & public-app neutrality), [ADR-057](./ADR-057-bot-threads.md) (K8 threads & zero-migrator rule), [ADR-058](./ADR-058-external-effect-tools.md) (external-effect tools, `confirmable_action`, custody argv roles), [ADR-059](./ADR-059-watch-triggers.md) (optional Host capabilities & `watch.view`), and [ADR-060](./ADR-060-runtime-minimum-versions.md) (runtime minimum versions).
> **Decision record** (owner, 2026-12-07): O1–O6 in §7 are decided as recommended. Implementation follows the slices in §6. All current-state citations reference `origin/main` (`a610506d3`, SDK train `0.49.0`).
> **Out of Scope (Voice)**: Voice interaction controls are out of scope for this ADR (no current downstream requirement in #2692).

## 1. Context

`examples/desktop-bot-app` is both the public BYOK Bots desktop application and the upstream template for customized white-label product builds (`examples/desktop-bot-app/FORKING.md`, [ADR-056](./ADR-056-desktop-dynamic-reports.md) D1). Customized builds customize the app exclusively through `brand.config.ts`, Host composition extension points (such as ADR-056 D12 `reportExtensions`), and a product-owned Host directory (`src/host/<product>/`), guarded in CI against diffs to upstream UI, shell, or bridge files. When #2551 closed, four deferred UI/bridge domains were carried over to #2692: Connect apps, Usage & billing, Permission rules, and Voice. Voice remains deferred; the first three now block downstream adoption where a customized desktop app replaces an older standalone Local Agent.

An inventory of `origin/main@a610506d3` shows that the SDK already ships most of the underlying primitives, leaving targeted protocol/Host gaps rather than a need for parallel stacks:

1. **Bridge & Host composition (`examples/desktop-bot-app`)**:
   - The private shell-to-Host NDJSON bridge (`BRIDGE_VERSION = 22`, `examples/desktop-bot-app/src/bridge/protocol.ts:28`) composes eleven `BridgeDomain` modules (`board`, `bot`, `thread`, `routine`, `room`, `activity`, `settings`, `keys`, `shell`, `effects`, `watch`, `:72`) into a generated fail-closed allowlist `bridge-contract.json` (`schemaVersion: 3`, `:101-136`, `scripts/generate-bridge-contract.mjs`). `byok-shell` embeds that contract at compile time (ADR-052 D3).
   - Host composition (`composeHost`, `src/host/compose.ts:267-422`; `composeDomains`, `src/host/domains.ts:96-120`) already injects optional capabilities (`watches` at `compose.ts:60`, where `watch.view` returns `null` when absent — `src/bridge/domains/watch.ts:15`) and Host extension factories (`reportExtensions` at `compose.ts:66`, `src/host/reports/extensions.ts:109-117`).
   - NSH sandbox capabilities (`nsh-app/nsh.json:7-16`, `nsh-app/capabilities.expected.json`, ADR-052 D2 + ADR-055 D1) grant only `application`, `openUrl: { schemes: ["https"] }`, `notifications`, and `clipboard`; `network`, `fs`, `process`, `webview`, and `host` are permanently denied. External URLs pass through the single TSX gate `openAllowedExternalUrl` / `parseAllowedExternalUrl` (`nsh-app/src/links.ts:10-38`) checking `https:` + exact `brand.externalOrigins` (`brand.config.ts:10`).
   - `HostStore` is at `SCHEMA_VERSION = 12` (`src/host/store/store.ts:25`), and K8 local ledgers are at `K8_FORMAT = 8` (`packages/bot-collaboration/src/compaction.ts:30`); both refuse older formats without migrators (ADR-057 D9).

2. **Connect apps — current mechanisms and gaps**:
   - *Product account pairing*: Today `composeHost` pairs the daemon only with its own embedded loopback `@byok-sdk/server` (`compose.ts:396`, `started.pairEmbedded(server)`). There is no bridge slot or Host extension point for pairing the desktop app to a downstream product's cloud account (for example, so remote Web turns can reach the user's computer over a product-owned relay).
   - *Inbound MCP for outside apps*: Today `settings.toolsets` (`src/bridge/domains/settings.ts:30-33`) covers only outbound MCP servers that Bots consume (`DaemonConfig.mcpToolsets`). Yet the SDK already ships the exact inbound MCP transport primitives: `@byok-sdk/client/mcp-server` (`serveMcpOverStdio`, `packages/client/src/mcp-server/index.ts:259`), `@byok-sdk/client/mcp-server/http` (`createMcpHttpServer`, `packages/client/src/mcp-server/http.ts:73`, `docs/mcp-server-http.md`), and `@byok-sdk/server` `listenLoopback` (`packages/server/src/loopback.ts:18-47`, including `sameUidOnly` at `:35,67-103`). Furthermore, `examples/byok-mcp-server/src/{http,ledger}.ts` already proves the per-key `McpHttpServer` instance isolation, salted SHA-256 hash + `timingSafeEqual` verification, scope enforcement, and revocation-closes-transport pattern (ADR-040 §4, `docs/spec.md:7-32`). What is missing in `examples/desktop-bot-app` is the Host service, key/call-log storage, stdio thin proxy role, and bridge domain exposing inbound MCP management to the UI.

3. **Usage & billing — current mechanisms and gaps**:
   - *Runtime quota*: `@byok-sdk/client` already defines `RuntimeAccountUsage` and `RuntimeAccountUsageWindow` (`packages/client/src/runtime/runtime-reader-types.ts:42-81`) and implements `adapter.accountUsage(options)` via `createRuntimeReaders(...).accountUsage(...)` (`packages/client/src/runtime/runtime-readers.ts:166-178`) on `ClaudeAdapter`, `CodexAdapter`, `AgyAdapter`, and `GrokAdapter`, also exposed on the daemon control socket (`runtimes.usage`, `packages/client/src/daemon/create-daemon/control-methods.ts:81-88`). `examples/desktop-bot-app` already passes `adapters` in `HostContext` (`src/host/domains.ts:38`), but nothing calls `accountUsage` or bridges it to the UI.
   - *Product meter & billing*: There is no generic product-meter extension point and no billing link surface (beyond the `releasePageUrl` precedent in `brand.config.ts:12` and `nsh-app/src/links.ts:28`).
   - *Per-turn token usage to Host*: `AgentEventSchema` (`packages/protocol/src/agent-event.ts:126-140`) already models `usage` events (`inputTokens`, `cachedInputTokens`, `outputTokens`, `reasoningTokens`, `totalTokens`, `model`, `agentPath`). Pi emits one `usage` event per assistant `message_end` (`packages/client/src/adapters/pi/events.ts:78-103,207-208`), while Claude (`packages/client/src/adapters/claude/projection.ts:466-568`) and Codex (`packages/client/src/adapters/codex/projection.ts:173-219`) emit terminal turn-aggregate `usage` events. However, three gaps prevent a Host extension from pricing turns reliably:
     1. `TaskRunner`'s `observeTerminalUsage` (`packages/client/src/daemon/task-runner/support.ts:765-772`, `event-pump.ts:109-115`) overwrites `active.lastUsage`, discarding earlier model steps in multi-step tool-calling turns.
     2. `TerminalInferenceUsageSchema` (`packages/protocol/src/messages.ts:1451-1469`, assembled in `packages/client/src/daemon/task-runner/terminal-evidence.ts:20-44`) drops `cachedInputTokens` and per-step records.
     3. `Conversation.deliver` (`examples/desktop-bot-app/src/host/k8/conversation.ts:460-486`) does not read `ByokServer.tasks.deviceTerminal(taskId)` (`packages/server/src/index.ts:250`) or deliver per-turn token usage to any Host extension.

4. **Permission rules — current mechanisms and gaps**:
   - *Product-declared `hostReservedToolsets`*: `DaemonConfig.hostReservedToolsets` (`packages/client/src/daemon/create-daemon.ts:367`, `packages/client/src/types.ts:259-267`) supports stdio (with `env`, `approveTools`, `taskContext`) and Streamable HTTP (`url`, `headers`, `approveTools`) toolsets, frozen at daemon construction and enforced across all eight bundled adapters by per-task `McpLoopbackGateway` (`docs/spec.md:3251-3271,3376-3439`). Today `compose.ts:366` only populates `WIDGET_TOOLSET_ID` (`byok-desktop-widgets`), with no composition option for downstream product toolsets. `McpToolsetsController.view()` (`src/host/settings/domain.ts:217-236`) only projects user `mcpToolsets`, leaving reserved toolsets invisible to any rules view.
   - *Request-origin dimension*: K8 `Turn` (`packages/bot-collaboration/src/rules/turn.ts:25-67`), `coalesceKey` (`rules/coalesce.ts:68-70`), `outcomeSchema` (`rules/schema.ts:305-361`), `syncTurn` (`rules/sync.ts:175-295`), and `hostOffer` (`examples/desktop-bot-app/src/host/k8/conversation.ts:102-111`) have no `origin` dimension. Every Turn receives the same `readOnlyToolsets`, the same ADR-058 `confirmable_action` branches (`browser_run`, `desktop_run`, Cloudflare writes), and the same daemon `toolAuthorization` policy (`compose.ts:240`, `packages/client/src/tool-authorization.ts:158-160`).
   - *Unseen confirmations on remote turns*: If a cloud-origin turn proposes a `confirmable_action`, `applyTurnOutcome` (`packages/bot-collaboration/src/rules/outcome.ts:121-143`) inserts a `pending` card that sits unanswered for 24 hours; if a cloud-origin turn triggers the daemon's `auto` gate, `createAutoToolAuthorizationGate` (`packages/client/src/tool-authorization.ts:843-952`, `offer-launch.ts:695-708`) emits `task.await_approval` and blocks waiting on `activity.approve` in a local window nobody remote can see.

## 2. Decision

Add three new desktop bridge domains (`connect`, `usage`, `permissions`) backed by Host extension points in `examples/desktop-bot-app/src/host/compose.ts`, and make minimal, strictly-scoped extensions to `@byok-sdk/protocol`, `@byok-sdk/client`, and `@byok-sdk/bot-collaboration` so every capability builds on existing single-authority primitives rather than creating parallel mechanisms.

```text
  nsh-app (TSX UI, hardened QuickJS, capabilities unchanged: application + https openUrl + notifications + clipboard)
        │  call(method, params)  [bridge-contract.json, fail-closed allowlist]
        ▼
  byok-shell (Rust supervisor, NDJSON stdio bridge)
        │
        ▼
  Desktop Host (examples/desktop-bot-app/src/host/)
   ├── connect domain  ──► ProductAccountAdapter (ext) ──► K8 Conversation (origin: 'cloud')
   │                   ──► InboundMcpService ──► listenLoopback(/mcp) + createMcpHttpServer (1/key)
   │                                         ◄── byok-inbound-mcp-stdio (thin argv proxy)
   ├── usage domain    ──► RuntimeAdapter.accountUsage() (@byok-sdk/client, runtime quota)
   │                   ──► ProductMeterProvider (ext) + https billingUrl (brand.externalOrigins)
   │                   ──► TurnUsageSink (ext) ◄── Conversation.deliver ◄── server.tasks.deviceTerminal()
   └── permissions     ──► Locked hostReservedToolsets (compose.ts productToolsets, secret-free view)
        domain         ──► OriginPolicyStore (local | cloud) ──► K8 OriginPolicy + Daemon ToolAuthorization
```

### D1. Bridge Composition, Extension Seam, and Capability Invariants

- **Three new `BridgeDomain` modules**: Add `src/bridge/domains/connect.ts` (`CONNECT_DOMAIN`), `src/bridge/domains/usage.ts` (`USAGE_DOMAIN`), and `src/bridge/domains/permissions.ts` (`PERMISSIONS_DOMAIN`), each strictly `Prefixed<M, '<domain>'>` (`src/bridge/domain.ts:19`), composed into `DOMAINS` (`src/bridge/protocol.ts:72`) and `composeDomains` (`src/host/domains.ts:96-115`). All methods of these three domains are in `renderer` (`main: []`, `shellToHost: []`): no secret crosses `byok-shell` into Host custody except via the existing `keys.submit` path, and `byok-shell` forwards calls solely by the generated `bridge-contract.json` (`scripts/generate-bridge-contract.mjs`).
- **One Host composition seam**: Extend `HostCompositionOptions` (`src/host/compose.ts:36-73`) with optional domain extension blocks (`connect`, `usage`, `productToolsets`), following the exact precedent of `watches` (`compose.ts:60`) and `reportExtensions` (`compose.ts:66`, ADR-056 D12). Public app code, default configs, copy, and tests must never reference downstream product names, custom URL schemes, or product-specific recipe/price tables.
- **Zero new NSH capabilities**: `nsh-app/nsh.json` and `nsh-app/capabilities.expected.json` stay unchanged (`application`, `openUrl: { schemes: ["https"] }`, `notifications`, `clipboard`). No `network`, `fs`, `process`, `webview`, or `host` capability is added to TSX.
- **Error discipline**: Retain the existing closed `BridgeErrorCode` union (`src/bridge/protocol.ts:143-144`); represent domain-level refusals as typed `{ ok: false; code: ...; message: string }` results (matching `ToolsetMutationResult` in `src/host/settings/types.ts:109-116` and `EffectsSaveResult` in `src/host/effects/types.ts:63`).
- **Coalesced state refresh**: Background state transitions (device-auth approval completion, relay connect/disconnect, inbound MCP call/revocation, permission update) signal `HostContext.changed()` (`src/host/domains.ts:51`), reusing the existing coalesced `HostStateEvent` push so the UI pulls fresh domain views with zero new push channels.

### D2. Domain 1 — Connect Apps (`connect`)

#### D2a. One Product-Account Connection Slot (Device-Authorization Flow)

- **Extension point (`ProductAccountAdapter`)**: Injected at `HostCompositionOptions.connect?.productAccount`. When omitted (default public build), `connect.view` returns `account: null` and `connect.account*` calls fail closed with `BridgeError('invalid_params', 'Product account connection is not enabled in this build')`.
- **SDK carries the flow, product owns the protocol**: The adapter owns all vendor HTTP requests, device-code polling, relay transport, E2EE frame decryption, and custom protocol headers (for example, a product's own `product://connect/v1` envelope or Cloudflare relay). The SDK and desktop bridge model only the generic device-authorization lifecycle as a closed state machine:

```ts
export type ProductAccountState =
  | { readonly state: 'disconnected'; readonly lastError?: { readonly code: string; readonly message: string; readonly at: number } }
  | {
      readonly state: 'authorizing';
      readonly sessionId: string;
      readonly userCode: string;        // 1..32 visible ASCII chars shown to user
      readonly verificationUrl: string; // validated https:// URL on brand.externalOrigins
      readonly expiresAt: string;       // canonical ISO-8601 UTC
    }
  | {
      readonly state: 'connected';
      readonly accountLabel?: string;   // non-secret display label (e.g. masked handle/workspace)
      readonly deviceLabel?: string;
      readonly pairedAt: string;        // canonical ISO-8601 UTC
      readonly relayState: 'connected' | 'reconnecting' | 'offline';
      readonly lastError?: { readonly code: string; readonly message: string; readonly at: number };
    }
  | {
      readonly state: 'reauth_required';
      readonly accountLabel?: string;
      readonly reasonCode: string;
      readonly message: string;
    };

export interface ProductAccountView {
  readonly label: string;               // product display name from brand/adapter (1..64 chars)
  readonly status: ProductAccountState;
}
```

- **Bridge methods**:
  - `connect.view`: `() => ConnectView` (`{ account: ProductAccountView | null; inboundMcp: InboundMcpView | null }`).
  - `connect.accountStart`: `() => ProductAccountView` — starts one single-flight device-auth session via `adapter.startAuth()`. If an unexpired `authorizing` session is already active, returns it (or rejects concurrent overlap with `auth_in_progress`, never spawning parallel pollers). Host validates `verificationUrl` through `parseAllowedExternalUrl(url, brand.externalOrigins)` (`nsh-app/src/links.ts:10-22`) **before** returning it; any non-`https:` scheme (including product custom schemes) or unlisted origin fails closed.
  - `connect.accountCancel`: `({ sessionId }) => ProductAccountView` — aborts an in-flight `authorizing` poll/timer and transitions to `disconnected`.
  - `connect.accountRefresh`: `() => ProductAccountView` — triggers an explicit status/relay check and returns fresh non-secret state.
  - `connect.accountUnpair`: `() => ProductAccountView` — calls `adapter.unpair()`, stops remote relay ingress so no further cloud-origin turns can arrive, deletes pairing credentials from OS credential custody, and returns `disconnected`.
- **Credential custody & recovery**:
  - Because device-auth approval happens in the system browser (`openAllowedExternalUrl`), no product password or token enters TSX. Pairing tokens and device relay keys acquired by `ProductAccountAdapter` MUST be stored in OS credential custody (`platformSecretStore` under a dedicated product namespace, `src/host/keys/secret-store.ts:19-34`, or a dedicated argv custody/relay role behind the adapter) — never in `HostStore` SQLite, JSON config files, logs, diagnostics exports, model `ContextPack`, or runtime child environments (`FOREIGN_RUNTIME_VARIABLES`).
  - `shell.startFresh` (`src/host/recovery.ts`) clears the local product-account binding and its OS custody entry alongside moving stores aside; `byok-desktop-snapshot` never copies OS credentials.
- **Cloud turn ingress**: Every remote turn received by a connected `ProductAccountAdapter` enters K8 `Conversation` tagged with `origin: 'cloud'`, subjecting it to D4's origin-scoped permission rules.

#### D2b. Inbound MCP Server for Outside Apps (Streamable HTTP + stdio)

- **Extension point (`InboundMcpProvider`)**: Injected at `HostCompositionOptions.connect?.inboundMcp`. Declares:
  - `serverInfo: { readonly name: string; readonly version: string }`;
  - `scopes: readonly InboundMcpScopeSpec[]` (`{ id, label, description, defaultSelected? }`, `id` matching `/^[a-z][a-z0-9._-]{0,63}$/`);
  - `tools: readonly InboundMcpToolSpec[]` (each binding an `McpServerToolDefinition` to one declared `scope` and an async `call(ctx, args, signal)` handler).
  - When omitted, `connect.view` returns `inboundMcp: null` and no inbound MCP loopback listener binds.
  - **ADR-058 boundary**: `InboundMcpProvider` MUST NOT register ADR-058 external-effect backends (`agent-browser`, `agent-desktop`, Cua Driver, Cloudflare writes) or expose OS custody secrets; external apps receive only explicit, Host-scoped tools.
- **Streamable HTTP transport (reusing existing SDK layers)**:
  - Mounts a **separate** `listenLoopback` listener (`@byok-sdk/server`, `packages/server/src/loopback.ts:18-47`), bound strictly to `127.0.0.1:<port>` with its own durable port file `<hostStorageRoot>/host/inbound-mcp-port`, `sameUidOnly: true` on macOS/Linux, and exact path `/mcp` only (every other path answers `404`). Separating this listener from the embedded `@byok-sdk/server` + `/desktop/widgets/*` listener (`compose.ts:317-320`) prevents outside apps from touching internal server/widget routes and lets the user enable/disable inbound MCP without disrupting running Bots.
  - Reuses `@byok-sdk/client/mcp-server/http` `createMcpHttpServer` (`packages/client/src/mcp-server/http.ts:73`, `docs/mcp-server-http.md`), instantiating **one `McpHttpServer` per authenticated `keyId`** (following `examples/byok-mcp-server/src/http.ts:40-71`). Caller identity is derived solely from constant-time Bearer token verification, never from `Mcp-Session-Id` (`docs/mcp-server-http.md:28-30`). `tools/list` filters tools to the key's granted scopes, and `callTool` re-authorizes live key state and scope before invoking the provider handler.
  - Default `allowedOrigins` is empty (native MCP clients omit `Origin`; browser origins are refused unless explicitly configured on loopback).
- **Stdio transport (thin proxy argv role, single authority)**:
  - Adds one argv role `byok-inbound-mcp-stdio` on the Host executable (`src/host/supervise.ts:145-196`), reusing `@byok-sdk/client/mcp-server` (`serveMcpOverStdio`, `packages/client/src/mcp-server/index.ts:259`).
  - The child resolves `<hostStorageRoot>/host/inbound-mcp-port` via `resolveHostLayout` (`src/host/supervise.ts:167`), reads the API key **exclusively from environment variable `BYOK_INBOUND_MCP_KEY`** (never CLI argv), and proxies MCP JSON-RPC calls to the running Host's loopback `/mcp` endpoint with `Authorization: Bearer <key>` (using a sibling loopback route `/mcp/stdio-proxy` under the same Bearer check to attribute `transport: 'stdio'` unambiguously).
  - Because `HostStore` runs in exclusive SQLite mode, routing stdio through the running Host guarantees **one** authority for key verification, instant revocation, scope enforcement, tool dispatch, and call logging. If the desktop Host is not running or inbound MCP is disabled, the proxy fails closed with a clear JSON-RPC error instead of opening stores directly.
- **Named API keys shown once, scopes, and instant revocation**:
  - Key format: `byok_mcp_<32-hex-keyId>.<43-char-base64url-secret>` (128-bit `keyId`, 256-bit `secret`, matching `examples/byok-mcp-server/src/ledger.ts:120-126`).
  - Persisted in `HostStore` table `inbound_mcp_keys` (`key_id`, `name`, `salt`, `digest`, `scopes_json`, `created_at`, `last_used_at`, `revoked_at`) storing **only** the salted SHA-256 digest `sha256(canonicalJson(['byok-inbound-mcp-key-v1', productId, keyId, salt, secret]))`, verified with `timingSafeEqual`. Raw secrets are **never** stored on disk or in OS keychain.
  - `connect.mcpCreateKey({ name, scopes })` validates `name` (1–64 code points) and non-empty `scopes` subset against `InboundMcpProvider.scopes`, persists the hash, and returns `{ key: InboundMcpKeyView, secretOnce: string }`. `secretOnce` is shown once in UI (ADR-052 D2 Scheme A + ADR-055 clipboard copy button) and never returned again.
  - `connect.mcpRevokeKey({ keyId })` sets `revoked_at` in `HostStore` and synchronously invokes `transport.close()` on that key's `McpHttpServer` instance, aborting in-flight streams and rejecting all subsequent HTTP/stdio calls with HTTP `401` (`WWW-Authenticate: Bearer realm="byok-inbound-mcp"`, `Cache-Control: no-store`).
- **Connection test (`connect.mcpTest`)**:
  - Runs Host-side against the live loopback listener using a non-persisted, single-use, in-memory ephemeral probe token authorized only for `initialize`, `ping`, and `tools/list` (zero `tools/call` dispatch, excluded from the call log, revoked in `finally`). Returns `{ ok: true, endpointUrl, protocolVersion, toolCount, latencyMs }` or `{ ok: false, code, message, latencyMs }`.
- **Call log — strict zero-payload, zero-secret invariant**:
  - Persisted in bounded `HostStore` table `inbound_mcp_calls` (capped ring of the newest 500 entries, pruned atomically on write).
  - **Closed metadata-only schema**:
    ```ts
    export type InboundMcpCallOutcome =
      | 'ok' | 'unauthorized' | 'forbidden' | 'invalid_params'
      | 'tool_error' | 'rate_limited' | 'cancelled' | 'unavailable';

    export interface InboundMcpCallLogEntry {
      readonly id: number;
      readonly at: number;                    // epoch ms
      readonly keyId: string | null;          // null on unauthenticated 401
      readonly keyName: string | null;        // snapshot at call time, null on 401
      readonly transport: 'http' | 'stdio';
      readonly method: 'initialize' | 'tools/list' | 'tools/call' | 'other';
      readonly toolName: string | null;       // validated tool name on tools/call only
      readonly scope: string | null;          // required scope, if any
      readonly outcome: InboundMcpCallOutcome;
      readonly httpStatus: number | null;
      readonly durationMs: number;
    }
    ```
  - The schema has **no column or field** for tool `arguments`, tool `result`, request/response bodies, free-text error strings, or the `Authorization` header (including partial prefixes of invalid Bearer tokens on `401`). Read via `connect.mcpCallLog({ limit?, beforeId?, keyId? })` (max 100 entries/page).
- **Bridge methods**: `connect.mcpSetEnabled`, `connect.mcpCreateKey`, `connect.mcpRevokeKey`, `connect.mcpTest`, `connect.mcpCallLog` (in addition to `connect.view` and `connect.account*`). `connect.view.inboundMcp` returns `{ enabled, endpointUrl, stdio: { command, args, envVarName: 'BYOK_INBOUND_MCP_KEY' }, scopes, keys, recentCallsCount }` — strictly secret-free.

### D3. Domain 2 — Usage & Billing (`usage`)

#### D3a. Runtime Quota Stays in `@byok-sdk/client`

- All vendor CLI quota probing, auth-store handling, window normalization, and credential redaction remain **exclusively inside `@byok-sdk/client`** (`RuntimeAdapter.accountUsage()` and `RuntimeAccountUsage`, `packages/client/src/runtime/runtime-reader-types.ts:42-81`, `runtime-readers.ts:166-178`). Neither `examples/desktop-bot-app` nor downstream builds parse Claude/Codex/Agy/Grok quota endpoints or auth stores directly.
- The `usage` Host domain queries `HostContext.adapters` (`src/host/domains.ts:38`) in parallel, bounded by `RUNTIME_READ_TIMEOUT_MS` (30 s) and `HostContext.shutdownSignal` cancellation (same `raceShutdown` discipline as `src/host/settings/device.ts:21-35,73-122`), with single-flight deduplication and a short in-memory cache (60 s TTL unless explicitly refreshed).
- Each runtime row (`RuntimeQuotaView`) projects `{ runtimeId, label, usage: RuntimeAccountUsage, fetchedAt }` verbatim: subscription windows (`label`, `usedRatio`, `resetsAt`, `scope`), `plan`, `rateLimited`, `reauth_required` (driving "Sign in again"), `unavailable`, or `unsupported` (e.g., Pi BYOK profiles use user-supplied API keys, not vendor subscription windows). Per `runtime-reader-types.ts:57`, `RuntimeAccountUsage` remains strictly local to the Host and never crosses the cloud wire or diagnostics export.

#### D3b. Generic Product-Meter Extension Point

- Injected at `HostCompositionOptions.usage?.productMeter` (`ProductMeterProvider`). Omitted in the default public build (`productMeter: null` in `usage.view`).
- Every row returned by the provider uses the exact generic contract:

```ts
export interface ProductMeterRow {
  readonly label: string;        // 1..80 chars (e.g. "Platform credits")
  readonly used: number;         // finite number >= 0
  readonly pending: number;      // finite number >= 0 (0 when none)
  readonly limit: number | null; // finite number > 0, or null when uncapped/metered
  readonly unit: string;         // 1..24 chars (e.g. "credits")
  readonly reset: string | null; // canonical ISO-8601 UTC timestamp, or null
}

export type ProductMeterView =
  | {
      readonly status: 'available';
      readonly title?: string;
      readonly planLabel?: string;
      readonly rows: readonly ProductMeterRow[]; // 0..16 validated rows
      readonly fetchedAt: string;
    }
  | { readonly status: 'disconnected' }
  | { readonly status: 'unavailable'; readonly reasonCode: string; readonly message: string; readonly fetchedAt: string };
```

- The Host validates every row at the boundary (finite non-negative `used`/`pending`, positive finite or `null` `limit`, bounded strings, valid ISO-8601 UTC `reset`, max 16 rows); malformed provider output degrades to `status: 'unavailable'` with `reasonCode: 'invalid_meter_payload'` rather than fabricating zeros.

#### D3c. Billing Only via HTTPS `openUrl`

- `ProductMeterProvider` may supply an optional `managePlanUrl?: string` (for example, the product's web billing portal). The Host validates it once via `parseAllowedExternalUrl(url, brand.externalOrigins)` (`nsh-app/src/links.ts:10-22`), exposing `billingUrl: string | null` on `UsageView`.
- The UI opens `billingUrl` exclusively through `openAllowedExternalUrl` (`nsh-app/src/links.ts:28-38`) backed by NSH's existing `openUrl: { schemes: ["https"] }` capability. No in-app payment flow, no checkout WebView, no billing SDK, and no new NSH capabilities are permitted.
- **Bridge methods**:
  - `usage.view`: `(params?: { refresh?: boolean }) => UsageView` (`{ runtimes: readonly RuntimeQuotaView[]; productMeter: ProductMeterView | null; billingUrl: string | null }`).
  - `usage.refresh`: `(params?: { target?: 'all' | 'runtimes' | 'productMeter' }) => UsageView` — explicit owner refresh bypassing the in-memory TTL cache while preserving single-flight deduplication.

#### D3d. Per-Turn Token Usage Reported to Host (Zero Pricing in SDK)

- **Extend existing `TerminalInferenceUsage` — no parallel telemetry wire**:
  - Additively extend `TerminalInferenceUsageSchema` (`packages/protocol/src/messages.ts:1451-1469`, already carried on `task.complete`, `task.fail`, and `task.cancelled` at `:1624,1700,1733`) with:
    - `cachedPromptTokens?: number` (bounded non-negative safe integer) and `reasoningTokens?: number`;
    - `stepGranularity?: 'step' | 'turn_aggregate'` (honestly reporting whether the adapter emitted per-model-step observations such as Pi's assistant `message_end`, or a single turn aggregate such as Claude `result.usage` / Codex turn delta);
    - `steps?: readonly TerminalInferenceUsageStep[]` (capped at `TERMINAL_INFERENCE_USAGE_MAX_STEPS = 256`, with optional `stepsTruncated?: true` if exceeded):
      ```ts
      export interface TerminalInferenceUsageStep {
        readonly scope: 'root' | 'subagent';
        readonly model?: string;
        readonly inputTokens?: number;
        readonly cachedInputTokens?: number;
        readonly cacheWriteInputTokens?: number; // optional, see §7 O1
        readonly outputTokens?: number;
        readonly reasoningTokens?: number;
        readonly totalTokens?: number;
      }
      ```
  - In `@byok-sdk/client` `TaskRunner` (`event-pump.ts:109-115`, `support.ts:765-772`, `terminal-evidence.ts:20-44`), append each non-context-only `usage` `AgentEvent` (preserving `event.agentPath === undefined ? 'root' : 'subagent'`) into bounded `active.usageSteps` alongside `active.lastUsage`. Adapters never fabricate per-step splits from a turn aggregate and never sum across missing steps; where a runtime emits no usage (e.g., `agy` today), `usage` stays absent (`null` at the Host sink).
- **Durable Host delivery (`TurnUsageSink`)**:
  - Add `HostCompositionOptions.usage?.turnUsageSink` (`TurnUsageSink`):
    ```ts
    export interface TurnUsageReport {
      readonly botId: string;
      readonly threadId: string | null;
      readonly turnId: string;
      readonly taskId: string;
      readonly origin: RequestOrigin;
      readonly terminalState: 'complete' | 'failed' | 'cancelled';
      readonly usage: TerminalInferenceUsage | null;
    }

    export interface TurnUsageSink {
      recordTurnUsage(report: TurnUsageReport): void | Promise<void>;
    }
    ```
  - Invoked from `Conversation.deliver` (`examples/desktop-bot-app/src/host/k8/conversation.ts:460-486`) when a `bot-turn:` projection concludes (`succeeded`, `failed`, or `cancelled`), reading `DeviceTerminal` once via `server.tasks.deviceTerminal(intent.taskId)` (`packages/server/src/index.ts:250`). Because K8's projection outbox retries `deliver` on failure until acknowledged, the Host extension gets **at-least-once durable delivery keyed by `(turnId, taskId)`** across Host restarts and deduplicates on `taskId`.
- **No pricing in the SDK**: `@byok-sdk/*` and public `examples/desktop-bot-app` never embed model price tables, currency units, credit conversion formulas, or cost estimates. Downstream Hosts (such as AiphaBee) apply their own versioned price tables inside `TurnUsageSink` and project platform credits back via `ProductMeterProvider`.

### D4. Domain 3 — Permission Rules (`permissions`)

#### D4a. Product-Declared `hostReservedToolsets` Shown as Locked

- **Host composition extension (`productToolsets`)**: Add `HostCompositionOptions.productToolsets?: readonly ProductReservedToolsetSpec[]` (`src/host/compose.ts:36-73`):
  ```ts
  export interface ProductReservedToolsetSpec {
    readonly id: string;
    readonly label: string;
    readonly description?: string;
    readonly config: HostReservedToolsetConfig; // stdio (with env/approveTools/taskContext) or Streamable HTTP
    readonly attachment: 'all_bots' | 'selectable';
    readonly allowWithoutAsking?: boolean;
    /** Defaults to ['local', 'cloud'] for Host-declared read-only product toolsets. */
    readonly allowedOrigins?: readonly RequestOrigin[];
  }
  ```
- `composeHost` merges `WIDGET_TOOLSET_ID` (internal UI rendering toolset) and `options.productToolsets` into `DaemonConfig.hostReservedToolsets` (`compose.ts:366`), failing closed on any id or server-name collision with `WIDGET_TOOLSET_ID`, another product toolset, or user `mcp-toolsets.json`. Toolsets with `attachment: 'all_bots'` join `executionCatalog`'s template `requiredToolsets` alongside `WIDGET_TOOLSET_ID` (`src/host/k8/domain.ts:42-43`), while `attachment: 'selectable'` toolsets enter K8's `readOnlyToolsets` so Bots may select them without unlocking their definitions; entries marked `allowWithoutAsking: true` join `toolAuthorization.rules.allowWithoutAsking` beside `WIDGET_TOOLSET_ID` (`compose.ts:240`).
- **Locked, secret-free projection**: `permissions.view` projects each `productToolsets` entry as a locked row (`LockedToolsetView`: `{ id, label, description, source: 'product', locked: true, readOnly: true, attachment, servers: [{ name, transport: 'stdio' | 'http', approveTools }], allowedOrigins }`). It **never** exposes `env` values, HTTP `headers`, or credentials.
- **Uneditable & unremovable**: `McpToolsetsController` already rejects any user `settings.saveToolset` / `settings.removeToolset` targeting a reserved id or server name with `mcp_toolset_reserved_server` (`src/host/settings/domain.ts:286-289`, `packages/client/src/daemon/toolset-registry.ts:454-461`). `permissions.updateOrigin` likewise rejects any mutation targeting a locked product toolset with `permission_toolset_locked`. `McpToolsetRegistry.status()` in `@byok-sdk/client` remains user-toolsets-only (`docs/spec.md:3265-3267`).

#### D4b. Request-Origin Dimension (`local` vs `cloud`)

- **First-class `RequestOrigin`**: Define `export type RequestOrigin = 'local' | 'cloud'` as one shared contract across `@byok-sdk/bot-collaboration`, `@byok-sdk/client`, and `examples/desktop-bot-app`:
  - `'local'`: turns initiated at the desktop UI (`thread.send`, `thread.act`, `room.send`, local `thread.forward`).
  - `'cloud'`: turns delivered from a paired product account via `ProductAccountAdapter` (D2a).
- **K8 propagation & non-escalation invariants**:
  1. Add `origin: RequestOrigin` to K8 `InputFields`, `UserInput`, `BatchTurn`, and `Turn` (`packages/bot-collaboration/src/rules/{coalesce,turn}.ts`), and include `origin` in `coalesceKey` (`rules/coalesce.ts:68-70`). **Local and cloud inputs to the same `(botId, threadId)` never coalesce into one batch or Turn.**
  2. Every derivative Turn (`continuation`, `bot_request`, `bot_reply`, `thread_open`, `forward`, `answer`) **monotonically inherits its parent Turn's `origin`**. A `'cloud'` Turn can never escalate to `'local'` by self-delegating, delegating to another Bot, or opening a child thread.
  3. `SyncOptions` (`packages/bot-collaboration/src/rules/sync.ts:104-139`) accepts per-origin policy (`originPolicies?: Readonly<Record<RequestOrigin, TurnOriginPolicy>>`) evaluated at Turn freeze (`syncTurn`, `:258-295`):
     - Filters `requiredToolsets` against the origin's allowed read-only toolset subset (reusing `admitBotToolsets`, `rules/team.ts:14-18`).
     - Narrows `outcomeSchema` and `promptActions` (`rules/schema.ts:268-270,305-361`) per origin: drops `confirmable_action` (all ADR-058 `browser_run` / `desktop_run` / Cloudflare branches and ADR-059 `watch_*` branches) and routine mutations (`create_routine`, `update_routine`, `cancel_routine`) when disallowed by the origin policy.
     - Downgrades `agentMemory` via K8's existing `ROOM_AGENT_MEMORY` map (`rules/sync.ts:49-50`: `'read-write' -> 'read'`, `'read-write-if-admitted' -> 'read-if-admitted'`) when `memoryMode === 'read_only'`.
     - Tags the frozen execution metadata (local-only, never spoofable by model text) so the daemon's `ToolAuthorizationResolver` resolves the origin-appropriate policy.
- **Default permission policy by origin** (persisted overrides in `<hostStorageRoot>/host/permissions.json` via `writeJsonAtomically`, keeping `mcp-toolsets.json` and `effects.json` as sole authorities for their own definitions):

| Dimension | Default for `local` | Default for `cloud` (paired cloud) |
|---|---|---|
| Product `hostReservedToolsets` | Allowed (`locked: true`, read-only, fixed `approveTools`) | Allowed if marked `allowedOrigins` includes `'cloud'` (`locked: true`, read-only, fixed `approveTools`) |
| User `mcpToolsets` (Bot-admitted) | Allowed per Bot selection | **Denied by default** (owner may explicitly opt read-only user toolsets in via `permissions.updateOrigin`) |
| ADR-058 external-effect tools (`browser_run`, `desktop_run`, Cloudflare writes) & `watch_*` | Offered via `confirmable_action` cards when configured | **Disabled (`refuse`)** — omitted from `outcomeSchema` & prompt (see §7 O2) |
| Routine mutations (`create`/`update`/`cancel_routine`) | Allowed | **Disabled (`refuse`)** by default (prevents cross-origin escalation to future local runs) |
| Agent home memory (`agentMemory`) | Inherit (`read-write`) | **Read-only** (`ROOM_AGENT_MEMORY` downgrade) |
| Workspace file scope & local tools | Bot's `bot_resources` (`read`/`write`) + static `toolAuthorization` | **Read-only** (write roots downgraded to `read`; non-interactive denial on any high-risk/shell/write tool; fails closed pre-claim if runtime cannot enforce) |
| Confirmation handling | Local confirmation card (`thread.decideCard`) / inline approval (`activity.approve`) | **Typed refusal (`refuse_typed`)** — never creates a pending confirmation card or `task.await_approval` wait |

#### D4c. Typed Refusal Instead of Unseen Confirmation Cards or Pending Approvals

A cloud-origin turn MUST NEVER block waiting for a local human confirmation nobody remote can see. All three confirmation surfaces fail closed with one canonical typed refusal (`PermissionRefusal`):

```ts
export type PermissionRefusalCode =
  | 'cloud_effect_tools_disabled'
  | 'cloud_confirmation_unavailable'
  | 'cloud_write_denied'
  | 'cloud_runtime_enforcement_unsupported';

export interface PermissionRefusal {
  readonly code: PermissionRefusalCode;
  readonly origin: 'cloud';
  readonly capability?: 'browser' | 'desktop' | 'cloudflare' | 'watch' | 'tool_authorization' | 'file_scope';
  readonly action?: string;
  readonly message: string;
}
```

1. **K8 schema prevention**: Under `origin === 'cloud'`, `outcomeSchema` omits all ADR-058 `confirmable_action` branches and `watch_*` branches, and `systemPrompt` instructs the Bot that it is serving a cloud-origin request without external-effect tools or local confirmation cards.
2. **K8 outcome defense-in-depth (`applyTurnOutcome`, `packages/bot-collaboration/src/rules/outcome.ts:121-143`)**: If a cloud-origin Turn's outcome still includes a `confirmable_action` (for example, a product-specific confirmable branch or a policy tightened while in flight) while `confirmationMode === 'refuse_typed'`, K8 creates **zero `pending` `Card` rows** in `state.cards`. Instead, it records `refusal: PermissionRefusal` (`code: 'cloud_confirmation_unavailable'` or `'cloud_effect_tools_disabled'`) on the Turn projection and publishes it immediately so `ProductAccountAdapter` returns the structured refusal to Web `/ask`.
3. **Daemon non-interactive tool-authorization gate (`packages/client/src/tool-authorization.ts:843-952`)**: Extend `ToolAuthorizationPolicy` with a closed non-interactive disposition (`onAsk?: 'prompt' | 'refuse'`, defaulting to `'prompt'` for existing `'auto'` tasks) and extend `ToolAuthorizationTask` (`:61-69`) with `origin?: RequestOrigin`. When `onAsk === 'refuse'`, `createAutoToolAuthorizationGate` skips `requestAuthorization` (`task.await_approval`) and immediately returns `{ decision: 'deny', code: 'tool_authorization_denied', reason: 'cloud_confirmation_unavailable: ...' }` for any high-risk/write/outside-file-scope tool call, emitting a `tool-authorization` audit event. Allowlisted read-only tools (such as `byok-desktop-widgets` and product `hostReservedToolsets` with `allowWithoutAsking: true`) continue to execute without interruption.
4. **Honest runtime enforcement boundary**: K8 toolset filtering, `McpLoopbackGateway` `approveTools` enforcement, and `confirmable_action` exclusion apply uniformly across all bundled runtimes. Native file-scope / local-tool write denial (`auto` + `fileScope`) is enforced today by Pi (`docs/releases/host-upgrade-0.49.0-aiphabee.md:166-169`; Claude supports `auto` without `fileScope`). If a cloud-origin Turn targets a runtime that cannot enforce the required read-only local-tool gate, the Host/daemon refuses the Turn before claim with `cloud_runtime_enforcement_unsupported` rather than silently running unscoped `'all'` (see §7 O3).

- **Bridge methods (`permissions`)**:
  - `permissions.view`: `() => PermissionRulesView` — deterministic projection joining immutable `productToolsets` (`locked: true`), user `mcpToolsets` from `McpToolsetsController`, ADR-058 capability states from `EffectsService`/`WatchService`, and per-origin rules from `permissions.json`, tagged with optimistic `revision`.
  - `permissions.updateOrigin`: `(params: UpdateOriginPermissionsParams) => PermissionMutationResult` — validates `expectedRevision`, rejects locked toolset edits (`permission_toolset_locked`) and prohibited cloud effect escalations (`permission_origin_invariant`), persists atomically to `permissions.json`, updates K8 origin policy (`setOriginPolicies`) and daemon resolver for subsequent turns (in-flight turns keep their frozen policy), and returns the updated view.
  - `permissions.resetOrigin`: `({ origin, expectedRevision }) => PermissionMutationResult` — resets mutable rules for `origin` back to the safe defaults above.

### D5. Version, Store, and Compatibility Impact

Following ADR-057 D9 and the repo's pre-launch zero-migrator policy, no steady-state compatibility shims, aliases, or format migrators are added:

| Anchor (`origin/main@a610506d3`) | Current | Change under ADR-065 | Rationale |
|---|---|---|---|
| `TerminalInferenceUsageSchema` (`packages/protocol/src/messages.ts:1451`) | Summary only (`promptTokens`, `completionTokens`, `model`) | Additive optional `cachedPromptTokens`, `reasoningTokens`, `stepGranularity`, `steps[]`, `stepsTruncated` | Wire-additive; preserves all observed model steps without a second telemetry channel |
| `ToolAuthorizationPolicy` (`packages/client/src/tool-authorization.ts:94`) | `default: 'auto' \| 'all'` | Additive `onAsk?: 'prompt' \| 'refuse'` + `ToolAuthorizationTask.origin` | Enables immediate non-interactive denial on cloud-origin turns without `task.await_approval` hangs |
| `K8_FORMAT` (`packages/bot-collaboration/src/compaction.ts:30`) | `8` | Bump (`9`, or next free after ADR-063) — no migrator | Persists `Turn.origin`, `UserInput.origin`, `BatchTurn.origin`, and `Turn.permissionRefusal`; old ledgers fail closed via `inspectLedger` |
| `BOT_TURN_OUTCOME_CONTRACT` (`packages/protocol/src/bot-turn-outcome-contract.ts:11`) | `'bot-turn-outcome.v2'` | **Unchanged** | Origin narrowing uses existing dynamic `outcomeSchema` filtering |
| `HostStore SCHEMA_VERSION` (`examples/desktop-bot-app/src/host/store/store.ts:25`) | `12` | Bump to `13` — no migrator | Adds `inbound_mcp_keys` and bounded `inbound_mcp_calls` tables; refused cleanly by `inspectHostStore` / Start fresh |
| `BRIDGE_VERSION` (`examples/desktop-bot-app/src/bridge/protocol.ts:28`) | `22` | Bump (`23`, or next free after ADR-063) | Adds `connect`, `usage`, `permissions` domains in `bridge-contract.json` (`schemaVersion: 3` unchanged); shell & Host match exactly |
| `nsh-app/capabilities.expected.json` | `application`, https `openUrl`, `notifications`, `clipboard` | **Unchanged** | Zero new VM capabilities required |

## 3. Downstream Restrictions

Every restriction this ADR places on downstream builds states the invariant it protects and how a downstream accomplishes its goal within it:

| Restriction | Invariant Protected | How a Downstream Does the Job Within It |
|---|---|---|
| Downstream builds must not add product-specific device-auth wire logic, custom URL schemes, or relay framing into `packages/*` or upstream `examples/desktop-bot-app` bridge/UI files; `verificationUrl` must be `https:` on `brand.externalOrigins`. | Public SDK and desktop UI stay product-agnostic; NSH `openUrl` stays strictly `https:`-only (ADR-052 D2), preventing arbitrary OS protocol-handler launch from UI or remote input. | Implement `ProductAccountAdapter` in `src/host/<product>/`, inject it via `HostCompositionOptions.connect.productAccount`, add the web approval origin to `brand.config.ts` `externalOrigins`, and return an `https://` `verificationUrl` backed by the product's own protocol/relay inside the adapter. |
| Product-account pairing credentials and relay secrets must live only in OS credential custody (or an isolated custody/relay argv role), never across the bridge, in `HostStore`/JSON, in diagnostics, or in runtime child env. | Secrets never enter QuickJS UI heap, plaintext local stores, support bundles, or model tool environments (ADR-052 D2, ADR-058 D7). | Use `platformSecretStore().scope('<product-namespace>')` (or a product argv custody role) inside `ProductAccountAdapter`, return only non-secret status fields in `ProductAccountView`, and clear custody entries in `unpair()` and Start fresh hooks. |
| Inbound MCP HTTP must mount on its own `listenLoopback` listener (`/mcp` only, Bearer auth + `timingSafeEqual`, one `McpHttpServer` per `keyId`), and stdio must proxy through the Host's `byok-inbound-mcp-stdio` role reading `BYOK_INBOUND_MCP_KEY` from env only. | Outside MCP clients cannot reach internal `@byok-sdk/server` or `/desktop/widgets/*` routes, cannot share sessions across keys (`docs/mcp-server-http.md:28-30`), cannot expose keys in process argv (`ps`), and obey immediate revocation under one exclusive SQLite authority. | Register product tools and scopes (e.g. `market.read`, `analytics.run`) via `HostCompositionOptions.connect.inboundMcp`; distribute the copyable HTTP endpoint or `byok-inbound-mcp-stdio` + env var snippet shown by the UI, without opening `HostStore` from a second process. |
| Inbound MCP keys are stored only as salted SHA-256 hashes (raw key shown once), and `inbound_mcp_calls` must never store or return `arguments`, `results`, free-text error details, or the `Authorization` header. | Prevents secret recovery from disk or UI re-reads and prevents financial queries, model data, or malformed credentials from leaking into persistent audit logs or bridge views. | Use `connect.mcpCreateKey`'s one-time `secretOnce` response for initial setup and revoke/re-issue if lost; use the closed metadata fields (`keyId`, `toolName`, `scope`, `outcome`, `httpStatus`, `durationMs`) for user-facing audit trails, and keep any opt-in server-side telemetry in the product's own backend. |
| `InboundMcpProvider` must not expose ADR-058 external-effect tools (`agent-browser`, `agent-desktop`, Cua Driver, Cloudflare writes) or OS custody secrets. | Preserves ADR-058 D1 ("one owner-confirmation authority for external effects") and D7 (custody isolation). | Expose only bounded, Host-owned read/analytics tools through `InboundMcpProvider`; keep browser, desktop, and Cloudflare write actions strictly inside local K8 `confirmable_action` cards. |
| Runtime subscription quota probing stays exclusively in `@byok-sdk/client` (`RuntimeAdapter.accountUsage`); no pricing tables, currencies, or billing checkout flows may be added to `@byok-sdk/*` or public `examples/desktop-bot-app`, and billing links must use `https:` `openUrl` on `brand.externalOrigins`. | Single authority for vendor CLI quota formats and credential redaction; SDK stays billing-neutral; no WebView or payment-processing surface enters the hardened shell (ADR-052 D2). | Read runtime quota through `usage.view`; return platform credit rows (`{ label, used, pending, limit, unit, reset }`) from `ProductMeterProvider`; compute turn pricing in the product's own `TurnUsageSink` using its versioned price table; point `managePlanUrl` to the product's allowlisted `https://` billing page. |
| Product-declared `hostReservedToolsets` cannot be edited, unlocked, or removed through `settings.*` or `permissions.*` mutations, and their projected views must never include `env` or `headers`. | Preserves immutable product toolset invariants, fixed `approveTools` enforcement (`McpLoopbackGateway`), and secret isolation (`docs/spec.md:3251-3271`). | Declare product toolsets once at Host startup via `HostCompositionOptions.productToolsets` (backed by `DaemonConfig.hostReservedToolsets`); update them via app releases rather than runtime UI edits. |
| Every remote turn from a paired product account must enter K8 with `origin: 'cloud'`; cloud-origin turns must never coalesce with `local` turns, never escalate `origin` on child turns, never receive ADR-058 effect tools by default, and never create unseen local confirmation cards or `task.await_approval` waits. | Prevents remote prompt injection or unmonitored web requests from exercising local GUI/browser/write effects or hanging indefinitely on confirmations nobody at the desktop can see. | Pass `origin: 'cloud'` from `ProductAccountAdapter` into `Conversation.send`; rely on K8 + daemon to enforce read-only defaults and render the structured `PermissionRefusal` (`cloud_confirmation_unavailable` / `cloud_effect_tools_disabled` / `cloud_write_denied`) in the remote Web UI with guidance to run the action locally. |

## 4. Consequences

### Benefits
- **Zero-patch downstream adoption**: White-label desktop builds (such as AiphaBee) can replace standalone Local Agents while touching only `brand.config.ts`, `HostCompositionOptions`, and `src/host/<product>/` — zero diff against upstream `nsh-app`, `byok-shell`, or bridge definitions.
- **Single source of truth preserved everywhere**: Inbound MCP reuses `createMcpHttpServer`, `serveMcpOverStdio`, and `listenLoopback`; runtime quota reuses `RuntimeAdapter.accountUsage()`; turn token usage reuses `TerminalInferenceUsage` + `DeviceTerminal`; billing and device-auth links reuse `openAllowedExternalUrl`; origin memory downgrade reuses `ROOM_AGENT_MEMORY`; locked toolsets reuse `DaemonConfig.hostReservedToolsets` + `McpLoopbackGateway`.
- **Strong fail-closed security boundaries**: Separate loopback port + `sameUidOnly` + Bearer auth for inbound MCP; zero-payload/zero-secret call log; zero unseen confirmation hangs on cloud-origin turns; zero new NSH VM capabilities.

### Tradeoffs and Honest Limits
- **Runtime capability asymmetry on cloud-origin write enforcement**: Toolset filtering (`requiredToolsets` + `McpLoopbackGateway` `approveTools`) and ADR-058 `confirmable_action` exclusion work across every bundled runtime. Fine-grained native file-scope read-only enforcement (`fileScope`) is currently Pi-only (`docs/releases/host-upgrade-0.49.0-aiphabee.md:166-169`). Failing closed on runtimes that cannot enforce read-only native tool restriction means cloud-origin turns default to Pi (or another `auto`-capable runtime once qualified) until other adapters gain equivalent enforcement.
- **Adapter token-usage granularity varies by vendor CLI**: Pi emits true per-model-step usage on every assistant `message_end`, whereas Claude and Codex currently emit turn-level aggregates (`stepGranularity: 'turn_aggregate'`), and `agy` reports no token usage (`usage: null`). Exposing `stepGranularity` and `steps[]` honestly avoids fabricated numbers, at the cost of downstream price tables handling both granularities and `null`.
- **One-time key UX**: Because inbound MCP keys are stored only as salted hashes, a lost key cannot be revealed again; the user revokes it and issues a new one.
- **Windows `sameUidOnly` limit**: `listenLoopback`'s `sameUidOnly` check (`packages/server/src/loopback.ts:67-103`) verifies socket UID on Linux and macOS and is a no-op on Windows (`:68,102`), where loopback isolation relies on the 256-bit Bearer key (never on loopback proximity alone, consistent with `docs/spec.md:50`).
- **Pre-launch format bumps**: Adding `Turn.origin` and inbound MCP tables bumps `K8_FORMAT` and `HostStore SCHEMA_VERSION` without migrators, requiring Start fresh for existing local development stores.

## 5. Alternatives Rejected

| Alternative | Reason Rejected |
|---|---|
| **Embed a product's device-auth wire protocol (e.g. `aiphabee://connect/v1` and Cloudflare relay framing) directly in `@byok-sdk/client` or `examples/desktop-bot-app`** | Couples the generic SDK and public desktop app to one product's auth/relay protocol, violates ADR-056 D1 neutrality, and would force custom URL schemes into `openUrl` (violating ADR-052 D2's `https:`-only capability boundary). |
| **Mount inbound MCP on the Host's existing embedded `@byok-sdk/server` loopback listener (`compose.ts:317-320`)** | Exposes the internal server/widget loopback port to external apps and couples inbound MCP enable/disable lifecycle to the embedded server needed by running Bots. A second `listenLoopback` instance costs one local socket and isolates `/mcp` completely. |
| **Run the inbound MCP stdio command as an independent process that opens `HostStore` directly** | `HostStore` / key ledgers require exclusive SQLite locking; a second process creates dual revocation state, split call logs, and lock contention. A thin stdio-to-loopback proxy keeps one authority in the running Host. |
| **Redacted/truncated `arguments` or `results` in the inbound MCP call log** | Redaction heuristics fail on structured financial/PII payloads and invite silent secret leakage. Making `arguments`, `results`, and `Authorization` unrepresentable in the call-log schema is strictly stronger and matches the requirement verbatim. |
| **Build a new per-step token usage WebSocket/event channel or sum `task.progress` events in the UI** | `task.progress` / `tasks.activity` is bounded and coalesced (`AGENT_EGRESS_POLICY`), so it can truncate long turns. Extending the already-durable `TerminalInferenceUsage` on `DeviceTerminal` and reading it inside K8's retried `Conversation.deliver` gives at-least-once durability with zero parallel wire protocol. |
| **Add model pricing tables or credit arithmetic to `@byok-sdk/client` / `usage` domain** | Pricing tables change independently of SDK releases and are product-owned business logic. The SDK reports raw runtime-observed token counts and renders unit-agnostic `ProductMeterRow` rows. |
| **Allow in-app billing via embedded WebView or browser-capable NSH capability** | Explicitly prohibited by ADR-052 D2 (no WebView, no `network` capability in QuickJS). Existing `https:` `openUrl` + `brand.externalOrigins` is sufficient. |
| **Expose `hostReservedToolsets` through `McpToolsetRegistry.status()` and allow `settings.toolsets` mutations with UI-only disabled checkboxes** | Leaks Host-reserved toolsets onto wire discovery (`configuredToolsets`, violating `docs/spec.md:3265-3267`) and turns an invariant into a UI convention. Projecting `productToolsets` directly in the Host and failing closed on mutation enforces lock-down at the owning boundary. |
| **Track request origin only in `examples/desktop-bot-app` outside K8 (e.g. a side map keyed by `turnId`)** | Breaks across Host restarts, allows `local` and `cloud` inputs to coalesce into one K8 `InputBatch`, and allows cloud turns to launder into `local` via `delegate` or `open_thread`. Making `origin` a first-class K8 `Turn` fact closes all three holes. |
| **Let cloud-origin turns stage pending confirmation cards with a shorter timeout (e.g. 30 s) instead of immediate typed refusal** | Still stalls remote Web `/ask` turns for 30 s on a card nobody local sees, still leaves stale pending cards in the local desktop transcript, and violates the requirement to return a typed refusal immediately. |

## 6. Implementation Slicing & Ownership

UI implementation is the desktop app's job (`examples/desktop-bot-app/nsh-app`) and stays strictly out of `packages/*`. Downstream product logic stays strictly inside the downstream repo's `src/host/<product>/` and `brand.config.ts`. Recommended execution slices after Owner sign-off:

| Slice | Owning Package / Area | Scope |
|---|---|---|
| **Slice 1 — Token usage & non-interactive tool gate** | `@byok-sdk/protocol`, `@byok-sdk/client` | Add optional `cachedPromptTokens`, `reasoningTokens`, `stepGranularity`, `steps[]`, `stepsTruncated` to `TerminalInferenceUsageSchema`; record all `usage` steps in `TaskRunner` (`event-pump.ts`, `support.ts`, `terminal-evidence.ts`); add `onAsk?: 'prompt' \| 'refuse'` and `origin` to `ToolAuthorizationPolicy` / `createAutoToolAuthorizationGate`; update `api-surface`, `upgrade-manifest.json`, and `docs/spec.md`. |
| **Slice 2 — Origin-scoped K8 rules & typed refusal** | `@byok-sdk/bot-collaboration` | Add `RequestOrigin` (`'local' \| 'cloud'`) to `InputFields`, `UserInput`, `BatchTurn`, `Turn`, and `coalesceKey`; enforce monotonic child-turn `origin` inheritance; add per-origin policy filtering in `syncTurn`, `outcomeSchema`, and `promptActions` (reusing `ROOM_AGENT_MEMORY` and `admitBotToolsets`); emit typed `PermissionRefusal` instead of pending cards in `applyTurnOutcome` under `refuse_typed`; bump `K8_FORMAT` (no migrator); update `api-surface` and `docs/spec.md`. |
| **Slice 3 — Desktop Host & Bridge domains** | `examples/desktop-bot-app` (`src/bridge/`, `src/host/`, `native/byok-shell/`) | Add `src/bridge/domains/{connect,usage,permissions}.ts` and `src/host/{connect,usage,permissions}/`; extend `HostCompositionOptions` (`connect`, `usage`, `productToolsets`); wire `ProductAccountAdapter`, `InboundMcpService` (dedicated `listenLoopback` + per-key `createMcpHttpServer` + `byok-inbound-mcp-stdio` argv proxy + `inbound_mcp_keys` / `inbound_mcp_calls`), `RuntimeAdapter.accountUsage()` + `ProductMeterProvider` + `TurnUsageSink` (from `Conversation.deliver`), and `permissions.json` + locked `productToolsets`; regenerate `bridge-contract.json`, bump `BRIDGE_VERSION` and `HostStore SCHEMA_VERSION`, and update `byok-shell` `EXPECTED_BRIDGE_VERSION`. |
| **Slice 4 — Desktop Native UI** | `examples/desktop-bot-app/nsh-app` *(app UI job)* | Build Settings › Connect apps (product account slot + inbound MCP keys/scopes/test/call-log views), Settings › Usage (runtime quota windows + "Sign in again" + generic product meter rows + `openAllowedExternalUrl` billing link), and Settings › Permissions (locked product toolsets + Local vs Paired Cloud origin rules) consuming only the typed `connect.*`, `usage.*`, `permissions.*` bridge methods; zero changes to `capabilities.expected.json`. |
| **Slice 5 — Downstream product integration** | Downstream repo (e.g. AiphaBee `brand.config.ts` + `src/host/aiphabee/`) | Plug in product `externalOrigins`, `ProductAccountAdapter` (device-auth + relay), `InboundMcpProvider` (e.g. `market.read`, `analytics.run` tools), `ProductMeterProvider` (platform credit rows + billing URL), `TurnUsageSink` (versioned price table), and `productToolsets` (`hostReservedToolsets`), verified by the downstream CI upstream-diff guard. |

## 7. Owner Decisions (O1–O6, accepted as recommended on 2026-12-07)

No runtime, protocol, bridge, or `docs/spec.md` edits begin until O1–O6 are decided:

| # | Question | Recommendation | Alternative & Impact |
|---|---|---|---|
| **O1** | Should `TerminalInferenceUsageStep` include an optional `cacheWriteInputTokens` field alongside `inputTokens`, `cachedInputTokens`, `outputTokens`, and `reasoningTokens`, and should `ClaudeAdapter` / `PiAdapter` normalize whether `inputTokens` includes cached tokens? | **Recommend**: Keep `inputTokens` / `cachedInputTokens` / `outputTokens` / `reasoningTokens` aligned with `AgentEventSchema`, add optional `cacheWriteInputTokens` (populated directly from Pi `cacheWrite` and Claude `cache_creation_input_tokens` where present), and document each runtime's exact native `inputTokens` semantics in `docs/spec.md` without synthetic subtraction/addition (Pi already sums `input + cacheRead + cacheWrite`; Anthropic reports uncached `input_tokens` separately). | Omitting `cacheWriteInputTokens` leaves Anthropic cache-write pricing approximated; synthetic re-bucketing risks drifting from upstream provider billing formulas. Affects Slice 1. |
| **O2** | Should `cloud` origin's `effectTools: 'refuse'` and `confirmationMode: 'refuse_typed'` be hard-locked invariants (non-overridable in `permissions.updateOrigin` until a separate ADR defines signed remote confirmation cards), or owner-unlockable toggles? | **Recommend hard-locked invariants**: ADR-058 D1 requires owner confirmation on a visible card, and ADR-058 D11 keeps external effects local-only. `permissions.updateOrigin` may toggle read-only user toolsets or read-only workspace access for `cloud`, but cannot enable ADR-058 effect tools or unseen confirmation cards on `cloud`. | Making them toggleable without a remote confirmation surface either runs effects unconfirmed (breaking ADR-058 D1) or stalls on unseen cards. Affects Slices 2–4. |
| **O3** | When a `cloud`-origin turn targets a Bot whose runtime cannot enforce read-only local-tool restriction (non-`auto` / non-`fileScope` runtime such as Codex or Agy), should the Host/daemon fail closed before claim with `cloud_runtime_enforcement_unsupported`? | **Recommend fail closed (`cloud_runtime_enforcement_unsupported`)**: Never silently run a cloud-origin turn in unscoped `'all'` mode where shell/file writes are unguarded; guide the remote caller/owner to switch the Bot to a scope-enforcing runtime (Pi) or explicitly adjust the Bot's local runtime. | Running unscoped `'all'` on cloud turns violates the default read-only guarantee. Affects Slices 1–3. |
| **O4** | In the public `examples/desktop-bot-app` build (no product extension injected), should `connect.view.inboundMcp` return `null` (hiding the section just like `watch.view` when no watch template is shipped), or ship a default built-in read-only tool catalog? | **Recommend `null` in v1 (matching `watches`)**: Ships the complete `InboundMcpService`, bridge, stdio proxy, and UI contract immediately without inventing speculative public MCP tools; a future slice can register public read-only tools through the exact same `InboundMcpProvider` interface. | Shipping built-in public tools now expands scope into defining a public desktop Bot MCP tool catalog. Affects Slice 3. |
| **O5** | Should inbound MCP stdio use the thin proxy argv role (`byok-inbound-mcp-stdio` forwarding to loopback `/mcp` with `BYOK_INBOUND_MCP_KEY` env var) or open `HostStore` directly in the child process? | **Recommend thin proxy argv role**: Keeps one exclusive SQLite writer (`HostStore`), one key/revocation/call-log authority, and one `InboundMcpProvider` runtime inside the desktop Host. | Opening `HostStore` in a second process conflicts with `PRAGMA locking_mode=EXCLUSIVE` and splits active revocation state. Affects Slice 3. |
| **O6** | Should `inbound_mcp_keys` and bounded `inbound_mcp_calls` live in `HostStore` (bumping `SCHEMA_VERSION` 12 → 13) with `permissions.json` stored atomically beside `mcp-toolsets.json` and `effects.json`? | **Recommend yes**: Matches the existing desktop Host storage split (transactional operational rows in `HostStore`, small user settings documents as atomic JSON files under `<hostStorageRoot>/host/`), and integrates cleanly with `precheckHostStores`, snapshots, and Start fresh. | Separate SQLite file for inbound MCP adds another precheck/snapshot/Start-fresh file with no isolation benefit. Affects Slice 3. |
