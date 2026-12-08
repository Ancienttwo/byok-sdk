---
schemaVersion: archcontext.adr/v1
title: "Rust Agent memory filesystem helper"
decidedAt: 2026-12-08
appliesTo:
  - capability.sdk.sdk-root
  - component.sdk.client-session
---
# ADR-0067 — Rust Agent memory filesystem helper

The SDK uses Rust for its native Agent memory filesystem process. The crate
lives in `packages/client/native/agent-memory-fs` and ships inside
`@byok-sdk/client` for Darwin arm64, Darwin x64 and Windows x64. Rust's native
bindings let the helper retain the platform's handle semantics and use the
same language and dependency review discipline as the repository's other
native components. The migration retires the Go source and build together.
[Issue #2919](https://github.com/Ancienttwo/byok-sdk/issues/2919)

## Process and durability boundary

A caller leases an Agent home and opens a helper with the pinned SDK artifact.
Protocol 4 remains a bounded JSON-lines exchange. Helper version 5 identifies
the new executable. The caller waits for the helper process to exit before
releasing its lease. The helper retains the directory objects used to check
names and leaf identities. Each operation opens a validated segment relative
to its retained parent. Absolute paths are limited to admission and ancestor
resolution. The crate uses `rustix` for Darwin and `windows-sys` for NTFS, with
a small platform layer for relative opens, file identity and namespace changes.

Darwin uses `F_FULLFSYNC` on the actual file and directory descriptors. Windows
uses relative `NtCreateFile` to reopen the pinned directory with write access,
confirms its volume and file identity, and calls `FlushFileBuffers` on that
handle. The extended NTFS rename and disposition calls retain their existing
legacy-class retry conditions for older supported Windows builds. Every
qualifying operation reports a required barrier error as an I/O failure.
[ADR-0042](ADR-0042-windows-ntfs-ledger-barrier.md) governs Windows storage fault
claims. The NTFS process-crash evidence applies to the measured Windows runner
profiles. The strict ledger capability stays off on Windows.

## Source releases

Use `packages/client/native/agent-memory-fs/rust-toolchain.toml` and its
`Cargo.lock`. Build each target on its corresponding native runner. On each
runner, from the same SDK checkout, run the following command with an absolute
output directory.

```sh
node packages/client/scripts/build-agent-memory-helper.mjs --produce /absolute/target-outputs
```

The producer checks the compiler and target, uses `--locked` and remaps
absolute paths, compares three independent builds, and outputs a target binary
and receipt. Darwin producers use Xcode 16.4 and ld64 ad-hoc signatures. Windows
uses the pinned toolchain's LLD for the MSVC target. Plain source builds use
`bun run build`. A source release collects the three `byok-memory-helper-*`
directories from a single source and toolchain recipe into one directory and
passes it explicitly to the pack step.

```sh
BYOK_AGENT_MEMORY_HELPER_INPUT=/absolute/verified-inputs bun run build:release
```

In PowerShell, set `$env:BYOK_AGENT_MEMORY_HELPER_INPUT` to that absolute
directory before running the same build command. Release CI obtains the three
target inputs from the same workflow and verifies their digests against the
committed pin. To update the pin after a helper source or toolchain change,
use the verified input directory with
`node packages/client/scripts/check-agent-memory-helper-build.mjs --write-pin`.
The release tarball and product packaging checks use the same asset verifier.
Product distributors can re-sign the binaries. `mach-o-content-v1` verifies
both pre-slotted Darwin images and re-signed copies by normalizing the trailing
signature and its load-command metadata. Windows uses `pe-content-v1` for
Authenticode re-signing. Signing and signer trust remain product distribution
responsibilities.

The pinned inputs, native API results and recovery coverage are recorded in
[the Rust helper evidence](../researches/2026-12-08-agent-memory-helper-rust-evidence.md).

## Retired options

The Go implementation and its build toolchain are replaced in the same SDK
cutover. A Node addon or reuse of `byok-shell` would tie the filesystem process
to a runtime or desktop distribution. An independent process works with each
embedded Host and retains the leased-root boundary. The existing Linux native
backend continues to serve Linux. Linux helper admission and qualification are
a separate follow-up.
