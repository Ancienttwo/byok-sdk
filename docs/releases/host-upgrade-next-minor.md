# Host upgrade to the next MINOR

This checklist starts after the published 0.48.0 release. Hosts on an earlier
release first follow the [0.48.0 checklist](host-upgrade-0.48.0.md) and its predecessors.
AiphaBee follows the [0.49.0 AiphaBee checklist](host-upgrade-0.49.0-aiphabee.md) for the Board > Bot > Thread work (#2707): threads, `bot-turn-outcome.v2`, `K8_FORMAT = 8`, Bot reactions, reply-only Turns (#2786), watches, the two-phase connector and per-Bot file scope.

## Native-login agy (#2808)

Supersedes [Default agy detection (#2738)](#default-agy-detection-2738) before release:

- **Runnable by default on the user's own Google sign-in.** With no `runtimes.agy.home` / `resolveKey`, `AgyAdapter` now declares `selectionModes: ['device-default', 'subscription']` and runs `agy` in the login-shell environment against the user's native `~/.gemini` (no `HOME` override, no `--gemini-dir`, no local Gemini proxy). Setting `runtimes.agy.home` and `resolveKey` together adds the optional `'byok'` lane (`byokProviderId: 'google'`) with the SDK-owned home and proxy; the detection-only mode (`runtime_not_configured` / `selectionModes: []`) is removed. `runtimes.agy.model` may be set standalone as the native-lane default model.
- **Auto-select order and `toolAuthorization`.** `DEFAULT_RUNTIME_PREFERENCE` is now `['claude', 'codex', 'agy', 'pi']` (Pi remains the fallback). Because default `agy` is now runnable and does not support `toolAuthorizationAuto`, Hosts that set `toolAuthorization: { default: 'auto' }` without excluding `agy` in `runtimeAllowlist` must set `toolAuthorization.byRuntime.agy: 'all'`.
- **Detection, readers, streaming, isolation, retention.** `detect()` reports `authPresent` via `agy models` on auth-checking probes and omits it on admission (`checkAuth: false`). Native `listModels()` and `accountUsage()` read default state. `messageDraft: true` streams ACP `agent_message_chunk` updates. `capabilities.isolation` reports `false` for user-context/user-MCP bits inherited on the native lane (retaining `userOutputStyle: true` as absent source). Native-lane conversations in `~/.gemini/antigravity-cli` are exempt (`runtime-session-external`) and never swept by `agy-session-store`.

## Wire v9 (#2780)

1. Pause new offers on wire v8, settle in-flight tasks and let devices flush
   their outboxes and terminal receipts. Export needed history with the v8
   build, then stop the old server and daemons.
2. Keep the v8 stores for rollback. Use a fresh embedded SQLite database or a
   fresh hosted PostgreSQL database initialized through
   [0042_wire_v9.sql](../../deploy/sql/0042_wire_v9.sql). Start with fresh daemon
   journals and outboxes, and rotate Host ledgers that contain frozen wire
   work or outbox snapshots.
3. Upgrade the Host, server and daemons together and pair the devices again.
   For a fresh `storeDir` under an existing `productId`, explicitly replace the
   old enrollment or choose a distinct `productId` to preserve it. Wire v8 and
   v9 peers refuse each other's envelopes.
4. Read `minimumVersion` whenever hello or presence includes `versionPolicy`
   and remove readers for `warn` and `qualifiedVersion`. Accept `agy` in
   `RuntimeId` fields for terminal usage, Agent-memory projections and content
   reads and receipts. Verify pairing, harness discovery and terminal delivery
   before resuming traffic.

## Runtime minimum versions (#2772)

Runtime version requirements are now minimums (`>= X`), replacing the pinned qualified-version model ([ADR-060](../adr/ADR-060-runtime-minimum-versions.md), superseding ADR-044 §2.2/§2.3 and D3).

- **Policy shape (`DaemonConfig.runtimes.<id>.versionPolicy` and adapter `versionPolicy` options).** Replace `{ qualifiedVersion, unqualified, allow?, warn?, block? }` with `{ minimumVersion, block? }` (`minimumVersion` must be a valid semver string; `block` remains Host-only). Unknown or legacy keys (`qualifiedVersion`, `unqualified`, `allow`, `warn`) are rejected by `config check` and adapter construction with `invalid_version_policy`.
- **Verdict and observation shape.** `RuntimeVersionVerdict` is `{ state: 'allow', minimumVersion } | { state: 'block', minimumVersion, matched }` (where `matched` is the Host block spec, `'<minimumVersion'`, or `'unreadable'`). Remove branches for `versionVerdict.state === 'warn'`, `RuntimeObservation.qualifiedVersion`, and `runtime_version_unqualified` advisories.
- **Below-minimum detection refusal and required upgrade advice.** Any installed CLI strictly below `minimumVersion` now reports `detect()` as `{ kind: 'refused', reason: 'version_unsupported', unsupportedVersion: { installedVersion, requiredVersion: minimumVersion } }` with `upgrade: { state: 'required', installedVersion?, minimumVersion, command }` and maps to `runtimeUnavailable.cause: 'version_blocked'` (`retryable: false`). Remove handling for the removed `upgrade.state === 'available'` and `upgrade.qualifiedVersion` fields (use `upgrade.minimumVersion`).
- **Managed upgrades.** `upgradeRuntime` for managed runtimes (`claude`, `codex`, `dsh`, `opencode`) now installs npm `latest` and publishes atomically only when the probed version is `>= minimumVersion`.
- **Wire discovery projection.** Hello and presence carry the optional `HarnessInfo.versionPolicy` object with `state: 'allow' | 'block'` and a required `minimumVersion` on wire v9.
- **Desktop Host projection.** `examples/desktop-bot-app/src/host/settings` `RuntimeView` drops `qualifiedVersion` and `verdict: 'warn'`, exposing `verdict?: 'allow' | 'block'`, `minimumVersion?: string`, and `unsupportedVersion`.

## OAR 0.142.0 (#2660)

- Remove `allowPrintMode` from `AgyAdapter.accountUsage()` and `RuntimeAdapter.accountUsage()` calls and from `runtimes.usage` control requests. Use `RuntimeReadOptions` where code named `RuntimeAccountUsageOptions`. Antigravity quota reads no longer need an opt-in, and `print_mode_disabled` is no longer returned. The SDK-owned reader first runs `agy models`. It returns `reauth_required` when agy reports a signed-out account, and runs `/usage` only after a confirmed login. A `runtimes.usage` request that still sends `allowPrintMode` fails with `bad_request`. agy runs in the SDK-owned home, so these commands do not start the stdio MCP servers in the user's own `~/.gemini/config/mcp_config.json`.

## OAR 0.144.0 and Pi 1.8.0 (#2748)

- **Durable replicas are refused.** pi-durable 1.8.0 writes SQLite schema 3. A durable replica written by 0.48.x or earlier holds schema 2 and is refused at open with `DurableReplicaFormatError` (`DURABLE_REPLICA_FORMAT`); `byok-agent upgrade check --store` reports it `rejected`. The file is left unchanged and is not migrated. Replicas are per execution, so settle or abandon in-flight durable Pi executions before upgrading, then remove the refused replicas under `<storeDir>/durable-replicas/`.
- **Pi 1.8.0 closure.** Re-prepare Pi inputs bound to the 1.7.0 closure; they decline with `preparation_runtime_identity_mismatch`. Rebind Host accounting rulings to the new runtime identity string to avoid `accounting_policy_inapplicable`.
- **Keys catalog.** The pinned keys catalog follows pi-ai 1.8.0 and drops 69 model IDs, among them `anthropic/claude-sonnet-4-5`, `anthropic/claude-sonnet-4-5-20250929`, `openrouter/google/gemini-2.5-pro`, `openrouter/google/gemini-2.5-flash` and `opencode-go/kimi-k2.7-code`. Review `ModelRoutePolicy.default_models` and saved profiles against `PI_MODEL_CATALOG` and select replacements.
- **Native CLI minimums.** Claude Code 2.1.336, Codex 0.174.0, Antigravity CLI 1.5.22 and Grok CLI 1.0.100 are the SDK minimums for those runtimes. Upgrade any installation below its minimum before admitting work.
- **OpenCode temporary directory.** When the configured `TMPDIR` is missing, the OpenCode prompt configuration directory (vendored OAR `privateTempDir`) creates it; when it is unusable on POSIX it falls back to `/tmp` and write one `[oar] privateTempDir: ...` line to the daemon's stderr per directory and error.

## Default agy detection (#2738)

> Superseded before release by [Native-login agy (#2808)](#native-login-agy-2808): without `runtimes.agy.home` and `resolveKey`, `agy` now runs on the user's own Google sign-in instead of being detection-only.

- With no `runtimeAllowlist`, the daemon now also builds Antigravity (`agy`) and reports it in `status().runtimes`, `byok-agent runtimes`, and `doctor`. Hosts that render runtimes should expect the extra row. To keep the previous set, list `runtimeAllowlist: ['pi', 'claude', 'codex']`.
- Setting `runtimes.agy.home` and `resolveKey` together adds the optional Gemini-key `byok` lane (`runtimeAllowlist` no longer needs to list `agy`). Setting only one of `home` and `resolveKey` is a config error; `model` may be set standalone for the native lane.
- `AgyAdapterOptions.home` and `resolveKey` are optional. `new AgyAdapter({})` builds the native-login adapter (`selectionModes: ['device-default', 'subscription']`).

## Bot threads (#2712)

`@byok-sdk/protocol`, `@byok-sdk/bot-collaboration` and `@byok-sdk/client` ship this change together; upgrade the Host and its devices at the same time. The design is [ADR-057](../adr/ADR-057-bot-threads.md) and the contract is in the spec under [K8 Bot threads](../spec.md#k8-bot-threads-2712).

- **New ledger.** The K8 ledger is format 8 (threads, Bot message reactions of #2751 / ADR-057 §7, the watch rows of [Numeric watches](#numeric-watches-adr-059), and the card runs of the [two-phase card connector](#two-phase-card-connector-2720)). A ledger of an earlier format (0.48.x and earlier write format 3, and earlier pre-release format 7 owner reactions) is refused at open with `HostStoreFormatError` (`host_store_format_unsupported`) and left unchanged; there is no migrator. Finish or abandon in-flight Bot collaboration work, then open a new ledger file at a new path. An owner switch export from the previous release (version 2) is refused too: the export is now version 3.
- **Name the thread on every input.** `Bot.input(key, input, { threadId })` and `Bot.inputRoot(key, { threadId })` take a target thread; there is no default. Route IM and existing single-conversation inputs to `bot.mainThreadId(botId)`. A hosted or embedded Host that builds input commands itself puts `threadId` in the command and keys the command id by `hash(['input', threadId, key])`.
- **Use the thread API.** `openThread(botId, { requestId, title })` creates an owner thread only; send its first message with `input`. Read each thread's state with `threadStatus(threadId, viewer?)` and record views with `markThreadViewed`; do not compute status yourself. `closeThread`, `reopenThread`, `threads` and `forward` complete the owner set. A Bot reply forwarded by the owner needs its text as `body`. Bot emoji reactions (#2751, ADR-057 §7) apply at Turn end through the `react` outcome action on live human inputs of the Turn's own thread (up to 3 per Turn, 8 per message `REACTION_MAX_PER_MESSAGE`, idempotent add), live in `ThreadsState.reactions[reactionMessageKey(ref)]` as `string[]`, appear briefly inline on past history lines (`[reacted: …]`), and drop with their Turn on retention; `ThreadErrorCode` gains `not_reactable`, `invalid_emoji` and `reaction_limit`.
- **External history.** A `history` port receives `{ botId, threadId, turnId }` and each returned `ContextTurn` carries `threadId`. A row from another thread refuses the whole history.
- **IM delivery.** IM carries only the `main` thread. Pass `threadLink(threadId)` in `ChannelOptions` (or to `queueDelivery`) to send a notice with the thread's title and link for other threads; without it they are audited `thread_not_main` and not sent.
- **Outcome contract v2.** `BOT_TURN_OUTCOME_CONTRACT` is `bot-turn-outcome.v2` with `open_thread`, `forward_to_thread`, `react` (1–3 `{ messageRef, emoji }` items validated with `isReactionEmoji` / `REACTION_EMOJI_MAX_BYTES`, refusing `invalid-emoji` and `duplicate-reaction`), `status_note` and a required `delegate[].title`. A device declines an offer that names any other `bot-turn-outcome.*` contract with `result_contract_unknown`. `RESULT_SCHEMA_MAX_BYTES` is 32 KiB and `RESULT_OUTCOME_MAX_BYTES` 128 KiB.
- **Exhaustive switches.** `SealReason` gains `thread_closed`, `WouldDoAction` gains `open_thread`, `TurnAction` gains `open_thread`, `forward_to_thread` and `react`, `Command` gains the thread commands, and `TurnSource` and `ThreadErrorCode` are new unions.

## Numeric watches (ADR-059)

`@byok-sdk/bot-collaboration` now holds the K8 side of watches. The design is [ADR-059](../adr/ADR-059-watch-triggers.md) and the contract is in the spec under [K8 watches](../spec.md#k8-watches-adr-059). A Host without `BotOptions.watches` changes nothing but the exhaustive switches below.

- **Wire watches in a Topology L Host.** Pass `BotOptions.watches` with the template's `catalog`, a synchronous `facts()` (connection, secret states and the last validated `/v1/status`, kept in memory) and `dryRun(config, signal)` on the bound Worker. Construct `createWatchInboxReader` from `@byok-sdk/watch-worker/inbox` with `commit: hits => bot.recordWatchHits(bindingId, hits)`; `recordWatchHits` is the only entry for hits, and the reader acknowledges a page only after it resolves.
- **Make the Worker admin write.** A confirmed `watch_*` card and `setWatchState(watchId, state)` write the K8 watch row; the Host then writes the watch to the Worker through its `byok-cloudflare-custody` role. The `watch_*` branch names belong to K8: a Host offer that names one is refused at construction.
- **Render watch threads.** `threads(botId)` returns `watch` threads, one per watch. `closeThread` refuses one with `watch_open` until its watch is removed; offer pause or remove instead. An idle watch thread's status reason is `{ kind: 'watch', state, health?, lastCheckedAt?, nextCheckAt? }`.
- **Keep an unfinished connect.** `connectWatchWorker` reads the account's workers.dev subdomain before it uploads, and reports a failure whose upload may have landed as `connect_incomplete` (a new `WatchCustodyErrorCode`) naming the script; `watchScriptName(bindingId)` is exported from `@byok-sdk/watch-worker/custody`. Clear a pending binding only on another code; on `connect_incomplete` keep the binding id until the owner has deleted that Worker.
- **Offer only the watch branches.** `OutcomeOffer.confirmable` may be empty; `confirmable_action` then carries only K8's `watch_*` branches while `BotOptions.watches` is set, and is not offered otherwise. A desktop Host with no other confirmable action offers `[]` instead of a placeholder branch.
- **Topology H.** Watches run only on a Topology L Host. The owner switch export refuses a ledger with a live watch, a pending hit or a pending dry run with `watch_topology_unsupported`; remove the watches first.
- **Exhaustive switches.** `SwitchExportRefusal` gains `watch_topology_unsupported`; `TurnSource` gains `watch`, `ThreadOrigin` gains `watch` and `ThreadErrorCode` gains `watch_open`.

## Owner routine APIs (#2713)

- Pass the Bot first: `setRoutineLifecycle(botId, id, value)` and `updateRoutine(botId, action)`. A Host with one Bot passes the `botId` of its `BotOptions`. A routine of another Bot is refused as unavailable. Both are owner APIs and take the owner principal like `openThread`.
- List routines with `routines(botId?)` instead of reading K4 routine rows: each entry adds the routine's `threadId` and `nextRunAt` (absent while paused, completed or between versions). A routine thread's status stays `threadStatus(threadId)`.

## Two-phase card connector (#2720)

- Replace `BotOptions.connector` with `{ start(card, signal) }`. `start` receives `{ id, action, draft, deadlineAt }`, returns once the connector has taken the card over (within `connectorStartTimeoutMs`, default 5 s), and throws when it did not. Report the end of the effect with `bot.settleCard(cardId, { result } | { error })`; a short action calls it right after its work. Remove `connectorTimeoutMs`.
- Add `runDeadlineMs` (1 s to 15 min) to every `ConfirmableSpec` in `BotOptions.outcome.confirmable` and `SyncOptions.offer`; K8's own `watch_*` branches run for 60 s (`WATCH_RUN_DEADLINE_MS`). A run with no settle by then ends with `CONNECTOR_OUTCOME_UNKNOWN` (`runEnd: 'deadline'`), and the late settle returns `{ outcome: 'refused', reasonCode: 'card_not_running' }`.
- Give the owner `bot.cancelCard(cardId)` (H: `HostedCommandEntry.cancelCard`). A Host restart ends every running card as `restart`.
- A running card makes its thread `working` with reason `{ kind: 'action', cardId }`; handle the new `ThreadStatusReason` kind in exhaustive switches. `closeThread` ends a running card as `cancelled`, and the closed thread starts no `action_result` Turn for it.
- K8 ledgers are format 8. A ledger of an earlier format is refused at open with `host_store_format_unsupported`: create a new ledger. The hosted example's store version is 7, and its sender takes `connectorStartTimeoutMs` and the sync `offer`; its connector settles through `store.settleCard`. [Spec](../spec.md#k8-confirmation-card-connector-adr-058-d4)
