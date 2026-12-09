# Host upgrade to 0.49.0 (AiphaBee)

These downstream upgrade notes cover the Board > Bot > Thread work (#2707) and subsequent `0.49.0` Host changes on `main` for AiphaBee (Topology L: `packages/byok-host` and `apps/local-agent`, `docs/researches/2026-12-04-d13-dynamic-reports-aiphabee.md`).

- **Target version: `0.49.0`.** 0.49.0 is published on npm `latest` (`CHANGELOG.md`, `docs/releases/v0.49.0.md`). It carries breaking entries in the archived manifest `packages/client/upgrade-history/0.48.0-0.49.0.json`, and pre-1.0 policy requires a MINOR bump for any breaking entry (`docs/upgrade-manifest.md`).
- **Package train and wire.** Follow the [wire v9 cutover](host-upgrade-0.49.0.md#wire-v9-2780) before restoring traffic. All public `@byok-sdk/*` packages move to `0.49.0` together, including the new `@byok-sdk/watch-worker` (`scripts/release/check-package-graph.mjs`, `packages/watch-worker/package.json`).
- **Other 0.49.0 changes.** Hosts on an earlier release first apply [host-upgrade-0.48.0.md](host-upgrade-0.48.0.md). For breaking changes in `0.49.0` outside #2707, follow [host-upgrade-0.49.0.md](host-upgrade-0.49.0.md) and `packages/client/upgrade-history/0.48.0-0.49.0.json`.

## Upgrade order

1. Update AiphaBee's product spec before cutting over. Replace the single-conversation Bot rules with threads (`docs/adr/ADR-0057-bot-threads.md`). If you enable watches, document that the Local Agent holds the watch inbox key (`docs/adr/ADR-0059-watch-triggers.md`).
2. Drain or abandon open K8 collaboration work on `0.48.x`. Existing K8 ledgers (format `3` in `0.48.0`, and pre-release formats `6` and `7`) are refused at open (`K8_FORMAT = 8`) and not migrated. Run read-only store prechecks—including `inspectLedger`—before opening any store so old formats refuse cleanly instead of crash-looping (`packages/bot-collaboration/src/compaction.ts`, `packages/bot-collaboration/src/store-compatibility.ts`, `packages/server/src/execution-core/ledger.ts`, `examples/desktop-bot-app/src/host/precheck.ts`).
3. Upgrade all `@byok-sdk/*` packages together in `update:byok`, apply the code changes and dependency pins (`cross-spawn` `7.1.2`, `minimatch` `11.0.10`) below, and raise `LOCAL_BOT_MIN_AGENT_BUILD` in the same rollout so the AiphaBee Host and Local Agent daemons switch to `bot-turn-outcome.v2`, body-only `send_agent_message`, and runtime minimum versions together (`docs/adr/ADR-0057-bot-threads.md`, `docs/adr/ADR-0058-external-effect-tools.md`, `docs/adr/ADR-0060-runtime-minimum-versions.md`).
4. Move incompatible stores aside (Start fresh) or open a fresh K8 ledger file at a new path with `botLedgerOptions`. Re-apply per-Bot file scopes before `daemon.start()`, then run `byok-agent upgrade check --from 0.48.0` (`packages/bot-collaboration/src/compaction.ts`, `packages/client/src/daemon/create-daemon.ts`, `examples/desktop-bot-app/src/host/recovery.ts`, `docs/upgrade-manifest.md`).

## Threads (ADR-057)

Every Bot now has several threads that share one Agent, one home and memory, and one writer queue. There is no single-conversation mode (`docs/adr/ADR-0057-bot-threads.md`, `packages/bot-collaboration/README.md`).

- **Pass `threadId` on every input.**
  - `BotCollaboration.input(key, input, { threadId })` and `BotCollaboration.inputRoot(key, { threadId })` require `threadId`, with no default (`packages/bot-collaboration/src/host.ts`).
  - Route single-conversation and IM inputs to `bot.mainThreadId(botId)` (`packages/bot-collaboration/src/rules/threads.ts`).
  - Input command IDs key on `hash(['input', threadId, key])` (`packages/bot-collaboration/src/host.ts`).
  - An input to a closed thread throws `ThreadError` with `thread_closed`; it never falls back to `main` (`packages/bot-collaboration/src/rules/threads.ts`, `packages/bot-collaboration/src/rules/commands.ts`).
- **Use only the K8 thread and status APIs** (`packages/bot-collaboration/src/host.ts`, `packages/bot-collaboration/src/rules/thread-actions.ts`).
  - Create owner threads with `openThread(botId, { requestId, title })`. It is idempotent on `requestId` and creates the thread only; send the first message with `input`.
  - List threads with `threads(botId?)`, close and reopen them with `closeThread` and `reopenThread`, and record views with `markThreadViewed`.
  - Read status only from `threadStatus(threadId, viewer?)`: `resolved`, `needs_you`, `working`, `waiting`, `ready_for_review` or `idle`. Do not compute or cache thread status in Host or UI code (`docs/adr/ADR-0057-bot-threads.md`, `packages/bot-collaboration/src/rules/threads.ts`).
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
- **Bot message reactions are Turn-outcome facts, not owner commands (#2751, #2785, ADR-057 §7).**
  - Reactions are **Bot-side** emoji reactions on live, non-forwarded owner `user` input messages of the Turn's own thread, applied at Turn end with the other outcome actions (`react`). There is no owner write command (the pre-release `set_reaction` / `BotCollaboration.setReaction` owner path from #2759 was deleted in #2785).
  - K8 stores them in `ThreadsState.reactions[reactionMessageKey(ref)]` as `string[]` in insertion order (`packages/bot-collaboration/src/rules/threads.ts`, `packages/bot-collaboration/src/rules/thread-actions.ts`); empty buckets are never stored.
  - A Turn may add up to `BOT_TURN_OUTCOME_LIMITS.reactMaxItems = 3` reactions across at most `REACT_TARGETS_MAX = 16` recent live human input `messageRef`s of the thread (`reactRefs`; external-history mode passes `allowedTurnIds` so cleared turns are excluded), with at most `REACTION_MAX_PER_MESSAGE = 8` distinct emoji per message (idempotent add).
  - Past reactions appear inline on history lines in `ContextPack.history` as `[reacted: …]` (`turnReactionNote` in `packages/bot-collaboration/src/rules/context.ts`) and drop with their Turn during retention (`packages/bot-collaboration/src/retention.ts`).
  - Read `ThreadsState.reactions` keyed by `reactionMessageKey(ref)` onto human input rows only; do not keep a separate reactions table in the Host store or add an owner write path (`docs/adr/ADR-0057-bot-threads.md` §7).
- **Owner routine APIs (#2713).**
  - `setRoutineLifecycle(botId, id, value)` and `updateRoutine(botId, action)` now take `botId` first and are owner-only.
  - `routines(botId?)` returns `RoutineSummary` entries with `threadId` and `nextRunAt` (`packages/bot-collaboration/src/host.ts`, `packages/bot-collaboration/src/routines.ts`).
- **Exhaustive switches.** Update switches over:
  - `SealReason`: `thread_closed` (`packages/bot-collaboration/src/rules/coalesce.ts`);
  - `WouldDoAction`: `open_thread` (`packages/bot-collaboration/src/rules/autonomy.ts`);
  - `TurnAction`: `open_thread`, `forward_to_thread` and `react` (`packages/bot-collaboration/src/rules/schema.ts`);
  - `TurnSource`: `thread_open`, `forward` and `watch` (`packages/bot-collaboration/src/rules/turn.ts`);
  - `ThreadOrigin`, `ThreadErrorCode` (including `not_reactable`, `invalid_emoji` and `reaction_limit`) and `ThreadStatusReason` (which adds `action` and `watch`) (`packages/bot-collaboration/src/rules/threads.ts`);
  - `Command` (`packages/bot-collaboration/src/rules/commands.ts`).

## Bot turn outcome v2

- **`bot-turn-outcome.v1` is deleted.** `BOT_TURN_OUTCOME_CONTRACT` is `'bot-turn-outcome.v2'`, and only v2 is supported (`packages/protocol/src/bot-turn-outcome-contract.ts`, `docs/adr/ADR-0057-bot-threads.md`).
- **Schema changes and caps** (`packages/protocol/src/bot-turn-outcome.ts`, `packages/protocol/src/bot-turn-outcome-contract.ts`, `packages/protocol/src/reaction-emoji.ts`, `packages/bot-collaboration/src/rules/threads.ts`, `docs/adr/ADR-0057-bot-threads.md`):
  - `open_thread`: 1–4 items. A root can open at most `THREAD_OPEN_LIMIT = 4` threads, and a Bot can have at most `BOT_THREAD_OPEN_MAX = 8` open `bot` threads.
  - `forward_to_thread`: 1–4 items, to at most `FORWARD_TARGETS_MAX = 8` open target threads.
  - `react`: 1–3 `{ messageRef, emoji }` items (`BOT_TURN_OUTCOME_LIMITS.reactMaxItems = 3`) targeting up to `REACT_TARGETS_MAX = 16` (`reactTargetsMaxItems`) Host-offered human input `messageRef`s. `isReactionEmoji` (`@byok-sdk/protocol`) enforces one RGI emoji grapheme of at most `REACTION_EMOJI_MAX_BYTES = 32` UTF-8 bytes; contract rules refuse non-RGI emoji (`invalid-emoji`) and duplicate `(messageRef, emoji)` items (`duplicate-reaction`).
  - `status_note`: at most 120 code points.
  - `delegate[].title`: required, at most 80 code points, never truncated from the request.
  - Result caps rise to `RESULT_SCHEMA_MAX_BYTES = 32_768` (32 KiB) and `RESULT_OUTCOME_MAX_BYTES = 131_072` (128 KiB) (`packages/protocol/src/result-schema.ts`).
- **Daemons refuse unknown contracts.**
  - `unknownSdkResultContract(contract)` matches any `bot-turn-outcome.*` id other than `bot-turn-outcome.v2` (`packages/protocol/src/bot-turn-outcome-contract.ts`).
  - `validateResultOutcome` rejects such an id with `reason: 'contract-unknown'` before schema validation (`packages/protocol/src/result-schema.ts`).
  - The daemon declines a matching offer before claim, with the non-retryable `code: 'result_contract_unknown'` (`packages/client/src/daemon/task-runner/offer.ts`, `packages/protocol/src/messages.ts`).
  - Contract ids outside the SDK keep schema-only validation (`packages/protocol/src/bot-turn-outcome-contract.ts`).
  - Upgrade the Host and the devices together.

## Bot Turn replies and submit_result (#2786)

- **A Bot Turn's final answer is its reply; `submit_result` only dispatches work.**
  - On a `result-document` task, `resolveStagedResult` (`packages/client/src/daemon/task-runner/terminal-evidence.ts`) now completes with the empty outcome `{}` when nothing was staged, the Agent never called `submit_result` (`AgentResultContext.submitAttempted` in `packages/client/src/daemon/task-runner/support.ts`), and the frozen schema admits `{}` (`validateResultOutcome`).
  - Because the daemon already delivers the runtime's closing text as the required reply when `send_agent_message` is not called, a plain reply-only Bot Turn completes with `task.complete.document = {}` and dispatches nothing instead of failing with `result_not_submitted` (which previously broke plain Codex and Pi chat Turns).
  - Completion still fails non-retryably as `result_not_submitted` when a `submit_result` call was attempted and staged nothing (rejected or failed before the store wrote it) without a later valid retry, or when the frozen schema does not admit `{}` (for example, a room seat that requires explicit speech).
- **Updated prompts and tool descriptions.**
  - `SYSTEM_PROMPT` (`packages/bot-collaboration/src/rules/schema.ts`) now tells the Bot `"Your final answer is your reply."` and `"Use submit_result only to dispatch work or record Host actions. A turn without it dispatches nothing."`, removing the internal `messageEgress` / `messageDraft` wording. `DELEGATION_BACKGROUND` (`packages/bot-collaboration/src/rules/context.ts`) says `"Your final answer returns to that Bot as its delegation reply."` `AGENT_RESULT_TOOL_DESCRIPTION` (`packages/client/src/sdk-reserved-mcp.ts`) states that `submit_result` is called at most once and not calling it records `{}` when the schema accepts one.
  - Remove any Host prompt text telling Bots to call `messageEgress` or `submit_result` on reply-only Turns, and update Host tests or fake runtimes that expected a missing `submit_result` on a reply-only Bot Turn to fail.
- **`send_agent_message` takes only `body`.**
  - `AGENT_MESSAGE_TOOLS` and `handleAgentMessageToolCall` (`packages/client/src/bin/agent-message-mcp-server.ts`) drop `contentType`: `inputSchema` accepts only `{ body }` (non-empty string, `additionalProperties: false`), and passing `contentType` is rejected with `-32602`.
  - `agent_messages.publish` (`AgentMessagePublishParams` and `parseAgentMessagePublishParams` in `packages/client/src/daemon/control-protocol.ts`) and `publishAgentMessage` (`packages/client/src/daemon/task-runner/agent-message.ts`) carry only `{ contextToken, body }` and always use `context.requirement.contentType` from the offer.
  - Upgrade the daemon and its bundled `agent-message-mcp-server` helper together, and remove `contentType` from any Host test fixtures or fake callers invoking `send_agent_message` or `agent_messages.publish`.

## K8 ledger format bump

- **The local K8 ledger is `K8_FORMAT = 8`** (`packages/bot-collaboration/src/compaction.ts`). It was `3` in `0.48.0`, bumped to `6` for threads, watches and two-phase card runs, `7` for pre-release owner reactions (#2759), and `8` for Bot-side `react` outcome reactions (`ThreadsState.reactions` as `string[]`, #2785; `packages/client/upgrade-history/0.48.0-0.49.0.json`).
- **Old ledgers and Host stores are refused; Start fresh moves them aside, with no migrator (#2767).**
  - Opening any older K8 ledger (`0.48.0` format `3`, or pre-release formats `6` and `7`) with `botLedgerOptions` throws `HostStoreFormatError` (`code: 'host_store_format_unsupported'`) and leaves the file untouched (`packages/server/src/execution-core/ledger.ts`, `packages/bot-collaboration/src/host.ts`, `docs/adr/ADR-0057-bot-threads.md` D9). There is no migrator.
  - Run read-only compatibility prechecks **before opening any store**, calling `inspectLedger(k8LedgerDb, tenant)` (`@byok-sdk/bot-collaboration`, `packages/bot-collaboration/src/store-compatibility.ts`) beside `inspectDaemonStores`, `inspectSqliteStore`, `inspectProviderProfileStore` and the Host's own store inspector (`examples/desktop-bot-app/src/host/precheck.ts`, `examples/desktop-bot-app/src/host/store/store.ts`). Any verdict other than `accepted` or `absent` should stop the Host cleanly—never restart-looping under a supervisor—leaving every file untouched.
  - The reference **Start fresh** action (`examples/desktop-bot-app/src/host/recovery.ts`, `examples/desktop-bot-app/src/recovery/stores.ts`) never deletes or migrates old stores: it renames the SDK store, Host stores (including the K8 ledger) and Agent homes aside to `<store>.aside-<stamp>`, then calls `clearDeviceEnrollment` on the moved SDK store (rolling all renames back with `moveBack` if any move or clear fails) so the next launch opens fresh stores and pairs a new device.
- **The owner switch export is version 3** (`SWITCH_EXPORT_VERSION = 3` in `packages/bot-collaboration/src/migration.ts`). Version 2 exports are refused.
- **Hosted store, for reference only.** The Topology H PostgreSQL reference store sets `STORE_VERSION = 7` (`examples/hosted-bot-collaboration/src/ddl.ts`): `3` in `0.48.0`, `4` for threads, `5` for two-phase card runs, `6` for pre-release owner reactions (#2759), and `7` for Bot-side `reactions` (`string[]`, #2785). AiphaBee runs Topology L on a SQLite `HostLedger`, so `K8_FORMAT = 8` is the one that applies.

## LOCAL_BOT_MIN_AGENT_BUILD

- **This is AiphaBee's own version gate.** `LOCAL_BOT_MIN_AGENT_BUILD` gates only AiphaBee's Local Agent build. It is separate from the public desktop app's bridge and store gates (`docs/researches/2026-12-04-d13-dynamic-reports-aiphabee.md`, `docs/adr/ADR-0056-desktop-dynamic-reports.md`).
- **Raise it in the same release as `update:byok`.** Set it to the first Local Agent build that ships `@byok-sdk/*` `0.49.0` (`docs/adr/ADR-0057-bot-threads.md`, `docs/adr/ADR-0058-external-effect-tools.md`, `docs/adr/ADR-0060-runtime-minimum-versions.md`). Without the raise, older Local Agents cannot run `bot-turn-outcome.v2` (including `react`), the thread APIs, the two-phase connector, body-only `send_agent_message`, or the runtime minimum-version policy. A daemon on a mismatched build declines offers with `result_contract_unknown` (`packages/client/src/daemon/task-runner/offer.ts`, `packages/protocol/src/bot-turn-outcome-contract.ts`).

## Numeric watches (ADR-059)

A Host that does not pass `BotOptions.watches` only needs the exhaustive-switch updates (`packages/bot-collaboration/src/host.ts`, `docs/releases/host-upgrade-0.49.0.md`). When AiphaBee adopts numeric watches:

- **Hits are read outbound from the inbox; there is no webhook.**
  - Watches run in the user's own Cloudflare Worker (`@byok-sdk/watch-worker`, `packages/watch-worker/src/index.ts`), scheduled by `WatchHub` Durable Object alarms. There is no cron, no local polling and no text or event trigger (`docs/adr/ADR-0059-watch-triggers.md`).
  - There is no cloud webhook, no tunnel and no inbound port. AiphaBee's Local Agent reads hits outbound through `createWatchInboxReader` (`@byok-sdk/watch-worker/inbox`).
  - The reader uses `/v1/doorbell`, a WebSocket signal that carries only `{ latestSeq }`, plus `/v1/inbox` and `/v1/inbox/ack` (`packages/watch-worker/src/inbox.ts`). `WatchHub` registers zero-wake `{"type":"ping"}` / `{"type":"pong"}` auto-response via `setWebSocketAutoResponse` and evicts stale prior `/v1/doorbell` sockets with close code `4409` (`REPLACED`) (#2778, `packages/watch-worker/src/worker/hub.ts`).
- **One protocol module and one K8 entry point.**
  - `@byok-sdk/protocol/watch` owns `WatchConfig`, `checkWatchConfig`, `watchDraftSchemas`, `nextWatchCheck`, `projectWatchUsage` and the `watch-inbox.v1` parsers (`packages/protocol/src/watch.ts`).
  - Wire `BotOptions.watches` (`catalog`, a synchronous `facts()`, `hostBranches`, and `dryRun`). `WatchOptions.hostBranches` lists the Host's own confirmable actions that use the Cloudflare connection (never `watch_*` names), and `WatchFacts.bots` lists the Bot ids the owner lets use watches (stored in the Host store, not K8; #2777, `docs/adr/ADR-0059-watch-triggers.md` D14, `packages/bot-collaboration/src/watches.ts`, `packages/bot-collaboration/src/rules/watches.ts`).
  - A Bot outside `facts().bots` sees a Host without watches (no watch guidance, no ContextPack `watches` section, no `watch_*` branch, and none of `hostBranches`); a proposal frozen before the Bot's switch turned off is refused with `watch_not_enabled` (add `watch_not_enabled` to exhaustive switches over `WatchErrorCode`). Turning a Bot's switch off does not pause or remove its existing watches, and their hit Turns still run.
  - Pass `commit: hits => bot.recordWatchHits(bindingId, hits)` to `createWatchInboxReader` (`packages/bot-collaboration/src/host.ts`, `packages/bot-collaboration/README.md`).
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
- **AiphaBee decides** where its data comes from and how watches overlap with its existing alerts (`docs/adr/ADR-0059-watch-triggers.md`).

## External-effect tools and the two-phase connector (ADR-058)

- **Never mount external-effect tools on the model runtime.** Browser control (`agent-browser`), desktop control (`agent-desktop` or Cua Driver) and Cloudflare writes must not appear in `requiredToolsets`, `readOnlyToolsets` or daemon `mcpToolsets`. They run only through `confirmable_action` cards, executed by separate runner and custody processes (`docs/adr/ADR-0058-external-effect-tools.md`, `docs/host-browser-desktop-toolsets.md`). AiphaBee Web does not run these operations; they stay local on the device.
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
- **Keep third-party credentials in custody.** Run operations that need them, such as Cloudflare API writes, in an argv custody role that reads the OS credential store and returns receipts without secrets (`docs/adr/ADR-0058-external-effect-tools.md`, `packages/watch-worker/src/custody.ts`).
- **Session process cleanup on Windows and POSIX (#2773, ADR-058 D5).**
  - On Windows, `@byok-sdk/client/adapters` exports `assignOwnedProcessToJob`, `OwnedTreeJob` and `Win32JobObjectFailure` (`packages/client/src/adapters/win32-job-object.ts`, `packages/client/src/adapters/index.ts`), so a Host can put its external-effect runner tree in a `KILL_ON_JOB_CLOSE` Job Object without duplicating native `koffi` bindings.
  - On POSIX, `agent-browser` daemons detach with `setsid()`: close leftover sessions under the Host's private `0700` runtime root via `agent-browser` CLI `close` on startup and around session open/close rather than signalling daemons directly (`docs/adr/ADR-0058-external-effect-tools.md` D5).

## Per-Bot file scope (ADR-043 §11)

- **Runtime API.**
  - Call `daemon.setAgentFileScope(agentId, fileScope)` to give one Bot's Agent its own file scope, or pass `undefined` to clear it (`packages/client/src/daemon/create-daemon.ts`).
  - It requires `DaemonConfig.agentHome` and checks the scope through `parseToolFileScope`. Invalid input throws `FileScopePolicyError` and changes nothing; an empty `agentId` throws `TypeError`.
  - The root ids `home`, `run` and `skills` are reserved (`packages/client/src/file-scope-types.ts`).
- **Effective policy** (`packages/client/src/tool-authorization.ts`).
  - `agentScopedToolAuthorizationResolver` resolves the policy once per offer. A scoped Agent runs `{ default: 'auto', rules: staticRules, fileScope }`: the per-Bot `fileScope` replaces any static one, and static `rules` are kept. Clearing the scope returns to the static policy, or to `all`.
  - Tasks already running keep the scope they were admitted with. A change applies from the Agent's next offer.
- **Re-apply before `daemon.start()`.** Scopes live only in daemon memory. Persist each Bot's workspace resources in the Host store, and call `setAgentFileScope` for every scoped Bot after `createDaemon` and before `daemon.start()`. Otherwise admitted or recovered Turns run unscoped (`docs/adr/ADR-0043-explicit-file-scope.md`).
- **Only Pi enforces file scope.**
  - Only `PiAdapter` declares `fileScope` lanes: `['rpc', 'prepared']`, or `['durable']` with `durableLane: true` (`packages/client/src/adapters/pi/pi-adapter.ts`).
  - The offer launch checks `fileScopeAdmission` before the `auto` capability check, so a scoped offer on any other runtime is declined before claim with `code: 'file_scope_unsupported'` (`packages/client/src/daemon/task-runner/offer-launch.ts`, `packages/client/src/daemon/task-runner/file-scope-admission.ts`).
  - In the Host configuration, refuse to attach file resources to a non-Pi Bot or to switch a scoped Bot off Pi, rather than waiting for declined offers.

## Runtime minimum versions (#2781, ADR-060)

Runtime version requirements are now minimums (`>= X`), replacing the pinned qualified-version model (`docs/adr/ADR-0060-runtime-minimum-versions.md`, superseding ADR-044 §2.2/§2.3 and D3; `packages/client/src/runtime-version-policy.ts`, `packages/client/src/runtime/runtime-releases.ts`).

- **Built-in minimums (`MINIMUM_<X>_VERSION`).** `MINIMUM_<X>_VERSION` replaces `QUALIFIED_<X>_VERSION` across built-in adapters: `agy` `1.5.22`, `claude` `2.1.336`, `codex` `0.174.0`, `dsh` `0.2.2-rc.1`, `grok` `1.0.100`, `opencode` `1.19.5` (with 2.x contract coverage at `2.3.0`), and `pi` `1.8.0` (`byok.piRuntimePin` in `packages/client/package.json`). `CursorAdapter` has no default minimum unless the Host supplies `versionPolicy`.
- **Policy shape (`DaemonConfig.runtimes.<id>.versionPolicy` and adapter `versionPolicy`).**
  - Replace `{ qualifiedVersion, unqualified, allow?, warn?, block? }` with `{ minimumVersion, block? }` (`packages/client/src/types.ts`). `minimumVersion` must be a valid SemVer or Cursor CalVer token (`packages/client/src/runtime-version-policy.ts`, `packages/client/src/runtime-version-order.ts`). `block` remains Host-only (refused with `block_requires_host` in a descriptor default).
  - Legacy keys (`qualifiedVersion`, `unqualified`, `allow`, `warn`) are removed with no compatibility path and rejected with `InvalidRuntimeVersionPolicyError` (`code: 'invalid_version_policy'`).
- **Verdict, detection refusal, and upgrade advice.**
  - `RuntimeVersionVerdict` is `{ state: 'allow', minimumVersion } | { state: 'block', minimumVersion, matched }` (where `matched` is the Host `block` spec, `'<minimumVersion'`, or `'unreadable'`). Versions `>= minimumVersion` are allowed without a notice unless matched by Host `block`.
  - Remove `versionVerdict.state === 'warn'`, `RuntimeObservation.qualifiedVersion`, and AiphaBee's mapping from `warn` to `runtime_version_unqualified` advisories (`docs/adr/ADR-0060-runtime-minimum-versions.md` D6).
  - Installed CLIs strictly below `minimumVersion` now fail `detect()` with `{ kind: 'refused', reason: 'version_unsupported', unsupportedVersion: { installedVersion, requiredVersion: minimumVersion } }` (`packages/client/src/runtime-detection.ts`, `packages/client/src/runtime-version-policy.ts`), attach `upgrade: { state: 'required', installedVersion?, minimumVersion, command }` (`packages/client/src/runtime/runtime-releases.ts`), and map to `runtimeUnavailable: { cause: 'version_blocked' }` (`retryable: false`, `packages/client/src/runtime-unavailable.ts`).
  - Remove handling for `upgrade.state === 'available'` and `upgrade.qualifiedVersion`; read `upgrade.minimumVersion` and `observation.unsupportedVersion`.
- **Managed upgrades.** `upgradeRuntime` (`packages/client/src/lifecycle/runtime-installation.ts`) for managed runtimes (`claude`, `codex`, `dsh`, `opencode`) now installs npm `latest` into staging and publishes atomically only when the probed version is `>= minimumVersion`.
- **Wire v9 projection (#2780).** Read the optional `HarnessInfo.versionPolicy` on `conn.hello` and presence as `{ state: 'allow' | 'block', minimumVersion }`. Remove the `warn` branch and reads of `qualifiedVersion`.

## Loopback MCP gateway and fronts (#2778, #2783)

- **Per-task `McpLoopbackGateway`** (`packages/client/src/mcp/loopback-gateway.ts`, `packages/client/src/daemon/task-runner/offer-runtime.ts`, `docs/spec.md`).
  - All eight bundled adapters (`pi`, `claude`, `codex`, `agy`, `cursor`, `grok`, `opencode`, `dsh`) declare `mcpLoopbackGateway: true` on `RuntimeAdapterDescriptor`.
  - For ordinary (non-prepared) tasks, `TaskRunner` automatically wraps any selected MCP server that is an `McpHttpServerConfig`, carries non-empty `env`, or carries non-empty `approveTools` on an adapter without native `mcpToolApprovals: true` behind a per-task Streamable HTTP listener bound to `127.0.0.1:0` at `/mcp/<256-bit-token>`.
  - Runtimes receive only zero-secret `{ type: 'http', url }` capability URLs; upstream stdio `env` and HTTP `headers` stay in the daemon process and never enter CLI argv, config files, ACP streams, or runtime session stores.
  - For `agy`, `TaskRunner` selects `schemaDialect: 'gemini'`, running `normalizeMcpToolSchemaForGemini` (`packages/client/src/mcp/schema-normalizer.ts`, capped at `MCP_SCHEMA_NORMALIZE_MAX_BYTES = 16 MiB`).
  - `revokeServer(name)` and idempotent `close()` immediately abort in-flight upstream calls with `CREDENTIAL_ENDED` (`-32000 CREDENTIAL_ENDED` to active calls; `403 CREDENTIAL_ENDED` to later requests on a direct gateway, or `503` on a front-bound route).
- **Optional credential-free loopback fronts (`startMcpLoopbackFrontHost`, #2783; `packages/client/src/mcp/loopback-fronts.ts`).**
  - For Hosts that need CLI `/mcp/<256-bit-token>` capability URLs to survive embedded Host or `McpLoopbackGateway` restarts, `startMcpLoopbackFrontHost` listens on `127.0.0.1:0` holding no credentials and making no outbound dials.
  - Reserve fronts with `frontHost.reserve({ handoffTimeoutMs?, maxPendingRequests? })` (defaults `15_000` ms and `32` parked requests), bind them via `startMcpLoopbackGateway({ servers, fronts })` (using `sessionMode: 'stateless'` Streamable HTTP), and detach cleanly across restarts with `gateway.close({ preserveFronts: true })`. Re-claiming requires the matching `claimSecret` (checked with `timingSafeEqual`), drains parked FIFO requests inline, and fails closed with HTTP `503` JSON-RPC `-32000` (`CREDENTIAL_ENDED` or queue-full refusal) on handoff timeout, overflow, or revocation.
  - Hosts that do not need cross-restart URL stability do not need to run a front host; `TaskRunner` manages per-task gateways directly.
- **What a Host must check and update:**
  - **Narrow `McpServerConfig`.** `RuntimeAdapterPrepareInput.mcpServers` and `RuntimeOperationStartInput.mcpServers` widened to `Readonly<Record<string, McpServerConfig>>` (`McpStdioServerConfig | McpHttpServerConfig`), and `DaemonConfig.hostReservedToolsets` (`HostReservedToolsetConfig`) now accepts both stdio servers (with optional upstream `env`, `approveTools`, `taskContext`) and Streamable HTTP servers (`url` must be `https://` or loopback `http://` with no embedded credentials; optional `headers` and `approveTools`) (`packages/client/src/types.ts`, `packages/client/src/daemon/toolset-registry.ts`). Use `isMcpHttpServerConfig(server)` (`@byok-sdk/client`) wherever Host code, custom adapters, or test fixtures inspect `mcpServers` or `hostReservedToolsets` assuming stdio `command`/`args` (compare `examples/desktop-bot-app/src/host/settings/mcp-identify.ts`). Operator `DaemonConfig.mcpToolsets` remains stdio-only without `env` or `headers`.
  - **Audit `approveTools` on non-Codex adapters.** Previously only Codex (`mcpToolApprovals: true`) enforced `approveTools`. Non-empty `approveTools` is now enforced by `McpLoopbackGateway` (`tools/list` filtering and JSON-RPC `-32602` on unapproved `tools/call`) across the other seven bundled adapters as well. Verify that every tool a Bot needs on non-Codex runtimes is listed in `approveTools`, or omit `approveTools` where unrestricted access is intended.
  - **Custom adapters.** Any Host-injected `RuntimeAdapter` without `mcpLoopbackGateway: true` has offers requiring an `McpHttpServerConfig` server declined before claim (`retryable: false`, `packages/client/src/daemon/task-runner/offer-runtime.ts`).
  - **Loopback ports and same-UID verification.** Expect ephemeral `127.0.0.1:0` listeners while tasks with wrapped MCP servers run (and update any strict listener/egress test allowlists). For `@byok-sdk/server` `listenLoopback`, Hosts on multi-user machines can optionally enable `LoopbackListenerOptions.sameUidOnly: true` (`packages/server/src/loopback.ts`) for zero-native-dependency same-UID loopback TCP checks (`lsof` on macOS, `/proc/net/tcp*` on Linux).

## Dependency pins (#2792)

- `byok-sdk` pins **`cross-spawn` `7.1.2`** (GHSA-w3gc-668g-rf8f) and **`minimatch` `11.0.10`** (GHSA-3924-r96c-gp9w) in its workspace root `overrides` (`package.json`), alongside `glob` `14.0.6`, `undici` `8.12.4`, and `ws` `8.23.0`.
- Workspace-root `overrides` do not propagate through published `@byok-sdk/*` packages. `@byok-sdk/client` depends on `@earendil-works/pi-coding-agent@1.8.0` (which pins exact `minimatch@11.0.9`) and `@modelcontextprotocol/client@2.4.0` (which requests `cross-spawn@^7.0.5`).
- Merge `"cross-spawn": "7.1.2"` and `"minimatch": "11.0.10"` into AiphaBee's root `package.json` (`overrides` for Bun/npm, `pnpm.overrides` for pnpm, or `resolutions` for Yarn), refresh the lockfile, verify the resolved dependency tree holds only `cross-spawn@7.1.2` and `minimatch@11.0.10`, and rebuild shipped artifacts.

## Other additive SDK updates

Optional capabilities added since `0.48.0` that AiphaBee can adopt when ready:

- **`TaskSnapshot.terminalAt` (#2753).** Write-once ISO timestamp recorded on first entry into `Complete`, `Failed`, or `Cancelled`; read it as the task's end time instead of `updatedAt` (`packages/server/src/types.ts`, `packages/server/src/snapshot.ts`).
- **`McpToolsetStatus.observedTools` (#2760).** `McpToolsetObservedTools` (`{ observedAt, servers }`) holds the sorted tool names each server answered to the daemon's own `tools/list` probe, bound to `definitionRevision` and separate from Host-owned lifecycle observations (`packages/client/src/types.ts`, `packages/client/src/daemon/toolset-registry.ts`).
- **Live todo progress (#2756, #2768).** `@byok-sdk/ui-runtime` exports `todoProgress` / `TodoProgress` folding `HARNESS_TODO_TOOLS` (`todo`, `TodoWrite`, `update_plan` in `packages/protocol/src/agent-event.ts`) into `{ done, total }` (`packages/ui-runtime/src/todo-progress.ts`). `CodexAdapter` launches `app-server` with `-c tools.update_plan.enabled=true` and projects `turn/plan/updated` as `update_plan` (`packages/client/src/adapters/codex/codex-adapter.ts`, `packages/client/src/adapters/codex/projection.ts`).
- **Shared SQLite helpers (#2778).** `@byok-sdk/core/sqlite-node` exports `closeSqliteOnInitFailure`, `copySqliteStoreFiles`, and `secureSqliteFiles` (`packages/core/src/sqlite-node.ts`).
- **Pi 1.8.0 MCP search qualification (#2755).** Pi `1.8.0` is qualified for MCP search in the ordinary lane on macOS arm64 (`packages/client/src/daemon/search-runtime-evidence.ts`).

## Manifest entries for this work

These entries in `packages/client/upgrade-history/0.48.0-0.49.0.json` cover the changes above. See [host-upgrade-0.49.0.md](host-upgrade-0.49.0.md) for the rest of `0.49.0`.

| Entry | Impact | Details |
| --- | --- | --- |
| `bot-threads` | Breaking | [Threads (ADR-057)](#threads-adr-057) |
| `bot-turn-outcome-v2` | Breaking | [Bot turn outcome v2](#bot-turn-outcome-v2) |
| `bot-turn-final-answer-reply` | Breaking (behavior) | [Bot Turn replies and submit_result (#2786)](#bot-turn-replies-and-submit_result-2786) |
| `protocol-turn-outcome-react` | Additive | [Bot turn outcome v2](#bot-turn-outcome-v2) |
| `bot-collaboration-ledger-k8-format-8` | Breaking (`reject`) | [K8 ledger format bump](#k8-ledger-format-bump) |
| `k8-message-reactions` | Breaking | [Threads (ADR-057)](#threads-adr-057) |
| `k8-watches` | Breaking | [Numeric watches (ADR-059)](#numeric-watches-adr-059) |
| `bot-routine-owner-apis` | Breaking | [Threads (ADR-057)](#threads-adr-057) |
| `k8-two-phase-connector` | Breaking | [External-effect tools and the two-phase connector (ADR-058)](#external-effect-tools-and-the-two-phase-connector-adr-058) |
| `wire-v9` | Breaking | [Wire v9 (#2780)](host-upgrade-0.49.0.md#wire-v9-2780) |
| `cloud-postgres-wire-v9` | Breaking (`new-path-repair`) | [Wire v9 (#2780)](host-upgrade-0.49.0.md#wire-v9-2780) |
| `runtime-minimum-versions` | Breaking | [Runtime minimum versions (#2781, ADR-060)](#runtime-minimum-versions-2781-adr-060) |
| `watch-protocol-contract` | Additive | [Numeric watches (ADR-059)](#numeric-watches-adr-059) |
| `watch-worker-package` | Additive | [Numeric watches (ADR-059)](#numeric-watches-adr-059) |
| `k8-offer-draft-choices` | Additive | [External-effect tools and the two-phase connector (ADR-058)](#external-effect-tools-and-the-two-phase-connector-adr-058) |
| `win32-owned-process-job-object` | Additive | [External-effect tools and the two-phase connector (ADR-058)](#external-effect-tools-and-the-two-phase-connector-adr-058) |
| `mcp-loopback-gateway-enforcement` | Breaking | [Loopback MCP gateway and fronts (#2778, #2783)](#loopback-mcp-gateway-and-fronts-2778-2783) |
| `mcp-loopback-gateway-and-runtime-hardening` | Additive | [Loopback MCP gateway and fronts (#2778, #2783)](#loopback-mcp-gateway-and-fronts-2778-2783) |
| `server-task-terminal-at` | Additive | [Other additive SDK updates](#other-additive-sdk-updates) |
| `mcp-toolset-observed-tools` | Additive | [Other additive SDK updates](#other-additive-sdk-updates) |
| `ui-runtime-todo-progress` | Additive | [Other additive SDK updates](#other-additive-sdk-updates) |
