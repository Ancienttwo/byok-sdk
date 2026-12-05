---
schemaVersion: archcontext.adr/v1
title: 外部操作工具：浏览器、桌面控制与 Cloudflare 写操作只走 confirmable_action 卡片，由独立进程执行；工具不挂到模型运行时；connector 改为两段
status: accepted
decidedAt: 2026-12-04
appliesTo:
  - sdk-root
---

# ADR-058：外部操作工具

> **来源与追踪**：[#2709](https://github.com/Ancienttwo/byok-sdk/issues/2709)，总 issue [#2707](https://github.com/Ancienttwo/byok-sdk/issues/2707) 第 4 阶段（门禁 G4）。Worker 模板、触发配置和命中送达由 [#2710](https://github.com/Ancienttwo/byok-sdk/issues/2710) 的 ADR-059 决定，本 ADR 只定它们写到用户 Cloudflare 账号时走的路径和凭据。
> **承接**：[ADR-052](./ADR-052-desktop-native-ui-nsh-mixed.md)（禁止 WebView；Host 与 custody 是独立 OS 进程；凭据方案 A）、[ADR-057](./ADR-057-bot-threads.md)（线程、`threadStatus`）。[ADR-053](./ADR-053-chat-dynamic-widgets.md) D8 和 [ADR-056](./ADR-056-desktop-dynamic-reports.md) 的 `images: false` 不变。
> **评审输入**：2026-12-04 四席 council 对改版方案的共同意见：外部效果和凭据必须走 `confirmable_action` 与 custody；agent-browser 的 session 不是隔离；不得借 `readOnlyToolsets` 放行；Pi 忽略 `approveTools`；截图解码不能扩大 Shell 的解析面而不修订 ADR-052 D2。
> **状态说明**：`accepted`。Owner 于 2026-12-04 在项目对话中书面签核（「批准。」「其他按建议」，[决议记录](https://github.com/Ancienttwo/byok-sdk/pull/2718#issuecomment-7412075351)），范围是本文全文、§6 六项取舍，以及 D8 对 ADR-052 D2 的修订（已记入 ADR-052 修订一节）。D4 的 SDK 改动由 [#2720](https://github.com/Ancienttwo/byok-sdk/issues/2720) 跟进。`docs/spec.md`、K8 README 和 `docs/host-browser-desktop-toolsets.md` 的改动随第 4 阶段的 PR 落地。

## 1. 背景

改版让 Bot 能操作浏览器、操作桌面，并把监察部署到用户自己的 Cloudflare 账号。这三类动作都会改变应用以外的世界。今天的代码和文档有五处与这个目标冲突：

- **工具挂在模型运行时上，审批取决于运行时。** `docs/host-browser-desktop-toolsets.md` 教的是把 agent-browser、agent-desktop 作为任务工具集直接挂给模型。`approveTools` 只有声明了 `mcpToolApprovals` 的运行时才执行（今天只有 Codex，`docs/spec.md:2959-2966`）；Pi 忽略它，挂上整个服务器的全部工具（同文档「Choose the runtime and grant」，hosted qualification 实测）。逐次审批的 `auto` 模式在 Codex、Grok、dsh、agy 上会在 claim 前被拒（`docs/spec.md:5362-5375`）。所以「每次由 owner 确认」在这条路上没有一个跨运行时成立的权威。
- **桌面端把用户准入的工具集当作只读。** 桌面 Host 把 Settings › MCP 中「允许 Bot 使用」的工具集整体作为 K8 的 `readOnlyToolsets`（`examples/desktop-bot-app/src/host/k8/domain.ts:36`、`src/host/settings/domain.ts:140-145`）。用户在那里加上 agent-browser，它就以只读的名义挂给所有 Bot。K8 自己写明只读只能由 Host 的工具服务保证，外部效果要走 owner 确认的 connector（`docs/spec.md:5009-5018`）。
- **session 不是隔离。** agent-browser 的 `session` 和 `namespace` 可以被工具参数覆盖，浏览器 daemon 和 Chrome 在 MCP 进程退出后还活着（`docs/host-browser-desktop-toolsets.md:57`，调研 P1）。
- **connector 在 Host 的唯一 pass 里被同步等待。** K8 的 `pass()` 在 `exclusive` 链上依次 `await flushCards()`（`packages/bot-collaboration/src/host.ts:1311-1334`），`callCardsInLedger` 逐张卡片 `await call(card)`（`src/commit.ts:120-141`），默认超时 30 秒（`host.ts:307`）。今天的 connector 只发一条消息，所以没出过问题。一次浏览器操作要几十秒到几分钟，按今天的写法，这段时间里所有 Bot 的输入、drain 和送达都停住。
- **凭据没有可用的保管方。** 桌面 Host 不持有任何密钥（`src/host/keys/domain.ts:5`），密钥只经 Shell 写进一次性 custody 子进程（ADR-052 D2）。但 Cloudflare 部署和 Worker secret 写入需要有进程在发出 HTTPS 请求时拿着 token。

还有两个硬约束：桌面端不允许 WebView（ADR-052 D2，Owner 2026-11-24 签核），NSH 的 `fs.read` 能力为空（`nsh-app/capabilities.expected.json`），所以 Preview 不能嵌浏览器，也不能按路径读截图文件。

## 2. 决定

**D1. 一类动作，一条路径。**

- 本 ADR 管三类动作：浏览器（agent-browser + Chrome for Testing）、桌面控制（agent-desktop，D6 定备选）、写到用户 Cloudflare 账号的操作（部署、升级模板、写 Worker secret、提交和删除触发配置）。
- 三类动作只有一条路径：**模型提出 `confirmable_action` → owner 在卡片上确认 → K8 调 Host connector → connector 交给独立进程执行 → 结果作为 `action_result` Turn 回到原线程。**
- 这些工具**从不挂到模型运行时上**：不进任何 Bot 的 `requiredToolsets`、`readOnlyToolsets`，也不进 daemon 给任务注入的 `mcpToolsets`。只有 connector 的执行进程是它们的 MCP 客户端。
- 由此，审批的权威只有一个：K8 卡片的 `confirmed`。它和运行时无关，所以 Pi 忽略 `approveTools`、某些运行时拒绝 `auto`，都不再影响审批是否生效。
- 读也算动作。打开一个网址、截一张桌面图，都会带上 cookie 或暴露屏幕上的内容，所以没有「只读浏览」的豁免。
- `docs/host-browser-desktop-toolsets.md` 里「把 agent-browser、agent-desktop 作为任务工具集直接挂给模型」的配方在第 4 阶段删除，改写为本 ADR 的 connector 接法。调研报告（`docs/researches/2026-11-30-agent-browser-desktop-mcp.md`）作为证据保留。SDK 通用的 `mcpToolsets` 机制不变，它服务别的工具。

**D2. 一张卡片是一段封闭、有界的步骤。**

- 每个 `confirmable_action` 分支的 draft 是 Host 写的封闭 schema，模型只能在里面填值。卡片把 draft 逐项翻译成人话给 owner 看。owner 确认的就是将要执行的全部内容，执行进程不即兴发挥。
- `browser_run`：
  - `origins`：1–4 个 https origin，卡片醒目显示。导航、重定向、新标签页落到列表以外的 origin 时，当前步骤失败，整段停止。
  - `steps`：1–12 步，每步取封闭操作之一：`open { url }`、`click { ref }`、`fill { ref, text ≤ 500 }`、`press { key }`（枚举）、`select { ref, value }`、`scroll { direction }`、`wait { ms ≤ 10000 }`、`back`、`observe`（只观察，不操作）。
  - 没有 `eval`、session、namespace、profile、cookie、storage、上传、下载、标签页管理字段，也没有任意工具名。
- `desktop_run`：
  - `app`：目标应用（macOS 的 bundle id 或 Windows 的可执行文件名），卡片显示应用名和图标。
  - `steps`：1–12 步，封闭操作：`focus`、`click { ref }`、`type { text ≤ 500 }`、`press { chord }`（枚举）、`scroll { direction }`、`wait { ms ≤ 10000 }`、`observe`。
  - 没有启动任意命令、shell、文件或剪贴板操作。
- **卡片接着上一张卡片看到的页面做。** 两张卡片之间，浏览器和桌面会话保持存活（D5 的会话租约），所以模型在上一张卡片的 `action_result` 里看到的页面、表单和元素编号，下一张卡片还能用。
  - 每个草稿带必填的 `basedOn`：取自 Host 给的枚举，只有两个值：本 Bot 会话的最新观察 id，或 `fresh`。
  - `basedOn` 是观察 id 时，执行进程先核对会话还在、最新观察仍是这一个，不符就整张卡片以 `stale_observation` 失败，一步不做。
  - `basedOn` 是 `fresh` 时，第一步必须是 `open`（浏览器）或 `observe`（桌面），之前的编号一律不可用。
  - `ref` 只能取自 `basedOn` 那次观察，或本卡片内更早一步的观察。执行时找不到或已失效，当前步骤失败，整段停止，不猜。
  - 会话没了（租约到期、Host 重启、owner 关闭），Host 给的枚举里就只剩 `fresh`，模型要从头观察。
- Cloudflare 分支：`cloudflare_connect`、`cloudflare_upgrade_template`、`cloudflare_put_secret { name }`（`name` 取 Host 给的枚举，即 custody 里已有的数据密钥名，从不含值）、`cloudflare_rotate_inbox_key`、`cloudflare_disconnect`。触发配置的分支和 draft 由 ADR-059 定义，执行路径按本 ADR。
- 这些分支都在现有上限内：一个 offer 最多 16 个分支（`CONFIRMABLE_MAX`，`rules/schema.ts:45`），每个 draft 的上界不超过 16 KiB（`docs/spec.md:919-921`）。
- 每段步骤之后，模型从 `action_result` 里看到结果，再提下一张卡片。连续操作就是连续几张卡片，每张都由 owner 确认。这是有意的代价（§4）。

**D3. 授权、注入与线程。**

- 任何 Turn 都可以提出这些卡片，包括 routine、`bot_request` 和 Bot 自开线程的 Turn；确认永远是 owner 本人。K8 现有规则不变：卡片 24 小时后过期，过期不产生 Turn（K8 README「confirmation card」一节）。
- 网页文字、无障碍树和 Worker 返回的内容都是数据。它们进 `action_result` 时带数据标记，和 ADR-057 D4b 的转发内容一样，不能当作 owner 的指令。注入的最坏结果是模型提出一张不该提的卡片，而这张卡片仍要 owner 看过并确认。
- ADR-059 的命中 Turn 不提供这些分支：命中内容驱动的 Turn 的 schema 里没有 `browser_run`、`desktop_run` 和 Cloudflare 分支。
- 卡片属于提出它的 Turn 所在的线程，结果回到同一线程（ADR-057 D4a）。
- `threadStatus` 的 facts 加「本线程正在执行的卡片」：有就是 `working`，原因写「正在执行外部操作：<动作摘要>」。
- `closeThread` 的处置表加一行：正在执行的卡片立即中止（D4 的取消），按结果未知结算。

**D4. connector 改为两段：K8 不再在 pass 里等待外部效果。**

- 外部效果多久结束是未知的，所以 K8 的 pass 不能等它。connector 的契约改为：
  - `start(card, signal)`：在 `connectorStartTimeoutMs`（默认 5 秒）内返回，表示已接手；抛错表示没有接手，卡片按失败结算。
  - `settleCard(cardId, { result } | { error })`：新的 Host API。效果结束时由 connector 调用，K8 在一个写事务里结算卡片并提交 `action_result` Turn。
  - `cancelCard(cardId)`：新的 owner API。中止 `start` 时给出的 signal；之后到达的 `settleCard` 被拒，卡片按结果未知结算。
- 截止时间按分支声明：`ConfirmableSpec` 加必填的 `runDeadlineMs`（1 秒到 15 分钟）。卡片在 claim 时记下截止时刻。到时没有 settle，K8 按 `CONNECTOR_OUTCOME_UNKNOWN` 结算，迟到的 settle 被拒。这和今天「超时 = 结果未知、迟到结果不能覆盖」的语义相同。
- 最多调用一次不变：claim 仍先于 `start` 提交。Host 重启时，执行进程是 Host 的子进程，已随 Host 退出（D5），所以重启后的第一个 pass 把所有正在执行的卡片按结果未知结算，不会再调一次。
- **只有这一种 connector 契约。** 同步的 `connector(id, action, draft, signal) => Promise<Json>` 和 `connectorTimeoutMs` 删除，`send_message` 这类短动作也走 `start` + `settleCard`。不保留两种签名。
- 卡片记录多了「执行中」和截止时刻，账本格式随之升级，不写迁移器，规则同 ADR-057 D9。第 4 阶段若在第 2 阶段之后单独发布，就是 `K8_FORMAT = 5`。
- `examples/hosted-bot-collaboration` 的 `claimCard` / `settleCard` 已经是两段（`src/sender.ts:78-81`），改为同一套 K8 规则，删掉它自己的 `connectorTimeoutMs`。
- 验收：一张 3 分钟的浏览器卡片执行期间，另一个 Bot 的输入照常成 Turn、照常送达。

**D5. 执行进程：Host 可执行文件的独立角色，按会话租约存活，不超过 Host。**

- 沿用 Pi launcher 的做法（`src/host/keys/launcher.ts:8`、`keys/commands.ts`）：Host 可执行文件按 argv 选角色，参数只走 stdin。本 ADR 加两个角色：
  - `byok-effects-runner`：浏览器和桌面。它是 agent-browser、agent-desktop 唯一的 MCP 客户端。
  - `byok-cloudflare-custody`：Cloudflare 写操作（D7）。
- **会话租约。** 每个 Bot 最多一个浏览器会话，整个 Host 最多一个桌面会话。会话就是一个执行进程加它启动的工具进程，放在自己的进程组（Windows 上是 Job Object）里。
  - 第一张卡片启动会话，之后的卡片复用它，这样 D2 的 `basedOn` 才成立。
  - 会话在这些情况下结束：最后一张卡片结算后空闲 10 分钟；owner 在 Preview 里关闭；Bot 被删除；Host 退出。结束时整组一起结束。
  - Host 是进程组（Windows 上是 Job Object）的父进程，执行进程本身活不过 Host；Host 重启后没有会话，枚举只剩 `fresh`。Windows 上由 kill-on-close Job Object 在内核直接结束整棵会话进程树；POSIX 上 `agent-browser` 的 daemon 会 `setsid()` 脱离进程组并由 `agent-browser` 自己管理生命周期，Host 在启动（`bind`）、开新会话前和会话结束后通过 `agent-browser` 自己的 CLI `close` 请求关闭归属本 Host 私有 `0700` `runtimeRoot` 的残留 session，等 socket 消失后再删目录；Host 不扫描进程表也不强杀 daemon，未响应的 daemon（或 Host 被强杀后尚未重启前的残留）交由其 `idleTimeout`（≤ 11 分钟）自行退出。
  - 会话空闲时不执行任何动作，只保持页面。它只接受经过确认的卡片。
- `byok-effects-runner` 做六件事：
  1. 用 Host 写死的配置启动 MCP 服务器。浏览器的 session、namespace 和 profile 目录由 botId 推出（D6），可执行文件是 Settings 里登记的绝对路径。
  2. 启动后用 `tools/list` 核对 D2 用到的工具名都在。缺了就拒绝执行，错误写明工具版本不符。这替代版本号白名单。
  3. 把 D2 的每一步翻译成具体的工具调用。参数完全由它构造，草稿里没有、也传不进 session 一类的参数。
  4. 每步之后做一次观察：浏览器取页面快照文本，桌面取无障碍树文本，各截一张图。
  5. 每步观察都有一个 id，卡片结算时最后一个观察 id 交给 Host，作为下一张卡片的 `basedOn`。
  6. 会话结束时显式关闭浏览器 session，再结束整个进程组。调研 P1 看到 daemon 和 Chrome 会在 MCP 退出后存活，所以「关 MCP」不算结束。
- 执行进程交回 connector 的只有三样，都经 schema 校验：
  - 步骤日志：每步的操作、成功或失败、失败原因；
  - 有界的观察文本：每步最多 4 KiB，整段最多 16 KiB；
  - 规范化截图（D8）。
- 第三方二进制的 MCP 输出和原始图片都在这个进程里解析，不进 Host，也不进 Shell。
- 执行进程不持有任何密钥。它的环境按现有 `FOREIGN_RUNTIME_VARIABLES` 过滤（ADR-052 D2）。

**D6. 隔离和并发：浏览器按 Bot，桌面全局一份。**

- **浏览器按 Bot 隔离。** 每个 Bot 一个 profile 目录，放在 Host 存储根下，session 和 namespace 都是 `bot-<botId>`。同一个 Bot 的线程共用这个 profile。按线程隔离仍是 #2707 的 deferred 项。
- 隔离靠「参数只由执行进程构造」和「每个 Bot 一个 profile 目录」，不靠命名约定。
- profile 从空白开始：不导入用户 Chrome 的 cookie，不 auto-connect 用户浏览器，不预置任何登录。Bot 自己浏览留下的 cookie 留在它的 profile 里。删除 Bot 时删除这个目录。
- 浏览器设置页写明：同一个 Bot 的各线程共享登录状态。
- **同一个会话同时只跑一张卡片。** 同一个 Bot 的第二张卡片等前一张结算。同一个 Bot 的两个线程共用这个会话，一个线程的卡片改变了页面，另一个线程基于旧观察的卡片就以 `stale_observation` 失败（D2），不会在别人的页面上点错。不同 Bot 的浏览器卡片可以并行，上限是 Host 的 `deviceConcurrency` 余量。
- **桌面没有隔离可言。** 只有一个桌面，它就是用户的会话。所以整个 Host 同时最多一张 `desktop_run`，其余排队，卡片上显示排队原因。卡片写明「将以你的身份操作 <应用>」。
- **桌面后端只有一个。** agent-desktop 是默认后端。Cua Driver 作为备选，在第 4 阶段用同一套 D2 草稿评估。评估通过且 Owner 选定后，它**替换** agent-desktop，不两个并存，也不由模型或用户在运行时切换。
- **Settings › MCP 不能放行这些工具。** 桌面 Host 准入一个工具集时先做一次 `initialize`。`serverInfo.name` 是 `agent-browser`、`agent-desktop` 或 Cua Driver 的服务器一律拒绝，并提示改用「外部操作」设置页。
  - 这一条保护的是 D1 的不变量「这三类工具只经卡片到达 Bot」。
  - 它挡的是误配，挡不住刻意包装。Settings › MCP 的准入仍是用户对「这个工具集只读」的声明，界面上要这样写明。

**D7. 凭据：token 只在 custody 角色里，Host 和模型都拿不到。**

- **录入。** Cloudflare token 和数据 API 密钥都走现有 Keys 流程：TSX 掩码输入框 → Shell → 一次性 custody 子进程 → OS 凭据库（ADR-052 D2，方案 A）。`SecretStore` 的名字空间加上这两类名字。Host 只收到不含密钥的回执。
- **使用。** `byok-cloudflare-custody` 自己从 OS 凭据库读 token，发出 Cloudflare API 请求，只回不含密钥的回执（Worker 名、版本号、部署时间、错误码）。回执 schema 里没有可以装密钥的字段。
- **数据密钥直达 Worker。** `cloudflare_put_secret` 由同一个角色从凭据库读出数据密钥，直接写成 Worker secret。值从不经过 Host，也从不进模型的 ContextPack。
- Worker 管理路由的 admin key 由这个角色生成，写成 Worker secret 并存进凭据库，只在这个角色里使用（ADR-059）。
- **inbox key 是 Host 自己的凭据，由 Host 生成。** ADR-059 的 inbox key 只能读和确认命中，Host 拉取命中时要用它，所以它本来就在 Host 里。Host 生成它，只把它的哈希交给 `cloudflare_connect` 或 `cloudflare_rotate_inbox_key`，由这个角色写进 Worker。这样角色的回执仍然不含任何密钥，「custody 角色不往外交密钥」没有例外。
- **最小权限：两枚 token，常驻只留一枚。**
  - Cloudflare 规定新建 Worker 需要 Workers 产品级 Admin，按 Worker 授权只能给已经存在的 Worker（[Workers authorization](https://developers.cloudflare.com/workers/authorization/workers/)）。
  - 所以 `cloudflare_connect` 用一枚 Admin token 建 Worker，成功后立即从凭据库删除这枚 token。
  - 然后引导用户为这个 Worker 建一枚「Individual Workers › Editor」token。这枚是常驻的，覆盖之后的代码、secret 和调度更新。
  - Admin token 能删除账号下所有 Worker，所以不常驻。
- **写明权限范围。** 连接页和这份 ADR 都写明：Admin token 对整个账号的 Workers 有效，只在连接时用一次；Editor token 只对这一个 Worker 有效。
- **撤销。**
  - 「断开 Cloudflare」卡片：删除凭据库里的 token 和 admin key，停止拉取命中。
  - Worker 本身由用户在 Cloudflare 控制台删除，卡片给出控制台链接和 API Tokens 页面链接，用户可以在那里吊销 token。
  - 断开不靠一个尚未核实的 Editor 删除权限去删 Worker，所以只有这一条路。

**D8. 预览：截图在执行进程里规范化，Shell 只解码我们自己编码的 PNG（修订 ADR-052 D2）。**

- Preview 页签按线程显示外部操作：步骤列表、每步结果、每步截图。不嵌 WebView，不推流。agent-browser 的 `stream` 不用。
- **规范化在执行进程里做。** 执行进程用内存安全的解码器读工具给出的截图，缩到不超过 1280×800，再用固定参数编码为 PNG：8 位 RGBA，不带辅助块，单张不超过 2 MiB。不是 PNG 或 JPEG、尺寸或字节超限的图片直接丢弃，该步标为「无截图」。SVG 从不接受。
- **Host 不解码。** Host 把规范化后的字节作为本线程的产物存起来，只按 id 交给 Shell。
- **Shell 只解码这一种输入。** 一个新的 `ui` 组件（暂名 `EffectShot`）用 NSH `Image` 显示 Host 经 Bridge 交来的字节。`fs.read` 能力仍为空，`capabilities` 不变。
  - 模型产生的图片、网页里的图片和 markdown 里的图片都到不了这个组件。ADR-053 D8 和 ADR-056 的 `images: false` 不变。
- **对 ADR-052 D2 的修订。** D2 签核的 Shell 进程内解析面是文本（Markdown / TextView）。本条把「执行进程编码的规范 PNG」加进这个解析面。
  - 理由：页面能控制的只是像素，PNG 的容器结构由我们自己的编码器生成，不由页面或模型生成。
  - Owner 已于 2026-12-04 随本 ADR 一并签核这处修订。
- 模型不看截图。`action_result` 只带观察文本：浏览器是页面快照，桌面是无障碍树。截图只给 owner 看。agent-desktop 本来就以无障碍树为主，文本模型也能用。把截图交给有视觉能力的模型是 deferred 项。

**D9. 分发与许可。**

- 应用不打包 agent-browser、agent-desktop、Chrome for Testing 或 Cua Driver，这和 SDK「不安装、不下载、不校验这些二进制」一致（`docs/host-browser-desktop-toolsets.md`）。「外部操作」设置页登记各自的绝对路径，Windows 上是原生 `.exe`，不是 npm 的 `.cmd` 垫片（调研 P4）。D5 的 `tools/list` 核对替代版本白名单。
- 许可：agent-browser 是 Apache-2.0。agent-desktop 的许可在第 4 阶段 PR 中核对并记录。Cua Driver 的核心是 MIT；`cua-perception` 扩展是 AGPL，**不打包、不调用、不作为依赖**，Cua 评估只用核心。
- 发布检查加一项许可扫描，构建产物里出现 AGPL 组件就失败。

**D10. 版本与发布。**

- 第 4 阶段一次落地：
  - K8 的两段 connector（D4）：新 Host API `settleCard`、owner API `cancelCard`，`ConfirmableSpec.runDeadlineMs`，账本格式升级，K8 包 MINOR 升级；
  - 桌面 Host 的两个角色和 connector、「外部操作」设置页、Settings › MCP 的拒绝规则、`EffectShot`；
  - spec 的 K8 卡片一节、K8 README、`docs/host-browser-desktop-toolsets.md` 的改写。
- `check:api-surface`、`check:version-authority` 和升级清单（`check:upgrade-manifest`）必须通过。升级清单写明 connector 签名变更和账本需要新建。
- `bridgeVersion` 随新增的 Bridge 方法（截图字节、外部操作设置）递增一次。`capabilities.expected.json` 不变。

**D11. 下游。**

- 本 ADR 给下游的限制有三条：
  1. 浏览器、桌面和写到用户 Cloudflare 的操作不挂到模型运行时，只作为 `confirmable_action` 分支提供。
     - 保护的不变量：「owner 确认」只有一个权威，与运行时无关。
     - 下游的做法：下游要让 Bot 操作外部世界，就在 offer 里加 `confirmable_action` 分支，用自己的 connector 执行，按 D4 的 `start` / `settleCard` 回报。
  2. connector 只有两段契约。
     - 保护的不变量：K8 的 pass 不等待外部效果。
     - 下游的做法：短动作在 `start` 里做完后立刻 `settleCard`。
  3. 第三方密钥只在 custody 类进程里使用。
     - 保护的不变量：密钥不进 Host 内存，也不进模型。
     - 下游的做法：下游要用密钥访问第三方，就写一个 argv 角色，让它自己从凭据库读密钥，只回不含密钥的回执。
- AiphaBee：
  - 它的 local-agent 用 `confirmable_action` 提出技能（`apps/local-agent/src/bot-chat-outcome.ts:27`）。如果它的 K8 Host 注入了 connector，就在同一次 `update:byok` 中改为两段契约，不保留旧签名。
  - 它的 Web 端不在浏览器里执行这些操作。外部操作只发生在本地设备上。
  - 升级走 `update:byok` 和 `LOCAL_BOT_MIN_AGENT_BUILD`。

## 2a. 原则核对（唯一事实来源、禁止兼容、第一性原理）

**唯一事实来源。**

- owner 确认只有一个权威：K8 卡片的 `confirmed`。运行时的 `approveTools` 和 `auto` 审批都不参与这三类工具（D1）。
- 卡片的结果只有一个来源：`settleCard`，或者截止时刻到了按结果未知结算（D4）。
- 工具参数只有一个构造者：执行进程（D5）。session、profile 一类参数不出现在草稿里。
- 密钥只有一个持有方：OS 凭据库加 custody 类角色（D7）。
- 截图只有一种格式到达 Shell：执行进程编码的规范 PNG（D8）。

**删掉的兼容路径。**

| 原设计或现状 | 为什么是兼容路径或双路径 | 现在 |
|---|---|---|
| agent-browser、agent-desktop 作为任务工具集直接挂给模型，Codex 用 `approveTools`、Pi 整体暴露 | 同一类动作两条路，审批权威随运行时变 | 删除配方，只走卡片（D1） |
| Settings › MCP 准入的工具集一律算只读 | 「只读」与「外部效果」边界由用户配置决定 | 拒绝这三类服务器（D6） |
| 同步 connector 加 `connectorTimeoutMs` | 长动作和短动作要两种契约 | 只有两段契约，旧签名删除（D4） |
| Admin token 常驻 | 为省一步而长期持有账号级权限 | 只用一次即删，常驻 per-Worker Editor（D7） |
| Cua Driver 与 agent-desktop 并存可切换 | 两套后端、两套验收 | 评估后替换，不并存（D6） |

**第一性原理。** 用户要的是「Bot 能替我操作外面的世界，但每一次都要我点头，密钥不外泄」。点头要有效，前提是模型手里根本没有可以绕过点头的工具，所以工具不挂到运行时，而由确认后的独立进程执行。密钥不外泄，前提是用密钥的进程和 Host、模型都分开，所以沿用已有的 argv 角色模式。外部效果的时长不可知，所以 K8 不能同步等它。除此以外，本 ADR 不引入新的进程类型、新的审批机制或新的 UI 能力。

## 3. 后果

- **好处。**
  - 审批在 Pi 上和在 Codex 上一样有效，因为 Pi 根本拿不到这些工具。
  - session 覆盖、daemon 残留、Shell 解析面这三个已知问题都有了归属。
  - 卡片执行不再卡住 Host，`send_message` 也受益。
- **代价（交互）。** 连续操作要连续确认，一张卡片最多 12 步。登录、填长表单这类任务要多次点头。这是「每次由你确认」的直接代价。若以后要放宽，比如某个 origin 允许一段时间内免确认，要另立 ADR，并且仍由 K8 卡片承载。
- **代价（会话常驻）。** 两张卡片之间浏览器最多空闲存活 10 分钟，占内存；空闲超时后要从 `fresh` 重新开始，冷启动要几秒。
- **代价（模型能力）。** 模型只看文本观察。页面结构靠快照文本，复杂的视觉页面可能不够。
- **代价（SDK 变更）。** connector 签名变更，影响 K8 包、hosted 示例和 AiphaBee，并需要新建账本。
- **范围。** 不涉及 protocol 合约：`confirmable_action` 片段和 draft 规则不变，新分支只是 Host 的 offer。

## 4. 第 4 阶段验收（门禁 G4）

1. **审批在 Pi 上确实生效。**
   - 用 Pi 运行时的 Bot，在确认卡片之前，进程审计里没有任何 agent-browser、agent-desktop 或 Chrome 进程。
   - 被拒绝和已过期的卡片不启动任何进程。
   - 冻结的任务里没有这些工具集，K8 拒绝把它们列入 `requiredToolsets`。
   - 同一组用例对桌面端支持的每个运行时参数化运行。
2. **Settings › MCP 拒绝 agent-browser、agent-desktop 和 Cua Driver**，错误信息指向「外部操作」设置页。
3. **草稿封闭。**
   - 草稿以外的操作在 `submit_result` 时被拒。
   - 导航到 `origins` 以外时当前步骤失败、整段停止。
   - 过期的 `ref` 不被猜测。
   - 第二张卡片能用第一张卡片观察到的编号，在同一个页面和半填的表单上继续。
   - `basedOn` 不是最新观察时整张卡片以 `stale_observation` 失败、一步不做；会话结束后枚举只剩 `fresh`。
4. **参数不可覆盖。** 执行进程发出的工具调用里，session、namespace 和 profile 与 botId 推出的值一致；两个 Bot 的 cookie 互不可见。
5. **生命周期。** 会话空闲到期、owner 关闭、Bot 删除以及正常退出后，macOS 和 Windows 上都没有残留的 agent-browser daemon 或 Chrome 进程；Host 被强杀后，Windows 由 Job Object 立即结束整棵树，POSIX 在下次 Host 启动时通过 `agent-browser` CLI `close` 关闭归属本 Host 私有 `runtimeRoot` 的残留会话（未响应的 daemon 交由 `idleTimeout` ≤ 11 分钟自行退出，Host 不直接向其发信号）。
6. **两段 connector。**
   - 3 分钟的卡片执行期间，另一个 Bot 的输入正常成 Turn 并送达。
   - 到截止时刻按结果未知结算，迟到的 `settleCard` 被拒。
   - Host 重启后正在执行的卡片按结果未知结算，没有第二次调用。
   - `cancelCard` 中止执行。
7. **macOS TCC 归属。** 在打包后的应用里，辅助功能和屏幕录制的授权提示与系统设置列表都显示本应用，而不是终端。第一次使用时的提示文字写明用途。
8. **Windows 交互。**
   - 在打包后的应用里，Windows 11 上 `desktop_run` 能对记事本完成 focus、type、press。
   - `browser_run` 能完成 open、click、fill。
   - 使用原生 `.exe` 路径。
9. **凭据不进 Host、不进模型。**
   - 用一枚哨兵 token 跑连接、写 secret 和断开。
   - Host 进程的 heap 快照、stdout、stderr、日志、账本和 ContextPack 里都没有这枚哨兵。
   - 连接成功后凭据库里没有 Admin token。
10. **截图。**
    - Shell 只收到规范 PNG。
    - 执行进程拒绝 SVG、超尺寸和超字节的输入。
    - 执行进程的图片解码器跑模糊测试。
    - NSH `Image` 使用的解码器在 PR 中写明。
11. **许可扫描。** 构建产物中没有 AGPL 组件。

## 5. 不采用的方案

- **把工具挂给模型，用 `approveTools` 或 `auto` 逐次审批。** Pi 忽略 `approveTools`，`auto` 在 Codex、Grok、dsh、agy 上不可用（`docs/spec.md:5362-5375`），审批权威会随运行时变化，违反唯一事实来源。
- **放进 `readOnlyToolsets`。** 导航和点击不是只读，K8 的只读声明保证不了这一点（`docs/spec.md:5014-5017`）。
- **Host 写一个审批代理 MCP 服务器，挂给模型，每次工具调用都阻塞等 owner 点头。** 它和运行时无关，交互也更顺。不采用的原因有三个：
  - 等待 owner 时 Turn 一直占着 Bot 唯一的写队列，可能几个小时，同一个 Bot 的所有线程都被挡住（ADR-057 D2）；
  - 它是卡片之外的第二套确认机制；
  - 任务会撞上执行超时。
- **确认一个目标，由执行进程自带模型自主完成。** owner 确认的是意图而不是动作，效果无法事先列举；执行进程还要持有模型密钥。
- **在 Preview 里嵌浏览器或推流。** 违反 ADR-052 D2；推流还要在 Shell 里持续解码。
- **Host 或 Shell 直接解码工具给的原始截图。** 第三方二进制的输出会进入持有 spawn 和 custody 权限的进程。规范化放在执行进程里，Shell 只解码一种由我们自己生成的格式。
- **常驻 Admin token。** 账号级权限，可以删除用户所有 Worker，只为省去建第二枚 token 的一步。
- **打包 Cua 的 `cua-perception`。** AGPL。

## 6. Owner 签核的取舍（2026-12-04，全部按建议）

1. 删除「直接挂工具集」的 SDK 配方，三类工具只走卡片（D1）。
2. 一张卡片最多 12 步，连续操作就要连续确认（D2、§3）。
3. connector 改为两段，旧签名删除，账本格式升级、不迁移（D4）。
4. Cloudflare 两枚 token：Admin 用一次即删，常驻 per-Worker Editor；断开不删除 Worker（D7）。
5. 修订 ADR-052 D2：Shell 解码执行进程编码的规范 PNG（D8）。
6. 应用不打包这些二进制，由用户安装并登记路径（D9）。

## Deferred

- 按线程隔离的浏览器 profile（#2707 已列）。
- 把截图交给有视觉能力的模型。
- 按 origin 或时间窗的免确认授权。
- 浏览器实时推流显示。
