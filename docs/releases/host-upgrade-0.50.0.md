# Host upgrade to 0.50.0

This checklist covers the upgrade from 0.49.0 to the published 0.50.0
release. Hosts on an earlier release first follow the
[0.49.0 checklist](host-upgrade-0.49.0.md) and its predecessors.

0.50.0 keeps wire v9. Its one format switch moves the K8 ledger to format 9,
the hosted collaboration store to version 8 and the K8 switch export to
version 4, so a Bot becomes a coordinator `main` that runs work in parallel
executor threads (#2856), every thread Turn carries its ordinal (#2847) and
K8 records the request origin (ADR-065, #2692). K8 ledgers and hosted stores
written by 0.49.x are refused and rebuilt, not migrated. The desktop Host
bridge moves to version 28 and its store stays at schema 14. The 0.49.0 →
0.50.0 [archived upgrade manifest](../../packages/client/upgrade-history/0.49.0-0.50.0.json)
records 26 breaking and 12 additive entries. All ten public `@byok-sdk/*`
packages move to 0.50.0 together.

## Upgrade order

1. With the 0.49.0 build, settle or abandon in-flight K8 collaboration work,
   export the history you need, and stop the Host. Keep the 0.49.x K8 ledger
   and, for hosted Bots, the 0.49.x hosted schema unchanged as the rollback
   path.
2. Expected refusal, checked separately. Against a copy of the old ledger
   and hosted scope, the 0.50.0 `inspectLedger` and the hosted startup check
   report the old format as refused and write nothing. This is the expected
   result for 0.49.x data, not an upgrade fault; do not try to open the old
   paths with 0.50.0.
3. Upgrade every `@byok-sdk/*` package to 0.50.0 together, on the Host, the
   server and every daemon. Apply the code changes below in the same release,
   and package the desktop Host and shell together (bridge 28).
4. Point the Host at a fresh K8 ledger path
   ([K8 ledger format 9](#k8-ledger-format-9-2856)) and, for hosted Bots, a
   fresh hosted schema
   ([Hosted collaboration store version 8](#hosted-collaboration-store-version-8-2856)).
5. Startup check on the new targets. With 0.50.0, run the read-only store
   prechecks against the paths and schema you will actually open:
   `inspectLedger` on the new ledger path beside `inspectDaemonStores`,
   `inspectSqliteStore` and `inspectProviderProfileStore`. Continue only when
   every verdict is `accepted` or `absent`; on anything else stop cleanly and
   never restart-loop.
   [Store compatibility precheck](../upgrade-manifest.md#store-compatibility-precheck)
6. Start the Host, restore watches and call `resumeWatchGeneration`
   ([Signed Watch Worker ingress](#signed-watch-worker-ingress-2721)). Run
   `byok-agent upgrade check --from 0.49.0`, then verify pairing, harness
   discovery, a coordinator Turn on `main`, one executor thread and terminal
   delivery. Resume traffic only after these pass; otherwise roll back to the
   0.49.0 build on the retained 0.49.x paths.

## Watch source channels (#2721)

Manifest entry `watch-source-channels` covers ADR-063 Slice 1.

- **Before upgrading**, move the IANA zone from `calendar.tz` to the source's
  top-level `tz`. Move `cadence`, `calendar` and any daily `release` into
  `channel: { mode: 'do_alarm_pull', ... }`. Keep `every` and `window` in
  pull watch configs. Read `pushWatchCount` separately from the pull usage
  estimate.
- **During upgrading**, run `analyzeWatchUpgradeImpact` against the candidate
  catalog. Resolve any breaking configs or missing required secrets before
  switching. Use the seal, drain, switch, restore and resume sequence when
  the template digest changes. The inbox wire version is 1 throughout.
- **After upgrading**, verify that each restored pull watch has its expected
  next check and that the Host still commits inbox hits before acknowledging
  them.
- **Release gate.** 0.50.0 makes one K8 ledger format switch, from 8
  to 9. Follow [K8 ledger format 9 and push watch cards](#k8-ledger-format-9-and-push-watch-cards-2721)
  before opening the ledger.

## Signed Watch Worker ingress (#2721)

Manifest entry `watch-generation-restore-gate` covers the restore and resume
requirement in #2881.

- **Before upgrading**, replace `jsonNumberSource(descriptor, spec)` with
  `{ descriptor, pull: jsonNumberPullChannel(spec) }` in the Worker template.
  For a signed push source, register `{ descriptor, push }` with a
  `WatchPushChannel` adapter. Its signature input must cover the raw body,
  timestamp and any recipient header. Supply per-endpoint public keys as
  JWK JSON Worker secrets or pin global public JWKs by key ID in the template.
- **During upgrading**, rebuild the template, then seal, drain and switch.
  Restore every non-removed watch before calling `resumeWatchGeneration`
  for the new generation, even when there are zero watches. Until resume,
  pull alarms wait and signed pushes get `503 generation_sealed` with
  `Retry-After: 5`. If a write or resume fails, retry restoration on the same
  generation. For push sources, provision the required Worker secrets through
  custody using the [native Cloudflare CLI](#cloudflare-sign-in-and-watch-worker-custody-2856)
  and configure the vendor to send to
  `https://<worker-host>/v1/push/<sourceId>`. A configured global key requires
  the signed Worker callback URL or the signed ID provisioned through custody.
- **After upgrading**, verify that one signed event and its replay produce at
  most one evaluation per matching watch. Check that resulting hits arrive
  through the existing `watch-inbox.v1` reader. A signed push watch has no
  scheduled check. After the vendor finishes rotating its signing key, remove
  the retired secret in Settings › Connectors › Cloudflare. Desktop custody
  deletes it from the Worker through `cf` and clears the local credential.
  See [K8 ledger format 9 and push watch cards](#k8-ledger-format-9-and-push-watch-cards-2721)
  for Host confirmation cards, fan-out admission and desktop custody UI.
- **Known limit.** Use push for discrete alerts. Every incoming request
  counts toward the Worker quota. If traffic to a leaked URL exhausts the
  quota, disconnect and reconnect to allocate a new binding URL, update the
  vendor callback, and remove the old Worker in the Cloudflare dashboard.

## K8 ledger format 9 and push watch cards (#2721)

Manifest entries `k8-format-9` and `watch-push-cards-and-admission` cover
ADR-063 Slice 3 (#2877) and the [same ledger switch](#k8-ledger-format-9-2856)
as the Bot thread changes.

- **K8 ledger format 9 (`@byok-sdk/bot-collaboration`).** `Watch.config` is now
  the channel-discriminated `WatchPullConfig | WatchPushConfig` union (`every`
  and `window` are omitted on push watches), and `WatchCard.preview` is
  `WatchPullPreview | WatchPushPreview`. A ledger of an earlier format (0.49.0
  writes format 8) is refused at open with `HostStoreFormatError`
  (`host_store_format_unsupported`) and left unchanged; there is no migrator.
  Finish or abandon in-flight Bot collaboration work, run `inspectLedger`
  before opening, then open a new ledger file at a new path.
- **Push card previews and fan-out admission (`@byok-sdk/bot-collaboration/host-kit`).**
  Narrow `WatchCard.preview` between pull dry-run readings (`'value' in preview`)
  and push endpoint previews (`'pushPath' in preview`, carrying `{ pushPath, vendor, usage }`).
  `signed_vendor_push` proposals skip `dryRun` and open their confirmation card
  immediately once required `source.secrets` are `in_worker` (optional
  `channel.auth.previousSecret` is not required). `WatchErrorCode` adds
  `'watch_push_fanout_limit'`, enforced at proposal and confirmation across
  live watches, pending checks and active cards (`WATCH_PUSH_FANOUT_MAX = 32`
  per `(sourceId, params)`).
- **Desktop secret cleanup and push endpoints (`examples/desktop-bot-app`).**
  Settings › Connectors › Cloudflare lists inbound `/v1/push/<sourceId>` URLs
  with the Worker quota disclaimer, marks optional rotation keys, and exposes
  `watch.deleteSecret` (`delete_secret` in `byok-cloudflare-custody`) to remove
  a retired secret from both the Worker and OS custody.

## Terminal usage and tool authorization (#2692)

- Read the ordered observations from terminal `usage.steps`. Use
  `stepGranularity` to distinguish Pi model calls from turn aggregates, and
  treat `stepsTruncated: true` as incomplete usage evidence. An absent
  `usage` means no observation is available. Price native counters using the
  runtime's documented cache semantics. See
  [terminal inference usage](../spec.md#terminal-inference-usage-observation).
- Keep `onAsk: 'prompt'` for interactive approval. Use `onAsk: 'refuse'` in
  an `auto` policy when local confirmation is unavailable. The Host's paired
  ingress must supply trusted `origin: 'cloud'`; such a Turn runs only as an
  ordinary Pi reader under the daemon's read-only reader guard. Surface `cloud_runtime_enforcement_unsupported` as a runtime
  selection refusal and `cloud_confirmation_unavailable` as a tool refusal.
- The desktop Usage view needs runtime quota availability, product meter
  state, and the validated billing URL from the Host bridge. Permissions and
  remote turn views need the Turn origin, locked product toolsets, and typed
  refusal details from the Host and K8 projections.

## Linux x64 AppImage (#2844)

- Replace the previous AppImage with the new x64 download. It bundles the Type 2 runtime's libraries and uses the host packages listed in `SYSTEM-REQUIREMENTS.txt`.
- For a mounted launch, install Ubuntu's `fuse3` package for `fusermount3` and make `/dev/fuse` available. For environments without FUSE, launch the AppImage with `--appimage-extract-and-run`.

## Report visibility patches (#2846)

- Hosts that build or advertise report patches can use `add`, `replace` or
  `remove` at `/elements/<i>/visibleWhen` after upgrading
  `@byok-sdk/protocol`. Update any Host-owned patch tool description to send
  the whole condition and place condition edits before element deletions.
- Read the current report revision and indices before patching. Run
  `validateReportLayout` on the completed candidate before committing it.
  Renderers receive the condition through the existing report spec and read
  the new revision through their usual refresh path. Existing reports need
  no migration.

## OAR 0.146.0 (#2853)

- Update agy to 1.5.25 or later (`agy update`) and Grok to 1.0.104 or later on every device. Older CLIs are refused at detection with `version_unsupported`, and `Daemon.status()` names the upgrade command.
- Codex model listings may now report a different `defaultEffort` for a model when the device's Codex configuration sets `model_reasoning_effort`. A Host that shows the default effort shows the device's configured value.

## K8 Turn ordinals and approval cards (#2847)

> **Release gate.** 0.50.0 ships #2856 and #2847 together in one format switch
> to K8 ledger format 9, hosted store version 8 and switch export version 4.
> On the release candidate SHA, verify that the previous ledger and hosted
> scope are refused without writes, a fresh ledger and scope open, and a
> version-4 export carrying both changes round-trips through import.

Follow the [K8 ledger precheck](#k8-ledger-format-9-2856),
[hosted store setup](#hosted-collaboration-store-version-8-2856) and
[switch bundle steps](#k8-switch-export-version-4-2856).

- On the conversation's work card, read `turnOrdinal` from `activity.card`
  and render “Turn N” when present (the Inspector's Activity tab is retired).
  Room seats and tasks without a threaded K8 Turn have no ordinal.
- Read `undoability` on the `board.view` working row's inline approvals and
  confirmation cards. Both always carry it. Keep the interim copy for
  `unknown`; word `undoable` and `not-undoable` as the Host reports them.

## Desktop Host bridge and storage (#2692)

Manifest entry `desktop-host-store-v14` covers the desktop store change in
#2856.

- Before upgrading, drain desktop work and take a snapshot with the previous
  app version if you need rollback. The new Host requires schema 14 and
  refuses older stores. Use **Start fresh** to move the previous SDK store,
  Host stores and Agent homes aside, then create a new desktop store and
  a format 9 K8 ledger.
- Ship the Host and shell together on [bridge version 28](#desktop-bridge-version-28-2856-2890-2896). Custom Host entrypoints can pass their `connect`, `usage`, and `productToolsets` extensions to `runDesktopHost` from `src/host/launch.ts`. Route Start fresh through the same entrypoint so the account adapter clears its OS custody. Snapshots include the inbound MCP key digests, call metadata, and `permissions.json`.
- After Start fresh, reconnect the product account and issue new inbound MCP keys where those providers are configured. Configure the stdio client with the command and arguments from `connect.view` and provide the one-time key through `BYOK_INBOUND_MCP_KEY`.
- Re-add custom MCP toolsets after Start fresh. If the Host opens an earlier
  MCP toolsets file during startup, the app retires that file and shows a
  one-time re-add notice. See [MCP toolsets version 2](#desktop-mcp-toolsets-version-2-2856).
## K8 request origin (#2692)

Manifest entry `k8-request-origin` covers ADR-065 Slice 2. Origin lands in the
same 0.50.0 switch to K8 ledger format 9, hosted store version 8, and switch
export version 4 as the #2856 train and #2860 Turn ordinals.

- Before upgrading, follow the [K8 format 9 precheck](#k8-ledger-format-9-2856).
  Update direct producers of K8 `Turn`, `InputFields`, and `input` commands
  to supply `origin`.
- During upgrading, tag authenticated relay input with `origin: 'cloud'` in
  `BotCollaboration.input` and install the Host ledger's
  `resolveOfferOptions` hook on the device. The relay is responsible for
  authenticating the origin. Local desktop sends use `local`.
- After upgrading, check a relay request on an ordinary Pi reader thread.
  Verify read-only memory, origin-scoped MCP tools, a cloud usage report, and
  structured `Turn.refusal` readback for a denied confirmation. A request
  targeting any other runtime or lane must decline before claim.

## K8 ledger format 9 (#2856)

Manifest entry `k8-format-9` covers the ledger change in ADR-057 D11.

- Drain active Turns and retain the old ledger for rollback. Call
  `inspectLedger` from `@byok-sdk/bot-collaboration` in the store precheck.
  The new format stores root budgets, thread reports, cleanup intents,
  provider state and absolute per-thread Turn ordinals.
- Format 9 refuses format 8 at open and leaves it intact. Point the upgraded
  Host at a fresh ledger path. There is no in-place migrator.

## K8 switch export version 4 (#2856)

Manifest entry `k8-switch-export-v4` covers switch bundles in ADR-057 D11.

- Upgrade the source and destination to the new K8 release before switching.
  Produce a version 4 bundle from the upgraded source. The importer requires
  version 4.
- Custom switch tooling should drop the old unit records and carry the
  collaboration state, including its mailbox, cleanup intents and Turn
  ordinal counters, through the SDK's export and verification helpers.

## Hosted collaboration store version 8 (#2856)

Manifest entry `hosted-bot-collaboration-store-v8` covers the hosted example.

- Provision a fresh Postgres schema from the current hosted example DDL. It
  adds `provider_state`, adds mailbox report and thread cleanup entities, and
  removes the unit entity. The startup checks refuse older scope versions
  and older entity layouts.
- Point the hosted API and Worker at the new schema together. Verify that
  both can open version 8 scopes before routing work there.

## Desktop bridge version 28 (#2856, #2890, #2896)

Manifest entry `desktop-bridge-v28` covers the desktop Host and shell protocol.

- Package the Host and shell together. Their bridge handshake requires
  version 28 and refuses 27. Update custom shells for provider settings, thread
  rename and provider selection, MCP settings, `watch.deleteSecret`, the
  `watch.auth` push event, and the external-operations switches and macOS
  permission checks.
- One-button AI sign-in adds `agents.view`, `agents.signInStart`,
  `agents.signInCancel` and `agents.signInSubmitCode`. A renderer that showed
  "run this in Terminal" sign-in steps calls `agents.signInStart` instead and
  shows the returned link, code and QR code.
- Settings › Tools adds `tools.scan` and `tools.import`: import the skills and
  local MCP servers the person's Claude and Codex already have.
- Use the typed Connect, Usage and Permissions methods. Open device
  authorization and billing through `openAllowedExternalUrl`. Deduplicate
  Turn usage reports by task ID.

## Desktop MCP toolsets version 2 (#2856)

Manifest entry `desktop-mcp-toolsets-v2` covers the desktop MCP registry.

- The app retires the earlier `host/mcp-toolsets.json` as
  `mcp-toolsets.v1-retired.json` and opens an empty version 2 registry. Users
  re-add custom toolsets in Settings › MCP when the app shows the notice.
- Remove `botAdmitted` and `permission_toolset_not_admitted` from custom
  bridge clients. Use the per-tool permission rules for authorization.

## Desktop external operations (#2856)

Manifest entry `desktop-effects-mcp-tools-v2` covers ADR-058 D1 and D4 in the
desktop example.

- Replace `browser_run` and `desktop_run` draft handlers with the
  Host-managed `agent-browser` and Cua Driver MCP tools for executor threads.
  Route these tools through the isolated effects runner.
- Configure the browser tools and Cua Driver in Settings › External
  operations. The Host reads the browser and computer switches and per-Bot
  grants from `host/external-operations.json` and installs programs for the
  enabled backends (#2883). On macOS, check Accessibility and Screen Recording
  permissions for computer use. Owners grant browser sites and desktop apps
  on first use and confirm high-risk actions each time. Cloud-origin offers
  omit these effect tools.

## Bot Turn outcome and thread actions (#2856)

Manifest entry `bot-collaboration-v3-roles-and-actions` covers ADR-057 D1,
D2, D5 and D10.

- Use `bot-turn-outcome.v3` in result schemas, prompts and parsers.
  Route user input and forwards to an explicit thread, including `main`
  for IM. Room seats stay outside threads.
- Let `main` coordinate with `open_thread`, `message_thread`,
  `forward_to_thread`, `resolve_thread`, `retitle_thread` and
  `retarget_thread`. Build target choices from `threadOverview`. Executor
  threads report to `main` for cross-thread or cross-Bot work. They can
  continue through self-delegation and ask for confirmation in their own
  thread. A Watch hit can open an analysis thread. When building the new
  action arrays, use one to four items, message text up to 1,000 characters
  and titles up to 80.
- Require a valid `recommended` option ID on single-choice questions and
  show each option's `consequence` when present. Handle `thread_message` and
  `thread_report` Turn sources and the `initiator_cancelled` delegation
  result.
- New Bots default to `auto`. Set `observe` explicitly when autonomous
  work should stay suggested. The initial Main Bot is Captain. For IM,
  render `Delivery.notice` as a `needs_you` notice with the thread title,
  reason and link. Keep the answer or approval in the app.

## Model profiles and provider selection (#2856)

Manifest entry `k8-provider-configuration` covers ADR-064 D1–D7.

- Pass the Host's execution templates in `BotOptions.models`, select a
  coordinator in `BotOptions.providers`, and supply the device's runtime
  descriptors and admission checks through `BotOptions.runtime`. Use
  logical model IDs with the SDK profiles and save user preferences as
  overlays in `ProviderConfiguration`.
- Give `main` the available provider choices for that Bot and device, up to
  `PROVIDER_ENUM_MAX` (16), and validate the selected key again when opening
  or retargeting. An executor thread without a selection takes the first
  available provider in user priority order. A configured per-Bot thread
  model can narrow the choices for new threads.
- Supply account usage via the device runtime for the hourly quota refresh.
  Account-level quota failures mark the matching templates on that device
  exhausted. Offer the owner
  `clearProviderExhaustion` for manual recovery, and show the typed
  `provider_exhausted` status.

## Parallel thread execution (#2856)

Manifest entry `k8-parallel-thread-execution` covers ADR-057 D3.

- Custom schedulers should dispatch one active Turn per thread, with up to
  eight executor Turns per Bot and sixteen total device slots by default.
  Reserve one device slot for `main`, including its report Turns. Match any
  Host limit overrides to the daemon's actual capacity.
- Dispatch executor threads with `homeAccess: 'memory-reader'` and keep
  Agent-home writers serialized. Leave capacity-blocked work in K8 with
  `waiting` and `concurrency_full`. Scope input coalescing to the thread.

## Active thread and message limits (#2856)

Manifest entry `bot-collaboration-active-thread-cap` covers ADR-057 D5
and D9.

- Update scheduling and UI to use `BOT_ACTIVE_THREADS_MAX` (16) for threads
  with unfinished work. Replace `bot_thread_limit` handling with
  `bot_active_thread_limit`.
- Handle `thread_message_budget_exhausted` when a root reaches its eight
  thread messages. Keep that limit separate from the open-thread inventory
  and the per-root execution budget.

## Root duration and cost budgets (#2856)

Manifest entry `bot-collaboration-duration-cost-budget` covers ADR-041 §6.2.

- Remove the 12-execution cap and its unit reservations from custom Host code.
  A root has a two-hour execution duration budget by default with no cost
  cap. Configure `BotOptions.rootBudget` or use `setRootBudget` to set
  `maxDurationMs` and, when needed, `maxCost`.
- Supply execution usage and start/terminal facts to custom reconcilers so
  K8 can reserve and settle the root's budget. Keep the hop limit at four.

## Thread session resume (#2856)

Manifest entry `k8-thread-session-resume` covers ADR-057 D4.

- Resolve reader execution per Turn. Resume with the stored session reference
  while the provider, runtime and Bot profile revision match. Send incremental
  context on resume and a thread digest when starting over. Routine
  occurrences always start fresh.
- Pin live reader sessions through the daemon. On `reader_session_unavailable`,
  K8 can submit one fresh execution for the same Turn. Custom sync, status and
  cancellation code should follow `turnIntentKey` and `turnForIntent` so it
  tracks that execution.
- Show `sessionReset` when a session restarts. After a thread closes, wait
  for active work to finish before releasing pins and acknowledging cleanup.

## Bot toolset admission (#2856)

Manifest entry `bot-collaboration-remove-readonly-toolset-layer` covers
ADR-058 D1.

- Remove `readOnlyToolsets`, `setReadOnlyToolsets` and `admitBotToolsets`
  from K8 setup and custom Host stores. Bot-enabled toolsets flow through
  to the offer. Enforce approval per tool in the Host.

## Per-offer MCP tool authorization (#2856)

Manifest entry `direct-mcp-tool-authorization` covers ADR-058 D1 and
ADR-065 D4.

- Use the embedded `DaemonConfig.resolveOfferOptions` callback to return
  `DaemonOfferOptions` for the task. Select `HostMcpToolRule` values by
  server and tool using the trusted offer origin. Custom gateways should
  replace the upstream `allowedTools` filter with gateway authorization
  and tell runtime providers which servers the gateway mediates.
- Use `approveTools` for the tools a direct MCP server grants in advance.
  Unclassified writes ask before dispatch and high-risk actions require
  approval. Use explicit read classification for tools offered to a
  coordinator or to a cloud-origin reader.
- Declare Host-owned defaults in `readerToolsetDefaults` for eligible local
  reader offers. Keep cloud-origin offers free of those toolsets. Use
  `Daemon.requestToolAuthorization` for Host-owned approvals so an awaiting
  tool can surface `needs_you` with the `tool_approval` reason.

## Reader resource folders and file scope (#2856)

Manifest entry `remove-public-file-scope` covers the replacement of
ADR-043 by ADR-057 D2 and ADR-058.

- Remove `toolAuthorization.fileScope`, `Daemon.setAgentFileScope` and
  handlers for `FileScopePolicyError` or `invalid_file_scope`. Remove imports
  of `ToolFileAccess`, `ToolFileScope` and `ToolFileScopeRoot`.
- Supply absolute, Host-local resource folders in `DaemonOfferOptions.resourceFolders`
  (and `BotOptions.resourceFolders`) for eligible readers as `{ path, access }`
  entries, with `access` `'read'` or `'write'` (entry `reader-resource-folder-access`).
  The daemon grants write only to `'write'` folders and gives cloud-origin
  offers read access. Git resources get session-owned worktrees. Respect
  the selected runtime's workspace enforcement. agy requires Git resources
  and uses the first resource worktree as its working directory.

## Runtime adapter coordinator mode (#2856)

Manifest entry `runtime-adapter-coordinator` covers ADR-057 D2 and
ADR-064 D6.

- K8 marks each ordinary main-thread offer with `coordinator: true`. The
  daemon applies the selected runtime's declared coordinator mode, and
  declines the offer with the non-retryable `coordinator_unsupported` code
  when the runtime declares none; K8 then blocks the Turn with
  `Unavailable coordinator runtime`.
- Declare `coordinator: 'tools-off'` on an adapter that can enforce
  `disableNativeWriteTools` on its start input. Claude Code, ordinary Pi
  and Codex declare this mode.
- Without an App or Bot coordinator setting, K8 uses the Bot's own model
  as coordinator.
- Use `prompt-only` for agy's coordinator prompt, skills and post-run audit.
  Runtime enforcement for agy is tracked in #2874. Choose a coordinator
  from the runtimes that declare one of the two modes.

## Cloudflare sign-in and Watch Worker custody (#2856)

Manifest entry `watch-worker-remove-rest-custody` covers ADR-058 D5 and
ADR-059 D5.

- Provision the Host's `cf` CLI with Node.js. Replace Cloudflare Admin and
  Editor token entry with native sign-in through `cf auth login --no-browser`.
  Use the CLI's login status and pass device-code prompts through
  `watch.auth` in desktop shells. Desktop can start while CLI provisioning
  runs in the background. Check provisioning readiness before asking the
  owner to sign in.
- Replace the SDK token-based deployment, secret management and key rotation
  calls with native CLI operations through Host custody. Update custom
  `WatchCustodyError` handlers to use the current error shape.
- Keep watch writes, removals, seal and resume on the Worker admin API.
  After sign-in, verify the Host can administer the Worker and drain its inbox.

## Hosted executor providers from device presence (#2856)

Manifest entries `runtime-presence-reader-resource-folders` and
`cloud-dataplane-presence-runtime-unavailable`.

- Apply [0043_device_presence_runtime_unavailable.sql](../../deploy/sql/0043_device_presence_runtime_unavailable.sql)
  to the hosted Postgres store before starting the new release. It adds a
  nullable column; existing presence rows keep unknown runtime availability
  until each device's next heartbeat.
- A hosted Host chooses executor providers from the bound device's last
  presence: a runtime is offered only when the device lists it, does not
  report it unavailable and reports `readerResourceFolders`. Upgrade devices
  and the cloud together so presence carries these facts.

## Optional Host integrations (#2856)

- `bot-collaboration-thread-status-lifecycle-mailbox`. Project status from
  current facts, including unread, failure and memory warnings. `main`
  receives debounced reports grouped by root. Custom reconcilers can rename
  threads, auto-close idle owner/Bot/delegation threads after seven days, and
  consume ready cleanup intents once the workspace has been released.
- `reader-resume-execution-admission` and `reader-session-unavailable`.
  A plain or sealed unprepared execution can resume with
  `homeAccess: 'memory-reader'`. Keep `terminalProjection` on the offer
  and handle the non-retryable decline when the handoff is unavailable.
- `k8-routine-slot-supersession` and `host-kit-terminal-facts`. Custom
  reconcilers can settle superseded, unsubmitted routine slots and read
  execution start time, usage, failure and memory warnings from Host Kit.
- `cloudflare-cli-per-offer`. For an eligible local reader, return the
  installed `cf` bin directory and native skill ID and directory through
  `DaemonOfferOptions.cloudflareCli`.
- `host-mcp-reader-default-task-assertion`. On a Host-controlled endpoint
  for a toolset attached via `readerToolsetDefaults`, use
  `readerDefaultToolset: true` when verifying a task assertion. This checks
  the toolset identity and the active memory-reader offer.
- `host-kit-provider-choices`. A custom Host can import `availableProviders`,
  `threadChoices` and `BotProviderRuntimeAccess` from Host Kit to give its
  coordinator the same provider choices and summaries.
- `testing-stub-runtime-descriptor`. Tests can import
  `stubRuntimeDescriptor` from `@byok-sdk/client/testing` and opt in to the
  runtime capabilities exercised by the fixture.
