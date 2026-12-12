## Desktop WeChat phone push (trial) (#3062)

Manifest entry `desktop-wechat-push` covers the Host store schema 17 and bridge 31 changes for trial WeChat phone push via Tencent's unofficial iLink Bot HTTP protocol (ADR-0069 D7).

- **Host store schema 17.** Folded into unreleased schema 17 (no version bump): adds singleton table `wechat_account` (`context_token`, `cursor`, `hello_at`, `expired`), cleared on disconnect. Credentials (`bot_token`, `ilink_user_id`, `ilink_bot_id`) live in the OS secret store. Pre-release schema 17 stores created before this change need **Start fresh** under ADR-057 D9.
- **Bridge version 31.** Folded into unreleased `BRIDGE_VERSION = 31` (`EXPECTED_BRIDGE_VERSION = 31`): adds renderer-forwarded Host methods `wechat.view`, `wechat.connect`, `wechat.cancel`, `wechat.disconnect`, `wechat.sendToSelf`, push event `wechat.auth`, and structured error codes `wechat_not_connected` and `wechat_waiting_hello`. Package the desktop Host and shell together.
