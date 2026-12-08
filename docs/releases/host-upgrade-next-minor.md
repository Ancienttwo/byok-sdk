# Host upgrade to the next MINOR

This checklist starts after 0.50.0. Hosts on an earlier release first follow the
[0.50.0 checklist](host-upgrade-0.50.0.md) and its predecessors.

## Desktop bridge version 29 (#2896)

- Package the Host and shell together. Their bridge handshake requires
  version 29 and refuses 28.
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

## main sees direct thread messages (#2856)

No action is required. `ThreadOverviewEntry` gains the optional `latestOwnerInput`: the owner's latest message written directly in that open thread after its opening request (forwards excluded). A Host that renders or serializes `threadOverview` entries itself should allow the new field. The desktop example also now offers classified harness thread providers (`<runtime>:<logical id>`, such as `claude:opus`) built from the SDK model profiles, so `main` can open threads on a fresh install.
