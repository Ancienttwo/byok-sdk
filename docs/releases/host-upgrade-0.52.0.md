# Host upgrade to 0.52.0

This checklist covers the upgrade from 0.51.0 to the published 0.52.0
release. Hosts on an earlier release first follow the
[0.51.0 checklist](host-upgrade-0.51.0.md) and its predecessors.

0.52.0 keeps wire v9 and all SDK store formats unchanged (server databases,
daemon journals, provider stores, K8 ledgers at format 10, hosted stores at
version 9, switch exports at version 5 and device pairings all carry forward).
`@byok-sdk/server` and `@byok-sdk/cloud` move to Hono 5 (`hono ^5.0.0`,
Node >= 22.12, ESM only). In the desktop example, the Host SQLite store moves
from schema 14 to 15 (`bots.preset`) and the native bridge moves from 29 to 30
(#2983); existing schema 14 desktop stores are refused unchanged and require
**Start fresh**, which also clears the desktop device enrollment and unpairs
any configured product account. All ten public `@byok-sdk/*` packages move
together. The [archived upgrade manifest](../../packages/client/upgrade-history/0.51.0-0.52.0.json)
records three breaking entries and one additive entry.

## Upgrade order

1. With the 0.51.0 build, drain in-flight work and stop the Host. For the
   desktop example, take a snapshot with the previous app version if you need
   rollback, since schema 15 refuses schema 14 desktop stores unchanged.
2. Upgrade all ten `@byok-sdk/*` packages together across the Host, server
   and daemons. If your Host mounts `server.hono` into its own Hono app or
   shares Hono types with `@byok-sdk/server` or `@byok-sdk/cloud`, upgrade
   your own `hono` dependency to `^5.0.0` and apply the Hono 5 changes below.
   [Hono 5](#hono-5-for-byok-sdkserver-and-byok-sdkcloud)
3. For the desktop example, package the matching Host and shell together at
   bridge version 30 (`BRIDGE_VERSION = 30`, `EXPECTED_BRIDGE_VERSION = 30`).
   Use **Start fresh** to move the local SDK store, Host stores and their
   snapshots, and Agent homes aside (`*.aside-<stamp>`), clear the local
   enrollment, unpair any configured product account and initialize a
   schema 15 store.
   [Desktop Host store schema 15 and bridge version 30](#desktop-host-store-schema-15-and-bridge-version-30-2983)
4. For non-desktop deployments carrying stores forward, run the read-only
   store prechecks (`inspectDaemonStores`, `inspectSqliteStore`,
   `inspectProviderProfileStore` and `inspectLedger` where used) and confirm
   each verdict is `accepted` or `absent`.
   [Store compatibility precheck](../upgrade-manifest.md#store-compatibility-precheck)
5. Start the Host and run `byok-agent upgrade check --from 0.51.0`. Expect
   exit code `2` for the breaking entries in this release. On desktop, pair
   the device again and reconnect any product account unpaired by
   **Start fresh**. Resume traffic after verification passes. On failure,
   stop 0.52.0 and return to 0.51.0 on the retained stores (re-pairing
   a desktop whose enrollment was cleared).

## Desktop Host store schema 15 and bridge version 30 (#2983)

Manifest entries `desktop-host-store-v15` and `desktop-bridge-v30` cover the desktop store and bridge changes for Bot role presets.

- **Host store schema 15.** `bots` adds a nullable `preset TEXT` column recording the role preset id a Bot was created from. Existing schema 14 desktop stores are refused unchanged (`new-path-repair`, ADR-057 D9) with no in-place migration. Before upgrading, drain desktop work and take a snapshot with the previous app version if you need rollback, then use **Start fresh**. **Start fresh** moves the local SDK store, the Host stores and their snapshots, and the Agent homes aside (`*.aside-<stamp>`), clears the device enrollment so the next launch pairs a new device, unpairs any configured product account (which will need to be reconnected afterward), and initializes a schema 15 store.
- **Bridge version 30.** Package the Host and shell together at `BRIDGE_VERSION = 30` (`EXPECTED_BRIDGE_VERSION = 30`); mismatched versions fail closed at `hello`. `bot.save` accepts optional `preset?: string` validated against the Host's brand role catalog (omitting it on an edit keeps the Bot's stored `preset`), and `board.view` returns `preset` on each Bot when set.

## Hono 5 for @byok-sdk/server and @byok-sdk/cloud

Manifest entry `hono-v5` covers the Hono 5 dependency of `@byok-sdk/server` and `@byok-sdk/cloud`.

- **What changed.** Both packages depend on `hono ^5.0.0` (Node >= 22.12, ESM only). `server.hono` from `createByokServer` is a Hono 5 app.
- **Who must act.** A Host that mounts `server.hono` into its own Hono app (`app.route(...)`, `app.mount(...)`), or passes Hono types between its code and these packages, bumps its own `hono` to `^5.0.0` and follows the [Hono 5 migration guide](https://hono.dev/docs/guides/migrating-to-v5). The change most Hosts hit is that `c.req.json()` now returns `unknown`: give it a type parameter, as in `c.req.json<{ approvalId?: string }>()`. A Host that only calls `server.hono.fetch` (for example through `@hono/node-server`, whose `^2.1.6` already accepts Hono 5) needs no change.
- **Unchanged.** No store, bridge, wire or config format changes.
