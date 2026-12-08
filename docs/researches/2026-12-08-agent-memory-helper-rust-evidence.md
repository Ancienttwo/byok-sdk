# Rust Agent memory helper evidence for issue #2919

## Verification status

Native release receipts and Windows runner evidence are pending. The SDK's
release pin requires the bytes from the Darwin arm64, Darwin x64 and Windows
x64 producer jobs. The results below describe local helper-crate checks only.
[Issue #2919](https://github.com/Ancienttwo/byok-sdk/issues/2919)

On the local Darwin machine, `cargo check --locked --offline` and
`cargo clippy --locked --offline --all-targets` passed. The crate's
`cargo test --locked --offline` passed 39 unit tests and 14 stdio tests.
These exercised temporary directories, the strict file and directory primitive,
mutation failure ordering, and interruption of a helper test process. The
non-local volume and nested-mount tests need the CI fixture gate. The
case-sensitive cleanup variants require a case-sensitive volume. Node and Bun
qualification and all release- and SDK-wide checks run in CI.

## CI evidence to record

| CI job | Evidence |
| --- | --- |
| `agent-memory-helper-artifacts` | Runner and link toolchain, raw and normalized digest, three independent build paths, Darwin signature layout and re-signing. |
| `agent-memory-helper-non-darwin` | Windows Server 2025 and 2022, administrator and standard-user tokens, NTFS writable directory re-open and barrier results, remote-volume and reparse refusal, 63 deterministic kill points and 150 timed kills per measured token. |
| `agent-memory-helper` | Released binary with Node and Bun on all three targets, real Darwin `F_FULLFSYNC` and non-local refusal, process-crash recovery, and the real-child lease test on Darwin. |
| `npm-release-pack` | Installed SDK assets and real PE Authenticode re-signing. |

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
