# NSH Mixed 桌面三端打包基线（Gate P4，含 `resources/host/`）

- **测量日期** 2026-11-30（原始基线见 [PR #2605](https://github.com/Ancienttwo/byok-sdk/pull/2605)）
- **本机重打包基线** [`c6c6331e62ba7283cbb02715c948755eaf7d9e2f`](https://github.com/Ancienttwo/byok-sdk/tree/c6c6331e62ba7283cbb02715c948755eaf7d9e2f)（已包含 Host 启动修复 [#2609](https://github.com/Ancienttwo/byok-sdk/pull/2609)）
- **Tracking** Parent [#2457](https://github.com/Ancienttwo/byok-sdk/issues/2457)，本任务 [#2462](https://github.com/Ancienttwo/byok-sdk/issues/2462)（Lane 3b follow-up）
- **前置证据**:
  - [NSH Mixed PoC 运行时证据](./2026-11-24-nsh-mixed-poc-evidence.md)（壳层-only 体积，不含 `resources/host/`）
  - [桌面打包探测（A7 Electron 基线）](./2026-11-11-desktop-packaging-probe.md)（Electron Unpacked / `resources/host` / installer 实测）
  - [Desktop Native UI Feasibility](./2026-11-23-desktop-native-ui-nsh-feasibility.md)
  - [ADR-052](../adr/ADR-0052-desktop-native-ui-nsh-mixed.md)（D2 能力清单）
- **测量隔离** 本机脚手架、状态目录与打包产物均位于 `/tmp/byok-2462-3b2/`。Host 在临时 Keychain 中与内嵌回环服务自行配对。测量期间未读取现有登录 Keychain 的凭据、未配置提供商密钥、未调用付费 API、未上传包产物。

> 说明：任务书写作"对照 `docs/researches/2026-11-10-605-a7-harness.md`"，但该文件是 #605 A7 的 **Windows VM 内存实验 runbook**，不含任何包体积/启动/内存数字。A7 的 Electron 打包基线数字实际记录在 [2026-11-11-desktop-packaging-probe.md](./2026-11-11-desktop-packaging-probe.md)（§A7 packaged results），本文按该文件对照，并在 §6 把"#605 runbook 无基线数字"记为对照来源缺口。

---

## 0. 结论摘要

| 结论 | 数值 |
| --- | --- |
| 本机 macOS arm64 unpacked `.app` / Host / DMG | **238.12 / 182.92 / 83.60 MiB**（DMG 已经 smoke ad-hoc 签名，见 §2.1） |
| macOS 冷启至首窗（两组各 n=7） | **270.9 ms / 277.2 ms**（各组中位数，见 §3.1） |
| macOS 首窗后 30 s 整树 RSS | **231.58 MiB**（已确认，n=1）。另有 **316.19 MiB**（n=1，采样时的窗口与 Host 状态待证），四次读数均列于 §3.2。 |
| macOS 长会话整树 RSS | 未测。两轮中断，第三次止于计时前检查（§6）。 |
| A7 Electron macOS → 本机 NSH Mixed | unpacked **−45.0%**，DMG **−49.8%**（§5） |
| CI 三端包体积（unpacked / Host / 安装器） | Linux **248.34 / 182.31 / 55.50（deb）、69.32（AppImage） MiB**，macOS **239.65 / 184.45 / 84.10 MiB**，Windows **209.41 / 155.70 / 47.00 MiB**（精确字节见 §2.2） |
| Windows / Linux 运行指标 | 未测（§6） |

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
| 脚本 Node / Bun | `node v24.22.1` / `bun 1.4.3`（本机版本，仓库分别固定 24.22.3 / 1.4.4） |
| Go | 本机 `go1.27.1 darwin/arm64`，memory helper 构建固定 `go1.26.5` |
| Rust | `rustc 1.98.1`（Homebrew，与 adapter `rust-toolchain.toml` 通道 `1.98.1` 一致） |

最初的 macOS `nightly` 归档已滚动，旧基线记录了 SHA-256 不匹配。本次通过 `BYOK_NSH_BIN` 复用原基线从固定 commit `2964346` 构建的 CLI，版本检查通过。CI 在归档不可用时从同一 commit 构建。

homebrew 的 `node@24`（24.22.1）**没有 SEA fuse**，`bundle-host` 会直接拒绝；必须用官方 Node 作为 `SEA_NODE`，这是 Host 体积与启动数据的实际决定因素，记录在此以便复现。

### 1.2 测量方法（每个指标一句可复现的口径）

- **体积** `.app` 用 `find -type f -exec stat -f%z` 求常规文件的表观字节总和，同时用 `du -sk` 记录磁盘分配量。CI smoke 对 unpacked app 与 Host 递归累加常规文件字节，跳过符号链接和目录元数据。安装器取 smoke 验证结束时的文件字节数。MiB = `2^20` 字节。
- **冷启** LaunchServices 每次创建新实例（`NSWorkspace.openApplication`，`createsNewApplicationInstance=true`，`activates=false`）。从调用起以 5 ms 间隔查询 `CGWindowListCopyWindowInfo`，以该 PID 出现首个 layer-0、至少 200×200 pt 的屏幕窗口为终点。每次等待该实例退出后再启动下一次。文件缓存已预热，测试状态已初始化。两组各取 7 次的中位数。
- **常驻内存** 首窗出现后静置 30 s，用 `ps -axo pid=,ppid=,rss=,comm=` 读取 app 与全部后代的 RSS 合计。样本纳入已确认基线的条件是采样期间无睡眠、采样时窗口在屏幕上且包内 Host 处于运行状态。
- **长会话内存** 同一实例完成首窗后 30 s 的空闲采样后，每隔约 20 s 由 System Events 交替把窗口设为 `1000×700` 和 `1200×832`，共 60 次。结束时用同一口径采样，期间无 Bot 任务或模型调用。
- **历史独立 Host 探针** 原基线直接启动 `Contents/Resources/host/host`（无参数，管道 stdio），发送 `hello{bridgeVersion:6}`，计时到 stdout 出现 `"state":"running"`。在 running 后 10 s / 60 s 采样 RSS。

---

## 2. 打包结果

### 2.1 本机 macOS arm64

| 步骤 | 命令摘要 | 结果 |
| --- | --- | --- |
| SDK 构建 | `bun ci` + `bun run build` | `exit 0` |
| Agent memory helper | `bun run --filter @byok-sdk/client build:agent-memory-helper` | `exit 0`（darwin-arm64 / darwin-x64 / win32-x64 三份 helper 字节一致校验通过） |
| 打包 | `BYOK_NSH_BIN=<2964346> SEA_NODE=<node v24.18.0> node examples/desktop-bot-app/scripts/nsh.mjs package --out /tmp/byok-2462-3b2/package` | `exit 0` |
| 签名与验证 | 打包时省略 `--sign`，随后运行 `nsh-package-smoke.mjs` | app、Host 与 smoke 签过的 DMG 均为 ad-hoc。Smoke 校验了 DMG 校验和及挂载后的 app 签名。 |

| 组成 | 字节 | MiB | 文件数 |
| --- | ---: | ---: | ---: |
| **`.app` 表观合计** | `249,686,372` | **238.12** | 1772 |
| `.app`（`du` 分配） | `254,001,152` | 242.23 | — |
| `Contents/MacOS/BYOKBots`（NSH release runner） | `51,714,144` | 49.32 | 1 |
| `Contents/Resources/nsh/`（bundle + capabilities + assets） | `610,070` | 0.58 | 5 |
| `Contents/Resources/host/` | `191,805,860` | **182.92** | 1762 |
| ↳ `host/host`（Node SEA） | `153,026,176` | 145.94 | 1 |
| ↳ `host/pi/`（Pi runtime 资产） | `31,254,248` | 29.81 | 1758 |
| ↳ `host/native/`（memory helper 等） | `7,525,436` | 7.18 | 3 |
| `Contents/Resources/THIRD_PARTY_NOTICES.txt` | `4,676,719` | 4.46 | 1 |
| `Contents/Resources/AppIcon.icns` | `261,157` | 0.25 | 1 |
| `Contents/Info.plist` | `1,094` | 0.00 | 1 |
| `Contents/_CodeSignature/CodeResources`（ad-hoc 签名清单） | `617,328` | 0.59 | 1 |
| **`BYOK Bots.dmg`（smoke 签名后）** | `87,661,019` | **83.60** | — |

壳层合计为 **55.20 MiB**（`57,880,512` B）。Host 占整包 **76.8%**。用 `cmp` 确认包内 `Contents/Resources/nsh/capabilities.json` 与仓库的 `nsh-app/capabilities.expected.json` 字节一致（`process.execute: []`、`network.hosts: []`、`fs.*: []`，仅 `application` 与 `openUrl{https}`）。

### 2.2 PR #2618 的三端 CI 实测

数据来自 PR 的 [CI run 46351183168](https://github.com/Ancienttwo/byok-sdk/actions/runs/46351183168)，head `58ae3300f`（加入体积输出的提交）。三个 `desktop app` job 的 NSH smoke 均通过。表内为精确字节，括号内为 MiB。Windows 安装器用 CI 临时证书签名，macOS DMG 由 smoke 作 ad-hoc 签名。CI 包产物保留在 runner 上。

| 平台 | Unpacked app | `resources/host/` | 安装器 | 日志 |
| --- | ---: | ---: | --- | --- |
| Linux x64 | `260,399,314`（248.34） | `191,165,352`（182.31） | deb `58,193,102`（55.50），AppImage `72,684,304`（69.32） | [ubuntu-latest](https://github.com/Ancienttwo/byok-sdk/actions/runs/46351183168/job/141624921303) |
| macOS arm64 | `251,295,287`（239.65） | `193,410,404`（184.45） | DMG `88,188,002`（84.10） | [macos-latest](https://github.com/Ancienttwo/byok-sdk/actions/runs/46351183168/job/141624921315) |
| Windows x64 | `219,578,645`（209.41） | `163,267,026`（155.70） | Inno `.exe` `49,283,352`（47.00） | [windows-latest](https://github.com/Ancienttwo/byok-sdk/actions/runs/46351183168/job/141624921348) |

---

## 3. macOS arm64 运行指标

### 3.1 冷启（LaunchServices 新实例 → 首个窗口）

| 组别 | 7 次首窗耗时（ms，按采集顺序） | 中位数（ms） | 范围（ms） |
| --- | --- | ---: | ---: |
| `cold.log`，息屏前完成于 `12:09:12 +08:00` | 299.5 / 270.9 / 251.6 / 294.8 / 281.2 / 246.0 / 267.9 | **270.9** | 246.0–299.5 |
| `cold-rerun.log`，唤醒后完成于 `13:27:18 +08:00` | 331.3 / 240.1 / 206.1 / 410.5 / 255.3 / 277.2 / 282.7 | **277.2** | 206.1–410.5 |

两组各记录了 7 个首窗。另外四次启动用于采集 §3.2 的 RSS，首窗耗时单列如下。

| 会话日志 | 首窗耗时（ms） |
| --- | ---: |
| `session.log` | 319.0 |
| `session-rerun.log` | 252.0 |
| `idle-verified.log` | 679.7 |
| `idle-active.log` | 642.4 |

### 3.2 首窗后 30 s 的常驻内存

四个样本均在进程树中记录到包内 Host，进程树各含 UI 和 Host 两个进程。下表时间均为 `+08:00`。

| 日志 / 采样时间 | UI RSS（KiB） | Host RSS（KiB） | 整树 RSS（KiB / MiB） | 采样时窗口与 Host 状态 | 样本判定 |
| --- | ---: | ---: | ---: | --- | --- |
| `session.log` / `12:09:45` | `96,304` | `140,832` | `237,136` / **231.58** | 同时刻的窗口记录确认窗口在屏幕上，侧栏显示 `Host running`。采样在 `12:27:22` 息屏前完成。 | 纳入已确认基线 |
| `session-rerun.log` / `13:27:51` | `117,040` | `206,736` | `323,776` / **316.19** | 已从睡眠唤醒，随后 6 次窗口重排成功。30 s 时的窗口可见性与侧栏状态未记录。 | 保留读数，未纳入已确认基线 |
| `idle-verified.log` / `13:41:07` | `114,560` | `209,680` | `324,240` / **316.64** | WindowServer 未找到匹配的屏幕窗口，侧栏状态未记录。 | 不纳入，未通过窗口检查 |
| `idle-active.log` / `13:42:42` | `119,248` | `270,336` | `389,584` / **380.45** | WindowServer 未找到匹配的屏幕窗口，侧栏状态未记录。 | 不纳入，未通过窗口检查 |

`13:27:51` 的探针在找到屏幕窗口时会向同一路径写入窗口截图。该文件的修改时间仍为 `12:09:45`，该次日志的 `Host status` 也为空。后续调整只能确认调整时窗口可用。长会话结果见 §6。

### 3.3 原基线的独立 Host 探针（`Contents/Resources/host/host`）

这些读数采自 `26f90d5ec` 的包内 Host，采用 §1.2 的独立握手口径。整树采样见 §3.2。

| 指标 | 值 |
| --- | --- |
| 冷启 spawn → `state: running`（n=5） | 1393.7 / 1121.8 / 1022.5 / 937.4 / 1047.3 ms，**中位数 1,047.3 ms**；另 3 次为 1347 / 1144 / 971 ms，与之一致 |
| RSS @ running + 10 s（n=3） | 307,536 / 305,824 / 298,880 KiB，中位数 298.7 MiB |
| RSS @ running + 60 s（n=3） | 253,952 / 304,384 / 290,544 KiB，**中位数 283.73 MiB**（范围 248.0–297.2 MiB） |
| 子进程 | 0（Pi runtime 与 helper 在 host 进程内） |

独立 Host 的 60 s 读数仍跨约 49 MiB。

---

## 4. 打包产物的运行时状态

[#2609](https://github.com/Ancienttwo/byok-sdk/pull/2609) 修复了 app 向 `ByokShell.start()` 传入构建版本的路径。本机重打包后，首窗为 Keys，侧栏显示 `Running (0 active)` 和 `Host running`。进程树中的 Host 来自本次 `.app` 的 `Contents/Resources/host/host`。

---

## 5. 与 A7 Electron、PoC 壳层的对照

A7 列取自 [2026-11-11-desktop-packaging-probe.md](./2026-11-11-desktop-packaging-probe.md)（run 43081239021，head `9f4e79225`，GitHub `desktop` lane）；PoC 列取自 [2026-11-24-nsh-mixed-poc-evidence.md](./2026-11-24-nsh-mixed-poc-evidence.md)（壳层-only 探针，**不含 `resources/host/`**）。

| 指标 | A7 Electron | NSH Mixed PoC（壳层-only） | **本次 NSH Mixed（含 Host）** | 判定 |
| --- | --- | --- | --- | --- |
| macOS arm64 unpacked | 432.6 MiB | 53 MiB（`.app`，无 Host） | **238.12 MiB** | −45.0% vs A7 |
| macOS `resources/host` | 172.7 MiB | 无 | **182.92 MiB** | +10.2 MiB vs A7 |
| macOS 壳层（unpacked − Host） | 259.9 MiB | 53 MiB | **55.20 MiB** | −204.7 MiB（−78.8%） |
| macOS 安装器 | DMG 166.7 MiB / ZIP 161.9 MiB | 无 | **DMG 83.60 MiB** | −83.1 MiB（−49.8%） |
| macOS 冷启至首窗 | 未记录 | 未记录 | **270.9 / 277.2 ms**（两组中位数，各 n=7） | 仅 NSH 有值 |
| macOS 常驻 RSS | 未记录 | 未记录 | **231.58 MiB**（已确认，n=1），**316.19 MiB**（n=1，采样时的窗口与 Host 状态待证） | 样本明细见 §3.2，对照缺口见 §6 |
| macOS 长会话 RSS | 未记录 | 未记录 | **未测** | 两轮中断，第三次止于计时前检查（§6） |
| Windows x64 unpacked / Host / installer | 502.9 / 144.0 / NSIS 150.4 MiB | 64.85 MiB 目录 + 24.91 MiB zip（壳层-only） | **209.41 / 155.70 / Inno 47.00 MiB** | CI（§2.2），A7 与 NSH 使用不同安装器格式 |
| Linux x64 unpacked / Host / installer | 447.5 / 171.4 / AppImage 173.8、deb 137.3 MiB | 无 | **248.34 / 182.31 / AppImage 69.32、deb 55.50 MiB** | CI（§2.2） |

macOS unpacked 降幅主要来自替换 Electron 壳层（−204.7 MiB），本机实包的壳层比 PoC 的 53 MiB 大约 2 MiB。Host 占整包 76.8%，比 A7 的 Host 目录大 10.2 MiB。A7 缺少打包产物的冷启与 RSS 读数，故表中只有 NSH 的运行实测。

---

## 6. Gap 清单（显式，不估算）

| 平台 / 指标 | 状态 | 原因（已核实） |
| --- | --- | --- |
| Windows x64：冷启 / 常驻 RSS / 长会话 RSS | 未测 | `desktop app (windows-latest)` 的 NSH smoke 校验签名并静默安装、卸载，未启动 NSH GUI。该 CI 采样没有可供计时和采样的交互式桌面会话。 |
| Linux x64：冷启 / 常驻 RSS / 长会话 RSS | 未测 | `desktop app (ubuntu-latest)` 的 NSH smoke 解包 `.deb` 和 AppImage，检查 launcher、Host 和桌面元数据。该无头步骤未启动 NSH 窗口。 |
| macOS：长会话整树 RSS（Host 运行中） | 未测 | 首轮在 `12:27:22 +08:00` 息屏后于第 53 次调整中断。第二轮在 `13:31:49 +08:00` 于第 7 次调整收到 System Events `Can't get window 1 … Invalid index (-1719)`。App 与 Host 持续存活，`caffeinate` 随探针退出。查找失败的原因未知。两轮部分读数均弃用。第三次止于计时前检查，计时与 60 次布局重排均未开始，计时阶段的查找失败及重试各 0 次。窗口记录见下。 |
| macOS：app 启动至侧栏 `Host running` 的耗时 | 未测 | 冷启探针以首窗为计时终点，侧栏状态在 RSS 采样时核对。 |
| A7 Electron 冷启 / 常驻 / 长会话内存 | 上游无记录 | `2026-11-11-desktop-packaging-probe.md` 与 `2026-11-10-605-a7-harness.md` 都没有打包产物的启动时间或 RSS 数字；不做估算，故内存对照为 gap。 |
| Developer ID 签名 / 公证 / 交互式安装体验 | 越界未测 | 本机 macOS 采用 ad-hoc 签名。CI 验证包结构，Windows 使用临时证书做静默安装。 |

第三次检查先确认 `Host running`。`13:48:08 +08:00` 的 `CGWindowList` 将 app 的 `1200×832` 窗口 `11983` 标为离屏，同时报告位于 `(9,187)` 的 `127×156` 窗口 `11988` 在屏幕上。此时 `IOConsoleLocked=No`，前台 app 为 Claude。约 `13:50` 读取到 `com.apple.WindowManager` 的 `GloballyEnabled=1`。该窗口记录与 Stage Manager 把窗口移入侧条的行为一致，具体归因尚未验证。

---

## 7. 对 P4 的含义

- CI 已覆盖三端包体积，包括 unpacked app、Host 和各安装器。本机 macOS 已测得首窗时间与 Host 运行时的空闲整树 RSS。macOS 长会话仍缺一轮连续采样，Windows 与 Linux 的运行指标仍需要有交互式桌面的环境。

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
package_out="$(mktemp -d)/package"
node examples/desktop-bot-app/scripts/nsh.mjs package --out "$package_out"

# 4) 执行打包 smoke 并记录字节数（DMG 作 ad-hoc 签名后测量）
#    打包 smoke 只查布局、签名、安装包和更新归档，不写凭证，本机可跑。
#    要写设备凭证的 Host/Pi smoke（nsh-package-host-smoke.mjs）只在 CI 的单独步骤跑（#2747）。
node examples/desktop-bot-app/scripts/package/nsh-package-smoke.mjs "$package_out"
du -sk "$package_out/BYOK Bots.app"
```

本机测量用额外的临时目录设置 LaunchServices 环境中的 `HOME` 与 `CFFIXED_USER_HOME`，并在该目录下建立独立的默认 Keychain。冷启、`ps` 进程树采样和 System Events 的 60 次窗口调整按 §1.2 执行。
