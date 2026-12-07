# Host upgrade to the next MINOR

This checklist starts after 0.49.0. Hosts on an earlier release first follow the
[0.49.0 checklist](host-upgrade-0.49.0.md) and its predecessors.

## Terminal usage and tool authorization (#2692)

- Read the ordered observations from terminal `usage.steps`. Use
  `stepGranularity` to distinguish Pi model calls from turn aggregates, and
  treat `stepsTruncated: true` as incomplete usage evidence. An absent
  `usage` means no observation is available. Price native counters using the
  runtime's documented cache semantics. See
  [terminal inference usage](../spec.md#terminal-inference-usage-observation).
- Keep `onAsk: 'prompt'` for interactive approval. Use `onAsk: 'refuse'` in
  an `auto` policy when local confirmation is unavailable. The Host's paired
  ingress must supply trusted `origin: 'cloud'` and an enforceable read-only
  scope. Surface `cloud_runtime_enforcement_unsupported` as a runtime
  selection refusal and `cloud_confirmation_unavailable` as a tool refusal.
- The desktop Usage view needs runtime quota availability, product meter
  state, and the validated billing URL from the Host bridge. Permissions and
  remote turn views need the turn origin, locked read-only toolsets, and typed
  refusal details from the Host and K8 projections.

## OAR 0.146.0 (#2853)

- Update agy to 1.5.25 or later (`agy update`) and Grok to 1.0.104 or later on every device. Older CLIs are refused at detection with `version_unsupported`, and `Daemon.status()` names the upgrade command.
- Codex model listings may now report a different `defaultEffort` for a model when the device's Codex configuration sets `model_reasoning_effort`. A Host that shows the default effort shows the device's configured value.

## K8 Turn ordinals and approval cards (#2847)

> **Release gate.** ADR-057 D11 assigns the same numbers (K8 format 9, hosted
> store 8, switch export 4) to the parallel-thread work in #2856, which is not
> yet on main. Neither change writes a migrator, so a version number alone
> cannot prove two builds read the same bytes. The next MINOR therefore ships
> one format switch only: the release candidate holds both the ordinal change
> and the #2856 format change, and on that SHA release validation opens the
> previous release's ledger and store (refused fail-closed), provisions a fresh
> format-9 ledger and version-8 store, and round-trips a version-4 export through
> import. If #2856 cannot ship in the same train, the second change takes the
> next numbers (format 10, store 9, export 5) and this section names both formats.

- Keep format 8 and earlier K8 ledgers at their original paths. The new Host
  refuses them with `HostStoreFormatError` (`host_store_format_unsupported`)
  and leaves them unchanged. Provision a fresh format-9 ledger at a new path.
- For the hosted collaboration example, provision a fresh version-8 scope.
  Owner switches require a version-4 export and a receiver on the same format.
- In Inspector › Activity, read `turnOrdinal` from `activity.card` or
  `activity.cards` and render “Turn N” when present. Room seats and tasks
  without a threaded K8 Turn have no ordinal.
- Read `undoability` on the `board.view` working row's inline approvals and
  confirmation cards. Keep the current interim copy for `unknown`. Use the
  Host's `undoable` or `not-undoable` value when present.
