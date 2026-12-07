# Host upgrade to the next MINOR

This checklist starts after 0.49.0. Hosts on an earlier release first follow the
[0.49.0 checklist](host-upgrade-0.49.0.md) and its predecessors.

## Watch source channels (#2721)

Manifest entry `watch-source-channels` covers ADR-063 Slice 1.

- **Before upgrading**, move the IANA zone from `calendar.tz` to the source's
  top-level `tz`. Move `cadence`, `calendar` and any daily `release` into
  `channel: { mode: 'do_alarm_pull', ... }`. Keep `every` and `window` in
  pull watch configs. Read `pushWatchCount` separately from the pull usage
  estimate.
- **During upgrading**, run `analyzeWatchUpgradeImpact` against the candidate
  catalog. Resolve any breaking configs or missing required secrets before
  switching. Use the seal, drain, switch, restore and resume sequence when
  the template digest changes. The inbox wire version is 1 throughout.
- **After upgrading**, verify that each restored pull watch has its expected
  next check and that the Host still commits inbox hits before acknowledging
  them.
- **Release gate.** The next MINOR makes one K8 ledger format switch, from 8
  to 9. Follow [K8 ledger format 9 and push watch cards](#k8-ledger-format-9-and-push-watch-cards-2721)
  before opening the ledger.

## Signed Watch Worker ingress (#2721)

Manifest entry `watch-generation-restore-gate` covers the restore and resume
requirement in #2881.

- **Before upgrading**, replace `jsonNumberSource(descriptor, spec)` with
  `{ descriptor, pull: jsonNumberPullChannel(spec) }` in the Worker template.
  For a signed push source, register `{ descriptor, push }` with a
  `WatchPushChannel` adapter. Its signature input must cover the raw body,
  timestamp and any recipient header. Supply per-endpoint public keys as
  JWK JSON Worker secrets or pin global public JWKs by key ID in the template.
- **During upgrading**, rebuild the template, then seal, drain and switch.
  Restore every non-removed watch before calling `resumeWatchGeneration`
  for the new generation, even when there are zero watches. Until resume,
  pull alarms wait and signed pushes get `503 generation_sealed` with
  `Retry-After: 5`. If a write or resume fails, retry restoration on the same
  generation. For push sources, provision the required Worker
  secrets through custody and configure the vendor to send to
  `https://<worker-host>/v1/push/<sourceId>`. A configured global key requires
  the signed Worker callback URL or the signed ID provisioned through custody.
- **After upgrading**, verify that one signed event and its replay produce at
  most one evaluation per matching watch. Check that resulting hits arrive
  through the existing `watch-inbox.v1` reader. A signed push watch has no
  scheduled check. After a vendor finishes rotating its signing key, a custody
  caller can use `deleteWatchSecret` from `@byok-sdk/watch-worker/custody` to
  remove the previous slot with the same Worker Editor token as `putWatchSecret`.
  See [K8 ledger format 9 and push watch cards](#k8-ledger-format-9-and-push-watch-cards-2721)
  for Host confirmation cards, fan-out admission and desktop custody UI.
- **Known limit.** Use push for discrete alerts. Every incoming request
  counts toward the Worker quota. If traffic to a leaked URL exhausts the
  quota, disconnect and reconnect to allocate a new binding URL, update the
  vendor callback, and remove the old Worker in the Cloudflare dashboard.

## K8 ledger format 9 and push watch cards (#2721)

Manifest entries `bot-collaboration-ledger-k8-format-9` and
`watch-push-cards-and-admission` cover ADR-063 Slice 3.

- **K8 ledger format 9 (`@byok-sdk/bot-collaboration`).** `Watch.config` is now
  the channel-discriminated `WatchPullConfig | WatchPushConfig` union (`every`
  and `window` are omitted on push watches), and `WatchCard.preview` is
  `WatchPullPreview | WatchPushPreview`. A ledger of an earlier format (0.49.0
  writes format 8) is refused at open with `HostStoreFormatError`
  (`host_store_format_unsupported`) and left unchanged; there is no migrator.
  Finish or abandon in-flight Bot collaboration work, run `inspectLedger`
  before opening, then open a new ledger file at a new path.
- **Push card previews and fan-out admission (`@byok-sdk/bot-collaboration/host-kit`).**
  Narrow `WatchCard.preview` between pull dry-run readings (`'value' in preview`)
  and push endpoint previews (`'pushPath' in preview`, carrying `{ pushPath, vendor, usage }`).
  `signed_vendor_push` proposals skip `dryRun` and open their confirmation card
  immediately once required `source.secrets` are `in_worker` (optional
  `channel.auth.previousSecret` is not required). `WatchErrorCode` adds
  `'watch_push_fanout_limit'`, enforced at proposal and confirmation across
  live watches, pending checks and active cards (`WATCH_PUSH_FANOUT_MAX = 32`
  per `(sourceId, params)`).
- **Desktop secret cleanup and push endpoints (`examples/desktop-bot-app`).**
  Settings › Connectors › Cloudflare lists inbound `/v1/push/<sourceId>` URLs
  with the Worker quota disclaimer, marks optional rotation keys, and exposes
  `watch.deleteSecret` (`delete_secret` in `byok-cloudflare-custody`) to remove
  a retired secret from both the Worker and OS custody.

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

## Linux x64 AppImage (#2844)

- Replace the previous AppImage with the new x64 download. It bundles the Type 2 runtime's libraries and uses the host packages listed in `SYSTEM-REQUIREMENTS.txt`.
- For a mounted launch, install Ubuntu's `fuse3` package for `fusermount3` and make `/dev/fuse` available. For environments without FUSE, launch the AppImage with `--appimage-extract-and-run`.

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

## One-button AI sign-in (bridge 26)

- Ship the Host and shell together on bridge version 26, which adds `agents.view`, `agents.signInStart`, `agents.signInCancel` and `agents.signInSubmitCode`. A renderer that showed "run this in Terminal" sign-in steps calls `agents.signInStart` instead and shows the returned link, code and QR code.

## Desktop Host bridge and storage (#2692)

- Before upgrading, drain desktop work and take a snapshot with the previous app version if you need rollback. The schema-13 Host refuses desktop stores written by schema 12. Use the app's **Start fresh** flow to set up a new store. The prior store moves aside.
- Ship the Host and shell together on bridge version 25. Custom Host entrypoints can pass their `connect`, `usage`, and `productToolsets` extensions to `runDesktopHost` from `src/host/launch.ts`. Route Start fresh through the same entrypoint so the account adapter clears its OS custody. Snapshots include the inbound MCP key digests, call metadata, and `permissions.json`.
- After Start fresh, reconnect the product account and issue new inbound MCP keys where those providers are configured. Configure the stdio client with the command and arguments from `connect.view` and provide the one-time key through `BYOK_INBOUND_MCP_KEY`.
- In the renderer, use the new typed bridge methods for Connect, Usage, and Permissions. Open device authorization and billing through `openAllowedExternalUrl`. Deduplicate Turn usage reports by task ID.
- Keep product relay ingress closed until K8 origin propagation and the daemon's non-interactive authorization gate are connected to the Host origin rules. This Host bridge currently reports usage for local Turns.
