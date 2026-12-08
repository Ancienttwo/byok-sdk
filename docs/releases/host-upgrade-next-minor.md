# Host upgrade to the next MINOR

This checklist starts after 0.50.0. Hosts on an earlier release first follow the
[0.50.0 checklist](host-upgrade-0.50.0.md) and its predecessors.

## Desktop bridge version 30 (#2885, #2896)

Manifest entry `desktop-bridge-v30` covers the desktop Host and shell protocol.

- Package the Host and shell together. Their bridge handshake requires
  version 30 and refuses any other.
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
  Python packages). Show what is missing and offer no Add; `tools.add`
  refuses it with `catalog_needs_program`.
- `tools.scan` can return `needs_program`. Show it with its reason, like
  `needs_key` and `remote`, and do not offer an import.
- Skills whose `SKILL.md` declares `license` now pass the skill checks.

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
  provider with its `accounts` pool, as `availableProviders` returns it); an
  exhaustive switch over `SessionResetReason` adds `account_changed`.

## main sees direct thread messages (#2856)

No action is required. `ThreadOverviewEntry` gains the optional `latestOwnerInput`: the owner's latest message written directly in that open thread after its opening request (forwards excluded). A Host that renders or serializes `threadOverview` entries itself should allow the new field. The desktop example also now offers classified harness thread providers (`<runtime>:<logical id>`, such as `claude:opus`) built from the SDK model profiles, so `main` can open threads on a fresh install.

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
