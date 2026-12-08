# Rust Agent memory helper evidence for issue #2919

## Native release inputs

The producer receipts for run `48023544653` all record checkout
`4405435543256ab6a2687e3be0162505ad3fb391` for candidate `09aca753a`.
Each target produced byte-identical executables from the three independent
build paths. The pin projection passed for helper version 5, protocol 4,
and source digest `e0c038521b9a9811a696b3c485c4d50f3051c4798422a053d9ecfd963fbdfc37`.
[CI run](https://github.com/Ancienttwo/byok-sdk/actions/runs/48023544653)
[Pin projection](https://github.com/Ancienttwo/byok-sdk/actions/runs/48023544653/job/147335976944)

All three receipts report Rust 1.98.1 with LLVM 22.1.8 and a locked release
build with source, target and Cargo path remapping. Both Darwin runners used
Xcode 16.4 (16F6), `MacOSX15.5.sdk`, ld64 1167.5 and deployment target 11.0.
Windows used LLD 22.1.8 with `/Brepro` and `/DEBUG:NONE`.

| Target | Raw SHA-256 | Pinned content digest | Producer job |
| --- | --- | --- | --- |
| Darwin arm64 | `7536224685add6fd592131e21dbe8c0f46d267fc0b2c5101745aac7e2de13be4` | `mach-o-content-v1` `d3e46bccbd1a571190e8385c2aebc4cf12735c4416a67d742931181fd00c97c5` | [Passed](https://github.com/Ancienttwo/byok-sdk/actions/runs/48023544653/job/147330536605) |
| Darwin x64 | `298d10c4ab247fc3fab88c2fb35769dd269dbe147e184b9f7a1c7e8752d58242` | `mach-o-content-v1` `c017c2942c145e52765e9e47a8fd301a973449dfefb4cead43bd026a6913c98b` | [Passed](https://github.com/Ancienttwo/byok-sdk/actions/runs/48023544653/job/147330536750) |
| Windows x64 | `d8d8b19a1b293327a8be60367833de941b91d760fa8b40667488bcde6b4bc502` | `pe-content-v1` `1cae5612e4f843a5400961757d82d18b72c627c76c64f9a12e5e788c81e37bd9` | [Passed](https://github.com/Ancienttwo/byok-sdk/actions/runs/48023544653/job/147330536588) |

## Darwin re-signing

Both re-signed executables passed strict signature verification. Each had
18 load commands totaling 2,160 bytes before and after re-signing. The
signature starts at the same offset before and after, and the signature ends
at EOF in each image. The raw SHA-256 changed on both targets and each
`mach-o-content-v1` digest remained equal to its pinned value.

| Target | Signature offset | Signature bytes, original to re-signed | `__LINKEDIT` file bytes, original to re-signed | `__LINKEDIT` virtual bytes, original to re-signed | Re-signed SHA-256 |
| --- | ---: | ---: | ---: | ---: | --- |
| Darwin arm64 | 884,624 | 7,072 → 25,152 | 252,720 → 270,800 | 262,144 → 278,528 | `240a785cbd5c5fac5d7f01bc28182be8e4f5ff364b8dfc81a6585c2a1a026fe1` |
| Darwin x64 | 914,864 | 7,328 → 25,408 | 254,544 → 272,624 | 258,048 → 278,528 | `608af0b1e21099ad4762ffeb8f834280314a5fa8e2bd05c5420e4e7a1ccdc3c1` |

## Consumer evidence

| CI job | Coverage | Status |
| --- | --- | --- |
| `agent-memory-helper-non-darwin` | Windows Server 2025 and 2022 under administrator and standard-user tokens, NTFS writable directory reopen and barrier results, remote-volume and reparse refusal, 63 deterministic kill points and 150 timed kills per measured token. | Pending run on the head with this pin. |
| `agent-memory-helper` | Released binary with Node and Bun on all three targets, real Darwin `F_FULLFSYNC` and non-local refusal, process-crash recovery, and the Darwin stopped-child lease test. | Pending run on the head with this pin. |
| `npm-release-pack` | Installed SDK assets and PE Authenticode re-signing. | Pending run on the head with this pin. |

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
