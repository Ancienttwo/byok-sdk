# Host upgrade to 0.49.0

This checklist covers the upgrade from 0.48.0 to the published 0.49.0
release. Hosts on an earlier release first follow the
[0.48.0 checklist](host-upgrade-0.48.0.md) and its predecessors.

0.49.0 moves the wire to v9. Wire v8 and v9 peers refuse each other, so the
Host, server and daemons upgrade together onto fresh wire stores. K8 ledgers
and durable Pi replicas written by 0.48.x are refused and are rebuilt, not
migrated. The 0.48.0 → 0.49.0
[archived upgrade manifest](../../packages/client/upgrade-history/0.48.0-0.49.0.json) records 19
breaking and 26 additive entries. All public `@byok-sdk/*` packages move to
0.49.0 together, including the first publication of `@byok-sdk/watch-worker`.

AiphaBee, and any Host that embeds K8 the same way, also reads the
[0.49.0 AiphaBee checklist](host-upgrade-0.49.0-aiphabee.md). It walks the
Board > Bot > Thread work (#2707) file by file.

## Upgrade order

1. Drain wire v8 work and export the history you need with the 0.48.0
   build ([Wire v9](#wire-v9-2780)). Settle or abandon in-flight K8
   collaboration work and durable Pi executions.
2. Run the read-only store prechecks before opening any store, including
   `inspectLedger` for the K8 ledger beside `inspectDaemonStores`,
   `inspectSqliteStore` and `inspectProviderProfileStore`. Stop cleanly on any
   verdict other than `accepted` or `absent`; never restart-loop.
   [Store compatibility precheck](../upgrade-manifest.md#store-compatibility-precheck)
3. Upgrade every `@byok-sdk/*` package to 0.49.0 together, on the Host, the
   server and every daemon. Apply the code changes below in the same release.
4. Start on fresh stores: a fresh server database, fresh daemon journals, a
   new K8 ledger path ([K8 ledger format 8](#k8-ledger-format-8)) and no
   0.48.x durable Pi replicas. Pair the devices again.
5. Re-apply per-Bot file scopes before `daemon.start()`, then run
   `byok-agent upgrade check --from 0.48.0`. Verify pairing, harness
   discovery and terminal delivery before resuming traffic.

## Wire v9 (#2780)

1. Pause new offers on wire v8, settle in-flight tasks and let devices flush
   their outboxes and terminal receipts. Export needed history with the v8
   build, then stop the old server and daemons.
2. Keep the v8 stores for rollback. Use a fresh embedded SQLite database or a
   fresh hosted PostgreSQL database initialized through
   [0042_wire_v9.sql](../../deploy/sql/0042_wire_v9.sql). Hosted Postgres
   stores open only at wire epoch 9. Start with fresh daemon journals and
   outboxes, and rotate Host ledgers that contain frozen wire work or outbox
   snapshots.
3. Upgrade the Host, server and daemons together and pair the devices again.
   For a fresh `storeDir` under an existing `productId`, explicitly replace the
   old enrollment or choose a distinct `productId` to preserve it. Wire v8 and
   v9 peers refuse each other's envelopes.
4. Read `minimumVersion` whenever hello or presence includes `versionPolicy`
   and remove readers for `warn` and `qualifiedVersion`. Accept `agy` in
   `RuntimeId` fields for terminal usage, Agent-memory projections, content
   reads and receipts, and in `DaemonConfig.runtimePreference`. Verify
   pairing, harness discovery and terminal delivery before resuming traffic.

[Protocol](../protocol.md#freeze-rule) ·
[Refs #2780](https://github.com/Ancienttwo/byok-sdk/issues/2780)

## Runtime minimum versions (#2772)

Runtime version requirements are now minimums (`>= X`), replacing the pinned
qualified-version model
([ADR-060](../adr/ADR-0060-runtime-minimum-versions.md), superseding ADR-044
§2.2/§2.3 and D3).

- **Built-in minimums.** `MINIMUM_<X>_VERSION` replaces
  `QUALIFIED_<X>_VERSION`: agy 1.5.22, Claude Code 2.1.336, Codex 0.174.0,
  DSH 0.2.2-rc.1, Grok CLI 1.0.100, OpenCode 1.19.5, and Pi at the bundled
  1.8.0 pin. `CursorAdapter` has no default minimum unless the Host supplies
  `versionPolicy`. Upgrade any installation below its minimum before
  admitting work.
- **Policy shape (`DaemonConfig.runtimes.<id>.versionPolicy` and adapter
  `versionPolicy` options).** Replace
  `{ qualifiedVersion, unqualified, allow?, warn?, block? }` with
  `{ minimumVersion, block? }`. `block` remains Host-only. Legacy keys are
  rejected by `config check` and adapter construction with
  `invalid_version_policy`.
- **Verdict and observation shape.** `RuntimeVersionVerdict` is
  `{ state: 'allow', minimumVersion } | { state: 'block', minimumVersion, matched }`.
  Remove branches for `versionVerdict.state === 'warn'`,
  `RuntimeObservation.qualifiedVersion` and `runtime_version_unqualified`
  advisories.
- **Below-minimum refusal.** An installed CLI below `minimumVersion` reports
  `detect()` as `{ kind: 'refused', reason: 'version_unsupported', unsupportedVersion }`
  with `upgrade: { state: 'required', installedVersion?, minimumVersion, command }`
  and maps to `runtimeUnavailable.cause: 'version_blocked'`
  (`retryable: false`). `upgrade.state: 'available'` and
  `upgrade.qualifiedVersion` are removed.
- **Managed upgrades.** `upgradeRuntime` for `claude`, `codex`, `dsh` and
  `opencode` installs npm `latest` and publishes only when the probed version
  is at least `minimumVersion`.

## OAR 0.144.0 and Pi 1.8.0 (#2748)

- **Durable replicas are refused.** pi-durable 1.8.0 writes SQLite schema 3.
  A durable replica written by 0.48.x or earlier holds schema 2 and is refused
  at open with `DurableReplicaFormatError` (`DURABLE_REPLICA_FORMAT`);
  `byok-agent upgrade check --store` reports it `rejected`. The file is left
  unchanged and is not migrated. Replicas are per execution, so settle or
  abandon in-flight durable Pi executions before upgrading, then remove the
  refused replicas under `<storeDir>/durable-replicas/`.
- **Pi 1.8.0 closure.** Re-prepare Pi inputs bound to the 1.7.0 closure; they
  decline with `preparation_runtime_identity_mismatch`. Rebind Host accounting
  rulings to the new runtime identity to avoid `accounting_policy_inapplicable`.
- **Keys catalog.** The pinned keys catalog follows pi-ai 1.8.0 and drops 69
  model IDs, among them `anthropic/claude-sonnet-4-5`,
  `anthropic/claude-sonnet-4-5-20250929`, `openrouter/google/gemini-2.5-pro`,
  `openrouter/google/gemini-2.5-flash` and `opencode-go/kimi-k2.7-code`.
  Review `ModelRoutePolicy.default_models` and saved profiles against
  `PI_MODEL_CATALOG` and select replacements.
- **OpenCode temporary directory.** When the configured `TMPDIR` is missing,
  the OpenCode prompt configuration directory creates it. When it is unusable
  on POSIX, it falls back to `/tmp` and writes one `[oar] privateTempDir: ...`
  line to the daemon's stderr per directory and error.

## OAR 0.142.0 (#2660)

Remove `allowPrintMode` from `AgyAdapter.accountUsage()` and
`RuntimeAdapter.accountUsage()` calls and from `runtimes.usage` control
requests. Use `RuntimeReadOptions` where code named
`RuntimeAccountUsageOptions`. Antigravity quota reads no longer need an
opt-in, and `print_mode_disabled` is no longer returned. The SDK-owned reader
first runs `agy models`, returns `reauth_required` for a signed-out account,
and runs `/usage` only after a confirmed login. A `runtimes.usage` request
that still sends `allowPrintMode` fails with `bad_request`.

## Antigravity by default (#2738, #2808)

- **Built and runnable by default.** With no `runtimeAllowlist`, the daemon
  builds Antigravity (`agy`) beside Pi, Claude Code and Codex and reports it
  in `status().runtimes`, `byok-agent runtimes` and `doctor`. With no
  `runtimes.agy.home` and `resolveKey`, `AgyAdapter` declares
  `selectionModes: ['device-default', 'subscription']` and runs `agy` on the
  user's own Google sign-in, in the login-shell environment and native
  `~/.gemini`. To keep the previous set, list
  `runtimeAllowlist: ['pi', 'claude', 'codex']`.
- **Optional `byok` lane.** Set `runtimes.agy.home` and `resolveKey`
  together to add the `'byok'` lane (`byokProviderId: 'google'`) with the
  SDK-owned home and Gemini proxy. Setting only one of them is a config error.
  `runtimes.agy.model` may be set alone as the native-lane default model.
- **Auto-select and `toolAuthorization`.** `DEFAULT_RUNTIME_PREFERENCE` is
  `['claude', 'codex', 'agy', 'pi']`. Default `agy` does not support
  `toolAuthorizationAuto`, so a Host that sets
  `toolAuthorization: { default: 'auto' }` without excluding `agy` must set
  `toolAuthorization.byRuntime.agy: 'all'`.
- **Detection and isolation.** `detect()` reports `authPresent` through
  `agy models` on auth-checking probes and omits it on admission.
  `capabilities.isolation` reports `false` for the user-context and user-MCP
  bits inherited on the native lane. Native-lane conversations in
  `~/.gemini/antigravity-cli` are `runtime-session-external` and never swept
  by `agy-session-store`.

## Claude sessions (#2621, #2816)

- Every Claude adapter session denies `EnterPlanMode` and `ExitPlanMode`,
  with no option to turn this off. Remove any Host flow that waits for Claude
  to enter or leave plan mode.
- `ClaudeAdapter` supports task-scoped skills; see
  [Task-scoped skills](#task-scoped-skills-2576-2577).

## Bot threads (#2712)

`@byok-sdk/protocol`, `@byok-sdk/bot-collaboration` and `@byok-sdk/client`
ship this change together; upgrade the Host and its devices at the same time.
The design is [ADR-057](../adr/ADR-0057-bot-threads.md) and the contract is in
the spec under [K8 Bot threads](../spec.md#k8-bot-threads-2712).

- **Name the thread on every input.** `Bot.input(key, input, { threadId })`
  and `Bot.inputRoot(key, { threadId })` take a target thread; there is no
  default. Route IM and existing single-conversation inputs to
  `bot.mainThreadId(botId)`. A hosted or embedded Host that builds input
  commands itself puts `threadId` in the command and keys the command id by
  `hash(['input', threadId, key])`.
- **Use the thread API.** `openThread(botId, { requestId, title })` creates
  an owner thread only; send its first message with `input`. Read each
  thread's state with `threadStatus(threadId, viewer?)` and record views with
  `markThreadViewed`; do not compute status in the Host. `closeThread`,
  `reopenThread`, `threads` and `forward` complete the owner set. A Bot reply
  forwarded by the owner needs its text as `body`.
- **The `history` port is per thread.** `BotOptions.history` receives
  `{ botId, threadId, turnId }` and each returned `ContextTurn` carries
  `threadId`. A row from another thread refuses the whole history. Daily
  dreams call `history` with `threadId: null` to read all of the Bot's
  threads.
- **IM delivery.** IM carries only the `main` thread. Pass
  `threadLink(threadId)` in `ChannelOptions` (or to `queueDelivery`) to send a
  notice with the thread's title and link for other threads; without it they
  are audited `thread_not_main` and not sent.
- **Bot reactions (#2751, ADR-057 §7).** A Bot reacts with emoji to live
  human inputs of its Turn's own thread through the `react` outcome action:
  up to 3 per Turn and 8 per message (`REACTION_MAX_PER_MESSAGE`),
  idempotent. Read them from `ThreadsState.reactions[reactionMessageKey(ref)]`
  as `string[]`; there is no owner write path.
- **Exhaustive switches.** `SealReason` gains `thread_closed`,
  `WouldDoAction` gains `open_thread`, `TurnAction` gains `open_thread`,
  `forward_to_thread` and `react`, `Command` gains the thread commands, and
  `TurnSource`, `ThreadOrigin`, `ThreadStatusReason` and `ThreadErrorCode`
  (including `not_reactable`, `invalid_emoji` and `reaction_limit`) are new
  unions. The owner switch export is version 3; version 2 is refused.

## Bot turn outcome v2 (#2712, #2751)

- `BOT_TURN_OUTCOME_CONTRACT` is `bot-turn-outcome.v2`, and v1 is removed.
  v2 adds `open_thread`, `forward_to_thread`, `react` (1–3
  `{ messageRef, emoji }` items checked with `isReactionEmoji`), `status_note`
  and a required `delegate[].title`.
- A device declines an offer that names any other `bot-turn-outcome.*`
  contract with `result_contract_unknown`, and `validateResultOutcome` fails
  with `contract-unknown`. Upgrade the Host and its devices together.
- `RESULT_SCHEMA_MAX_BYTES` is 32 KiB and `RESULT_OUTCOME_MAX_BYTES` 128 KiB.

## Bot Turn replies (#2786)

- A Bot Turn's final answer is its reply; `submit_result` only dispatches
  work. A `result-document` task that staged nothing completes with `{}` when
  the frozen schema admits it and the Agent never called `submit_result`. A
  call that staged nothing and was not retried still fails as
  `result_not_submitted`.
- `send_agent_message` and `agent_messages.publish` take only `body`; the
  content type comes from the offer, and a `contentType` argument is refused
  with `-32602`. Upgrade the daemon and its bundled helpers together, and
  remove Host prompt text that tells Bots to call `submit_result` on
  reply-only Turns.

## K8 ledger format 8

The K8 ledger is format 8: threads, Bot reactions, watch rows and the
two-phase card runs. A ledger of an earlier format (0.48.x writes format 3)
is refused at open with `HostStoreFormatError`
(`host_store_format_unsupported`) and left unchanged. There is no migrator:
format-3 ledgers are rebuilt, not migrated. Finish or abandon in-flight Bot
collaboration work, run `inspectLedger` before opening, then open a new
ledger file at a new path. A Host's own "start fresh" should move old stores
aside rather than delete them.

## Numeric watches (ADR-059)

`@byok-sdk/protocol/watch` is the single source of the watch config, the
data-source catalog, the check calendar and the `watch-inbox.v1` wire shapes.
The new `@byok-sdk/watch-worker` package is the Worker template, the Host's
outbound inbox reader (`/inbox`) and the custody role's Cloudflare operations
(`/custody`). `@byok-sdk/bot-collaboration` holds the K8 side. The design is
[ADR-059](../adr/ADR-0059-watch-triggers.md) and the contract is in the spec
under [K8 watches](../spec.md#k8-watches-adr-059). A Host without
`BotOptions.watches` changes nothing but the exhaustive switches below.

- **Wire watches in a Topology L Host.** Pass `BotOptions.watches` with the
  template's `catalog`, a synchronous `facts()` (connection, secret states,
  the last validated `/v1/status`, and `bots`, the Bots the owner lets use
  watches), `hostBranches` and `dryRun(config, signal)` on the bound Worker.
  Construct `createWatchInboxReader` from `@byok-sdk/watch-worker/inbox` with
  `commit: hits => bot.recordWatchHits(bindingId, hits)`; `recordWatchHits` is
  the only entry for hits, and the reader acknowledges a page only after it
  resolves.
- **Make the Worker admin write.** A confirmed `watch_*` card and
  `setWatchState(watchId, state)` write the K8 watch row; the Host then
  writes the watch to the Worker through its custody role. The `watch_*`
  branch names belong to K8: a Host offer that names one is refused at
  construction, and `OutcomeOffer.confirmable` may be `[]`.
- **Render watch threads.** `threads(botId)` returns one `watch` thread per
  watch. `closeThread` refuses one with `watch_open` until its watch is
  removed.
- **Keep an unfinished connect.** On `WatchCustodyError` code
  `connect_incomplete`, keep the binding id until the owner has deleted
  `watchScriptName(bindingId)`.
- **Template upgrades.** Before switching a Worker template, run
  `analyzeWatchUpgradeImpact` against the target `WATCH_CATALOG` to list the
  standing watches that it would break.
- **Topology H.** Watches run only on a Topology L Host. The owner switch
  export refuses a ledger with a live watch, a pending hit or a pending dry
  run with `watch_topology_unsupported`.
- **Exhaustive switches.** `SwitchExportRefusal` gains
  `watch_topology_unsupported`, `TurnSource` and `ThreadOrigin` gain `watch`,
  `ThreadErrorCode` gains `watch_open` and `WatchErrorCode` includes
  `watch_not_enabled`.

## Owner routine APIs (#2713)

- Pass the Bot first: `setRoutineLifecycle(botId, id, value)` and
  `updateRoutine(botId, action)`. A Host with one Bot passes the `botId` of
  its `BotOptions`. A routine of another Bot is refused as unavailable. Both
  are owner APIs and take the owner principal like `openThread`.
- List routines with `routines(botId?)` instead of reading K4 routine rows:
  each entry adds the routine's `threadId` and `nextRunAt`.

## Per-Bot file scope (#2713)

`Daemon.setAgentFileScope(agentId, fileScope)` gives one Agent its own file
scope (ADR-043 §11); `undefined` clears it. It requires
`DaemonConfig.agentHome`, and the root ids `home`, `run` and `skills` are
reserved. Scopes live only in daemon memory: persist them in the Host store
and call `setAgentFileScope` for every scoped Bot after `createDaemon` and
before `daemon.start()`. Only `PiAdapter` enforces file scope; a scoped offer
on another runtime declines before claim with `file_scope_unsupported`.

## Two-phase card connector (#2720)

- Replace `BotOptions.connector` with `{ start(card, signal) }`. `start`
  receives `{ id, action, draft, deadlineAt }`, returns once the connector has
  taken the card over (within `connectorStartTimeoutMs`, default 5 s), and
  throws when it did not. Report the end of the effect with
  `bot.settleCard(cardId, { result } | { error })`. Remove
  `connectorTimeoutMs`.
- Add `runDeadlineMs` (1 s to 15 min) to every `ConfirmableSpec`. K8's own
  `watch_*` branches run for 60 s. A run with no settle by then ends with
  `CONNECTOR_OUTCOME_UNKNOWN`, and the late settle returns
  `{ outcome: 'refused', reasonCode: 'card_not_running' }`.
- Give the owner `bot.cancelCard(cardId)`. A Host restart ends every running
  card as `restart`. A running card makes its thread `working` with reason
  `{ kind: 'action', cardId }`, and `closeThread` ends it as `cancelled`.
- `BotOptions.connector` may add a synchronous `validateDraft(action, draft)`
  (#2837). A returned reason rejects the action as `invalid_draft` into the
  Bot's next Turn on the same thread, before a card exists.
  [Spec](../spec.md#k8-confirmation-card-connector-adr-058-d4)

## External-effect cards (#2714, ADR-058)

- Never mount browser control, desktop control or Cloudflare writes on the
  model runtime. Run them only through `confirmable_action` cards, executed
  by separate runner and custody processes.
  [ADR-058](../adr/ADR-0058-external-effect-tools.md)
- `BotCollaboration.setOffer(offer)` replaces the outcome offer for Turns
  frozen after it. A confirmed card whose action the new offer lacks fails
  without starting. `BotOptions.draftChoices(botId)` and
  `SyncOptions.draftChoices` supply each Bot's values of a top-level draft
  `enum`, checked by `applyDraftChoices`.
- On Windows, `@byok-sdk/client/adapters` exports `assignOwnedProcessToJob`,
  `OwnedTreeJob` and `Win32JobObjectFailure`, so a Host can put its own runner
  tree in a kill-on-close Job Object without duplicating native bindings.

## Task-scoped skills (#2576, #2577)

- Register Host skills in `DaemonConfig.skills` (the bytes-locked
  `SkillRegistry`, reloaded with `Daemon.reloadSkills` or control-socket
  `skills.reload`) and select them per offer or template with
  `requiredSkills`. The daemon resolves the selection from one registry
  snapshot and verifies the bytes before claim.
  [Spec](../spec.md#task-scoped-skills)
- Remove `agentSkillPaths` from Pi adapter and runtime config, and remove
  `projectSkillPack` and `ProjectedSkillPack`. Keep `installSkillPacks` for
  pack sources. Rename any `toolAuthorization.fileScope.roots` entry with id
  `skills`, which the SDK now reserves. Upgrade the Pi adapter and RPC host
  together for launch format v12.
- Hosts that construct a runtime operation manifest supply
  `requiredSkillIds`; pass `[]` for operations without selected skills.
- `RuntimeCapabilities.skills` reports support. Ordinary Pi RPC and
  `ClaudeAdapter` (an isolated per-session plugin directory) support
  task-scoped skills; auto-selection skips runtimes without it.

## Host toolset task context (#2624)

Set `taskContext: true` on every `DaemonConfig.mcpToolsets` server that calls
`requestTaskAssertion`. The daemon appends the task-context path only to
servers that declare it, and probes every server with its configured argv.
[Spec](../spec.md#task-scoped-tool-authority-byok-task-assertion-v1)

## Host MCP toolsets

- **Host-reserved toolsets (#2634).** Embedded Hosts can set
  `DaemonConfig.hostReservedToolsets` at construction. Offers select them by
  id. Construction and reload refuse id and server-name overlaps with user
  toolsets. [Spec](../spec.md#embedded-host-reserved-toolsets)
- **17 toolsets (#2634).** Offers and input preparation accept 17
  `requiredToolsets`. Senders require the `extended-toolset-selection` device
  flag for more than 16.
- **Per-Bot toolsets (#2592, #2549).** `TeamSnapshotBot` and `BotProfile`
  take optional `toolsets` and an optional `dreaming?: false` opt-out.
  `BotCollaboration.setReadOnlyToolsets` updates the Host allowlist at run
  time and refuses to remove ids that active Bots or outstanding work need.
- **Refusal codes (#2598).** Read typed codes from
  `McpToolsetValidationError` and the two revision-conflict errors.
- **Server-name collisions (#2603).** Call `collidingMcpToolsetServerName`
  from `@byok-sdk/protocol/constants` instead of keeping a local copy.
- **Live observation index (#2628).** `Daemon.readTaskMcpObservations` and
  `Daemon.waitForTaskMcpObservations` read a live task's bounded direct MCP
  observations and its frozen server-to-toolset bindings.
  [Spec](../spec.md#in-process-task-mcp-observation-index)
- **Observed tools (#2704).** `McpToolsetStatus.observedTools` lists the tool
  names each server answered to the daemon's own `tools/list` probe.

## Loopback MCP gateway (#2778, #2783)

- For ordinary tasks, the daemon puts any selected MCP server that is an
  `McpHttpServerConfig`, carries `env`, or carries `approveTools` on an
  adapter without native approvals behind a per-task loopback gateway.
  Runtimes receive only zero-secret `{ type: 'http', url }` capability URLs.
- **Narrow `McpServerConfig`.** `mcpServers` inputs and
  `DaemonConfig.hostReservedToolsets` accept stdio and Streamable HTTP
  servers. Use `isMcpHttpServerConfig(server)` wherever Host code assumes
  stdio `command` and `args`.
- **Audit `approveTools`.** The gateway now enforces non-empty
  `approveTools` on every bundled adapter, not only Codex. List every tool a
  Bot needs, or omit `approveTools`.
- **Custom adapters.** A Host-injected `RuntimeAdapter` without
  `mcpLoopbackGateway: true` declines offers that need an HTTP MCP server.
- `startMcpLoopbackFrontHost` is optional, for Hosts that need capability
  URLs to survive a gateway restart. `LoopbackListenerOptions.sameUidOnly`
  opts in to same-UID loopback checks.
  [AiphaBee details](host-upgrade-0.49.0-aiphabee.md#loopback-mcp-gateway-and-fronts-2778-2783)

## Dynamic report layout (#2704, #2798)

`@byok-sdk/protocol/report-layout` publishes the `dynamic_report.v1` layout
layer: schemas, `REPORT_LIMITS`, `validateReportLayout`, composition, block
retry and envelope checks. #2798 adds restricted patches with a shared
revision conflict (`reportPatchInput`, `applyReportSpecPatch`,
`patchReportPayload`) and a `filter_bar` with `visibleWhen`. A reader that
switches exhaustively over element types adds `filter_bar`.
`@byok-sdk/protocol/report-layout/testing` holds the golden fixtures, for
test code only.
[Report layout](../spec.md#dynamic-report-layout-2704) ·
[Report patches](../spec.md#report-patches-2798)

## Cursor (#2579)

`cursor-session-store` is a new expiring retention class for Cursor ACP
session stores (default 31 days). A Host that switches exhaustively over
`ExpiringClassId` or `EXPIRING_CLASS_IDS` adds a branch for it.
`CursorAdapter` now also runs on Windows and remains unqualified.

## Cross-Bot context scope (#2707)

`@byok-sdk/bot-collaboration/rules` prunes cross-Bot ContextPack resources
(`omit` or `name-only`, fail-closed on unknown policies).
`projectRosterEntry` and `projectPeerResources` keep Host-local `fileScope`
paths and secret states out of peer ContextPacks.

## Other additive changes

- `TaskSnapshot.terminalAt` (`@byok-sdk/server`) is the attempt's write-once
  terminal time. Read it as the task's end time instead of `updatedAt`.
- `todoProgress` (`@byok-sdk/ui-runtime`) folds the latest harness todo call
  into `{ done, total }`. `HARNESS_TODO_TOOLS` (`@byok-sdk/protocol`) lists
  Pi `todo`, Claude Code `TodoWrite` and Codex `update_plan`.
- In-process tests can set the login-shell snapshot and Windows logon
  registry sources through `@byok-sdk/client/testing`.
- The host-execution-core example's test support uses the loopback long-poll
  timing. A Host that vendors K4 needs no runtime change.

## Dependency pins (#2792)

Workspace-root `overrides` do not propagate through published packages. Pin
`cross-spawn` 7.1.2 (GHSA-w3gc-668g-rf8f) and `minimatch` 11.0.10
(GHSA-3924-r96c-gp9w) in the Host's own root `package.json` (`overrides`,
`pnpm.overrides` or `resolutions`), refresh the lockfile and rebuild shipped
artifacts.

## Downstream Hosts and AiphaBee (#2716)

- **SDK MINOR bump.** 0.49.0 carries breaking entries, so a downstream Host
  takes it as a MINOR upgrade: bump every `@byok-sdk/*` dependency to 0.49.0
  in one change and apply this checklist in the same release.
- **`LOCAL_BOT_MIN_AGENT_BUILD`.** A Host that gates its own device build,
  like AiphaBee's `LOCAL_BOT_MIN_AGENT_BUILD`, raises the gate to the first
  build that ships 0.49.0 in the same release. Older daemons cannot run wire
  v9, `bot-turn-outcome.v2`, the thread APIs, body-only `send_agent_message`
  or runtime minimum versions, and decline v2 offers with
  `result_contract_unknown`.
- **Format-3 ledgers are rebuilt, not migrated.** Open a new K8 ledger path
  ([K8 ledger format 8](#k8-ledger-format-8)).
- **The `history` port is per thread.** See [Bot threads](#bot-threads-2712).
- **Wire v9.** Drain and upgrade all peers together ([Wire v9](#wire-v9-2780)).
- AiphaBee's file-level steps are in the
  [0.49.0 AiphaBee checklist](host-upgrade-0.49.0-aiphabee.md).
