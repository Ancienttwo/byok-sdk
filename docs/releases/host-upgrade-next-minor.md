# Host upgrade to the next MINOR

This checklist starts after the published 0.48.0 release. Hosts on an earlier
release first follow the [0.48.0 checklist](host-upgrade-0.48.0.md) and its predecessors.

## OAR 0.142.0 (#2660)

- Remove `allowPrintMode` from `AgyAdapter.accountUsage()` and `RuntimeAdapter.accountUsage()` calls and from `runtimes.usage` control requests. Use `RuntimeReadOptions` where code named `RuntimeAccountUsageOptions`. Antigravity quota reads no longer need an opt-in, and `print_mode_disabled` is no longer returned. The SDK-owned reader first runs `agy models`. It returns `reauth_required` when agy reports a signed-out account, and runs `/usage` only after a confirmed login. A `runtimes.usage` request that still sends `allowPrintMode` fails with `bad_request`. agy runs in the SDK-owned home, so these commands do not start the stdio MCP servers in the user's own `~/.gemini/config/mcp_config.json`.
- Antigravity CLI 1.5.20 and Grok CLI 1.0.97 are the qualified versions. Update to clear the default advisory for an older supported version.

## Bot threads (#2712)

`@byok-sdk/protocol`, `@byok-sdk/bot-collaboration` and `@byok-sdk/client` ship this change together; upgrade the Host and its devices at the same time. The design is [ADR-057](../adr/ADR-057-bot-threads.md) and the contract is in the spec under [K8 Bot threads](../spec.md#k8-bot-threads-2712).

- **New ledger.** The K8 ledger is format 5 (threads, and the card runs of the [two-phase card connector](#two-phase-card-connector-2720)). A ledger of an earlier format, such as one written by 0.48.x or earlier (format 3), is refused at open with `HostStoreFormatError` (`host_store_format_unsupported`) and left unchanged; there is no migrator. Finish or abandon in-flight Bot collaboration work, then open a new ledger file at a new path. An owner switch export from the previous release (version 2) is refused too: the export is now version 3.
- **Name the thread on every input.** `Bot.input(key, input, { threadId })` and `Bot.inputRoot(key, { threadId })` take a target thread; there is no default. Route IM and existing single-conversation inputs to `bot.mainThreadId(botId)`. A hosted or embedded Host that builds input commands itself puts `threadId` in the command and keys the command id by `hash(['input', threadId, key])`.
- **Use the thread API.** `openThread(botId, { requestId, title })` creates an owner thread only; send its first message with `input`. Read each thread's state with `threadStatus(threadId, viewer?)` and record views with `markThreadViewed`; do not compute status yourself. `closeThread`, `reopenThread`, `threads` and `forward` complete the set. A Bot reply forwarded by the owner needs its text as `body`.
- **External history.** A `history` port receives `{ botId, threadId, turnId }` and each returned `ContextTurn` carries `threadId`. A row from another thread refuses the whole history.
- **IM delivery.** IM carries only the `main` thread. Pass `threadLink(threadId)` in `ChannelOptions` (or to `queueDelivery`) to send a notice with the thread's title and link for other threads; without it they are audited `thread_not_main` and not sent.
- **Outcome contract v2.** `BOT_TURN_OUTCOME_CONTRACT` is `bot-turn-outcome.v2` with `open_thread`, `forward_to_thread`, `status_note` and a required `delegate[].title`. A device declines an offer that names any other `bot-turn-outcome.*` contract with `result_contract_unknown`. `RESULT_SCHEMA_MAX_BYTES` is 32 KiB and `RESULT_OUTCOME_MAX_BYTES` 128 KiB.
- **Exhaustive switches.** `SealReason` gains `thread_closed`, `WouldDoAction` gains `open_thread`, `TurnAction` gains `open_thread` and `forward_to_thread`, `Command` gains the thread commands, and `TurnSource` and `ThreadErrorCode` are new unions.

## Two-phase card connector (#2720)

- Replace `BotOptions.connector` with `{ start(card, signal) }`. `start` receives `{ id, action, draft, deadlineAt }`, returns once the connector has taken the card over (within `connectorStartTimeoutMs`, default 5 s), and throws when it did not. Report the end of the effect with `bot.settleCard(cardId, { result } | { error })`; a short action calls it right after its work. Remove `connectorTimeoutMs`.
- Add `runDeadlineMs` (1 s to 15 min) to every `ConfirmableSpec` in `BotOptions.outcome.confirmable` and `SyncOptions.offer`. A run with no settle by then ends with `CONNECTOR_OUTCOME_UNKNOWN` (`runEnd: 'deadline'`), and the late settle returns `{ outcome: 'refused', reasonCode: 'card_not_running' }`.
- Give the owner `bot.cancelCard(cardId)` (H: `HostedCommandEntry.cancelCard`). A Host restart ends every running card as `restart`.
- A running card makes its thread `working` with reason `{ kind: 'action', cardId }`; handle the new `ThreadStatusReason` kind in exhaustive switches. `closeThread` ends a running card as `cancelled`, and the closed thread starts no `action_result` Turn for it.
- K8 ledgers are format 5. A ledger of an earlier format is refused at open with `host_store_format_unsupported`: create a new ledger. The hosted example's store version is 5, and its sender takes `connectorStartTimeoutMs` and the sync `offer`; its connector settles through `store.settleCard`. [Spec](../spec.md#k8-confirmation-card-connector-adr-058-d4)
