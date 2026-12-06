# macOS Signed, Notarized, and Stapled Release Package Verification (Gate P4, #2462)

- **Date:** 2026-12-06
- **Tracking:** [#2462](https://github.com/Ancienttwo/byok-sdk/issues/2462) (parent [#2457](https://github.com/Ancienttwo/byok-sdk/issues/2457)), Gate P4 macOS slice
- **Base commit (`origin/main`):** `e568b136d47f0c713efd6c52b5bd4319e80dd133`
- **Worktree / branch:** `agy/agy-2462-mac-release`
- **Artifacts output:** `/Volumes/D/byok-accept/pkg-2462` (build & packaging log: `/Volumes/D/byok-accept/pkg-2462.log`)
- **Prior macOS references:**
  - Ad-hoc NSH Mixed + Host baseline: `docs/researches/2026-11-29-nsh-mixed-p4-baselines.md`
  - Prior signed macOS check (`2b13629d9`, 2026-12-05): [#2462#issuecomment-7439189040](https://github.com/Ancienttwo/byok-sdk/issues/2462#issuecomment-7439189040)
  - Offline `.app` notarization & stapling fix landed on `main`: PR [#2775](https://github.com/Ancienttwo/byok-sdk/pull/2775) (`01ab3ba4a`)
- **Isolation & hard limits:** Feedless build (`BYOK_UPDATE_FEED_URL` and `BYOK_UPDATE_PUBLIC_KEY` unset; update signing key untouched). No release artifacts uploaded, no tags or GitHub releases created. Packaged `.app` was not launched; owner's `BYOK Bots` app, `~/Library/Application Support/BYOK Bots`, `~/.byok`, and login keychain items were neither modified nor exported.

---

## 0. Executive Summary

- **Verdict:** **PASS** on all static macOS Gate P4 items (nested inside-out Developer ID signing, Hardened Runtime, SEA entitlements, deterministic Mach-O `LC_UUID`, Apple notarization with zero issues, offline stapling on `.app` / `.dmg` / DMG-mounted `.app` / update `.tar.gz` `.app`, Gatekeeper `spctl` acceptance, size baseline vs A7 Electron, Rust + npm license gate, and repository release-graph / API-surface / version-authority invariants).
- **Pipeline audit:** No signing-order, missing nested signature, entitlements, or stapling bugs were found on `e568b136d`. PR `#2775` (`01ab3ba4a`) resolved the 2026-12-05 gap where `.app` lacked a stapled ticket: `Contents/CodeResources` (1,716 B) is now present and validates with `xcrun stapler validate` on the standalone `.app`, inside the mounted `.dmg`, and inside the extracted update `.tar.gz`.
- **Key numbers (arm64):**
  - Unpacked `BYOK Bots.app`: **229.82 MiB** apparent (`240,983,565` B, 1,828 files; `du -sk`: **239.37 MiB**) — **−46.9%** vs A7 Electron (`432.6 MiB`).
  - `Contents/Resources/host/`: **185.44 MiB** (`194,448,761` B, 1,762 files; 80.7% of `.app`), shell + notices + icon + signatures: **44.38 MiB** (`46,534,804` B; **−82.9%** vs A7 Electron shell `259.9 MiB`).
  - `BYOK Bots.dmg`: **82.33 MiB** (`86,324,957` B) — **−50.6%** vs A7 Electron (`166.7 MiB`).
  - `BYOK-Bots-0.1.0-macos-aarch64.tar.gz`: **71.93 MiB** (`75,424,606` B, 0 AppleDouble entries).
  - License gate: **172** npm packages (0 refused) + **5** reviewed unpackaged files + **408** Rust crates (0 refused) + **8** embedded component notices.

---

## 1. Environment & Toolchain Versions

| Component | Value |
| --- | --- |
| Hardware | Mac mini (`Mac16,11`), Apple M4 Pro, 24 GiB RAM (`25,769,803,776` B) |
| OS | macOS 26.5 (`BuildVersion: 25F71`), Darwin `25.5.0` arm64 |
| Xcode / `notarytool` | Xcode 26.6 (`Build 17F113`), `xcrun notarytool` `1.1.2 (41)` |
| Signing identity (`CSC_NAME`) | `Developer ID Application: CLOUDMATRIX HOLDINGS LIMITED (CNYN3LBZCV)` |
| Notary keychain profile | `byok-notary` (`BYOK_NOTARY_PROFILE=byok-notary`, pre-existing owner profile) |
| Bun | `1.4.5` |
| Host Node (`PATH`) | `v24.18.0` |
| Official `SEA_NODE` | `/Volumes/D/byok-accept/node/node-v24.22.3-darwin-arm64/bin/node` (`v24.22.3`, SHA-256 `ba7073582822078d8c90bca3facacc46690bc5366fab4b815aeef9148cd6e854`) |
| Go | `go1.26.4 darwin/arm64` (release helper build pins `go1.26.5` via toolchain) |
| Rust (default `PATH`) | `rustc 1.100.1 (20ddd0171 2026-11-25)` / `cargo 1.100.1` |
| Rust (pinned adapter toolchain, used by `nsh.mjs`) | `rustc 1.98.1 (48a229cea 2026-09-01)` / `cargo 1.98.1 (797e8a9bc 2026-08-05)` (`examples/desktop-bot-app/nsh-app/ext/byok-nsh-adapter/rust-toolchain.toml`) |
| NSH CLI (`scripts/nsh-pin.json`) | `nsh 0.8.1 (98b97b1)` (`channel: stable`, tag `v0.8.1`, commit `98b97b1cca7ee1a316e22747458d11c112b44c47`, binary SHA-256 `2aeede7be5e19b18e72f0932a13b81a77f526cd6991f16e75dfc0d463cfbb309`) |

---

## 2. Build & Signed Packaging Run

Command executed from worktree root (`/Users/kito/Projects/byok-wt/agy-2462-mac-release`), logged to `/Volumes/D/byok-accept/pkg-2462.log`:

```zsh
export SEA_NODE=/Volumes/D/byok-accept/node/node-v24.22.3-darwin-arm64/bin/node
export CSC_NAME="Developer ID Application: CLOUDMATRIX HOLDINGS LIMITED (CNYN3LBZCV)"
export BYOK_NOTARY_PROFILE=byok-notary
bun install \
  && bun run build \
  && bun run --filter @byok-sdk/client build:agent-memory-helper \
  && node examples/desktop-bot-app/scripts/nsh.mjs package --out /Volumes/D/byok-accept/pkg-2462 --sign
```

### Step-by-Step Result & Timing

| Step | Result | Observed detail |
| --- | --- | --- |
| `bun install` | `exit 0` (`1486.74 s`) | 530 packages installed (cross-volume copy from `/Volumes/D/caches/bun` ran concurrently with another worktree's install). |
| `bun run build` | `exit 0` | All workspace packages built; `@byok-sdk/client` verified 6 pinned native assets and Pi jiti seed `f21df48b4603` (406 templates, 8,985,127 B). |
| `bun run --filter @byok-sdk/client build:agent-memory-helper` | `exit 0` | `darwin-arm64`, `darwin-x64`, and `win32-x64` each passed dual-path byte-identity verification against the release artifacts. |
| `node examples/desktop-bot-app/scripts/nsh.mjs package --out /Volumes/D/byok-accept/pkg-2462 --sign` | `exit 0` (`17m 58s`, `15:18:16Z`–`15:36:14Z`) | Rust crates `byok-nsh-adapter`, `nsh-kline` (`3m 10s`); `App.tsx` bundle (`1.1 MB` js, `1.2 MB` bytecode, `233 ms`); cold macOS `--profile runner` (`9m 3s`); `.app` assembly (`2.5 s`); SEA + license gate + inside-out signing + `.app` notarization/stapling + `.dmg` build/signing/notarization/stapling + `.tar.gz` (`~5m 42s`). |

---

## 3. Code Signing, Entitlements, Gatekeeper & Stapling Verification

### 3.1 Mach-O Inventory inside `BYOK Bots.app`

Scanning every file inside `BYOK Bots.app` with `file` for Mach-O binaries, `.dylib`, `.so`, `.node`, `.wasm`, and executable bits (`-perm +111`) found **exactly 4 Mach-O binaries** and 1 WebAssembly module (`Contents/Resources/host/pi/photon_rs_bg.wasm`), with **zero** `.dylib`, `.so`, or `.node` binaries:

1. `Contents/MacOS/BYOKBots` — `Mach-O 64-bit executable arm64`
2. `Contents/Resources/host/host` — `Mach-O 64-bit executable arm64`
3. `Contents/Resources/host/native/agent-memory-fs/darwin-arm64` — `Mach-O 64-bit executable arm64`
4. `Contents/Resources/host/native/agent-memory-fs/darwin-x64` — `Mach-O 64-bit executable x86_64`

### 3.2 Nested Inside-Out Code Signing & Entitlements Matrix

| Target | `codesign --verify` | Flags / Runtime | Team ID | Timestamp (`+08:00`) | CDHash (SHA-256) | Entitlements | `LC_UUID` |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `Contents/Resources/host/host` (Node SEA) | `valid on disk`, satisfies DR (`rc=0`) | `0x10000(runtime)` (SDK 15.0.0) | `CNYN3LBZCV` | `23:31:46` | `534e09c7cda345c3b973117cd00b1f97c39e4dd1` | Exact match to `entitlements-mac.plist` (`allow-jit`, `allow-unsigned-executable-memory`, `disable-library-validation`) | `CE6E96D3-F47B-59AF-B56C-1E9E8F0A7492` (deterministic v5: **match**) |
| `Contents/Resources/host/native/agent-memory-fs/darwin-arm64` | `valid on disk`, satisfies DR (`rc=0`) | `0x10000(runtime)` (SDK 12.0.0) | `CNYN3LBZCV` | `23:31:47` | `5faf7262fb47e276bb3597c26cd9afb23b4ed680` | None (intentional) | `E580217A-B18A-351C-DF67-98C9E9B3E05E` |
| `Contents/Resources/host/native/agent-memory-fs/darwin-x64` | `valid on disk`, satisfies DR (`rc=0`) | `0x10000(runtime)` (SDK 12.0.0) | `CNYN3LBZCV` | `23:31:47` | `7c3b3ba7dce1bf8592abed80c730049acdbc9a41` | None (intentional) | `01FF967F-C2D1-362B-FFD8-AF06079EA13E` |
| `BYOK Bots.app` / `Contents/MacOS/BYOKBots` (NSH runner) | `--deep --strict`: `valid on disk`, satisfies DR (`rc=0`) | `0x10000(runtime)` (SDK 26.5.0) | `CNYN3LBZCV` | `23:31:57` | `a702d8e1ace502e1aff3ef214322fe584b4cfc8f` | None (intentional — Rust/GPUI/QuickJS runner needs no V8 relaxations; `Notarization Ticket=stapled`, `Sealed Resources version=2 rules=13 files=1824`) | `94FA0E25-BD60-5D12-9DD8-46DFFE6DC501` (deterministic v5: **match**) |
| `BYOK Bots.dmg` | `--strict`: `valid on disk`, satisfies DR (`rc=0`) | `Format=disk image`, `Notarization Ticket=stapled` | `CNYN3LBZCV` | `23:34:27` | `0ca3352e70dc926d97d2d824c8d5eb70ed7aee92` | N/A | N/A |

- **Signing order proof:** Timestamps (`host` `23:31:46` -> `darwin-arm64`/`darwin-x64` `23:31:47` -> outer `.app` `23:31:57` -> `.dmg` `23:34:27`) confirm strict inside-out signing without `--deep` signing.
- **Entitlements verification:** Converting both `examples/desktop-bot-app/scripts/package/entitlements-mac.plist` and `codesign -d --entitlements - --xml "$APP/Contents/Resources/host/host"` via `plutil -convert json` returned `deepEqual: true` on all three keys (`com.apple.security.cs.allow-jit`, `com.apple.security.cs.allow-unsigned-executable-memory`, `com.apple.security.cs.disable-library-validation`, all `true`). The main NSH runner (`Contents/MacOS/BYOKBots`) intentionally carries no entitlements because it runs compiled Rust + GPUI + QuickJS and does not execute Node/V8 JIT; this matches `#2462` and `examples/desktop-bot-app/scripts/package/nsh-sign.mjs:71-77`.
- **Signed helper content-digest invariance (`mach-o-content-v1`):** Running `agentMemoryHelperDigest` (`packages/client/src/util/agent-memory-helper-digest.ts`) on both Developer ID–signed helpers matched `Contents/Resources/host/native/agent-memory-fs/manifest.json` (`signingPolicy: "product-resigning-allowed"`):
  - `darwin-arm64`: `214e7e04a77762f04863f5f3b341df910e3d3a2b06181e099da2738a35cd3cb7` (**match**)
  - `darwin-x64`: `746f43259a123a984f6cd12d4e34790cc79e3eaec9a7de524044d4ef2624efe4` (**match**)

### 3.3 Apple Notarization Submissions & Logs

Retrieved via `xcrun notarytool history --keychain-profile byok-notary --output-format json` and `xcrun notarytool log <id> --keychain-profile byok-notary`:

| Submission | Submission ID | Created / Uploaded (UTC) | Status | `statusCode` / `issues` | Covered CDHashes |
| --- | --- | --- | --- | --- | --- |
| `BYOK Bots.app.zip` (temp archive, deleted after staple) | `659eb6ac-3694-46c9-93b2-fbb9306d07d0` | `2026-12-06T15:32:10.674Z` / `15:32:42.396Z` | **Accepted** (`Ready for distribution`) | `0` / `null` | `.app` + `BYOKBots` (`a702d8e1…`), `host` (`534e09c7…`), `darwin-arm64` (`5faf7262…`), `darwin-x64` (`7c3b3ba7…`) — all 4 match local `codesign -dv` |
| `BYOK Bots.dmg` | `48f5747a-f722-4f04-881f-f7a7fd0d6fa8` | `2026-12-06T15:34:32.354Z` / `15:35:03.772Z` | **Accepted** (`Ready for distribution`) | `0` / `null` | `BYOK Bots.dmg` (`0ca3352e…`) + `.app` & all 4 nested Mach-O CDHashes — all 5 match local `codesign -dv` |

### 3.4 Gatekeeper, Stapling & Delivery-Channel Verification Commands

| Command | Result |
| --- | --- |
| `codesign --verify --deep --strict --verbose=2 "/Volumes/D/byok-accept/pkg-2462/BYOK Bots.app"` | `rc=0` — `valid on disk`, `satisfies its Designated Requirement` |
| `spctl --assess --type execute -vv "/Volumes/D/byok-accept/pkg-2462/BYOK Bots.app"` | `rc=0` — `accepted`, `source=Notarized Developer ID`, `origin=Developer ID Application: CLOUDMATRIX HOLDINGS LIMITED (CNYN3LBZCV)` |
| `xcrun stapler validate "/Volumes/D/byok-accept/pkg-2462/BYOK Bots.app"` | `rc=0` — `The validate action worked!` (`Contents/CodeResources` = `1,716` B) |
| `codesign --verify --strict --verbose=2 "/Volumes/D/byok-accept/pkg-2462/BYOK Bots.dmg"` | `rc=0` — `valid on disk`, `satisfies its Designated Requirement` |
| `hdiutil verify "/Volumes/D/byok-accept/pkg-2462/BYOK Bots.dmg"` | `rc=0` — `checksum ... is VALID` (`CRC32 $86F32A30`) |
| `xcrun stapler validate "/Volumes/D/byok-accept/pkg-2462/BYOK Bots.dmg"` | `rc=0` — `The validate action worked!` |
| `spctl -a -t open --context context:primary-signature -vv "/Volumes/D/byok-accept/pkg-2462/BYOK Bots.dmg"` | `rc=0` — `accepted`, `source=Notarized Developer ID`, `origin=Developer ID Application: CLOUDMATRIX HOLDINGS LIMITED (CNYN3LBZCV)` |
| Mounted DMG (`hdiutil attach -readonly -nobrowse`): `codesign --verify --deep --strict --verbose=2`, `xcrun stapler validate`, `spctl --assess --type execute -vv` on `<mount>/BYOK Bots.app` | `rc=0` on all 3 checks (`Contents/CodeResources` `1,716` B present; `Applications -> /Applications` symlink present; cleanly detached) |
| Update archive (`tar -xzpf BYOK-Bots-0.1.0-macos-aarch64.tar.gz`): `codesign --verify --deep --strict --verbose=2`, `xcrun stapler validate`, `spctl --assess --type execute -vv` on `<extract>/BYOK Bots.app` | `rc=0` on all 3 checks (`1,956` tar entries, `0` AppleDouble `._*` entries, `Contents/CodeResources` `1,716` B present) |
| `node examples/desktop-bot-app/scripts/nsh.mjs verify-capabilities --built "<app>/Contents/Resources/nsh/capabilities.json" --output "<app>/Contents/Resources/nsh"` | `rc=0` — `verify-capabilities OK` (`capabilities.json` byte-identical to `capabilities.expected.json`, no `nsh-updater.json`) |
| `node examples/desktop-bot-app/scripts/nsh.mjs verify-lock --all` | `rc=0` — 3 adapter crates + 26 generated runner crates all from `registry+https://github.com/rust-lang/crates.io-index` |

---

## 4. Size Baseline (`macos-arm64`, Signed & Stapled)

MiB = `2^20` bytes. Apparent byte totals recursively sum regular files (matching CI smoke); `du -sk` records allocated disk blocks.

### 4.1 Deliverables

| Artifact | Bytes | MiB | Files | SHA-256 |
| --- | ---: | ---: | ---: | --- |
| `BYOK Bots.app` (apparent) | `240,983,565` | **229.82** | 1,828 | directory |
| `BYOK Bots.app` (`du -sk` allocated) | `250,994,688` | **239.37** | — | directory |
| `BYOK Bots.dmg` (signed & stapled) | `86,324,957` | **82.33** | 1 | `146879366158c44bd92a1a0a222f17af0d3d3cf55ca507daa5f395dab7abc3b8` |
| `BYOK-Bots-0.1.0-macos-aarch64.tar.gz` | `75,424,606` | **71.93** | 1 | `ed07f1b4d4541b5ae030e8afad4912d9f3e1d3064bf2b9eda1b9fb91f3a2a4ae` |
| `license-inventory.json` | `104,097` | **0.10** | 1 | — |

### 4.2 `BYOK Bots.app` Structural Breakdown

| Component | Bytes | MiB | Share of `.app` | Files |
| --- | ---: | ---: | ---: | ---: |
| `Contents/Resources/host/` | `194,448,761` | **185.44** | 80.7% | 1,762 |
| ↳ `host/host` (Node 24.22.3 SEA) | `155,665,056` | 148.45 | 64.6% | 1 |
| ↳ `host/pi/` (Pi runtime, `pi-subagents/`, `sdk-derived/`, `photon_rs_bg.wasm`) | `31,258,013` | 29.81 | 13.0% | 1,758 |
| ↳ `host/native/` (`agent-memory-fs` `darwin-arm64`, `darwin-x64`, `manifest.json`) | `7,525,692` | 7.18 | 3.1% | 3 |
| `Contents/MacOS/BYOKBots` (NSH 0.8.1 release runner) | `39,962,896` | **38.11** | 16.6% | 1 |
| `Contents/Resources/THIRD_PARTY_NOTICES.txt` | `4,392,637` | 4.19 | 1.8% | 1 |
| `Contents/Resources/nsh/` (`bundle.nshc`, `app.json`, `capabilities.json`, assets) | `1,282,622` | 1.22 | 0.5% | 60 |
| `Contents/_CodeSignature/CodeResources` | `632,682` | 0.60 | 0.3% | 1 |
| `Contents/Resources/AppIcon.icns` | `261,157` | 0.25 | 0.1% | 1 |
| `Contents/CodeResources` (stapled notarization ticket) | `1,716` | 0.00 | <0.01% | 1 |
| `Contents/Info.plist` | `1,094` | 0.00 | <0.01% | 1 |
| **Total (`BYOK Bots.app` apparent)** | **`240,983,565`** | **229.82** | **100.0%** | **1,828** |

Non-Host shell total (`.app` minus `Contents/Resources/host/`): **`46,534,804` B (44.38 MiB)**.

### 4.3 Largest Contents inside `BYOK Bots.app` (Top 15 Files)

| Rank | Bytes | MiB | Path (relative to `BYOK Bots.app/`) |
| ---: | ---: | ---: | --- |
| 1 | `155,665,056` | 148.45 | `Contents/Resources/host/host` |
| 2 | `39,962,896` | 38.11 | `Contents/MacOS/BYOKBots` |
| 3 | `4,392,637` | 4.19 | `Contents/Resources/THIRD_PARTY_NOTICES.txt` |
| 4 | `3,885,632` | 3.71 | `Contents/Resources/host/native/agent-memory-fs/darwin-x64` |
| 5 | `3,639,216` | 3.47 | `Contents/Resources/host/native/agent-memory-fs/darwin-arm64` |
| 6 | `1,881,634` | 1.79 | `Contents/Resources/host/pi/photon_rs_bg.wasm` |
| 7 | `1,526,691` | 1.46 | `Contents/Resources/host/pi/pi-subagents/node_modules/jiti/dist/babel.cjs` |
| 8 | `1,258,588` | 1.20 | `Contents/Resources/nsh/bundle.nshc` |
| 9 | `920,998` | 0.88 | `Contents/Resources/host/pi/pi-subagents/bundle/chunk-ZJ2BT5TI.js` |
| 10 | `907,564` | 0.87 | `Contents/Resources/host/pi/sdk-derived/pi-jiti-seed/f21df48b…/templates/041.js` |
| 11 | `639,490` | 0.61 | `Contents/Resources/host/pi/pi-subagents/node_modules/@js-temporal/polyfill/dist/index.esm.js.map` |
| 12 | `639,487` | 0.61 | `Contents/Resources/host/pi/pi-subagents/node_modules/@js-temporal/polyfill/dist/index.cjs.map` |
| 13 | `632,682` | 0.60 | `Contents/_CodeSignature/CodeResources` |
| 14 | `599,353` | 0.57 | `Contents/Resources/host/pi/pi-subagents/node_modules/@js-temporal/polyfill/dist/index.umd.js.map` |
| 15 | `513,921` | 0.49 | `Contents/Resources/host/pi/pi-subagents/src/runs/foreground/subagent-executor.js` |

Largest subdirectories under `Contents/Resources/host/pi/`: `pi-subagents/` (`20,018,188` B, 19.09 MiB, 1,326 files), `sdk-derived/` (`8,985,127` B, 8.57 MiB, 407 files), `photon_rs_bg.wasm` (`1,881,634` B, 1.79 MiB), `dist/` (`287,700` B, 0.27 MiB, 8 files).

### 4.4 Comparison Against Prior Baselines (macOS arm64)

| Metric | A7 Electron (`2026-11-11`) | NSH Mixed ad-hoc (`2026-11-30`, `c6c6331`) | NSH Mixed signed (`2026-12-05`, `2b13629d9`) | **This run (`2026-12-06`, `e568b136d`)** | Delta vs A7 Electron |
| --- | ---: | ---: | ---: | ---: | ---: |
| Unpacked `.app` (apparent) | 432.6 MiB | 238.12 MiB | — | **229.82 MiB** | **−46.9%** |
| Unpacked `.app` (`du -sk`) | — | 242.23 MiB | 238.3 MiB | **239.37 MiB** | — |
| `resources/host/` | 172.7 MiB | 182.92 MiB | — | **185.44 MiB** | +12.74 MiB (+7.4%) |
| Shell (`.app` − Host) | 259.9 MiB | 55.20 MiB | — | **44.38 MiB** | **−82.9%** |
| `BYOK Bots.dmg` | 166.7 MiB | 83.60 MiB | 81.85 MiB | **82.33 MiB** | **−50.6%** |
| Update `.tar.gz` | — | — | 71.74 MiB | **71.93 MiB** | — |

---

## 5. License Gate & Repository Boundary Checks

`examples/desktop-bot-app/scripts/package/license-gate.mjs` is enforced directly inside `nsh-package.mjs` during `nsh.mjs package` (`checkRustLicenses` + `hostLicenseInventory` + `licenseReport` + `noticesText` + `embeddedRustNotices`), and emits `license-inventory.json` and `Contents/Resources/THIRD_PARTY_NOTICES.txt`.

### 5.1 Packaged License Gate Results (`pkg-2462/license-inventory.json` & `pkg-2462.log`)

- **Host npm packages:** **172** inventoried, **0 refused** (`MIT`: 118, `BSD-2-Clause`: 16, `ISC`: 15, `Apache-2.0`: 14, `BSD-3-Clause`: 5, `BlueOak-1.0.0`: 3, `Unlicense`: 1).
- **Reviewed unpackaged files in `resources/host/`:** **5** (`host`, `native/agent-memory-fs/{darwin-arm64,darwin-x64,manifest.json}` as first-party; `pi/photon_rs_bg.wasm` attributed to `@silvia-odwyer/photon-node@0.3.4` `Apache-2.0`). Zero unreviewed files.
- **Rust crates (compiled release runner, locked Cargo metadata):** **408** crates, **0 refused** (all match `#2462`'s permissive SPDX allowlist; `0` `CDLA-Permissive-2.0` crates in the current build).
- **Embedded Rust component notices verified:** **8** (`cfg_aliases@0.2.2/tectonic_cfg_support`, `nsh-base@0.8.1/KaTeX fonts`, `onig_sys@69.9.3/Oniguruma`, `quickjs-jit-sys@0.14.2/QuickJS`, `regex-syntax@0.8.12/Unicode regex tables`, `tracing-core@0.1.36/spin`, `two-face@0.4.5/Two-face syntaxes and themes`, `zstd-sys@2.2.0+zstd.1.6.0/Zstandard`).
- **Notices artifact:** `Contents/Resources/THIRD_PARTY_NOTICES.txt` (`4,392,637` B) includes npm packages, Node.js `v24.22.3` LICENSE, first-party file list, all 408 Rust crates, and all 8 embedded component notices.

### 5.2 Automated Test & Repository Boundary Checks

| Command | Result |
| --- | --- |
| `node --test examples/desktop-bot-app/scripts/nsh.test.mjs examples/desktop-bot-app/scripts/package/license-gate.test.mjs examples/desktop-bot-app/scripts/package/nsh-package.test.mjs` | `rc=0` — **48/48 passed** (0 failed, 467 ms) |
| `bun run --filter @byok-sdk/example-desktop-bot-app typecheck` | `rc=0` (`tsc --noEmit`, 431 ms) |
| `bun run --filter @byok-sdk/example-desktop-bot-app test` | `rc=0` — **26 passed / 4 skipped (30 files), 699 passed / 33 skipped (732 tests)** (`vitest run`, 39.71 s) |
| `bun run check:release-graph` | `rc=0` — 10 published packages at `0.48.0`, private packages intact |
| `bun run check:api-surface` | `rc=0` — 10 package goldens match built declarations |
| `bun run check:version-authority` | `rc=0` — `README.md` & `docs/spec.md` agree with `0.48.0` |

---

## 6. Gate P4 macOS Pass/Fail Matrix (#2462)

| #2462 Gate P4 Item (macOS slice) | Status | Evidence |
| --- | --- | --- |
| `resources/host/` injected into NSH `.app` (SEA + Pi + `agent-memory-fs` + notices) | **PASS** | `Contents/Resources/host/` (`185.44 MiB`, 1,762 files), `THIRD_PARTY_NOTICES.txt` (`4.19 MiB`), `capabilities.json` identical to golden |
| NSH pin & Cargo provenance (`verify-lock --all`, ADR-052 D1) | **PASS** | `nsh 0.8.1 (98b97b1)`; 3 adapter + 26 runner crates all pinned on crates.io |
| Inside-out nested Developer ID signing of all Mach-O binaries (no `--deep` signing) | **PASS** | All 4 Mach-O files (`host`, `darwin-arm64`, `darwin-x64`, `BYOKBots`) signed in order with Hardened Runtime + Team `CNYN3LBZCV` + timestamp; `codesign --verify --deep --strict --verbose=2` passes; `agent-memory-fs` `mach-o-content-v1` digests preserved; deterministic `LC_UUID` matches on `BYOKBots` & `host` |
| SEA entitlements match `entitlements-mac.plist` | **PASS** | `Contents/Resources/host/host` entitlements deep-equal `entitlements-mac.plist` (`allow-jit`, `allow-unsigned-executable-memory`, `disable-library-validation`); NSH runner & helpers carry no unnecessary entitlements |
| Apple notarization & offline stapling on `.app`, `.dmg`, DMG-mounted `.app`, and update `.tar.gz` `.app` | **PASS** | Submissions `659eb6ac-3694-46c9-93b2-fbb9306d07d0` (`.app`) & `48f5747a-f722-4f04-881f-f7a7fd0d6fa8` (`.dmg`) both `Accepted` (`issues: null`); `xcrun stapler validate` & `spctl` pass on all 4 surfaces |
| macOS size baseline recorded and significantly below A7 Electron | **PASS** | Unpacked `.app` `229.82 MiB` (−46.9% vs A7), shell `44.38 MiB` (−82.9%), DMG `82.33 MiB` (−50.6%), update `.tar.gz` `71.93 MiB` |
| License gate (`license-gate.mjs` — Host npm + Rust `Cargo.lock` + embedded notices) | **PASS** | 172 npm + 408 Rust crates + 8 embedded notices, 0 refused; 48/48 script tests pass |
| SDK public package boundaries (`check:release-graph`, `check:api-surface`, `check:version-authority`) | **PASS** | All 3 checks exit 0; no `packages/*` modified |
| macOS cold-start / idle / long-session launch runtime metrics | **OUT OF SCOPE (this slice)** | Launching the packaged `.app` is forbidden by this job's isolation boundary; prior signed cold-start & idle RSS on `2b13629d9` are in `#2462#issuecomment-7439189040` and ad-hoc numbers in `2026-11-29-nsh-mixed-p4-baselines.md` |
| Live update feed + S1 snapshot/rollback (`BYOK_UPDATE_*`) | **OUT OF SCOPE (this slice)** | Feedless build (`BYOK_UPDATE_*` untouched per hard limits); `.tar.gz` update archive structure, signatures, stapling, and 0 AppleDouble entries verified statically |
| Windows (`signtool`, `koffi.node`) & Linux (`.deb`, `AppImage`) slices | **OUT OF SCOPE (other OS)** | Tracked on Windows/Linux runners |

---

## 7. Non-Blocking Pipeline Notes

No packaging bugs required code edits in this run. Two minor operational notes for reviewers:

1. **Notarization ID logging (`examples/desktop-bot-app/scripts/package/nsh-sign.mjs:43-46`):** `notarizeAndStaple` captures `xcrun notarytool submit ... --output-format json` (`{ capture: true }`) and only emits `id` if `status !== 'Accepted'`. On success, the submission UUIDs are not echoed to stdout/CI logs and had to be retrieved via `xcrun notarytool history`.
2. **Signed DMG vs `nsh-package-smoke.mjs` (`examples/desktop-bot-app/scripts/package/nsh-package-smoke.mjs:67`):** `nsh-package-smoke.mjs` unconditionally runs `codesign --sign - dmg` (designed for unsigned CI runs where `finishMac` skips DMG signing). Against a `--sign` output directory, that line would fail because the DMG already carries a Developer ID signature. For signed packages, verify read-only with `hdiutil verify`, `codesign --verify`, `xcrun stapler validate`, and `spctl` as above.
