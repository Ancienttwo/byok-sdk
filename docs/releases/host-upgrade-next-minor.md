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

## Report visibility patches (#2846)

- Hosts that build or advertise report patches can use `add`, `replace` or
  `remove` at `/elements/<i>/visibleWhen` after upgrading
  `@byok-sdk/protocol`. Update any Host-owned patch tool description to send
  the whole condition and place condition edits before element deletions.
- Read the current report revision and indices before patching. Run
  `validateReportLayout` on the completed candidate before committing it.
  Renderers receive the condition through the existing report spec and read
  the new revision through their usual refresh path. Existing reports need
  no migration.

## OAR 0.146.0 (#2853)

- Update agy to 1.5.25 or later (`agy update`) and Grok to 1.0.104 or later on every device. Older CLIs are refused at detection with `version_unsupported`, and `Daemon.status()` names the upgrade command.
- Codex model listings may now report a different `defaultEffort` for a model when the device's Codex configuration sets `model_reasoning_effort`. A Host that shows the default effort shows the device's configured value.
