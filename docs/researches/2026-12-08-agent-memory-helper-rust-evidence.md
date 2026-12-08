# Rust Agent memory helper evidence for issue #2919

## Native release inputs

The producer receipts for run `48097397081` all record checkout
`825cc8c98d1e3d54bbea01f55722ae816e257332` for review candidate `9ea27e5cb`.
Each target produced byte-identical executables from the three independent
build paths. The pin projection passed for helper version 5, protocol 4,
and source digest `467d69e142b4b0ec22dbce4683e4f011ff9ba3e78145db2a8331113205ee2414`.
[Producer and pin projection run](https://github.com/Ancienttwo/byok-sdk/actions/runs/48097397081)

All three receipts report Rust 1.98.1 with LLVM 22.1.8 and a locked release
build with source, target and Cargo path remapping. Both Darwin runners used
Xcode 16.4 (16F6), `MacOSX15.5.sdk`, ld64 1167.5 and deployment target 11.0.
Windows used LLD 22.1.8 with `/Brepro` and `/DEBUG:NONE`. The Windows
receipt and projected recipe record MSVC toolset `14.52.37025`, Windows SDK
`10.0.26100.0`, and UCRT SDK `10.0.26100.0`.

| Target | Raw SHA-256 | Pinned content digest |
| --- | --- | --- |
| Darwin arm64 | `5804b70d456abeffbb5ba2535f1c7e24446443200ce47d2a6cfa7a1a0c51ce69` | `mach-o-content-v1` `0771253bb0b150108241b6fb7097fbf6b316c98ed493d8d6502884f0d10360c1` |
| Darwin x64 | `dafa1718134e64bcee4fd82077f34d59740c0d4b9233bb2027e5fd8ae2855457` | `mach-o-content-v1` `5e87e0d060e27180d5312612fe6d9d21687526bc198e8a025d605592053ae902` |
| Windows x64 | `697cd55243829a6123c873e817406196ccff27096412426926056226506de698` | `pe-content-v1` `51a59ffda915c403b94a5e3457327ff130d9ae26f32711be5af6ff675ec6fa33` |

## Darwin re-signing

Both re-signed executables passed strict signature verification. Each had
18 load commands totaling 2,160 bytes before and after re-signing. The
signature starts at the same offset before and after, and the signature ends
at EOF in each image. The raw SHA-256 changed on both targets and each
`mach-o-content-v1` digest remained equal to its pinned value.

| Target | Signature offset | Signature bytes, original to re-signed | `__LINKEDIT` file bytes, original to re-signed | `__LINKEDIT` virtual bytes, original to re-signed | Re-signed SHA-256 |
| --- | ---: | ---: | ---: | ---: | --- |
| Darwin arm64 | 884,624 | 7,072 → 25,152 | 252,720 → 270,800 | 262,144 → 278,528 | `16fdedf3dfccb340ec6c858685d7908069d359d3ed4d19df380d5b5915c4d503` |
| Darwin x64 | 914,864 | 7,328 → 25,408 | 254,544 → 272,624 | 258,048 → 278,528 | `4124b38d0247e3d06f1977d686466d77c2e8bcc42cab0ccb4858be7c434f9829` |

## Consumer evidence

The consumer jobs below ran against PR head
`0e235a6382b2544fba6b544da928a12c455ff23f`.
[CI run](https://github.com/Ancienttwo/byok-sdk/actions/runs/48051910201)

### Windows NTFS and both user tokens

Both jobs identify the scratch volume as `NTFS D:\`. Each prints `admin` and
`standard` results. The logged harness checks for the Administrators SID under
`admin` and for the `byokntfs` account without that SID under `standard`.
The raw token inspection is not printed in the log.

| Runner and OS | Token | Rust tests passed | Recovered barrier-point kills | Timed kills (`before_ready`) | Job |
| --- | --- | --- | ---: | ---: | --- |
| `windows-latest`, Windows Server 2025 Datacenter `10.0.26100.0`, image `windows-2025-vs2026` `20261129.326.1` | `admin` | 41 unit, 14 wire | 63 | 150 (12) | [NTFS 2025](https://github.com/Ancienttwo/byok-sdk/actions/runs/48051910201/job/147434863154) |
| Same Windows Server 2025 runner | `standard` | 39 unit, 14 wire, 2 unit tests filtered | 63 | 150 (13) | [NTFS 2025](https://github.com/Ancienttwo/byok-sdk/actions/runs/48051910201/job/147434863154) |
| `windows-2022`, Windows Server 2022 Datacenter `10.0.20348.0`, image `windows-2022` `20261129.381.1` | `admin` | 41 unit, 14 wire | 63 | 150 (16) | [NTFS 2022](https://github.com/Ancienttwo/byok-sdk/actions/runs/48051910201/job/147434863218) |
| Same Windows Server 2022 runner | `standard` | 39 unit, 14 wire, 2 unit tests filtered | 63 | 150 (18) | [NTFS 2022](https://github.com/Ancienttwo/byok-sdk/actions/runs/48051910201/job/147434863218) |

Every token passed `windows_memory_result_barrier_fails_closed_on_ntfs` and
`windows_append_runs_real_barriers_on_ntfs`. The former printed one directory
barrier each for create and replace and two for delete. The diagnostic
`windows_home_chain_probe_diagnostics_only` printed `flush=Ok(())` at depths
0 through 3. `windows_root_identity_uses_native_handle_fields` and
`windows_pinned_home_swap_cannot_redirect_writes` passed. A separate
same-object writable reopen verdict and its before/after handle identities are
not printed in the log.

`windows_open_admits_only_local_ntfs`, `windows_open_with_junction_fixtures`,
`windows_reparse_parent_swap_cannot_touch_outside_sentinel`, and
`windows_reparse_leaf_swap_cannot_touch_outside_sentinel` passed under both
tokens on both runners. `windows_remote_volume_query_on_smb_loopback` printed
`SMB loopback reports NTFS and fails pinned-handle volume admission` and passed.
The kill records come from `windows_process_kill_at_each_barrier_point_on_ntfs`
and `windows_process_kill_at_random_times_on_ntfs`. Each timed run printed the
phases `acked`, `applied`, `applying`, and `uncertain`.

### Darwin filesystem and stopped-child lease

| Runner and OS | Stopped-child test | W5 cut windows | Job |
| --- | ---: | --- | --- |
| `macos-latest`, arm64, macOS 26.7.2 (`25G332`), image `macos-26-arm64` `20261130.0538.1` | 11,131 ms | `no-record` 6, `receipt-without-ack` 4, `acked` 2, `terminal-without-receipt` 1, `applying` 1 | [Darwin arm64](https://github.com/Ancienttwo/byok-sdk/actions/runs/48051910201/job/147434863226) |
| `macos-15-intel`, x64, macOS 15.7.9 (`24G830`), image `macos-15` `20260824.0482.1` | 11,294 ms | `no-record` 4, `receipt-without-ack` 5, `acked` 2, `terminal-without-receipt` 1, `applying` 2 | [Darwin x64](https://github.com/Ancienttwo/byok-sdk/actions/runs/48051910201/job/147434863244) |

Both jobs printed APFS for the runner temp volume. The
`cargo test --locked -- --nocapture` run passed 39 unit and 14 wire tests per
runner. The `cargo test --locked --lib cleanup_` run on case-sensitive APFS
passed 11 tests per runner. `darwin_strict_sync_primitive` passed and both jobs printed
`F_FULLFSYNC accepted on the native fixture file and directory`.
`root_barrier_refuses_noncanonical_root_symlink`,
`root_barrier_reports_platform_result_and_flush_failures`,
`explicit_root_barrier_every_flush_is_required`,
`darwin_open_refuses_real_nonlocal_mount`, and
`darwin_real_nested_mount_and_ancestor_refusal` passed. Both jobs printed
`BYOK_REQUIRE_DARWIN_NONLOCAL_VOLUME: 1`. The non-local mount source and the
execution token are not printed in the log.

The SDK helper suite reported 301 passed and 34 skipped on each runner. All
seven `SDK helper process-crash boundaries` cases passed, including
“holds the writer lease through timeout until the real stopped helper exits,”
“refuses acknowledgement after real helper death before the applying ledger barrier,”
“refuses acknowledgement after real helper death before the terminal ledger barrier,”
and “refuses acknowledgement after real helper death before the acked ledger barrier.”
The W5 test “kills the device
tree at Host points and random times; every invariant holds” passed on both
runners. Each W5 suite reported 25 passed. Node and Bun each ran
`agent-memory-runtime-smoke.mjs` and printed `identity=accepted` and
`strictBarrier=passed`.

### Windows SDK helper and packaging

The `windows-latest` Windows x64 helper job ran on Windows Server 2025
Datacenter `10.0.26100`, image `windows-2025-vs2026` `20261129.326.1`. The
execution token is not printed in the log. The SDK helper suite reported
247 passed and 88 skipped, including 48 tests in
`agent-memory-helper-protocol-four.test.ts` and five in
`agent-memory-fs-helper.test.ts`. `agent-memory-helper-crash.test.ts` printed
seven skipped. `agent-memory-powercut.test.ts` reported 22 passed and three
skipped. Its “kills the device tree at Host points and random times; every
invariant holds” case printed W5 cuts `no-record` 5, `receipt-without-ack` 4,
and `acked` 5, with 6 of 14 cuts hitting a live helper.
`agent-memory-export.test.ts` passed 10 tests.
[Windows helper job](https://github.com/Ancienttwo/byok-sdk/actions/runs/48051910201/job/147434863233)

On that job Node 24.22.3 and Bun 1.4.4 each ran
`agent-memory-runtime-smoke.mjs` and printed `identity=accepted` and
`strictBarrier=not-claimed`. Each ran
`agent-memory-windows-junction-smoke.mjs` with five placements. Ordinary and
ancestor-junction writes succeeded, root-junction open returned `unsafe_root`,
and notes- and state-junction writes returned `unsafe_path`. Every placement
printed `sentinel=unchanged`. The separate runtime directory sync observation
printed `EPERM` for both runtimes.
[Windows helper job](https://github.com/Ancienttwo/byok-sdk/actions/runs/48051910201/job/147434863233)

The Windows pack/install job printed Windows Server 2025 Datacenter
`10.0.26100`, image `windows-2025-vs2026` `20261129.326.1`, and Node `v24.22.3`
on `win32` x64. `node scripts/release/pack-and-smoke.mjs --out-dir
.ci-artifacts/release-pack` installed 10 packages at exact versions. Its output
included “Authenticode-signed SDK helper keeps its digest; changed code
rejected” and “every SDK helper artifact matches the release manifest.” The
job printed membership in `BUILTIN\Users`, release pack completion under a
non-administrator token, and standard-user child exit code 0. The signer
certificate and the individual re-signed digest are not printed in the log.
[Windows pack/install job](https://github.com/Ancienttwo/byok-sdk/actions/runs/48051910201/job/147434863122)

The Darwin lease test observes a second writer refusal while a stopped helper
is alive, then checks that a new lease is available after the helper exits.
A Windows stopped-child lease interleaving remains a gap. The native Windows
fixture tests the real filesystem primitives with a modeled intent sequence.
The W5 harness tests a separate process-crash scenario. Both leave the OS and
storage running, so Windows OS-crash and power-loss evidence remains open
under [ADR-0042](../adr/ADR-0042-windows-ntfs-ledger-barrier.md).

## Locked dependencies

Direct dependencies are `base64 0.22.1`, `getrandom 0.4.4`, `serde 1.0.229`,
`serde_json 1.0.154`, `sha2 0.11.3`, and on Windows `windows-sys 0.61.2`.
`tempfile 3.27.0` is for test fixtures. Those crates offer MIT or Apache-2.0.
Darwin uses `rustix 1.1.6`, with `Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT`.

The lock records `bitflags 2.13.2`, `block-buffer 0.12.2`, `cfg-if 1.0.5`,
`const-oid 0.10.3`, `cpufeatures 0.3.1`, `crypto-common 0.2.2`, `digest 0.11.3`,
`errno 0.3.15`, `fastrand 2.5.0`, `hybrid-array 0.4.15`, `itoa 1.0.19`,
`libc 0.2.191`, `once_cell 1.21.4`, `proc-macro2 1.0.107`, `quote 1.0.47`,
`serde_core 1.0.229`, `serde_derive 1.0.229`, `syn 3.0.10`, `typenum 1.20.1`, and
`windows-link 0.2.1` under MIT or Apache-2.0. It also records `memchr 2.8.4`
under Unlicense or MIT, `unicode-ident 1.0.27` under `(MIT OR Apache-2.0) AND
Unicode-3.0`, and `zmij 1.0.23` under MIT. The lock includes target-specific
entries `linux-raw-sys 0.12.1` under `Apache-2.0 WITH LLVM-exception OR Apache-2.0
OR MIT` and `r-efi 7.2.0` under `MIT OR Apache-2.0 OR LGPL-2.1-or-later`.
Neither is compiled for a shipped helper target.
