# Host upgrade to the next MINOR

This checklist starts after the published 0.48.0 release. Hosts on an earlier
release first follow the [0.48.0 checklist](host-upgrade-0.48.0.md) and its predecessors.

## OAR 0.142.0 (#2660)

- Remove `allowPrintMode` from `AgyAdapter.accountUsage()` and `RuntimeAdapter.accountUsage()` calls and from `runtimes.usage` control requests. Use `RuntimeReadOptions` where code named `RuntimeAccountUsageOptions`. Antigravity quota reads no longer need an opt-in, and `print_mode_disabled` is no longer returned. The SDK-owned reader first runs `agy models`. It returns `reauth_required` when agy reports a signed-out account, and runs `/usage` only after a confirmed login. A `runtimes.usage` request that still sends `allowPrintMode` fails with `bad_request`. agy runs in the SDK-owned home, so these commands do not start the stdio MCP servers in the user's own `~/.gemini/config/mcp_config.json`.
- Antigravity CLI 1.5.20 and Grok CLI 1.0.97 are the qualified versions. Update to clear the default advisory for an older supported version.

## Two-phase card connector (#2720)

- Replace `BotOptions.connector` with `{ start(card, signal) }`. `start` receives `{ id, action, draft, deadlineAt }`, returns once the connector has taken the card over (within `connectorStartTimeoutMs`, default 5 s), and throws when it did not. Report the end of the effect with `bot.settleCard(cardId, { result } | { error })`; a short action calls it right after its work. Remove `connectorTimeoutMs`.
- Add `runDeadlineMs` (1 s to 15 min) to every `ConfirmableSpec` in `BotOptions.outcome.confirmable` and `SyncOptions.offer`. A run with no settle by then ends with `CONNECTOR_OUTCOME_UNKNOWN` (`runEnd: 'deadline'`), and the late settle returns `{ outcome: 'refused', reasonCode: 'card_not_running' }`.
- Give the owner `bot.cancelCard(cardId)` (H: `HostedCommandEntry.cancelCard`). A Host restart ends every running card as `restart`.
- K8 ledgers are format 5. A ledger of an earlier format is refused at open with `host_store_format_unsupported`: create a new ledger. The hosted example's store version is 4, and its sender takes `connectorStartTimeoutMs` and the sync `offer`; its connector settles through `store.settleCard`. [Spec](../spec.md#k8-confirmation-card-connector-adr-058-d4)
