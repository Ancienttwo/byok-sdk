# Host upgrade to 0.49.0 (AiphaBee)

These downstream upgrade notes cover the Board > Bot > Thread work (#2707) for AiphaBee (Topology L: `packages/byok-host` and `apps/local-agent`, `docs/researches/2026-12-04-d13-dynamic-reports-aiphabee.md`).

- **Target version: `0.49.0`.** The last published release is `0.48.0` (`CHANGELOG.md`, `docs/releases/v0.48.0.md`). `CHANGELOG.md` (`## Unreleased`) and `packages/client/upgrade-manifest.json` carry breaking entries, and pre-1.0 policy requires a MINOR bump for any breaking entry (`docs/upgrade-manifest.md`).
- **Package train and wire.** Wire major stays at v8 (`docs/releases/README.md`, `packages/protocol/src/messages.ts`). All public `@byok-sdk/*` packages move to `0.49.0` together, including the new `@byok-sdk/watch-worker` (`scripts/release/check-package-graph.mjs`, `packages/watch-worker/package.json`).
- **Other 0.49.0 changes.** Hosts on an earlier release first apply [host-upgrade-0.48.0.md](host-upgrade-0.48.0.md). For breaking changes in `0.49.0` outside #2707, follow [host-upgrade-next-minor.md](host-upgrade-next-minor.md) and `packages/client/upgrade-manifest.json`.

## Upgrade order

1. Update AiphaBee's product spec before cutting over. Replace the single-conversation Bot rules with threads (`docs/adr/ADR-057-bot-threads.md`). If you enable watches, document that the Local Agent holds the watch inbox key (`docs/adr/ADR-059-watch-triggers.md`).
2. Drain or abandon open K8 collaboration work on `0.48.x`. Existing K8 ledgers are refused and not migrated (`packages/bot-collaboration/src/compaction.ts`, `packages/server/src/execution-core/ledger.ts`).
3. Upgrade all `@byok-sdk/*` packages together in `update:byok` and apply the code changes below. Raise `LOCAL_BOT_MIN_AGENT_BUILD` in the same rollout, so the AiphaBee Host and Local Agent daemons switch to `bot-turn-outcome.v2` together (`docs/adr/ADR-057-bot-threads.md`, `docs/adr/ADR-058-external-effect-tools.md`).
4. Open a fresh K8 ledger file at a new path with `botLedgerOptions`. Re-apply per-Bot file scopes before `daemon.start()`, then run `byok-agent upgrade check --from 0.48.0` (`packages/bot-collaboration/src/compaction.ts`, `packages/client/src/daemon/create-daemon.ts`, `docs/upgrade-manifest.md`).

## Threads (ADR-057)

Every Bot now has several threads that share one Agent, one home and memory, and one writer queue. There is no single-conversation mode (`docs/adr/ADR-057-bot-threads.md`, `packages/bot-collaboration/README.md`).

- **Pass `threadId` on every input.**
  - `BotCollaboration.input(key, input, { threadId })` and `BotCollaboration.inputRoot(key, { threadId })` require `threadId`, with no default (`packages/bot-collaboration/src/host.ts`).
  - Route single-conversation and IM inputs to `bot.mainThreadId(botId)` (`packages/bot-collaboration/src/rules/threads.ts`).
  - Input command IDs key on `hash(['input', threadId, key])` (`packages/bot-collaboration/src/host.ts`).
  - An input to a closed thread throws `ThreadError` with `thread_closed`; it never falls back to `main` (`packages/bot-collaboration/src/rules/threads.ts`, `packages/bot-collaboration/src/rules/commands.ts`).
- **Use only the K8 thread and status APIs** (`packages/bot-collaboration/src/host.ts`, `packages/bot-collaboration/src/rules/thread-actions.ts`).
  - Create owner threads with `openThread(botId, { requestId, title })`. It is idempotent on `requestId` and creates the thread only; send the first message with `input`.
  - List threads with `threads(botId?)`, close and reopen them with `closeThread` and `reopenThread`, and record views with `markThreadViewed`.
  - Read status only from `threadStatus(threadId, viewer?)`: `resolved`, `needs_you`, `working`, `waiting`, `ready_for_review` or `idle`. Do not compute or cache thread status in Host or UI code (`docs/adr/ADR-057-bot-threads.md`, `packages/bot-collaboration/src/rules/threads.ts`).
- **Closing a thread** (`packages/bot-collaboration/src/rules/thread-actions.ts`, `packages/bot-collaboration/src/host.ts`).
  - `closeThread` refuses `main` (`main_thread`), the thread of an open routine (`routine_open`) and the thread of a watch that is not removed (`watch_open`).
  - Closing cancels queued Turns, open delegations and running cards, expires pending cards, closes open questions and discards open batches.
  - `reopenThread` restores only the thread.
- **IM carries `main` only** (`packages/bot-collaboration/src/channel.ts`, `packages/bot-collaboration/src/delivery-routing.ts`).
  - `receive` routes 1:1 owner IM input to `mainThreadId(botId)` (`packages/bot-collaboration/src/rules/commands.ts`).
  - `queueDelivery` sends replies, questions and cards over IM only for `main`.
  - For other threads it sends a notice with the thread title and a link when `ChannelOptions.threadLink` is set. Without it, the delivery is audited as `thread_not_main` and dropped.
- **The external `history` read port is per thread.**
  - `BotOptions.history` now receives `{ botId, threadId, turnId }` (`packages/bot-collaboration/src/host.ts`), and every returned `ContextTurn` requires `threadId` (`packages/bot-collaboration/src/rules/context.ts`).
  - If any row's `threadId` does not match the requested thread, `contextTurns` and `botHistory` refuse the whole history with `Invalid injected history` (`packages/bot-collaboration/src/rules/context.ts`).
  - The first Turn of a `bot` thread also reads its parent thread for background, up to `THREAD_BACKGROUND_TURNS = 8` Turns.
  - Daily dreams call `history` with `threadId: null` to read all of the Bot's threads (`packages/bot-collaboration/src/host.ts`, `packages/bot-collaboration/src/rules/context.ts`, `packages/bot-collaboration/src/rules/threads.ts`).
- **Forwarding a Bot reply passes `body`, verified by `contentHash`.**
  - K8 does not store ordinary Bot reply bodies, only their `contentHash` (`packages/bot-collaboration/src/rules/message.ts`).
  - `forward(ref, { botId, threadId, note?, body? })` requires `body` when `ref` has no `inputId`. `host.ts` computes `sha256:<hex>` through `contentDigest`.
  - `quotedMessage` checks that the source Turn concluded `succeeded` and has a reply with a matching `contentHash`. A mismatch is refused with `ThreadError` `content_mismatch` (`packages/bot-collaboration/src/host.ts`, `packages/bot-collaboration/src/rules/commands.ts`, `packages/bot-collaboration/src/rules/thread-actions.ts`).
  - A forwarded Bot reply runs at `bot` authority, so it cannot drive management actions. Forwards are deduplicated per `(ref, threadId)` (`packages/bot-collaboration/src/rules/thread-actions.ts`, `packages/bot-collaboration/src/rules/threads.ts`).
- **Owner routine APIs (#2713).**
  - `setRoutineLifecycle(botId, id, value)` and `updateRoutine(botId, action)` now take `botId` first and are owner-only.
  - `routines(botId?)` returns `RoutineSummary` entries with `threadId` and `nextRunAt` (`packages/bot-collaboration/src/host.ts`, `packages/bot-collaboration/src/routines.ts`).
- **Exhaustive switches.** Update switches over:
  - `SealReason`: `thread_closed` (`packages/bot-collaboration/src/rules/coalesce.ts`);
  - `WouldDoAction`: `open_thread` (`packages/bot-collaboration/src/rules/autonomy.ts`);
  - `TurnAction`: `open_thread` and `forward_to_thread` (`packages/bot-collaboration/src/rules/schema.ts`);
  - `TurnSource`: `thread_open`, `forward` and `watch` (`packages/bot-collaboration/src/rules/turn.ts`);
  - `ThreadOrigin`, `ThreadErrorCode` and `ThreadStatusReason`, which adds `action` and `watch` (`packages/bot-collaboration/src/rules/threads.ts`);
  - `Command` (`packages/bot-collaboration/src/rules/commands.ts`).

## Bot turn outcome v2

- **`bot-turn-outcome.v1` is deleted.** `BOT_TURN_OUTCOME_CONTRACT` is `'bot-turn-outcome.v2'`, and only v2 is supported (`packages/protocol/src/bot-turn-outcome-contract.ts`, `docs/adr/ADR-057-bot-threads.md`).
- **Schema changes and caps** (`packages/protocol/src/bot-turn-outcome.ts`, `packages/bot-collaboration/src/rules/threads.ts`, `docs/adr/ADR-057-bot-threads.md`):
  - `open_thread`: 1–4 items. A root can open at most `THREAD_OPEN_LIMIT = 4` threads, and a Bot can have at most `BOT_THREAD_OPEN_MAX = 8` open `bot` threads.
  - `forward_to_thread`: 1–4 items, to at most `FORWARD_TARGETS_MAX = 8` open target threads.
  - `status_note`: at most 120 code points.
  - `delegate[].title`: required, at most 80 code points, never truncated from the request.
  - Result caps rise to `RESULT_SCHEMA_MAX_BYTES = 32_768` (32 KiB) and `RESULT_OUTCOME_MAX_BYTES = 131_072` (128 KiB) (`packages/protocol/src/result-schema.ts`).
- **Daemons refuse unknown contracts.**
  - `unknownSdkResultContract(contract)` matches any `bot-turn-outcome.*` id other than `bot-turn-outcome.v2` (`packages/protocol/src/bot-turn-outcome-contract.ts`).
  - `validateResultOutcome` rejects such an id with `reason: 'contract-unknown'` before schema validation (`packages/protocol/src/result-schema.ts`).
  - The daemon declines a matching offer before claim, with the non-retryable `code: 'result_contract_unknown'` (`packages/client/src/daemon/task-runner/offer.ts`, `packages/protocol/src/messages.ts`).
  - Contract ids outside the SDK keep schema-only validation (`packages/protocol/src/bot-turn-outcome-contract.ts`).
  - Upgrade the Host and the devices together.

## K8 ledger format bump

- **The local K8 ledger is `K8_FORMAT = 6`** (`packages/bot-collaboration/src/compaction.ts`). It was 3 in `0.48.0`; the bump covers threads, watches and two-phase card runs (`packages/client/upgrade-manifest.json`).
- **Old ledgers are refused and rebuilt; there is no migrator.**
  - Opening an older ledger with `botLedgerOptions` throws `HostStoreFormatError` (`code: 'host_store_format_unsupported'`) and leaves the file untouched (`packages/server/src/execution-core/ledger.ts`, `packages/bot-collaboration/src/host.ts`, `docs/adr/ADR-057-bot-threads.md`).
  - Drain or abandon open work, then open a fresh ledger file at a new path (`packages/bot-collaboration/README.md`).
- **The owner switch export is version 3** (`SWITCH_EXPORT_VERSION = 3` in `packages/bot-collaboration/src/migration.ts`). Version 2 exports are refused.
- **Hosted store, for reference only.** The Topology H PostgreSQL reference store sets `STORE_VERSION = 5` (`examples/hosted-bot-collaboration/src/ddl.ts`); it was 3 in `0.48.0`, became 4 for threads and 5 for two-phase card runs. AiphaBee runs Topology L on a SQLite `HostLedger`, so `K8_FORMAT = 6` is the one that applies.

## LOCAL_BOT_MIN_AGENT_BUILD

- **This is AiphaBee's own version gate.** `LOCAL_BOT_MIN_AGENT_BUILD` gates only AiphaBee's Local Agent build. It is separate from the public desktop app's bridge and store gates (`docs/researches/2026-12-04-d13-dynamic-reports-aiphabee.md`, `docs/adr/ADR-056-desktop-dynamic-reports.md`).
- **Raise it in the same release as `update:byok`.** Set it to the first Local Agent build that ships `@byok-sdk/*` `0.49.0` (`docs/adr/ADR-057-bot-threads.md`, `docs/adr/ADR-058-external-effect-tools.md`). Without the raise, older Local Agents cannot run `bot-turn-outcome.v2`, the thread APIs or the two-phase connector. A daemon on a mismatched build declines offers with `result_contract_unknown` (`packages/client/src/daemon/task-runner/offer.ts`, `packages/protocol/src/bot-turn-outcome-contract.ts`).

## Numeric watches (ADR-059)

A Host that does not pass `BotOptions.watches` only needs the exhaustive-switch updates (`packages/bot-collaboration/src/host.ts`, `docs/releases/host-upgrade-next-minor.md`). When AiphaBee adopts numeric watches:

- **Hits are read outbound from the inbox; there is no webhook.**
  - Watches run in the user's own Cloudflare Worker (`@byok-sdk/watch-worker`, `packages/watch-worker/src/index.ts`), scheduled by `WatchHub` Durable Object alarms. There is no cron, no local polling and no text or event trigger (`docs/adr/ADR-059-watch-triggers.md`).
  - There is no cloud webhook, no tunnel and no inbound port. AiphaBee's Local Agent reads hits outbound through `createWatchInboxReader` (`@byok-sdk/watch-worker/inbox`).
  - The reader uses `/v1/doorbell`, a WebSocket signal that carries only `{ latestSeq }`, plus `/v1/inbox` and `/v1/inbox/ack` (`packages/watch-worker/src/inbox.ts`).
- **One protocol module and one K8 entry point.**
  - `@byok-sdk/protocol/watch` owns `WatchConfig`, `checkWatchConfig`, `watchDraftSchemas`, `nextWatchCheck`, `projectWatchUsage` and the `watch-inbox.v1` parsers (`packages/protocol/src/watch.ts`).
  - Wire `BotOptions.watches` (`catalog`, a synchronous `facts()`, and `dryRun`). Pass `commit: hits => bot.recordWatchHits(bindingId, hits)` to `createWatchInboxReader` (`packages/bot-collaboration/src/host.ts`, `packages/bot-collaboration/README.md`).
  - `recordWatchHits` is the only entry point for hits and deduplicates on `(bindingId, generation, seq)`. The reader acks only after `commit` resolves (`packages/bot-collaboration/src/host.ts`, `packages/watch-worker/src/inbox.ts`).
- **Hit Turns are restricted, and K8 owns the `watch_*` actions** (`packages/bot-collaboration/src/rules/schema.ts`).
  - The outcome schema of a `watch` Turn allows only `ask_user` and `status_note`.
  - A Host offer that names any `watch_*` action is refused at construction, and `OutcomeOffer.confirmable` may be `[]`.
  - When the owner confirms a `watch_*` card, the Host performs the Worker admin write through `@byok-sdk/watch-worker/custody`, then calls `settleCard`. The settle transaction writes the K8 watch row and opens or closes the `watch` thread.
  - For a direct owner toggle, call `setWatchState` after the custody write succeeds (`packages/bot-collaboration/src/watches.ts`, `packages/bot-collaboration/src/host.ts`, `packages/watch-worker/src/custody.ts`).
- **Credentials and incomplete connects.**
  - The Host holds only the per-binding `inboxKey` (`generateWatchInboxKey`) and passes only `watchInboxKeyHash(key)` to custody. Cloudflare tokens, the admin key and data-source secrets stay in the custody role (`packages/watch-worker/src/inbox.ts`, `packages/watch-worker/src/custody.ts`).
  - If `connectWatchWorker` fails with `WatchCustodyError` code `connect_incomplete`, keep the binding id until the owner deletes `watchScriptName(bindingId)` (`packages/watch-worker/src/custody.ts`, `packages/watch-worker/src/custody/errors.ts`).
- **Topology H is not supported.** The switch export refuses any ledger with live watches, pending hits or pending dry runs, with `SwitchExportError` `watch_topology_unsupported`. Add that value to exhaustive switches over `SwitchExportRefusal` (`packages/bot-collaboration/src/migration.ts`, `packages/bot-collaboration/src/rules/watches.ts`).
- **AiphaBee decides** where its data comes from and how watches overlap with its existing alerts (`docs/adr/ADR-059-watch-triggers.md`).

## External-effect tools and the two-phase connector (ADR-058)

- **Never mount external-effect tools on the model runtime.** Browser control (`agent-browser`), desktop control (`agent-desktop` or Cua Driver) and Cloudflare writes must not appear in `requiredToolsets`, `readOnlyToolsets` or daemon `mcpToolsets`. They run only through `confirmable_action` cards, executed by separate runner and custody processes (`docs/adr/ADR-058-external-effect-tools.md`, `docs/host-browser-desktop-toolsets.md`). AiphaBee Web does not run these operations; they stay local on the device.
- **Replace the connector with the two-phase contract.**
  - `BotOptions.connector` is now a `CardConnector`, `{ start(card, signal) }`. The `card` (`CardStart`) is `{ id, action, draft, deadlineAt }` (`packages/bot-collaboration/src/commit.ts`, `packages/bot-collaboration/src/host.ts`).
  - `connectorTimeoutMs` is removed. `connectorStartTimeoutMs` (default `5_000` ms) bounds the `start` handoff.
  - Report completion with `bot.settleCard(cardId, { result } | { error })`. A short action calls `settleCard` right after it finishes (`packages/bot-collaboration/src/rules/cards.ts`).
  - If AiphaBee injects its own K8 connector, update it in the same `update:byok` release.
- **Deadlines, cancel and restart** (`packages/bot-collaboration/src/rules/cards.ts`, `packages/bot-collaboration/src/commit.ts`, `packages/bot-collaboration/src/host.ts`).
  - Every `ConfirmableSpec` requires `runDeadlineMs`, from `RUN_DEADLINE_MIN_MS` (`1_000`) to `RUN_DEADLINE_MAX_MS` (`900_000`, 15 minutes). The `watch_*` actions use `WATCH_RUN_DEADLINE_MS` (`60_000`) (`packages/bot-collaboration/src/rules/schema.ts`, `packages/bot-collaboration/src/rules/watches.ts`).
  - A missed deadline, an owner `bot.cancelCard(cardId)`, `closeThread` or a Host restart ends the run with `CONNECTOR_OUTCOME_UNKNOWN`.
  - A late `settleCard` returns `{ outcome: 'refused', reasonCode: 'card_not_running' }`.
  - While a card runs, `threadStatus` is `working` with reason `{ kind: 'action', cardId }` (`packages/bot-collaboration/src/rules/threads.ts`).
- **Changing the offer, and per-Bot draft choices.**
  - `bot.setOffer(offer)` updates the outcome offer for later Turns. A confirmed card whose action is no longer offered fails without starting.
  - `BotOptions.draftChoices(botId)` supplies per-Bot string enum values, such as `basedOn` observation ids or `'fresh'`. `applyDraftChoices` checks them: 1 to `DRAFT_CHOICE_VALUES_MAX` (8) distinct strings of 1 to `DRAFT_CHOICE_MAX_LENGTH` (64) characters (`packages/bot-collaboration/src/host.ts`, `packages/bot-collaboration/src/rules/schema.ts`).
- **Keep third-party credentials in custody.** Run operations that need them, such as Cloudflare API writes, in an argv custody role that reads the OS credential store and returns receipts without secrets (`docs/adr/ADR-058-external-effect-tools.md`, `packages/watch-worker/src/custody.ts`).

## Per-Bot file scope (ADR-043 §11)

- **Runtime API.**
  - Call `daemon.setAgentFileScope(agentId, fileScope)` to give one Bot's Agent its own file scope, or pass `undefined` to clear it (`packages/client/src/daemon/create-daemon.ts`).
  - It requires `DaemonConfig.agentHome` and checks the scope through `parseToolFileScope`. Invalid input throws `FileScopePolicyError` and changes nothing; an empty `agentId` throws `TypeError`.
  - The root ids `home`, `run` and `skills` are reserved (`packages/client/src/file-scope-types.ts`).
- **Effective policy** (`packages/client/src/tool-authorization.ts`).
  - `agentScopedToolAuthorizationResolver` resolves the policy once per offer. A scoped Agent runs `{ default: 'auto', rules: staticRules, fileScope }`: the per-Bot `fileScope` replaces any static one, and static `rules` are kept. Clearing the scope returns to the static policy, or to `all`.
  - Tasks already running keep the scope they were admitted with. A change applies from the Agent's next offer.
- **Re-apply before `daemon.start()`.** Scopes live only in daemon memory. Persist each Bot's workspace resources in the Host store, and call `setAgentFileScope` for every scoped Bot after `createDaemon` and before `daemon.start()`. Otherwise admitted or recovered Turns run unscoped (`docs/adr/ADR-043-explicit-file-scope.md`).
- **Only Pi enforces file scope.**
  - Only `PiAdapter` declares `fileScope` lanes: `['rpc', 'prepared']`, or `['durable']` with `durableLane: true` (`packages/client/src/adapters/pi/pi-adapter.ts`).
  - The offer launch checks `fileScopeAdmission` before the `auto` capability check, so a scoped offer on any other runtime is declined before claim with `code: 'file_scope_unsupported'` (`packages/client/src/daemon/task-runner/offer-launch.ts`, `packages/client/src/daemon/task-runner/file-scope-admission.ts`).
  - In the Host configuration, refuse to attach file resources to a non-Pi Bot or to switch a scoped Bot off Pi, rather than waiting for declined offers.

## Manifest entries for this work

These entries in `packages/client/upgrade-manifest.json` cover the changes above. See [host-upgrade-next-minor.md](host-upgrade-next-minor.md) for the rest of `0.49.0`.

| Entry | Impact | Details |
| --- | --- | --- |
| `bot-threads` | Breaking | [Threads (ADR-057)](#threads-adr-057) |
| `bot-turn-outcome-v2` | Breaking | [Bot turn outcome v2](#bot-turn-outcome-v2) |
| `bot-collaboration-ledger-k8-format-6` | Breaking (`reject`) | [K8 ledger format bump](#k8-ledger-format-bump) |
| `k8-watches` | Breaking | [Numeric watches (ADR-059)](#numeric-watches-adr-059) |
| `bot-routine-owner-apis` | Breaking | [Threads (ADR-057)](#threads-adr-057) |
| `k8-two-phase-connector` | Breaking | [External-effect tools and the two-phase connector (ADR-058)](#external-effect-tools-and-the-two-phase-connector-adr-058) |
| `watch-protocol-contract` | Additive | [Numeric watches (ADR-059)](#numeric-watches-adr-059) |
| `watch-worker-package` | Additive | [Numeric watches (ADR-059)](#numeric-watches-adr-059) |
| `k8-offer-draft-choices` | Additive | [External-effect tools and the two-phase connector (ADR-058)](#external-effect-tools-and-the-two-phase-connector-adr-058) |
