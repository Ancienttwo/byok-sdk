# Host upgrade to the 0.49.0 candidate

This checklist covers the upgrade from 0.48.0 to the 0.49.0 candidate.
Hosts on an earlier release should follow the [0.48.0 checklist](host-upgrade-0.48.0.md)
and its predecessors first. The candidate keeps wire v8. Its
[upgrade manifest](../../packages/client/upgrade-manifest.json) records four
breaking and nine additive entries.

## Upgrade order

1. Review the breaking entries below in Host configuration, runtime wrappers,
   and task workflows. Prepare the matching Pi adapter and RPC host together.
2. Back up the Host's existing stores and apply the candidate's read-only
   precheck before switching. Keep the backups and the previous train available
   for rollback. [Store compatibility precheck](../upgrade-manifest.md#store-compatibility-precheck)
3. Install the aligned set of candidate packages needed by the Host. Check
   advertised device and runtime capabilities before sending offers that use
   the expanded toolset limit or require skills.

## Host toolset task context

Set `taskContext: true` on every `DaemonConfig.mcpToolsets` server that calls
`requestTaskAssertion`. The daemon appends the context path only for a server
that declares it. Leave the field unset on off-the-shelf servers that expect
only their configured arguments. Discovery probes use the configured arguments.
[Task assertion contract](../spec.md#task-scoped-tool-authority-byok-task-assertion-v1) ·
[PR #2624](https://github.com/Ancienttwo/byok-sdk/pull/2624)

## Task-scoped skills Pi cutover

- Remove `agentSkillPaths` from Pi adapter options and `runtimes.pi` config.
  Register skills in `DaemonConfig.skills` and select IDs in the offer or
  template's `requiredSkills`. Remove uses of `projectSkillPack` and
  `ProjectedSkillPack`. Keep `installSkillPacks` for pack-backed sources.
- Rename any `toolAuthorization.fileScope.roots` entry with the ID `skills`.
  The SDK reserves that ID for the verified, read-only projection in Execution
  scratch.
- Upgrade the Pi adapter and RPC host together for launch format v12. Use
  ordinary Pi RPC for tasks that require skills. Prepared, native-session and
  durable Pi lanes refuse skill-requiring offers.
  [Task-scoped skills contract](../spec.md#task-scoped-skills) ·
  [PR #2620](https://github.com/Ancienttwo/byok-sdk/pull/2620)

## Task-scoped skills runtime manifest

If the Host constructs a `RuntimeOperationManifest`, set `requiredSkillIds`
to the selected skill IDs. Supply `[]` for operations without selected skills.
[PR #2620](https://github.com/Ancienttwo/byok-sdk/pull/2620)

## Claude plan mode disabled

Remove any Host workflow step that requires `EnterPlanMode` or `ExitPlanMode`
in a session opened through `ClaudeAdapter.prepare()`. The adapter disallows
both tools in every session, including when `nativeInteractions` is enabled.
Claude stores plan files outside the task workspace and Execution scratch.
[PR #2621](https://github.com/Ancienttwo/byok-sdk/pull/2621)

## Embedded Host-reserved toolsets

Embedded Hosts can supply fixed definitions through
`DaemonConfig.hostReservedToolsets` at construction. Select them by ID in
`requiredToolsets`. Use distinct toolset IDs and server names across the
reserved and user registries. Construction and reload refuse overlaps.
Discovery, status, user capacity and reload receipts cover the user registry.
[Reserved toolset contract](../spec.md#embedded-host-reserved-toolsets) ·
[PR #2634](https://github.com/Ancienttwo/byok-sdk/pull/2634)

## Extended toolset selection

Offers and input preparation accept up to 17 `requiredToolsets` IDs. Require
the device flag `extended-toolset-selection` before sending more than 16.
The `requiredSkills` limit stays at 16.
[Wire compatibility](../protocol.md#freeze-rule) ·
[PR #2634](https://github.com/Ancienttwo/byok-sdk/pull/2634)

## Bot profile toolsets

Set `toolsets` on each `TeamSnapshotBot` that needs a per-Bot selection and
admit the IDs through the Host's read-only policy. The resulting `BotProfile`
retains the selection. Use `BotCollaboration.setReadOnlyToolsets` to update
the policy. Keep IDs that active Bots or outstanding work still need. Pending
Turns retain their frozen offers, and daily dreams omit the Bot's toolset
selection.
[Read-only toolset contract](../spec.md#k8-host-declared-read-only-toolsets-606) ·
[PR #2593](https://github.com/Ancienttwo/byok-sdk/pull/2593)

## MCP toolset refusal codes

Use `.code` on `McpToolsetValidationError`,
`McpToolsetRevisionConflictError`, and
`McpToolsetDefinitionRevisionConflictError` to handle registry refusals.
The control socket retains its existing `revision_conflict` and
`bad_request` codes. [PR #2600](https://github.com/Ancienttwo/byok-sdk/pull/2600)

## MCP toolset server-name collision

Use `collidingMcpToolsetServerName` from `@byok-sdk/protocol/constants` for
Host or renderer validation of selected stdio MCP server names. The daemon
and preparation paths use the same predicate.
[PR #2608](https://github.com/Ancienttwo/byok-sdk/pull/2608)

## In-process task MCP observation index

Embedded Hosts can use `Daemon.readTaskMcpObservations` for a synchronous read
of consumed direct MCP events and their frozen server-to-toolset bindings.
Use `Daemon.waitForTaskMcpObservations` for an abortable wait for updates.
Check the reported state before consuming the data. Overflow makes the index
incomplete, teardown makes it unavailable, and sealed tasks have no index.
[Observation index contract](../spec.md#in-process-task-mcp-observation-index) ·
[PR #2628](https://github.com/Ancienttwo/byok-sdk/pull/2628)

## Task-scoped skills registry

Declare validated local `{ path }` or pinned `{ pack }` sources by skill ID in
`DaemonConfig.skills`. Read the active registry revision from
`Daemon.status().skills` and pass it to `Daemon.reloadSkills` or the
`skills.reload` control request when changing the registry. Effective config
reports skill identity and revision without local paths.
[Task-scoped skills contract](../spec.md#task-scoped-skills) ·
[PR #2584](https://github.com/Ancienttwo/byok-sdk/pull/2584)

## Task-scoped skills runtime capability

Require the device's `skill-selection` flag and the selected runtime's
`RuntimeCapabilities.skills` bit before opting in to `requiredSkills`.
Ordinary Pi RPC supports this lane. `RuntimeOperationStartInput` can carry the
verified projected skills into that lane.
[Task-scoped skills contract](../spec.md#task-scoped-skills) ·
[PR #2620](https://github.com/Ancienttwo/byok-sdk/pull/2620)

## Runtime environment test sources

In Host tests that need a fake login-shell snapshot or Windows logon registry,
use `setLoginShellSnapshotSource` or `setWindowsLogonRegistrySource` from
`@byok-sdk/client/testing`. Set the source once per process. Built client
entries share capture state and `RuntimeEnvironmentUnavailableError` identity.
[PR #2637](https://github.com/Ancienttwo/byok-sdk/pull/2637)
