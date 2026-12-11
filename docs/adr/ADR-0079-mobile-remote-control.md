---
schemaVersion: archcontext.adr/v1
title: Mobile remote control over the user's own tunnel
decidedAt: 2026-12-11
appliesTo:
  - capability.sdk.sdk-root
  - capability.desktop.desktop-bot-app
  - module.sdk.core
  - module.sdk.server
---

# ADR-0079: Mobile remote control over the user's own tunnel

> **Source and tracking**: [#3078](https://github.com/aimpact-inc/byok-sdk/issues/3078) · Owner decisions 2026-12-11. Later comments on #3078 supersede earlier draft ideas in the issue opening body (user-owned Cloudflare Zero Trust / Tailscale without a Cloudflare credential in the app; `longbridge/nsh-longbridge` + `native-shell/nsh-icon` instead of a new `nsh-kit` repo or `nsh-miuix`).
> **Revises**: [ADR-0052](./ADR-0052-desktop-native-ui-nsh-mixed.md) §4 (back-linked in the same commit) and scopes ADR-0052 D2's `network` capability ban to the desktop app only.
> **Baseline**: Source and docs audit at `byok-sdk@4324e8189` and NSH `0.9.0` crates. Items that require a physical device run are listed in §6.

## 1. Context

Users want a phone app to check Bots and threads, send turns, stream responses, and answer Asks (tool approvals and confirmation cards) while their agents keep running on their own computer. Running a vendor relay, signaling service, or push backend adds ongoing infrastructure cost and puts vendor servers on the user's data path.

Exposing the desktop Host to a phone crosses two existing boundaries:

1. **Host network boundary**: today the Host listens only on `127.0.0.1` via `listenLoopback` (`packages/server/src/loopback.ts`), which requires an exact `Host: 127.0.0.1:<port>` header and refuses WebSocket upgrades (`403`). Tunnels such as `cloudflared` and `tailscale serve` forward remote traffic to `127.0.0.1`, making remote peers appear local on loopback and allowing the tunnel to rewrite the `Host` header.
2. **Client runtime boundary**: the desktop NSH app (`examples/desktop-bot-app/nsh-app`) runs with `network` permanently denied (ADR-0052 D2) because it talks only to a local Rust `byok-shell` over an in-process bridge. A phone client has no local Host or Custody subprocess, connects over the network to a user-supplied Host address, runs hardened QuickJS TSX (`Policy::harden`), and has no background execution API in NSH 0.9.

## 2. Decisions

### D1. Topology: direct client of the user's own Host, no vendor server

- **Phone as client only**: agents, tools, secrets, and state stay on the user's Host. The phone is strictly a remote client. We run no vendor relay, signaling server, or hosted proxy.
- **User-owned tunnel, transport-agnostic protocol**: the Host address (origin/URL) is a pairing parameter stored on the phone at pairing time. Nothing in the protocol assumes a LAN, mDNS, private IP range, or a specific tunnel provider. The same protocol therefore covers:
  - **User's own Cloudflare Zero Trust account** (recommended in user docs): `cloudflared` runs on the computer and forwards a private tunnel route to the Host's remote listener; on the phone, the **Cloudflare One Agent** app (WARP), enrolled in the user's own Zero Trust org, reaches that private route (`cloudflared` has no phone build). Because WARP authenticates the device at the network layer, our phone app holds **no Cloudflare credential** (no Access service token and no Access JWT). Setup documentation must verify exact Cloudflare app names and enrollment steps against Cloudflare's current docs when written.
  - **User's own Tailscale tailnet**: each device runs the user's own Tailscale client (`tailscale serve` or tailnet address pointing at the remote listener).
  - **Direct same-Wi-Fi or a future rented/public VPS Host**: a future VPS Host exposes the same remote listener and requires zero protocol change.
- **NAT traversal out of scope**: STUN, TURN, ICE, and vendor signaling are excluded because they require vendor-operated servers.
- **Metadata visible to the tunnel/edge**: even when a tunnel or proxy terminates TLS (for example, Cloudflare edge or Tailscale), it sees only E2EE ciphertext, never plaintext turns, outputs, or Asks. The metadata visible to the tunnel/edge — and accepted by this design — is connection lifetimes, frame timing and cadence, padded ciphertext lengths, and HTTP/WebSocket route paths. Because a misconfigured tunnel or public hostname can expose the listener to the open internet, pairing auth, E2EE frames, and pairing rate limits are mandatory regardless of transport.

### D2. Dedicated remote listener, separate from `listenLoopback`

- **Why `listenLoopback` is not reused**: `listenLoopback` (`packages/server/src/loopback.ts`) binds `127.0.0.1` exclusively, rejects any `Host` header other than `127.0.0.1:<port>`, and rejects WebSocket `upgrade` and `connect` with `403`. In `examples/desktop-bot-app/src/host/compose.ts`, that loopback listener also multiplexes `/desktop/widgets/*`, Host browser/effect viewer routes, and the embedded `@byok-sdk/server` routes (`server.hono.fetch`). Forwarding a tunnel to it would expose embedded public routes (`/byok/pair`, `/byok/challenge`, `/byok/token`, `/byok/capabilities`) and internal desktop routes to remote traffic arriving from `127.0.0.1`.
- **Separate listener and port**: the Host mounts a dedicated remote listener on its own durable port persisted beside Host stores (`<hostStorageRoot>/host/remote-port`, distinct from `loopback-port` and `inbound-mcp-port`). It binds `127.0.0.1` by default for local tunnels (`cloudflared`, `tailscale serve`) and supports binding an explicit user-selected interface when configured for LAN or VPS use.
- **Off by default**: no remote listener binds until the user explicitly turns remote control on in the desktop UI. Turning it off closes the remote listener and disconnects all paired phones immediately without interrupting running Bots or `listenLoopback`.
- **HTTP and WebSocket only**: Cloudflare Tunnel hostnames and `tailscale serve` carry HTTP and WebSocket only; raw TCP and QUIC are excluded. HTTP handles pairing redemption; WebSocket carries the authenticated, encrypted bidirectional RPC and event stream.
- **Tunnels point here only**: desktop UI instructions and setup guides display only the remote listener port and instruct users never to point `cloudflared`, `tailscale serve`, or any reverse proxy at the `listenLoopback` port.
- **`Host` header is not an auth boundary**: a tunnel or proxy can rewrite `Host` (including to `127.0.0.1:<port>`), and tunnel traffic arrives from `127.0.0.1`. The remote listener never trusts callers based on source IP or `Host` header. It enforces basic HTTP framing hygiene (canonical path, strict body-size cap, no `Cookie`, no ambient browser CORS) to block cross-site browser requests, and serves only its own narrow route table (pairing redemption + authenticated WebSocket/session endpoints; every other path returns `404`). Every non-pairing request and WebSocket connection requires cryptographic pairing authentication before subscribing to `RemoteBridgeHost` or invoking any method.

### D3. Pairing, rate limiting, and instant revocation

- **QR code carrying the Host public key**: when the user starts pairing in the desktop UI (while the remote listener is on), the Host mints a short-lived, single-use pairing secret (128-bit CSPRNG, 10-minute TTL, cancelable) and renders a QR code (plus a copyable text fallback) containing:
  1. protocol version,
  2. Host address (the user's tunnel, Tailscale, LAN, or VPS URL — a pairing parameter),
  3. Host static P-256 signing public key and P-256 KEM public key (separate keys per algorithm, matching [ADR-0045](./ADR-0045-hosted-wire-e2ee.md) §7.1) with their derived `hostKeyId`, and
  4. the one-time pairing secret.
  Transferring the Host public key out-of-band via QR lets the phone pin and authenticate the Host without relying on a public TLS CA or trusting the tunnel edge. The phone generates its own P-256 identity keypair, seals `{ pairingSecret, phonePublicKey, phoneLabel }` to the Host's QR public key with HPKE (`hpkeSealBase`, domain-separated `info`) so the pairing secret and device label never cross the tunnel in plaintext, and verifies the Host's ECDSA-signed pairing confirmation before persisting the pairing.
- **Rate limiting — where it goes**:
  - Today `@byok-sdk/cloud` (`packages/cloud/src/cloud.ts`) provides `ByokCloudOptions.publicRouteLimiter` for `POST /byok/pair`, `POST /byok/challenge`, and `POST /byok/token` (leaving `GET /byok/capabilities` unthrottled), while `createByokServer` (`packages/server/src/index.ts`, `packages/server/src/types.ts`) exposes only `rateLimit` (the per-device authenticated `InboundRateLimiter` in `packages/server/src/rate-limiter.ts`) and has **no public-route rate limiter option**.
  - Rate limiting is placed at two concrete boundaries:
    1. **Remote listener HTTP admission middleware (primary enforcement for mobile remote control)**: mandatory, non-optional rate limiting runs in front of pairing redemption and unauthenticated WebSocket/session handshake endpoints **before** HPKE decapsulation, signature verification, or `HostStore` access. Because `cloudflared` and `tailscale serve` deliver all remote traffic from `127.0.0.1` and forwarded-IP headers are spoofable unless explicitly configured, the limiter reuses the bounded-memory token-bucket model (`packages/server/src/rate-limiter.ts`) to enforce:
       - an active-pairing-window gate (pairing redemption returns `404`/`429` immediately when no pairing QR is active),
       - a **listener-wide** pairing-attempt token bucket plus a hard failure lockout (5 failed attempts invalidate the active pairing code),
       - a listener-wide admission ceiling plus a bounded-cardinality per-claimed-`phoneId` bucket on unauthenticated handshake starts (`429` with `Retry-After`), and
       - a per-`phoneId` frame/request bucket on authenticated sessions.
    2. **`@byok-sdk/server` (`CreateByokServerOptions` → `createByokCloud`)**: expose `publicRouteLimiter` on `CreateByokServerOptions` (`packages/server/src/types.ts`), forward it to `createByokCloud` (`packages/server/src/index.ts`), and also guard `GET /byok/capabilities` at the Hono layer when configured. Desktop Hosts keep `createByokServer` strictly on `listenLoopback`, while this option closes the public-route gap for any future VPS or networked `createByokServer` deployment.
- **Instant revocation**: the desktop UI lists paired phones (label, paired time, last seen, connection state) with a per-phone **Revoke** action (and `shell.startFresh` revokes all phones). Revoking a phone:
  1. atomically deletes/revokes its public-key record in `HostStore` (unknown and revoked `phoneId` values produce identical `401` responses — no existence oracle),
  2. synchronously zeroes and discards its live session keys in memory, unsubscribes it from `RemoteBridgeHost`, aborts cancellable in-flight calls, and closes all open connections for that `phoneId` immediately, and
  3. retires its keys permanently — re-pairing requires a new QR scan and freshly generated keys.
  Revocation cannot wipe content already rendered on an offline phone; upon receiving revocation/auth failure, the phone clears its active views and deletes the stored Host pairing.

### D4. Crypto: `@byok-sdk/core` in hardened TSX, direct-channel frame format, Keychain `nshm`, release gate

- **Single protocol implementation (`@byok-sdk/core`)**: `@byok-sdk/core` (`packages/core/`) stays the only implementation of BYOK cryptographic protocols and wire framing, running unmodified in Node/Bun (Host) and in the phone app's hardened QuickJS TSX VM (`Policy::harden`). Its sole runtime dependency is `zod` and it forbids `node:` imports (`packages/core/src/__tests__/constraints.test.ts`). NSH 0.9 TSX supplies every primitive core requires: `crypto.subtle` (P-256 ECDH, P-256 ECDSA, HKDF, HMAC, AES-GCM, SHA-256), JWK export, `getRandomValues`, `TextEncoder`, and `TextDecoder` with `fatal: true`. The daemon E2EE modules under `packages/client/src/daemon/*` require `node:crypto` and are not imported by the phone app.
- **New direct-channel frame format in `@byok-sdk/core`**:
  - The existing `sealed-content` envelope (`packages/core/src/sealed-payload/sealed-content.ts`, [ADR-0045](./ADR-0045-hosted-wire-e2ee.md)) cannot be reused unchanged: its header and AAD hard-bind hosted-wire concepts (`tenantId`, `scope { id, epoch, keyId }`, `chainHead`, `category`, `direction: server-to-daemon | daemon-to-server`, `deviceId`, `agentRef`, `contentMac`), and one-shot HPKE base mode (`packages/core/src/hpke.ts`) encrypts to a recipient without authenticating the sender.
  - `@byok-sdk/core` therefore defines a dedicated subpath `@byok-sdk/core/direct-channel` using only WebCrypto primitives already in core:
    - **Pairing protection**: reuses `hpkeSealBase` / `hpkeOpenBase` (`DHKEM(P-256, HKDF-SHA256) / HKDF-SHA256 / AES-128-GCM`, `packages/core/src/hpke.ts`) with a new domain-separated `info` constant to seal pairing requests to the Host's QR KEM public key, plus ECDSA P-256 confirmation signed by the Host's pinned identity key.
    - **Mutually authenticated ephemeral handshake**: each WebSocket connection runs an ephemeral P-256 ECDH handshake in which Host and phone each sign the canonical handshake transcript hash (including both ephemeral public keys, both 32-byte nonces, protocol version, `hostKeyId`, and `phoneId`, with distinct role domain tags) using their long-term ECDSA P-256 identity keys. Both peers verify the peer signature against the pinned key and derive independent directional traffic keys, 12-byte base nonces, and `sessionId` via `HKDF-SHA-256`. This gives per-session forward secrecy and mutual sender authentication without per-frame asymmetric overhead.
    - **Direct frame codec**: single fixed suite (`byok-direct-v1.p256-ecdh.hkdf-sha256.aes-256-gcm`, no negotiation). Each frame has header `{ v: 1, suite, sessionId, dir: 'c2h' | 'h2c', seq, paddedLength }` and `AES-256-GCM` ciphertext whose nonce is `baseNonce XOR i2osp(seq, 12)` (the `ComputeNonce` rule in `hpke.ts`). Plaintext reuses `encodeSealedFrame` / `decodeSealedFrame` (`u32be(len) || canonicalUtf8Json || zeros`, 256-byte steps up to 16 KiB and Padmé above), capped well below NSH's 8 MiB WebSocket message ceiling. Canonical JSON AAD binds `{ v, suite, sessionId, dir, seq, hostKeyId, phoneId, paddedLength }`. Receivers fail closed and tear down the socket on any header/AAD mismatch, non-sequential or replayed `seq`, padding error, invalid UTF-8 (`fatal: true`), or tag failure. There is no plaintext fallback.
- **One Rust `nshm` for Keychain/Keystore storage only**: because NSH 0.9 core has no keychain API, the phone app includes a single narrow Rust `nshm` solely to read, write, and delete opaque key blobs in iOS Keychain (device-only, non-synced) and Android Keystore-backed storage. It contains **zero** HPKE, ECDH, ECDSA, or framing code. On desktop, the Host stores its remote-control private key in `platformSecretStore` (`examples/desktop-bot-app/src/host/keys/secret-store.ts`), never in `HostStore` SQLite, JSON config, logs, or S1 snapshots; `HostStore` holds only paired phone public keys and non-secret metadata.
- **Release gate**: `@byok-sdk/core`'s RFC 9180 Appendix A.3.1 vectors (`packages/core/src/__tests__/fixtures/rfc9180-a3-1-base.json` via `runRfc9180A31Conformance`), the bidirectional `@hpke/core` interop tests (`runIndependentInterop` in `packages/core/src/__tests__/support/hpke-conformance.ts`), and the direct-channel golden and negative vectors MUST pass under **hardened `nsh test`** (`Policy::harden`), matching ADR-0052's parity gate.

### D5. Remote surface: reuse `RemoteBridgeHost` and keep it in `examples/desktop-bot-app`

- **Reuse the existing allowlist**: the direct remote listener dispatches exclusively through `RemoteBridgeHost` (`examples/desktop-bot-app/src/host/connect/remote-bridge.ts`), reusing `REMOTE_BRIDGE_METHODS` and its transport-independent `call(method, params)` and `subscribe(listener)` (`state`, `changed`, `draft`) interface.
- **No `keys.*`, no settings, no secrets on the phone**: `RemoteBridgeHost`'s compile-time exhaustive `LOCAL_SETUP_HINTS` table denies `keys.*`, `agents.*`, `settings.*`, `connect.*`, `permissions.*`, `effects.*`, `shell.*`, `browser.*`, `tools.*`, `google.*`, `drive.*`, local filesystem resource methods (`bot.resources`, `bot.linkFolder`, `bot.addFile`, `bot.removeResource`, `bot.setFolderAccess`, `bot.memoryFile`, `bot.setConnector`), and `watch.*` secret/auth mutations with `remote_method_forbidden` + `setupHint`. No API key, OAuth credential, or custody secret ever reaches the phone. The phone MVP UI exposes only QR pairing, Bot and thread browsing, sending and streaming turns, answering Asks (including tool permission approve/deny and confirmation cards), and foreground in-app notifications — with no API key or Bot settings screens.
- **Where it lives**: `RemoteBridgeHost` stays in `examples/desktop-bot-app/src/host/connect/remote-bridge.ts` and does **not** move into `packages/*`.
  - Reason: `RemoteBridgeHost` depends on the desktop reference app's private bridge domains (`BridgeMethods`, `HostMethods`, `HostState`, `DraftUpdate`, `BRIDGE_VERSION`). Under ADR-0052 §4 and [ADR-0068](./ADR-0068-gen-ui-a2ui.md) O3, `packages/*` holds public npm SDK packages governed by `check:api-surface`; moving desktop-bot-app's private domain contract into `packages/*` would publish app-specific schemas as public SDK surface.
  - Shared single authority: `composeHost` (`examples/desktop-bot-app/src/host/compose.ts`) creates **one** `createRemoteBridge` instance shared by both the direct mobile remote listener and any optional downstream `ProductAccountAdapter` ([ADR-0065](./ADR-0065-desktop-bridge-domains-connect-usage-permissions.md) D2a). The phone app under `examples/` imports a Node-free, type-only + `REMOTE_BRIDGE_METHODS` contract export from `@byok-sdk/example-desktop-bot-app` so method names and payload shapes stay single-source without pulling Node code into QuickJS, while generic direct-channel crypto and framing live in `@byok-sdk/core`.

### D6. Phone app: NSH under `examples/`, `nsh-longbridge` + `nsh-icon-lucide`, thin phone shell, single theme file

- **Location**: the phone app is a standalone NSH 0.9 app at `examples/mobile-remote-app/`, keeping all UI and rendering code out of `packages/*` (ADR-0052 §4) and isolating its TypeScript root and Cargo manifest from desktop-only crates (`byok-shell`, `nsh-updater`) and Node Host code.
- **UI base and icons (pinned by git rev)**:
  - Component base: [`longbridge/nsh-longbridge`](https://github.com/longbridge/nsh-longbridge) (canonical Apache-2.0, NSH 0.9, one Rust implementation for TSX and Rust, 50+ components including `DataTable`, `NumberInput`, `Combobox`, `Command`, `Sheet`, `Toast`, `Tabs`, three-tier shadcn/ui semantic tokens).
  - Icons: [`native-shell/nsh-icon`](https://github.com/native-shell/nsh-icon) (Apache-2.0), using `nsh-icon-lucide`.
  - Both dependencies MUST be pinned by exact 40-character **git rev** (no floating branch or tag refs).
  - Agent-generated surfaces (`gen-ui`, ADR-0068) and charts (`fin-ui`) share the same shadcn/ui token vocabulary. Any future migration of `fin-ui` base atoms or the desktop app's `ui/` layer to `nsh-longbridge` is out of scope here and requires its own decision.
- **Phone shell only**: upstream `nsh-longbridge` defers mobile shell review, so we author **only** the phone shell inside the phone app under `examples/`:
  - bottom tab bar,
  - navigation stack with swipe-back,
  - safe areas, and
  - pull to refresh.
  Parts that prove general may be upstreamed to `nsh-longbridge`.
- **Brand in one theme file**: because `nsh-longbridge` uses the same shadcn/ui semantic token names as `examples/desktop-bot-app/nsh-app/nsh.json` and `gen-ui`, our brand is expressed in **one theme file** (with Geist and the existing CJK font stacks). Feature screens use semantic tokens only.
- **Capabilities and scoping ADR-0052's `network` ban**:
  - NSH 0.9 on phones provides streaming `fetch` (`NSURLSession` / `HttpURLConnection`) and global `WebSocket` (`tungstenite` + `rustls` with bundled webpki roots, 32 sockets per VM, 8 MiB per message), gated by `network.http` and `network.sockets` in `nsh.json`. Because NSH host patterns allow only `*`, `*.suffix`, or exact hostname — with no CIDR ranges and no runtime grants — and the paired Host address is user-supplied at pairing time, the phone app declares `network.http` and `network.sockets` with host pattern `"*"` **restricted strictly to `https` and `wss` schemes** (no `http`, no `ws`, no raw TCP/UDP).
  - Inside TSX, all network calls pass through one transport module that allows **only the exact paired Host origin** stored in Keychain/Keystore and authenticates the Host against its QR-pinned public key. `Policy::harden` stays enabled; `process`, `fs`, `host`, and `.nshpkg` OTA (`updater.packages`) remain forbidden.
  - **ADR-0052's `network` ban stays desktop-only**: ADR-0052 D2's permanent ban on `network` protects the desktop Shell process that spawns Host and Custody subprocesses. The phone app spawns neither and holds no provider secrets; allowing `network` (`"*"`, `https`/`wss`) on the phone app leaves the desktop app's `capabilities.expected.json` (`network` denied) unchanged.

### D7. Lifecycle, foreground reconciliation, and push

- **No background execution**: NSH 0.9 on phones provides `lifecycle()` only and has no background execution API. iOS and Android may suspend the app seconds after it leaves the foreground, and open WebSockets die with the VM.
- **Foreground reconnect and Host-authoritative Ask reconciliation**: when `lifecycle()` reports the app returning to active/foreground, the phone discards any dead socket, opens a new WebSocket, completes a fresh ephemeral handshake (D4), re-subscribes to `RemoteBridgeHost`, and fetches fresh authoritative state (`status`, `board.view`, `activity.cards`, active thread) from the Host before treating rendered Ask/approval cards as actionable:
  - If the desktop already answered an Ask while the phone was backgrounded, foreground refresh updates the view first so the stale card is no longer actionable.
  - If the user taps approve, reject, or answer and connectivity drops before the Host's acknowledgement arrives, the phone does **not** optimistically mark the Ask completed and does **not** auto-resend on reconnect; upon reconnecting it queries the Host's authoritative state first (relying on Host-owned `approvalId`, `cardId`, and `actionKey` idempotency and stale-approval refusal) before rendering the final state or re-enabling action.
- **No APNs / FCM**: with no vendor server there is no push notification service. Live events and in-app notifications appear only while the app is open. An Ask waits durably on the Host until the user answers it on desktop or opens the phone app. A small push relay is possible later alongside a future VPS Host offer under a separate ADR.

## 3. Restrictions and invariants

| Restriction | Invariant protected | How a downstream does the same job within it |
| --- | --- | --- |
| Remote control runs on its own HTTP/WebSocket listener, off by default, on a separate port; tunnels never point at `listenLoopback` | Tunnel traffic arriving from `127.0.0.1` cannot reach embedded `@byok-sdk/server` routes, widget routes, browser viewer routes, or inbound MCP; turning remote control off immediately cuts off remote ingress without disrupting running Bots | Expose product remote-control ingress on this dedicated remote listener (or a separate product-owned listener with explicit opt-in) and direct all `cloudflared` / `tailscale serve` / reverse-proxy configs strictly to its port |
| Never treat the `Host` header or `127.0.0.1` source IP as an auth boundary; every non-pairing request requires cryptographic pairing auth; unauthenticated pairing and handshake routes sit behind mandatory admission rate limits (listener-wide pairing budget + failure lockout) | A proxy or tunnel that rewrites `Host` and originates from `127.0.0.1` cannot bypass authentication, brute-force pairing codes, or exhaust Host CPU/SQLite via unauthenticated floods | Authenticate every session and frame via the QR-pinned mutual handshake in `@byok-sdk/core`; keep all unauthenticated remote endpoints behind the remote listener's admission limiter, and wire `CreateByokServerOptions.publicRouteLimiter` if `createByokServer` is ever mounted beyond loopback (e.g., a VPS Host) |
| `@byok-sdk/core` is the sole crypto and direct-channel frame implementation (no Rust HPKE/framing fork, no `node:` imports, no plaintext fallback, no reusing `sealed-content` unchanged); the phone's single Rust `nshm` handles Keychain/Keystore storage only | Host (Node/Bun) and phone (hardened QuickJS) execute one canonical byte/AAD/frame specification verified by one vector suite; mutual sender auth and forward secrecy hold without hosted tenant/scope coupling | Import `@byok-sdk/core/direct-channel` on both sides; keep native code strictly to OS key storage; gate every release on RFC 9180 vectors, `@hpke/core` interop, and direct-channel vectors under hardened `nsh test` |
| Remote calls are gated strictly by `RemoteBridgeHost` (`REMOTE_BRIDGE_METHODS`); `keys.*`, `settings.*`, `agents.*`, `connect.*`, `permissions.*`, `effects.*`, `shell.*`, `browser.*`, `tools.*`, local-path resource methods, and secret mutations are denied; no secrets reach the phone | A lost or compromised phone cannot read or mutate API keys, OAuth grants, OS custody entries, local filesystem links, or Host configuration | Add new remote-safe owner actions only to `REMOTE_BRIDGE_METHODS` in `examples/desktop-bot-app/src/host/connect/remote-bridge.ts` (keeping `LOCAL_SETUP_HINTS` exhaustive so denied methods fail closed with a desktop setup hint) and keep all secret custody on the Host |
| Phone app lives under `examples/` (not `packages/*`); UI base is git-rev-pinned `longbridge/nsh-longbridge` + `native-shell/nsh-icon` (`nsh-icon-lucide`) with zero `ShintoKosei/nsh-miuix` code and no separate `nsh-kit` repo; brand stays in one theme file; `network` `"*"` is restricted to `https`/`wss` with a single paired-Host origin gate in TSX; desktop keeps `network` banned | Public npm `packages/*` remain UI-free (ADR-0052 §4); third-party UI stays canonical Apache-2.0 with reproducible rev pins; desktop Shell retains zero network egress; phone traffic cannot downgrade to cleartext or call arbitrary origins | Customize or fork the phone app under `examples/`, override brand tokens in the single theme file, put mobile-only navigation ergonomics in the thin phone shell (or upstream to `nsh-longbridge`), and route every request through the paired-Host origin gate |
| No vendor relay, no STUN/TURN, no APNs/FCM, no background execution; Host is the single authority for Ask/approval state | Zero vendor servers sit on the data or control path; suspended/reconnected phone UI cannot double-submit or misstate Ask decisions | Connect via user-owned Cloudflare Zero Trust (`cloudflared` + Cloudflare One Agent), Tailscale, or a self-hosted/rented VPS Host; reconcile state from the Host on every `lifecycle()` resume using Host idempotency (`approvalId`, `cardId`, `actionKey`); introduce push notifications only in a separate ADR alongside a hosted/VPS offering |

## 4. Consequences and acceptance

- **Crypto parity release gate**: RFC 9180 Appendix A.3.1 vectors (`runRfc9180A31Conformance`), `@hpke/core` bidirectional interop (`runIndependentInterop`), and direct-channel handshake/framing/negative-control vectors pass under hardened `nsh test` (`Policy::harden`) in CI.
- **Host and mock-Host acceptance**:
  - QR pairing establishes a pinned Host key; wrong Host key, tampered AAD/frame, replayed or out-of-order `seq`, and unpaired peers fail closed.
  - Pairing attempts are rate-limited (`429`) before crypto/store work, refused when no pairing window is open, and locked out after failed attempts; `CreateByokServerOptions.publicRouteLimiter` covers public routes on `createByokServer`.
  - Revoking a phone on desktop synchronously drops active WebSockets, retires its keys, and returns `401` on reconnect.
  - `RemoteBridgeHost` denies `keys.*` and `settings.*` with `remote_method_forbidden` and returns no secret data.
  - Foreground Ask reconciliation passes against a mock Host for both cases: (a) desktop answered an Ask while the phone was backgrounded → returning to foreground refreshes state first and disables the stale card; (b) connection drops after tapping an Ask response before receipt arrives → no optimistic completion and no auto-resend on reconnect, reconciling against Host state first.
- **Capability and pin checks**: desktop `capabilities.expected.json` keeps `network` denied; the phone app enforces its own golden `capabilities.expected.json` (`network.http` and `network.sockets` `"*"` limited to `https`/`wss`, `Policy::harden` enabled, `process`/`fs`/`host`/`updater.packages` absent) and verifies exact 40-character git rev pins for `nsh-longbridge` and `nsh-icon`.
- **Setup documentation**: verify Cloudflare One Agent app naming and Zero Trust enrollment steps against Cloudflare's current documentation when writing the user setup guide.

## 5. Rejected alternatives

- **Vendor relay, STUN/TURN signaling, or APNs/FCM push relay**: requires running vendor infrastructure with ongoing cost and puts vendor servers on the control/push path. Deferred to any future rented VPS Host offering under a separate ADR.
- **Reusing `listenLoopback` for remote connections**: `listenLoopback` binds `127.0.0.1` only, enforces an exact `Host` header, refuses WebSocket upgrades, and shares a port with internal `@byok-sdk/server`, widget, and browser-viewer routes.
- **Holding a Cloudflare Access service token or JWT in the phone app**: superseded by running Cloudflare One Agent (WARP) enrolled in the user's own Zero Trust org, which authenticates the device at the network layer so our app holds zero Cloudflare credentials.
- **Implementing HPKE or direct-channel framing in a Rust crate on the phone**: creates a second cryptographic implementation that can drift from `@byok-sdk/core` on Node/Bun.
- **Reusing `@byok-sdk/core`'s `sealed-content` envelope unchanged**: tightly coupled to hosted-wire tenant, scope, epoch, chain head, and Agent fields, and HPKE base mode does not authenticate the sender.
- **Moving `RemoteBridgeHost` into `packages/*`**: would publish private desktop-bot-app domain bridge types into public npm packages (`check:api-surface`).
- **Building a new `aimpact-inc/nsh-kit` repo or copying code from `ShintoKosei/nsh-miuix`**: `ShintoKosei/nsh-miuix` ships a reworded Apache-style `LICENSE` with a narrower patent grant (non-canonical Apache-2.0; writers must not open its source). `longbridge/nsh-longbridge` (canonical Apache-2.0) plus `native-shell/nsh-icon` provides 50+ NSH 0.9 components with matching shadcn/ui tokens directly.

## 6. Open questions (device run required)

The following unknowns come from the #3078 source/docs audit and can only be settled by running on physical iOS and Android devices before shipping (items 1 and 5 determine whether any future exception is viable beyond D6's `https`/`wss` baseline; item 6 determines whether `nsh-extra` can replace the custom Keychain/Keystore `nshm` in D4):

- Whether NSH packaging allows App Transport Security or Android cleartext exceptions for `http://` to a Tailscale or WARP IP.
- Device runtime interop of the crypto provider.
- How a socket behaves during a short stay in the background.
- The default Host header from `cloudflared` and `tailscale serve`.
- Whether a WARP private route is an IP or a hostname.
- Whether `nsh-extra` 0.9 has a keychain.
