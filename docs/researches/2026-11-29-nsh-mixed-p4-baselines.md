# NSH Mixed 桌面三端打包基线（Gate P4，含 `resources/host/`）

- **Date**: 2026-11-29
- **Origin main baseline**: [`26f90d5ecab6947c7a291ab9356d2dcded51f0b7`](https://github.com/Ancienttwo/byok-sdk/tree/26f90d5ecab6947c7a291ab9356d2dcded51f0b7)（`examples/desktop-bot-app`）
- **Tracking**: Parent [#2457](https://github.com/Ancienttwo/byok-sdk/issues/2457)，本任务 [#2462](https://github.com/Ancienttwo/byok-sdk/issues/2462)（Lane 3b，docs only）
- **前置证据**:
  - [NSH Mixed PoC 运行时证据](./2026-11-24-nsh-mixed-poc-evidence.md)（壳层-only 体积，不含 `resources/host/`）
  - [桌面打包探测（A7 Electron 基线）](./2026-11-11-desktop-packaging-probe.md)（Electron Unpacked / `resources/host` / installer 实测）
  - [Desktop Native UI Feasibility](./2026-11-23-desktop-native-ui-nsh-feasibility.md)
  - [ADR-052](../adr/ADR-052-desktop-native-ui-nsh-mixed.md)（D2 能力清单）
- **隔离保证**: 所有测量脚手架与打包产物都在仓库外（`/tmp/nsh3b-tools/`、`/tmp/nsh-p4-macos-1795961621/`）；仓库内只新增本文，未改任何 source / scripts / CI；未上传产物、未使用证书或密钥、未发起付费 API 调用。

> 说明：任务书写作"对照 `docs/researches/2026-11-10-605-a7-harness.md`"，但该文件是 #605 A7 的 **Windows VM 内存实验 runbook**，不含任何包体积/启动/内存数字。A7 的 Electron 打包基线数字实际记录在 [2026-11-11-desktop-packaging-probe.md](./2026-11-11-desktop-packaging-probe.md)（§A7 packaged results），本文按该文件对照，并在 §6 把"#605 runbook 无基线数字"记为对照来源缺口。

---

## 0. 结论摘要

| 结论 | 数值 |
| --- | --- |
| macOS arm64 Unpacked `.app`（含 `resources/host/`） | **238.07 MiB**（`249,635,183` B，1772 文件；`du` 分配 242.19 MiB） |
| 其中 `Contents/Resources/host/` | **182.87 MiB**（`191,756,612` B，1762 文件） |
| 其中 NSH 壳层（Unpacked − host） | **55.20 MiB**（`57,878,571` B） |
| macOS DMG（内含 ad-hoc 签名 app；DMG 本身未签名、未公证） | **83.58 MiB**（`87,643,549` B） |
| 冷启（LaunchServices 新实例 → 首个窗口，n=7） | **327.3 ms**（中位数，范围 290.3–429.1 ms） |
| UI 常驻 RSS（首窗后 30 s，Host 未运行） | **117.66 MiB**（`120,480` KiB） |
| 长会话 RSS（20 min 09 s、60 次布局重排后） | **111.31 MiB**（`113,984` KiB，未增长） |
| 打包 Host 冷启（spawn → `state: running`，n=5） | **1,047.3 ms**（中位数，范围 937.4–1393.7 ms） |
| 打包 Host RSS（running 后 60 s，n=3） | **283.73 MiB**（中位数 `290,544` KiB，范围 248.0–297.2 MiB） |
| 对照 A7 Electron macOS Unpacked（432.6 MiB） | **−194.5 MiB（−45.0%）** |
| 对照 A7 Electron macOS DMG（166.7 MiB） | **−83.1 MiB（−49.9%）** |
| 壳层对照（A7 Electron 壳层 ≈259.9 MiB → NSH 55.20 MiB） | **−204.7 MiB（−78.8%）** |
| Host 目录对照（A7 172.7 MiB → NSH 182.87 MiB） | **+10.2 MiB** |
| Windows / Linux | **未测（显式 gap，见 §6）** |

未测项一律留 gap 行，没有估算值。两台已连接的 Windows 机器在当前状态下都**无法链接任何 Rust 二进制**（`link.exe` not found），因此三端基线目前只有 macOS 腿是实测的。

---

## 1. 环境与方法

### 1.1 机器与工具链

| 维度 | 值 |
| --- | --- |
| 机器 | MacBook Pro（`hw.model=Mac15,9`），Apple Silicon arm64，64 GiB RAM |
| OS | macOS 26.5（`sw_vers`） |
| NSH CLI | `nsh 0.6.0 (2964346 nightly 2026-11-24)`，SHA-256 `1140cd856d17977cf02be89cac66bcee0306aecc1f30e9ab4aa3fdb98f24a757` |
| NSH pin | `examples/desktop-bot-app/scripts/nsh-pin.json`（commit `2964346c285f57004f2531fb768cc9840b8d7ff5`，`nightly` 2026-11-24） |
| SEA Node | 官方 Node **v24.18.0**（`SEA_NODE`，SHA-256 `ee6fb0e015284d83a91e8ec5213f43a157f8a392b58555301682892ba928c04a`） |
| 脚本 Node / Bun | `node v24.22.1` / `bun 1.4.3` |
| Go | `go1.27.1 darwin/arm64`（构建 `build:agent-memory-helper`） |
| Rust | `rustc 1.98.1`（Homebrew，与 adapter `rust-toolchain.toml` 通道 `1.98.1` 一致） |

pin 的 `nightly` 归档已滚动：`ensure` 期望 `7a981424b4f64b5185281a03d8103f643b983ce376900bd8e4a96426108729ac`，本次下载得到 `e0f693534925e8dcc92eb843ccd2010cfe096217055752c2a57ffe9acf644511`（与 `.github/workflows/ci.yml` 的 "Pinned nightly NSH archive unavailable or moved" 回落路径同因）。因此本次用 **commit `2964346` 的 from-source 构建**（`BYOK_NSH_BIN`），其版本串经 `assertNshVersion` 校验通过（`nsh 0.6.0 (2964346 nightly 2026-11-24)`）。

homebrew 的 `node@24`（24.22.1）**没有 SEA fuse**，`bundle-host` 会直接拒绝；必须用官方 Node 作为 `SEA_NODE`，这是 Host 体积与启动数据的实际决定因素，记录在此以便复现。

### 1.2 测量方法（每个指标一句可复现的口径）

- **体积**：`.app` 用 `find -type f -exec stat -f%z` 求表观字节总和（同时给 `du -sk` 分配值）；MiB = `2^20` 字节。安装器取产物文件字节数。
- **冷启**：LaunchServices 每次创建**新实例**（`NSWorkspace.openApplication` + `createsNewApplicationInstance`，`activates=false`），从调用起以 5 ms 间隔轮询 window server（`CGWindowListCopyWindowInfo`），直到该 pid 出现 layer 0、且 ≥200×200 点的窗口；每次运行结束前终止该实例并等待退出，避免复用已运行进程。文件缓存是热的，进程是冷的 —— 这是"冷进程启动"，不是冷机启动。取 n=7 的中位数。
- **常驻内存**：首窗出现后静置 30 s，用 `ps -o rss=` 读取该 app 进程及其后代（本次无子进程）的 RSS 合计。
- **长会话内存**：同一实例连续运行 20 min 09 s，期间每 20 s 通过 System Events 交替把窗口尺寸设为 `1000x700` / `1200x832`（**60 次布局重排**，无键鼠输入、无网络、无模型调用），结束时读同一口径 RSS。
- **打包 Host**：直接 spawn `Contents/Resources/host/host`（进程内与 app 相同：无参数、管道 stdio），写入 `{"id":1,"method":"hello","params":{"bridgeVersion":6}}`，计时到 stdout 出现 `"state":"running"`；RSS 在 running 后 10 s / 60 s 采样。

---

## 2. macOS arm64 打包结果

| 步骤 | 命令摘要 | 结果 |
| --- | --- | --- |
| SDK 构建 | `bun ci` + `bun run build` | `exit 0` |
| Agent memory helper | `bun run --filter @byok-sdk/client build:agent-memory-helper` | `exit 0`（darwin-arm64 / darwin-x64 / win32-x64 三份 helper 字节一致校验通过） |
| 打包 | `BYOK_NSH_BIN=<2964346> SEA_NODE=<node v24.18.0> node examples/desktop-bot-app/scripts/nsh.mjs package --out /tmp/nsh-p4-macos-1795961621` | `exit 0`（冷 cargo：adapter `2m 12s`、release runner `3m 33s`、shell package `1.0s`，整条 `6m 00s`；二次运行 adapter `744ms`、runner `1.0s`） |
| 签名 | 无 `--sign` | `.app` 与 `Contents/Resources/host/host` 均 `Signature=adhoc`（`flags=0x2(adhoc)`）；DMG 为 UDIF read-only zlib（压缩比 0.335），未签名/未公证 |

### 2.1 组成（实测）

| 组成 | 字节 | MiB | 文件数 |
| --- | --- | --- | --- |
| **`.app` 表观合计** | `249,635,183` | **238.07** | 1772 |
| `.app`（`du` 分配） | `253,952,000` | 242.19 | — |
| `Contents/MacOS/BYOKBots`（NSH release runner） | `51,713,376` | 49.32 | 1 |
| `Contents/Resources/nsh/`（bundle + capabilities + assets） | `608,897` | 0.58 | 5 |
| `Contents/Resources/host/` | `191,756,612` | **182.87** | 1762 |
| ↳ `host/host`（Node SEA） | `152,976,928` | 145.89 | 1 |
| ↳ `host/pi/`（Pi runtime 资产） | `31,254,248` | 29.81 | — |
| ↳ `host/native/`（memory helper 等） | `7,525,436` | 7.18 | — |
| `Contents/Resources/THIRD_PARTY_NOTICES.txt` | `4,676,719` | 4.46 | 1 |
| `Contents/Resources/AppIcon.icns` | `261,157` | 0.25 | 1 |
| `Contents/Info.plist` | `1,094` | 0.00 | 1 |
| `Contents/_CodeSignature/CodeResources`（ad-hoc 签名清单） | `617,328` | 0.59 | 1 |
| **安装器 `BYOK Bots.dmg`** | `87,643,549` | **83.58** | — |

壳层合计 = Unpacked − host = **55.20 MiB**（`57,878,571` B）；其中 runner + `Resources/nsh` + notices + icon + plist 为 54.61 MiB（`57,261,243` B），剩余 0.59 MiB 是 ad-hoc 签名清单。Host 占整包 **76.8%**。

`Contents/Resources/nsh/capabilities.json` 与 `capabilities.expected.json` 逐字节一致（`process.execute: []`、`network.hosts: []`、`fs.*: []`，仅 `application` 与 `openUrl{https}`），即 ADR-052 D2 的声明能力在真实产物中生效。首次运行 Host 后 `.app` 字节数与文件数不变（`249,635,183` B / 1772 文件），打包产物不会被运行时改写。

---

## 3. macOS arm64 运行指标

### 3.1 冷启（n=7，LaunchServices 新实例 → 首个窗口）

| # | 1 | 2 | 3 | 4 | 5 | 6 | 7 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| ms | 327.3 | 429.1 | 421.0 | 304.1 | 290.3 | 382.7 | 297.0 |

排序后：290.3 / 297.0 / 304.1 / **327.3** / 382.7 / 421.0 / 429.1。**中位数 327.3 ms**，范围 290.3–429.1 ms。首窗即 Keys 屏（`BYOK Bots — Keys`）。

### 3.2 常驻与长会话内存（UI 进程，Host 未运行）

| 采样点 | RSS |
| --- | --- |
| 首窗后 30 s（静置） | `120,480` KiB = **117.66 MiB** |
| 20 min 09 s / 60 次布局重排后 | `113,984` KiB = **111.31 MiB** |
| 进程数 | 1（无子进程；Host 未运行） |

20 分钟布局驱动会话没有出现内存增长（终值低于 30 s 采样值），全程无崩溃、窗口重排 60/60 成功。

### 3.3 打包 Host（`Contents/Resources/host/host`）单独测量

| 指标 | 值 |
| --- | --- |
| 冷启 spawn → `state: running`（n=5） | 1393.7 / 1121.8 / 1022.5 / 937.4 / 1047.3 ms，**中位数 1,047.3 ms**；另 3 次为 1347 / 1144 / 971 ms，与之一致 |
| RSS @ running + 10 s（n=3） | 307,536 / 305,824 / 298,880 KiB，中位数 298.7 MiB |
| RSS @ running + 60 s（n=3） | 253,952 / 304,384 / 290,544 KiB，**中位数 283.73 MiB**（范围 248.0–297.2 MiB） |
| 子进程 | 0（Pi runtime 与 helper 在 host 进程内） |

Host 的 RSS 在 running 后仍会回落（10 s → 60 s 最多降 52 MiB），因此稳态值取 60 s 点；同一口径的方差仍有 ±25 MiB，不要用单次读数做回归判断。

### 3.4 整树内存（Host 运行中）——**未测**

见 §4 与 §6。若只做算术求和：UI `111.31 MiB` + Host `283.73 MiB` = **395.0 MiB**，但这是两个**分别测量**的进程的加总，不是一次整树采样，不作为指标引用。

---

## 4. 打包产物的运行时状态（本机实测，影响指标口径）

- 打包后的 app 在首次启动后稳定显示：侧栏 `🔴 Offline` / `Host stopped: The operation failed.`；同一屏的 Keys 视图报 `Refused — The operation failed.`。因此 §3.2 的 UI RSS 是 **Host 未运行**状态下的数字。
- 同一 `.app` 里的 `Contents/Resources/host/host` **可以**在相同 spawn 形状下（无参数、管道 stdio、同一份 bundle 内路径）正常握手并进入 `state: running`（§3.3，8/8 次成功），stdout 顺序为 `hello` → `state: starting` → `state: running`。
- 结论：**包内 Host 资产是可用且可启动的，失败发生在 app 侧 supervisor 启动路径**。本 lane 是 docs-only 写权限，未定位该失败的产品面根因（候选方向：未配对设备凭据 / ad-hoc 签名下的密钥链访问 / supervisor 前置门），不在本文给出未经证实的归因。
- 影响：验收 P4 的"整树内存"与"app 冷启到 Host running"两个数值需要该启动失败先被解释或修复（或在一台已配对凭据的机器上复测），本文把它们列为 gap。

---

## 5. 与 A7 Electron、PoC 壳层的对照

A7 列取自 [2026-11-11-desktop-packaging-probe.md](./2026-11-11-desktop-packaging-probe.md)（run 43081239021，head `9f4e79225`，GitHub `desktop` lane）；PoC 列取自 [2026-11-24-nsh-mixed-poc-evidence.md](./2026-11-24-nsh-mixed-poc-evidence.md)（壳层-only 探针，**不含 `resources/host/`**）。

| 指标 | A7 Electron | NSH Mixed PoC（壳层-only） | **本次 NSH Mixed（含 Host）** | 判定 |
| --- | --- | --- | --- | --- |
| macOS arm64 Unpacked | 432.6 MiB | 53 MiB（`.app`，无 Host） | **238.07 MiB** | 实测，−45.0% vs A7 |
| macOS `resources/host` | 172.7 MiB | 无 | **182.87 MiB** | 实测，+10.2 MiB vs A7 |
| macOS 壳层（Unpacked − host） | 259.9 MiB | 53 MiB | **55.20 MiB** | 实测，−204.7 MiB（−78.8%） |
| macOS 安装器 | DMG 166.7 MiB / ZIP 161.9 MiB | 无 | **DMG 83.58 MiB** | 实测，−83.1 MiB（−49.9%）；无 ZIP 目标 |
| macOS 冷启 | 未记录 | 未记录 | **327.3 ms**（n=7） | 仅 NSH 有值 |
| macOS 常驻内存 | 未记录 | 未记录 | **117.66 MiB**（UI，Host 未运行） | 仅 NSH 有值；对照为 gap |
| macOS 长会话内存 | 未记录 | 未记录 | **111.31 MiB**（20 min，60 次重排） | 仅 NSH 有值；对照为 gap |
| Windows x64 Unpacked / host / installer | 502.9 / 144.0 / NSIS 150.4 MiB | 64.85 MiB 目录 + 24.91 MiB zip（壳层-only） | **未测** | gap（§6） |
| Linux x64 Unpacked / host / installer | 447.5 / 171.4 / AppImage 173.8、deb 137.3 MiB | 无 | **未测** | gap（§6） |

读法：

1. **体积目标达成**：把 `resources/host/` 计入后 macOS 整包仍从 432.6 MiB 降到 238.07 MiB，DMG 从 166.7 MiB 降到 83.58 MiB；降幅几乎全部来自替换 Electron 壳层（−204.7 MiB，−78.8%），PoC 的壳层数字（53 MiB）与真实产物壳层（55.20 MiB）相差约 2 MiB，PoC 结论在真实包上成立。
2. **瓶颈已从壳层转移到 Host**：Host 现在占整包 76.8%，且比 A7 的 Host 目录还大 10.2 MiB（Pi runtime 资产 29.81 MiB 是主要新增项）；后续体积收敛应从这里入手，而不是继续压壳层。
3. **内存对照仍是空白**：仓库里没有任何 A7 Electron 打包产物的冷启/内存基线（#605 的 runbook 只覆盖 VM 内内存实验），所以内存只能给 NSH 单边数字，不能宣称"比 Electron 省/费"。
4. **Host 内存显著高于壳层**：Host 稳态 ~283.7 MiB vs UI 111.3 MiB；若要给 P4 一个产品侧内存预算，Host 是唯一有意义的对象。

---

## 6. Gap 清单（显式，不估算）

| 平台 / 指标 | 状态 | 原因（已核实） |
| --- | --- | --- |
| Windows x64：全部指标 | 未测 | `hc machine ls` 的两台 Windows 均不具备打包条件：`win-ci` 有 `rustc 1.100.0` 但**没有任何 MSVC 链接器**（实测 `rustc` 最小程序报 `linker 'link.exe' not found`；`vswhere.exe` 不存在）；`win2` 无 Rust 工具链。两台都无 Inno Setup（`ISCC.exe` 不存在，而 `scripts/package/nsh-package.mjs` 的 Windows 腿强制要求它产出 installer）、无 Go（无法生成 `win32-x64` memory helper）。nsh CLI 也不在 PATH 上，且 pin 的 `nightly` 归档已滚动（macOS 腿复现了同一 hash 失配），Windows 侧的 from-source 回落同样需要 MSVC。 |
| Linux x64：全部指标 | 未测 | `hc machine ls` 无任何 Linux 节点（仅 macOS + 2 台 Windows）；`packageLayout`/`TARGETS` 按 `process.platform` 分派，Linux 包必须在 Linux 上构建；且 Linux 腿在装配前 `assert` 要求 `--runtime-file` + `--runtime-notice`（一颗经评审的 AppImage Type 2 runtime），本环境没有该资产，也不应在 docs-only lane 里临时引入未经评审的 runtime。仓库 CI 也没有可下载的 NSH 包产物：`desktop` job 打包的是 Electron 包（`scripts/package/build.mjs`），NSH job 只做 check/build/verify/test。 |
| macOS：整树内存（Host 运行中） | 未测 | 打包 app 在本机 Host 起不来（`Host stopped: The operation failed.`），见 §4；无法在同一 app 树内采样。 |
| macOS：app 冷启到 Host running | 未测 | 同上。 |
| A7 Electron 冷启 / 常驻 / 长会话内存 | 上游无记录 | `2026-11-11-desktop-packaging-probe.md` 与 `2026-11-10-605-a7-harness.md` 都没有打包产物的启动时间或 RSS 数字；不做估算，故内存对照为 gap。 |
| Developer ID 签名 / 公证 / 装机包体验 | 越界未测 | 本 lane 限定 unsigned / ad-hoc，且无证书与公证凭据。 |

---

## 7. 对 P4 的含义

- 体积门禁（§0）在 macOS 腿已有可复现实测，且真实产物优于 PoC 预期；**Windows / Linux 腿仍是本 milestone 的开放风险**，需要一台具备 MSVC + Inno Setup + Go 的 Windows 机器和一台 Linux 机器（含已评审 AppImage runtime）才能补齐同一张表。
- 内存门禁目前只能单边给值，且核心对象是 Host：`Host 稳态 ~283.7 MiB`、`UI ~112–118 MiB`、冷启 `Host ~1.0 s`、`UI ~0.33 s`。若 P4 需要"相对 Electron 的内存结论"，必须先为 A7 产物补一次同口径采样，而不是拿壳层数据外推。
- 打包产物的 Host 启动失败（§4）与本文的体积/内存口径直接相关：它一旦修好，"整树内存"这一行才能真正落地；当前把它记成 gap 而不是给出拼装值。

---

## 8. 复现命令

```bash
# 1) 构建 SDK 与 memory helper（Go 必需）
bun ci && bun run build
bun run --filter @byok-sdk/client build:agent-memory-helper

# 2) 取 pinned NSH CLI（nightly 归档已滚动时）：BYOK_NSH_BIN 指向 commit 2964346 的构建
export BYOK_NSH_BIN=/path/to/nsh-2964346/bin/nsh
export SEA_NODE=/path/to/official-node-24/bin/node   # 官方 Node，需含 SEA fuse

# 3) 打包（输出目录由脚本创建，已存在则拒绝）
node examples/desktop-bot-app/scripts/nsh.mjs package --out /tmp/nsh-p4-macos-<ts>

# 4) 体积
find "/tmp/nsh-p4-macos-<ts>/BYOK Bots.app" -type f -exec stat -f%z {} + | awk '{s+=$1} END {print s" bytes"}'
du -sk "/tmp/nsh-p4-macos-<ts>/BYOK Bots.app"
stat -f%z "/tmp/nsh-p4-macos-<ts>/BYOK Bots.dmg"
```

冷启、RSS、长会话与 Host 握手由仓库外的临时脚手架完成（约 40 行 Swift 的 `CGWindowListCopyWindowInfo` 轮询器 + 两个 Node 探针：`hello{bridgeVersion:6}` → 等 `"state":"running"`、`ps -o rss=` 采样）。脚手架未入库；口径与采样点已在 §1.2、§3 逐项写清，可按其复现。
