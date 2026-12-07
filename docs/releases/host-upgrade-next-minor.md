# Host upgrade to the next MINOR

This checklist starts after 0.49.0. Hosts on an earlier release first follow the
[0.49.0 checklist](host-upgrade-0.49.0.md) and its predecessors.

## OAR 0.146.0 (#2853)

- Update agy to 1.5.25 or later (`agy update`) and Grok to 1.0.104 or later on every device. Older CLIs are refused at detection with `version_unsupported`, and `Daemon.status()` names the upgrade command.
- Codex model listings may now report a different `defaultEffort` for a model when the device's Codex configuration sets `model_reasoning_effort`. A Host that shows the default effort shows the device's configured value.

## Desktop Host bridge and storage (#2692)

- Before upgrading, drain desktop work and take a snapshot with the previous app version if you need rollback. The schema-13 Host refuses desktop stores written by schema 12. Use the app's **Start fresh** flow to set up a new store. The prior store moves aside.
- Ship the Host and shell together on bridge version 23. Custom Host entrypoints can pass their `connect`, `usage`, and `productToolsets` extensions to `runDesktopHost` from `src/host/launch.ts`. Route Start fresh through the same entrypoint so the account adapter clears its OS custody. Snapshots include the inbound MCP key digests, call metadata, and `permissions.json`.
- After Start fresh, reconnect the product account and issue new inbound MCP keys where those providers are configured. Configure the stdio client with the command and arguments from `connect.view` and provide the one-time key through `BYOK_INBOUND_MCP_KEY`.
- In the renderer, use the new typed bridge methods for Connect, Usage, and Permissions. Open device authorization and billing through `openAllowedExternalUrl`. Deduplicate Turn usage reports by task ID.
- Keep product relay ingress closed until K8 origin propagation and the daemon's non-interactive authorization gate are connected to the Host origin rules. This Host bridge currently reports usage for local Turns.
