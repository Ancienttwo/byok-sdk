# Host upgrade to the next MINOR

This checklist starts after the published 0.48.0 release. Hosts on an earlier
release first follow the [0.48.0 checklist](host-upgrade-0.48.0.md) and its predecessors.

## OAR 0.142.0 (#2660)

- Remove `allowPrintMode` from `AgyAdapter.accountUsage()` and `RuntimeAdapter.accountUsage()` calls and from `runtimes.usage` control requests. Use `RuntimeReadOptions` where code named `RuntimeAccountUsageOptions`. Antigravity quota reads no longer need an opt-in, and `print_mode_disabled` is no longer returned. The SDK-owned reader first runs `agy models`. It returns `reauth_required` when agy reports a signed-out account, and runs `/usage` only after a confirmed login. A `runtimes.usage` request that still sends `allowPrintMode` fails with `bad_request`. agy runs in the SDK-owned home, so these commands do not start the stdio MCP servers in the user's own `~/.gemini/config/mcp_config.json`.
- Antigravity CLI 1.5.20 and Grok CLI 1.0.97 are the qualified versions. Update to clear the default advisory for an older supported version.
