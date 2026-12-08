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
  Python packages). Show what is missing and offer no Add; `tools.add`
  refuses it with `catalog_needs_program`.
- `tools.scan` can return `needs_program`. Show it with its reason, like
  `needs_key` and `remote`, and do not offer an import.
- Skills whose `SKILL.md` declares `license` now pass the skill checks.
