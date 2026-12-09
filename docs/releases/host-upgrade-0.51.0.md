# Host upgrade to 0.51.0

This checklist covers the upgrade from 0.50.0 to the published 0.51.0
release. Hosts on an earlier release first follow the
[0.50.0 checklist](host-upgrade-0.50.0.md) and its predecessors.

0.51.0 keeps wire v9, so server databases, daemon journals and device
pairings carry forward across the wire upgrade. Desktop Start fresh
separately clears the local enrollment. Removing request origin (#2938)
moves the K8 ledger from format 9 to 10, the hosted collaboration store
from version 8 to 9 and the K8 switch export from version 4 to 5. The
previous K8 stores and exports are refused. Desktop `host/permissions.json`
moves to schema 2 and the desktop bridge moves from 28 to 29. All ten public `@byok-sdk/*` packages
move together. The [archived upgrade manifest](../../packages/client/upgrade-history/0.50.0-0.51.0.json)
records nine breaking and seven additive entries.

## Upgrade order

1. With the 0.50.0 build, settle or abandon in-flight K8 work, complete any
   in-progress local/hosted (L/H) switch, and stop the Host. Export the
   history you need, record any custom per-tool decisions, and retain the
   old K8 ledger, hosted scope and switch exports for rollback.
2. Separately verify that 0.51.0 refuses copies of the old
   ledger and hosted scope. The checks must leave those copies unchanged.
3. Upgrade all ten SDK packages together across the Host, server and
   daemons. Apply the Host changes below and package the matching desktop
   renderer, shell and Host at bridge 29. Upgrade both L/H owners before
   switching again.
4. Use Start fresh for the desktop Host. This moves the local stores aside
   and clears the desktop enrollment, so sign in and pair again on the
   next launch. For embedded and hosted deployments, provision a fresh K8
   ledger path or hosted scope while keeping the wire stores in place.
   [Request origin removal](#request-origin-removal-2938)
5. Run the read-only store prechecks on the paths and scope you will open.
   Use `inspectLedger` on the new ledger path and the hosted startup check
   on the new scope. Check the carried-forward stores with
   `inspectDaemonStores`, `inspectSqliteStore` and
   `inspectProviderProfileStore`. Continue only when the store verdicts
   are `accepted` or `absent` and the hosted startup check accepts the
   target scope.
   [Store compatibility precheck](../upgrade-manifest.md#store-compatibility-precheck)
6. Start the Host and run `byok-agent upgrade check --from 0.50.0`. Expect
   exit code `2` because the version range contains breaking manifest entries.
   Review the reported entries and confirm that you applied each relevant
   migration before continuing. Verify
   pairing, harness discovery, terminal delivery, a coordinator Turn and
   an executor thread. Reapply custom per-tool decisions in desktop
   Settings. If you use the remote owner bridge, verify that a paired owner
   can submit work and answer an approval. Generate new version 5 switch
   exports. Resume traffic after these checks pass. On failure, stop and
   return to 0.50.0 using the retained stores. Plan to re-pair a desktop
   whose enrollment was cleared.

## main sees direct thread messages (#2856)

No action is required. `ThreadOverviewEntry` gains the optional `latestOwnerInput`: the owner's latest message written directly in that open thread after its opening request (forwards excluded). A Host that renders or serializes `threadOverview` entries itself should allow the new field. The desktop example also now offers classified harness thread providers (`<runtime>:<logical id>`, such as `claude:opus`) built from the SDK model profiles, so `main` can open threads on a fresh install.

## Runtime accounts (#2885)

Manifest entry `runtime-accounts` covers ADR-066. A Host that keeps one
sign-in per runtime needs only the host-kit type changes in the last bullet.

- **Managed accounts.** `daemon.accounts` lists the device's Claude Code and
  Codex accounts and starts their sign-ins (`signIn(runtime, { kind: 'new' })`,
  `{ kind: 'account', id }` to renew one, `{ kind: 'default' }` for the
  runtime's own sign-in). The daemon runs the runtime's login program in the
  account's own directory (`<storeDir>/accounts/<runtime>/<id>/home`, through
  `CLAUDE_CONFIG_DIR` or `CODEX_HOME`) and reports its link, one-time code and
  phase in `view()`. An account is added only after its sign-in succeeded and
  is not already added. `remove` deletes the directory and, for Claude Code on
  macOS, its keychain items. No token is stored by the SDK.
- **Offers.** A Host sends `target.account` only to a device that advertises
  `runtime-accounts` and a harness whose capabilities carry `accounts: true`.
  The device declines an account it does not hold; it never runs another
  sign-in in its place. An offer without `target.account` runs the default
  sign-in.
- **Quota.** `adapter.accountUsage({ configDir })`, `daemon.accounts.usage(runtime, accountId)`
  and the `runtimes.usage` control method's `accountId` read one account.
- **Bot threads (K8).** A Host that wants Bot threads spread over accounts
  implements `BotRuntimeAccess.accounts(deviceId, runtimeId)` (the device's
  managed accounts with their paused flag) and reads the named account in
  `accountUsage(deviceId, runtimeId, account)` (`account` null = default
  sign-in). Without `accounts`, every thread runs on the default sign-in as
  before. Quota reads, quota marks and `Thread.session` are now per account:
  the first hourly read after the upgrade reads every account again, and
  quota marks written before it lapse at their reset. `SessionResetReason`
  gains `account_changed`; show it like the other reasons.
- **Host-kit types.** `QuotaMark` carries `account` (null = default sign-in);
  `resolveTurnExecution`'s `providersFor` returns `AvailableProvider` (a
  provider with its `accounts` pool, as `availableProviders` returns it), and it
  takes the Host clock's `now` last, since main picks its account too (#2932); an
  exhaustive switch over `SessionResetReason` adds `account_changed`.

## Tools catalog dependency installation (#2903)

Ship the Host and shell from the same app version. The version 29 contract adds
`tools.install`, `tools.installCancel`, `tools.installed` and `tools.uninstall`.
Use `tools.catalog` for support, download estimates and progress. Managed
dependencies are kept in `tools/env` and `tools/libreoffice` outside Host store
snapshots. Linux requires `soffice` on `PATH` for cards that need LibreOffice.

## Host base instruction (#2922)

Manifest entries `k8-host-instruction` and `k8-host-instruction-surface` cover
this change.

- K8 now keeps the `instruction` of each Bot execution template: every frozen
  Bot Turn instruction is the role prompt, then that text, then `Request:` and
  `ContextPack:`. Before, K8 dropped it, so a Host's base instruction never
  reached a Turn. Put product guidance there (the desktop app puts its widget
  guidance there), or keep it short.
- The instruction must be text. Construction and `setModels` refuse a
  template whose instruction would leave a Cross-Bot Turn over
  `instructionMaxBytes`; the default leaves only a few hundred bytes with
  watches on, so raise `instructionMaxBytes` with a longer instruction (the
  desktop Host adds 8 KiB).
- A Host that seals routine instructions with host-kit `botTurnInstruction`
  passes the Bot template's instruction as `hostInstruction`.

## Desktop template automatic updates (#2929)

For apps copied from `examples/desktop-bot-app`. No SDK package changes.

- Drop your edit of `APP_ID` in `nsh-app/ext/byok-nsh-adapter/src/updater.rs`: the updater now reads the app id from
  `nsh-app/nsh.json` `id` when it is built (`build.rs`). Keep that `id` the same across releases.
- Automatic updates are on by default once `BYOK_UPDATE_FEED_URL` and `BYOK_UPDATE_PUBLIC_KEY` are set at packaging:
  the app checks 30 s after start and every 4 hours, downloads an installable update in the background, and shows a
  Restart and update notice in the sidebar. Publish `latest.json` and its signature last, as before, because clients now
  read the feed on their own. Users turn it off in Settings › Updates; the choice is kept in the app data folder
  (`update-preference.json`).

## Request origin removal (#2938)

**Before upgrading.** Stop the old Host and keep its stores and switch exports
for rollback. K8 ledger format 10, hosted scope version 9 and switch export
version 5 refuse the previous formats. Keep both ends of an L/H switch on the
same release and complete any switch before replacing either Host. Preserve a
record of per-tool decisions if you customized them.

**During upgrade.** Start fresh for the desktop Host and provision a fresh
K8 ledger or hosted scope for an embedded or hosted deployment. Desktop
`host/permissions.json` uses schema 2 and stores per-tool decisions.
Start fresh moves the desktop stores aside and clears the enrollment.
Pair again and reapply those decisions through Settings.

Remove request `origin` from K8 commands and inputs, Turn and mailbox
projections, daemon offer options and authorization callbacks, and desktop
`TurnUsageSink` records. Remove `originPolicies` and product toolset
`allowedOrigins`. Paired product calls use the ordinary owner handlers and
their Bot's configured runtime, toolsets, workspace and approvals. An
embedded Host can still set `toolAuthorization.onAsk: 'refuse'` explicitly.

Update the desktop Settings client to remove the cloud permissions section
and callers of `permissions.updateOrigin` and `permissions.resetOrigin`.
`permissions.view` returns `revision`, `productToolsets`, and `tools`.
Ship the matching renderer, shell contract and Host together at bridge 29.

**After upgrading.** Check that a paired owner can submit work on `main`
and answer the same approval prompts as a desktop owner. Verify product
toolsets and any reapplied per-tool decisions in Settings. Generate new
switch exports before starting another switch.

## Desktop bridge version 29 (#2885, #2896)

Manifest entry `desktop-bridge-v29` covers the desktop Host and shell protocol.

- Package the Host and shell together. Their bridge handshake requires
  version 29 and refuses any other.
- Several accounts per AI: `agents.view` lists, per AI, `multiple`, the
  default sign-in and then each other account (`accountId`, `label`, `email`,
  `paused`, `signIn`) and the `adding` sign-in. `agents.signInStart` takes
  `accountId` to sign one in again or `add: true` for another account;
  `agents.rename`, `agents.setPaused` and `agents.remove` change one.
- The Host no longer runs the login programs itself: the `agents` domain
  forwards to the SDK's `daemon.accounts`. A custom Host that replaced
  `src/host/agents/sign-in.ts` passes its daemon instead.
- The Tools catalog adds `tools.catalog` and `tools.add`. A custom renderer
  lists the entries from `tools.catalog` and calls `tools.add({ id })`; the
  Host downloads pinned files from `raw.githubusercontent.com`, so a Host
  behind an egress allowlist must allow that host.
- A catalog entry can be `needs_program` with a `missing` list (programs and
  Python packages). Show what is missing. Direct `tools.add` refuses it
  with `catalog_needs_program`. Use the dependency install flow when
  supported.
  [Tools catalog dependency installation](#tools-catalog-dependency-installation-2903)
- `tools.scan` can return `needs_program`. Show it with its reason, like
  `needs_key` and `remote`, and do not offer an import.
- Skills whose `SKILL.md` declares `license` now pass the skill checks.
