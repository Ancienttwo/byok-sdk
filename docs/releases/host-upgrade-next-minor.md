# Host upgrade to the next MINOR

This checklist starts after 0.50.0. Hosts on an earlier release first follow the
[0.50.0 checklist](host-upgrade-0.50.0.md) and its predecessors.

## main sees direct thread messages (#2856)

No action is required. `ThreadOverviewEntry` gains the optional `latestOwnerInput`: the owner's latest message written directly in that open thread after its opening request (forwards excluded). A Host that renders or serializes `threadOverview` entries itself should allow the new field. The desktop example also now offers classified harness thread providers (`<runtime>:<logical id>`, such as `claude:opus`) built from the SDK model profiles, so `main` can open threads on a fresh install.
