# ADR-068: integrating gen-ui and fin-ui into byok-sdk

- **Date**: 2026-12-11
- **Tracking**: parent [#2968](https://github.com/aimpact-inc/byok-sdk/issues/2968); S3 [#2974](https://github.com/aimpact-inc/byok-sdk/issues/2974); S4 [#2975](https://github.com/aimpact-inc/byok-sdk/issues/2975).
- **Design authority**: [ADR-068](../adr/ADR-0068-gen-ui-a2ui.md) and the O1 (b) decision [#2968 comment](https://github.com/aimpact-inc/byok-sdk/issues/2968#issuecomment-7564692347). This note does not change either. It maps the design onto the code as it stands and orders the releases.
- **Read at**:
  - aimpact-inc/gen-ui `origin/main` `fc85835`
  - aimpact-inc/fin-ui `origin/main` `14f9cef`
  - byok-sdk `origin/main` `cbc8bc7dd`

## 1. Summary

gen-ui and fin-ui each need one owner-run release before byok-sdk can depend on them. byok-sdk then does S3 (real-model checks on the released versions) and S4 (the cutover, in the O4 train).

Each repo needs some work before its first release; it is listed in §5. Any piece that is missing when a repo releases costs a second owner release cycle.

| Order | Repo | Step | Who |
|---|---|---|---|
| 1 | gen-ui | Pre-release work (§5.1), then npm publish of `@aimpact-inc/gen-ui-host` 0.1.0 and the `v0.1.0` tag | Workers, then owner |
| 2 | fin-ui | Pre-release work (§5.2) against the gen-ui `v0.1.0` tag, then the 0.3.0 release (crate, npm, tag) | Workers, then owner |
| 3 | byok-sdk | S3 harness on the published versions only, then recorded runs | Worker; runs on owner logins (#2974 decision) |
| 4 | byok-sdk | S3 PASS decision on #2968 | Orchestrator + advisor |
| 5 | byok-sdk | S4 cutover in the O4 train with AiphaBee | Worker; owner for the train |

## 2. What byok-sdk installs

| Consumer | Package | Route | Today |
|---|---|---|---|
| Desktop Host (Node/Bun, TS) | `@aimpact-inc/gen-ui-host` | npm, exact pin in `examples/desktop-bot-app/package.json` | Not published (npm 404). `release.yml` publishes it, but without types (§5.1) |
| Desktop Host | `@aimpact-inc/fin-ui-spec` (`.`, `./catalog`, `./adapters`) | npm, exact pin | 0.2.1 has only `.` and `./schema.json`; main has `./catalog` and `./adapters` but is still versioned 0.2.1 |
| nsh-app | `gen-ui`, `gen-ui/standard`, `gen-ui/select` | NSH github dependency at tag `v0.1.0` | No tag yet; a git-ref install is not exercised in gen-ui CI |
| nsh-app | `fin-ui` cards, `financeTables`, `renderChartSvg` | NSH crates.io `fin-ui` (already used: `nsh-app/nsh.json:142`, `nsh.lock` checksum) | 0.2.1 |
| nsh-app | fin-ui `financeCatalog` (the A2UI catalog implementation) | Must come from fin-ui (§5.2) | `catalog/nsh/catalog.tsx` ships in no package and imports `../.gen-ui` |

The #2974 hold forbids git-ref dependencies in the shipped app's `package.json`, which is an npm manifest. NSH has no registry for gen-ui, so a github dependency pinned to a release tag in `nsh-app/nsh.json` is the NSH release route, not a git ref to a branch. This note reads the hold that way. The orchestrator logs the reading on #2974 when S4 starts.

Pinning: `nsh.json` `"fin-ui": "0.2.1"` resolves with caret semantics (`<0.3.0`) and `nsh.lock` records a checksum. Publishing fin-ui 0.3.0 does not change byok-sdk until S4 bumps both files.

## 3. Mapping the four tools onto gen-ui (O1 (b))

The model keeps `render_widget`, `compose_report`, `patch_report` and `read_report` with today's shapes and error codes. The Host translates each call into an A2UI component array plus a binding table, and gen-ui admits it.

| Concern | Today (byok-sdk) | After S4 |
|---|---|---|
| Tool list and descriptions | `app/src/host/widgets/mcp-server.ts:43-59`, `protocol.ts:14-60` | Unchanged |
| `render_widget` schema | `app/src/widgets/spec.ts:221-331` (typed against fin-ui-spec) | Unchanged; its translator sits beside it in the desktop Host |
| Report tool schemas | `packages/protocol/src/report-layout.ts:174-195` | Unchanged; translators sit beside them in `@byok-sdk/protocol/report-layout` |
| Admission | `app/src/widgets/validate.ts:103-213`; `validateReportLayout` (`report-layout.ts:416`) | `registerCatalog` + `admitModelSubmission` (card) and `HostSurfaceItem` / `admitReportSubmission` (report) from `@aimpact-inc/gen-ui-host` |
| Snapshot validation | fin-ui-spec `validateSnapshot` (`validate.ts:151`) | `snapshotValidators` keyed by `snapshotValidatorKey(catalogId, name)` → `financeAdapters(...)[name].validateSnapshot`. Reference wiring: fin-ui `catalog/node/catalog.test.ts:69-86` |
| Status | `present` (`validate.ts:172-192`); hand list `kindClass` (`reports/defaults.ts:39`) | `DomainComponentAdapter.deriveStatus` from fin-ui `./adapters`; Host writes `/status/<componentId>` |
| Evidence and number check | `financeEvidence` (`defaults.ts:87-161`) feeding `findUnsupportedReportNumber` | `extractEvidence` from the adapters, `createNumberComparator({extraUnits: FINANCE_NUMBER_UNITS, isExempt: subjectCodeExemption(codes)})` |
| Error codes | widget codes `types.ts:48-58`, report codes `types.ts:63-67` | One table per translator, from the gen-ui codes (21 admission, 3 presentation, 6 report, 8 retry) to today's codes. An unmapped code is a Host defect and fails closed |
| Renderer | `nsh-app/.../widgets/` (12 files), `reports/` | `GenUiRenderer` + `GenUiItem`, `CatalogRegistry` with `standardCatalog` and fin-ui `financeCatalog` |
| Selection, print, CSV | `reportPrintHtml` (`print.ts:42`), `reportCsv` (`csv.ts:12-29`) | `gen-ui/select` for visibility; print and CSV stay app code (gen-ui provides hooks, not output) |

### App-owned work (stays in byok-sdk under ADR-068 D1 and O3)

gen-ui does not provide these and should not. Each is S4 work in byok-sdk:
- **`checkText` hook.** Admission requires it under the profile (`gen-ui src/host/profile/admit.ts:36-47`). Main has no such hook; today's forbidden-term check covers credential shapes in report text only (`reports/defaults.ts:200-202`), and `render_widget` text has no text or number check. S4 adds banned words and the own-binding number check for both `card` and `report`.
- **Subject exemption.** gen-ui's `DomainComponentAdapter` has no `subjectCodes`. The Host gathers `adapter.subjectCodes(snapshot)` from bound snapshots and passes `subjectCodeExemption(codes)` as `isExempt`.
- **Action intake.** gen-ui `src/host` has no `RendererAction` or `acceptedActions` handling. The Host keeps `checkWidgetAction` and the `widget_actions` replay table (`store.ts:628-650`) and projects `acceptedActions`.
- **`rerun`.** It returns `null` today (`defaults.ts:60`), so every retry is refused. S4 wires it to the snapshot resolver for `HostSurfaceItem.retryBlock`.
- **`retryBlock(itemKey, componentId)` has no `botId`.** The app's `RendererSource` maps `itemKey` to its Bot.
- **Persistence.** ADR-068 D7 has the app store the surface. That needs a gen-ui restore entry (§5.1).
- **Data tools return `subject`.** fin-ui main requires `subject {code, name}` on 9 snapshots and removed the model-written `code` prop. This change lands in the same S4 change that adopts fin-ui 0.3.0.

## 4. Corrections to #2975 (S4)

State these as rules, so the numbers do not drift again:
- **Store version.** Use the next free store `SCHEMA_VERSION` at merge time. ADR-068 D7 and #2975 say 14→15, but main is already at 16 (`store.ts:46`, #3065).
- **Bridge version.** Follow `scripts/ci/check-bridge-version.mjs:39-45`, which allows only "last release + 1". v0.52.0 shipped 30 and main is 31, so S4 keeps 31 if it merges before the next release tag. The ADR text "today 29, `protocol.ts:33`" is stale.
- **Files.**
  - Add `examples/desktop-bot-app/native/**`: `byok-shell/src/contract.rs:15` carries `EXPECTED_BRIDGE_VERSION`.
  - The contract path is `examples/desktop-bot-app/src/bridge/bridge-contract.json`.
- **Import order before deletion.** nsh-app imports Host types from `app/src/widgets/` (`WidgetBody.tsx:2`, `catalog.ts:3-4`, `actions.ts:1`, `WidgetCard.tsx:5`, `FinanceBody.tsx:7-8`, `reports/model.ts:15`). Those imports move before the Host files are deleted.
- **`report-layout` removals stay in the O4 train.** Removing the comparator and golden cases breaks a package that AiphaBee consumes.
- **ADR §6 O2** still reads "(i), change to (ii) if it fails"; the decision moved O2 to (ii) ([#2968 comment](https://github.com/aimpact-inc/byok-sdk/issues/2968#issuecomment-7578872511)). Fix it in the S4 docs.

## 5. Work before each release

### 5.1 gen-ui, before 0.1.0

| Item | Why | Evidence |
|---|---|---|
| Ship `.d.ts` in `@aimpact-inc/gen-ui-host` | byok-sdk runs `typecheck` and `check:api-surface`; without types it would need hand-written shims, a second authority for the types | `release.yml:129-145` packs only `index.mjs`, `LICENSE`, `NOTICE` |
| One version authority, and a tag step | `package.json` is 0.0.0, `nsh.json` 0.1.0, and the workflow takes a third value as input. The NSH tag must name the npm commit | `release.yml:9-33,72-93`; `README.md:25` |
| `bun install --frozen-lockfile` in `release.yml` | A provenance publish should install from the tracked lockfile | `release.yml:96`; `bun.lock` tracked since #30 |
| `HostSurfaceItem` record and restore | D7 has the app persist surfaces. Today there is only `create`; `snapshot()` returns Maps, and the constructor is private. A reopened report cannot be edited or retried without a second admission, which re-charges the Turn quota | `src/host/report/item.ts:122-180` |
| CHANGELOG for 0.1.0 | It omits the Host entry, #27, and the breaking #32/#38 changes (`collectEffectiveProperties` returns fragment lists; reserved component-local `$defs` names and 11 Host-bound shapes are now rejected). It still calls the validation suites "pending" | `CHANGELOG.md:8,55`; `README.md:115` |

Leftovers that do not block the release:
- the `spike/host/report.ts` `TODO(#6)`
- the registered "A2UI Conformance" workflow, which points at a file missing from main
- the pre-existing `$ref`-root siblings listed in gen-ui#38

### 5.2 fin-ui, before 0.3.0

| Item | Why | Evidence |
|---|---|---|
| Install route for `financeCatalog` | fin-ui owns the catalog implementation, so it should ship it. A copy vendored into byok-sdk would be a second authority. Proposed route: an NSH module export from fin-ui, with gen-ui as an NSH dependency at tag `v0.1.0` | `catalog/nsh/catalog.tsx:11-12`; `Cargo.toml:11` ships `.rs` only |
| Move the gen-ui pin to the `v0.1.0` tag and consume it as a tag in CI | The pin `674e66d` is 10 commits behind gen-ui main. fin-ui becomes the first real git-tag consumer of gen-ui, which closes the "git-ref install untested" gap left by gen-ui#28/#37 | `catalog/gen-ui.json:2-4`; `catalog/fetch-gen-ui.sh` |
| Version 0.3.0, not 0.2.2 | main removed `code` from the exact props types and requires `subject` | `src/cards/spec/props.rs:27,42,87`; `snapshots.rs:264-273` |
| Stale comments | They still name gen-ui#19 and #11 as pending | `catalog/nsh/catalog.tsx:3-4`; `.github/workflows/ci.yml:69-70` |

Owner choice, not a blocker: fin-ui has no release workflow and its npm releases carry no provenance. Its publishing is manual from the owner's machine (`cargo publish`, `npm publish`, tag, GitHub Release; fin-ui#66).

## 6. Owner steps

gen-ui, first release:
1. Create the `npm-publish` environment in aimpact-inc/gen-ui, deployment branch `main`, owner as required reviewer.
2. Add `NPM_TOKEN` with publish rights on the `@aimpact-inc` npm scope, as an environment or repo secret. The repo has no secret today; org secrets were not readable from here.
3. After §5.1 merges, dispatch `release.yml` from `main` with `dry_run=true` and check the tarball SHA in the step summary.
4. Dispatch again with `dry_run=false`, `version=0.1.0`, `npm_tag=latest`. Confirm `verify` passes and that `npm view @aimpact-inc/gen-ui-host@0.1.0 dist.attestations` is non-empty.
5. Tag `v0.1.0` on the same commit, unless §5.1 automates the tag step.

fin-ui, after §5.2 merges:
1. `cargo publish --dry-run --locked` and `npm pack --dry-run`. The pack must list `adapters.*` and `catalog.*`.
2. `cargo publish`, then `npm publish --access public` in `packages/fin-ui-spec`.
3. Tag `v0.3.0` and publish the GitHub Release.

## 7. Not verified

- Whether an org-level `NPM_TOKEN` exists, and whether the `@aimpact-inc` npm scope accepts this token.
- Whether GitHub auto-creates `npm-publish` without protection on the first run.
- Node's refusal to type-strip `.ts` under `node_modules` was taken from the Node docs. It only matters if someone installs gen-ui's raw `./host` export, which this plan does not do.
- Where the ADR's resolver rules for an observation-index cap and echo-only exclusion are enforced; `app/src/host/widgets/snapshot.ts` does not do it.
