---
schemaVersion: archcontext.adr/v1
title: NSH 桌面对话的动态 widget：纯数据规格、Host 校验与解析、nsh/base/plot 渲染、k8.act 交互
status: proposed
decidedAt: 2026-11-27
appliesTo:
  - sdk-root
---

# ADR-053：对话动态 widget（Proposed）

> **来源与追踪**：总 issue [#2552](https://github.com/Ancienttwo/byok-sdk/issues/2552)，本 ADR 由调研子 issue [#2553](https://github.com/Ancienttwo/byok-sdk/issues/2553) 产出，约束后续子 issue [#2554](https://github.com/Ancienttwo/byok-sdk/issues/2554)（Host 工具、校验、解析、条目投影）、[#2555](https://github.com/Ancienttwo/byok-sdk/issues/2555)（base 目录渲染）、[#2556](https://github.com/Ancienttwo/byok-sdk/issues/2556)（finance 目录渲染）、[#2557](https://github.com/Ancienttwo/byok-sdk/issues/2557)（交互方法），以及 O1 裁定后拆出的 [#2559](https://github.com/Ancienttwo/byok-sdk/issues/2559)（`@byok-sdk/server` 的 task-context 声明与断言验证，阻塞 #2554）。承接 [ADR-052](./ADR-052-desktop-native-ui-nsh-mixed.md)（NSH Mixed、D2 能力集、D3 Host/UI 边界、D6 UI 层规范）。
> **依据文档**：[NSH 对话 widget 调研](../researches/2026-11-27-nsh-chat-widgets.md)（下称「调研」），基线 `main@18b963e8a`，NSH pin `2964346`。
> **状态说明**：`proposed`。Owner 已于 2026-11-27 裁定 §5 的 O1–O4（[决议记录](https://github.com/Ancienttwo/byok-sdk/issues/2553#issuecomment-7219557886)）。晋升 `accepted` 的前提：裁定 O5（§5）。D7 已按 Owner 的 artifact 导出补齐。
> **#2552 已定、本 ADR 不再讨论的事项**：widget 是纯数据，由 `nsh-app/src/ui` 的固定目录渲染，不新增 D2 能力；只有一个保留工具 `render_widget`；finance 数值走 snapshotRef，不由模型传数；Host 在所属边界校验一次，非法规格 fail closed；未知组件或版本渲染显式的不支持卡片；条目 kind 为 `widget`，key `w<id>`，带 `rev`；草稿按 widgetId 存在 store；一个交互方法推广 `k8.answer`，带幂等 actionKey；不允许掩码或秘密输入；链接只经 `links.ts`；规格与渲染器无关。

## 1. 背景

#2552 要在 NSH 桌面对话里渲染两套目录（base 13 个、finance 11 个组件，见 D7.2）的动态 widget。约束已定，未定的是七件事：NSH 用什么原语画图、widget 怎样进入 `k8.view` 的 List、规格与校验器归哪个包、bridge 契约怎么改、Host 怎样给每个引擎声明工具并解析 snapshotRef、spec v1 的具体类型、规格的安全边界。另有一件排序问题：#2462 的 cutover 会删除 Electron 应用，widget 子 issue 与它的先后关系需要写定。

## 2. 决定

### D1. 图表原语：`nsh/base/plot` 为主，`Canvas` 补位，Data 表兜底

- 图表组件用 `nsh/base/plot`：`Plot` 加 `Line`、`Area`、`Bar`、`Rule`、`Grid`、`PlotAxis`、`PlotLabel`。这些 mark 画在 canvas 上（线、面、柱等 mark 是铺满 plot 的 canvas，Pie、Sankey、Treemap 则每个部分一块），行数据在 Rust 中缩放、绘制，不按点运行 JS（调研 §1，`nsh:crates/nsh-base/src/plot/mod.rs:5-13`）。虚线基准线用 `strokeDasharray`（`nsh:website/elements/plot.md:210-212`）。三端由各自 2D 引擎回放：macOS Core Graphics、Windows Direct2D、Linux Cairo，虚线与等宽数字在三端源码均有实现（调研 §1 表格）。绘制不需要任何 capability。
- `Plot` 不覆盖的小图（例如 `change_list` 每行的定尺寸 sparkline）用 `nsh` 的 `Canvas` `draw` 函数画，同样走三端原生回放。
- 每个 widget 的 Expand 面板都有 Data 标签页，是同一组数字的真表格；`failed` 状态在可行时退回该表格。数值不依赖 hover 或 tooltip。
- 否决方案：只用 View 盒子画柱、折线退回表格。NSH 已有原生向量层，这个降级没有必要。否决 `Image` 加 `data:image/svg+xml`：resvg 光栅化后放大会发虚，且会把模型可控的 SVG 解析带进持有 spawn 与 custody 权限的进程（见 D8）。
- 成本：nsh-app 目前不 import `nsh/base/plot`，`nsh package` 只在 bundle 引入时保留 `plot` runner feature（`nsh:crates/nsh-cli/src/native_features.rs:16-21`）。第一个图表组件会把该 feature 带进 release runner，#2555 须在 PR 中记录 release 包体积差。
- 涨跌色是 `nsh.json` `theme` 中的两个语义 token（`price-up`、`price-down`，light 与 dark 都给值），按 locale 选择方向（zh-CN 红涨，zh-HK 与 en 绿涨）并允许用户覆盖，映射写在 `nsh-app/src/ui`。规格只携带语义（正负、`variant`），不携带颜色。

### D2. 条目接入 transcript：`w<widgetId>` 加 Host 盖章的 `rev`，固定高度

- `ConversationItem` 联合（`src/host/conversation/view.ts:37-43`）新增 `kind: 'widget'`，key 为 `w<widgetId>`，与 `e`、`t`、`q` 前缀互不相交。`rev` 是 Host 盖章的整数，同一 widgetId 单调递增。新 rev 以新对象、同一 key 下发，List 原位替换；nsh-app 的 `Each` 按 `${key}:${kind}` 挂载（`nsh-app/src/features/conversation/Transcript.tsx:226`），rev 变化不换 key、不换 kind，行实例保留。
- 排序锚点为所属 Turn 的 input `seq + 0.625`。现有锚点：状态行（working 或 ended）在 `after(seq) = seq + 0.5`（`view.ts:117`、`:123`、`:128`），question 在 `after(seq) + 0.25` 即 `seq + 0.75`（`view.ts:134`），reply 是之后的整数 `seq`。widget 因此位于状态行之后、question 与 reply 之前：Turn 进行中依次为 input、working 行、widget；回复后依次为 input、widget、reply。同一 Turn 的多个 widget 按 widgetId 顺序排列。
- 没有 input 条目的 Turn 也要有稳定锚点：回答 question 后 K8 发起的 Turn（id 为 `hash(['answer', questionId])`，`packages/bot-collaboration/src/rules/commands.ts:309-311`）与委派 Turn 不经 `recordInput`，没有 input `seq`。working 行此时退到 `Number.MAX_SAFE_INTEGER`（`view.ts:128`）。widget 的锚点基数因此在第一个 rev 写入时确定并存进 widget 记录，之后不再重算：有 input 条目时取其 `seq`，没有时取当时该 Bot 最大的 entry `seq`。
- NSH List 只对完全位于视口上方的行补偿高度变化，视口内的行变高会推动其下内容（`nsh:crates/nsh-core/src/core/list.rs:1558-1581`，测试 `:2283-2292`）。每个组件在所有状态下总高度相同：提示行在每种状态都占位（`ready`、`loading` 等无提示时留同高空白），`loading` 与 `ready` 的主体等高。这样视口内的状态切换与 rev 替换不移动阅读位置。验收：在真 NSH List 中让视口内的卡片切换状态，卡片与下一行的 Y 坐标不变。
- `estimatedItemSize` 仍是整表一个值（NSH 没有逐项尺寸 prop，`nsh:crates/nsh-js/src/list.rs:721`），保持 64。估值偏差只影响测量前的滚动条与远距跳转。
- 草稿状态（表单值、选择、待确认的 actionKey）存于 `nsh-app/src/store.ts`，以 widgetId 为 key，Host 确认后清除，沿用 `pendingClears` 的做法（`store.ts:278-290`）。行内 signal 不保存草稿；现有 `QuestionRow` 的行内 signal（`Transcript.tsx:105-106`）在 #2557 迁到同一个 store 结构。
- Host 侧的 widget 记录是条目的唯一权威：Host store 中每个 widgetId 一行，保存当前 `rev`、锚点基数、组件、已校验的 props、解析后的 snapshot，以及每个 action 已接受的 actionKey（D4）。`k8.view` 从这里投影条目。

### D3. 规格归属：桌面应用 `examples/desktop-bot-app/src/widgets/`

- 规格类型、尺寸上限与校验器放在 `examples/desktop-bot-app/src/widgets/`，用 zod 编写。同一份 schema 产出 Host 校验器与工具对外公布的 JSON Schema（`z.toJSONSchema`）。桌面应用把 `zod` 列为直接依赖，版本跟随工作区现有的 `^4.6.6`（`packages/client/package.json:120`）。该依赖已经随 `@byok-sdk/client` 进入 Host bundle。
- 校验器只在 Host 运行。nsh-app 与 Electron renderer 只用 `import type` 引用类型，与 nsh-app 现在引用 Host 类型的方式一致（`nsh-app/src/store.ts:4-7`），QuickJS bundle 不含校验代码（ADR-052 D3）。
- 否决 `@byok-sdk/ui-runtime`：它是公开包，api-surface 预算是精确上限（`api-surface/entries.json:3011-3015`），每次规格变化都会成为 SDK 包的 semver 变化，而且 ADR-052 §4 把桌面 UI 材料留在 `packages/*` 之外。否决新建 `packages/widget-spec`：唯一的消费者是桌面应用。Electron renderer 在 #2462 cutover 时删除，gpui-kit renderer 只是 ADR-052 D1 的回退选项，达不到「第二个独立发布的消费者」这一建包条件。
- 规格不引用任何 NSH 类型、class 或 Plot prop，保证与渲染器无关。

### D4. Bridge 契约：`k8.act` 取代 `k8.answer`，`schemaVersion` 不变，`bridgeVersion` 升到 3

- `widget` 条目 kind 是 `view.ts` 的类型变化。`bridge-contract.json` 只列方法名，因此这一项没有 JSON diff（调研 §4）。
- 新增一个方法，同时删除 `k8.answer`，两者不并存：

  ```ts
  'k8.act': {
    params: { botId: string; itemKey: string; action: string; actionKey: string; values: Json };
    result: { turnId: string } | null;
  };
  ```

  - `itemKey` 为 `q<questionId>` 时，`action` 只能是 `answer`，`values` 为 `{ answer: string }`，Host 转给 K8 的 `bot.answer`（现路径 `src/host/conversation/service.ts:137-142`）。
  - `itemKey` 为 `w<widgetId>` 时，`action` 必须是该 widget 规格中声明的 actionId，`values` 由 Host 按该 widget 的规格校验一次，只能是规格中预设的选项值（D8）。通过后，Host 以 `actionKey` 作为 actionId 提交一次 K8 send，消息正文是该动作的确定性投影。返回 `{ turnId }`。
- actionKey 由 UI 生成，按 widgetId 存在 store，重试时复用，Host 确认后清除。去重沿用现有权威，不另建去重表：
  - question 由 K8 按 questionId 去重（`packages/bot-collaboration/src/rules/commands.ts:297-311`）；
  - widget 动作提交的 send 由 Host store 按 actionId 去重（`src/host/k8/conversation.ts:112-118`）；
  - 同一 `(widgetId, action)` 只接受一次。K8 按 actionId 与 botId 识别输入，管不到这一点，所以由 Host 执行：Host 在 `store.sqlite` 的同一个事务里写入 `(widgetId, action) → actionKey` 绑定（D2 的 widget 记录）与 input 条目，然后才调用 `bot.input`。同一 actionKey 重放得到相同结果；已有绑定而 actionKey 不同则拒绝（`method_failed`），与 question 的 `Answer identity conflict` 语义一致。UI 在 Host 确认后清掉 actionKey，再次提交会生成新 key，正好落到这条拒绝。
- Bot 的 Turn 仍在进行时，widget 动作不被拒绝，而是作为一条排队的输入：桌面 Host 构造 K8 时不传合并策略（`src/host/k8/conversation.ts:73-82`），没有策略时每条输入各自成为一个排队的 Turn（`packages/bot-collaboration/src/rules/coalesce.ts:131`）。按到达顺序合并多条输入是 K8 的可选策略，桌面 Host 目前未开启。控件在 Turn 进行中保持可用。
- 错误码沿用现有 `BridgeErrorCode`（`src/bridge/protocol.ts:168-169`）：形状、未知条目或非法 values 为 `invalid_params`，K8 拒绝（冲突、问题不存在）为 `method_failed`。不新增错误码。
- 不可逆动作（`confirm_action` 以及规格标为不可逆的动作）由 UI 先弹 `role=alertdialog` 确认，再调用 `k8.act`。审批继续走 `activity.approve` / `activity.reject`，不经 `k8.act`。
- JSON 变化：`rendererMethods` 与 `hostMethods` 各把 `k8.answer` 换成 `k8.act`。`schemaVersion` 保持 2：它标记文件结构，此前因新增 `shellToHostMethods` 键从 1 升到 2。`bridgeVersion` 从 2 升到 3：FORKING.md 规定改动 bridge 就提高 `BRIDGE_VERSION`，版本不同的 shell 与 Host 互相拒绝（`examples/desktop-bot-app/FORKING.md:67`）。删除 `k8.answer` 后，旧 Host 与新 shell 若版本相同，`hello` 会放行，直到第一次调用才失败；NSH 开发时也可能复用旧的 Host bundle。#2557 同步修改 `src/bridge/protocol.ts:22` 的 `BRIDGE_VERSION`、Rust 端的 `EXPECTED_BRIDGE_VERSION`（`native/byok-shell/src/contract.rs:15`）与版本相关 fixture。

### D5. Host 解析：一个 host toolset 覆盖所有引擎，snapshotRef 在同一 task 的活动尾部解析

- **声明**：`render_widget` 是桌面 Host 配置的一个 task-scoped host MCP toolset（`docs/spec.md:2715-2734`）。Host 在 `DaemonConfig.mcpToolsets` 中登记它，stdio server 是 Host 二进制的一个 argv 模式。K8 每个 Bot 的执行模板在 `requiredToolsets` 中带上它的 id，并经 `readOnlyToolsets` 声明为只读（`packages/bot-collaboration/src/host.ts:63-64`）：该工具只写 Host 自己的 transcript，不触达外部系统。
  - 现有全部 adapter 都声明 `mcpToolsets: true`（claude、codex、pi、antigravity、opencode、dsh、grok），所以不需要逐引擎代码。不支持 `mcpToolsets` 的引擎在准入时被拒，没有无工具的回退（`docs/spec.md:2733-2734`）。
- **把调用绑定到 task**：校验结果要同步返回模型，解析 snapshotRef 要知道调用属于哪个 task，两者都要求子进程证明自己的 task。SDK 为此提供 task-context 通道：daemon 追加 context file，子进程用 `requestTaskAssertion` 换取断言，Host 验证（`docs/spec.md:2575-2618`）。嵌入式 `@byok-sdk/server` 的能力声明从不包含 `host-mcp-task-context`（`packages/server/src/index.ts:455`，`packages/cloud/src/capabilities.ts:191-196`），所以当前桌面 Host 拿不到 nonce。
  - **路径 A（Owner 已选定，O1）**：`@byok-sdk/server` 增加显式开关，声明 `host-mcp-task-context` 并用 cloud 已有的组合验证断言（`packages/cloud/src/auth/device-assertion.ts:95`）。桌面 Host 的 toolset 子进程经 loopback 把参数与断言交给 Host，Host 校验、解析并作答。
  - *（未采用）路径 B*：在 `packages/client` 增加第五个 SDK 保留 helper，照 `submit_result` 的方式经 daemon control socket 转发（`packages/client/src/bin/agent-result-mcp-server.ts:39-67`）。它不需要该能力，但会把桌面产品工具放进 SDK 保留协议，并在已有的 host toolset 机制旁边形成第二种声明方式。
  - **audience**：断言签发默认关闭。桌面 daemon 配置没有 `deviceAssertion.audiences`（`src/host/compose.ts:147-163`），此时 task-context 能力不成立（`packages/client/src/daemon/create-daemon/presence.ts:32-36`），`task_assertion.issue` 以 `assertion_disabled` 拒绝（`create-daemon/control-methods.ts:565-570`），子进程拿到的 context file 不存在，`requestTaskAssertion` 返回 `context_token_invalid`（`packages/client/src/daemon/assertion-client.ts:199-203`）。因此三处使用同一个固定 audience 常量 `byok-desktop-widgets`：Host 的 `DaemonConfig.deviceAssertion.audiences` 只含这一项；toolset 子进程调用 `requestTaskAssertion` 时传入它；Host 验证时要求它。context 缺失时子进程照旧拒绝，以 JSON-RPC 错误返回，不发出未绑定的调用。
  - **每次调用的授权**：每次 `tools/call` 及其每次重试都换取新的断言（新 JTI，`docs/spec.md:2590-2595`）。Host 只调用 #2559 提供的单一验证入口，它同时证明两件事：断言真实且 JTI 只用一次（§8.2(2)）；断言中的 task、AgentRef 与 toolset 属于一个仍在执行的 Execution，且其冻结的 `requiredToolsets` 仍包含 widget toolset（§8.2(3)，`docs/spec.md:2597-2607`）。Host 的 cancel 或 End 提交之后，不再接纳新的调用，返回 `widget_task_inactive`。#2554 不直接调用底层验证器。
  - 路径 A 触及公开包中的断言验证这一认证路径。按 Owner 决议，`@byok-sdk/server` 的切片作为独立的 High 级子 issue [#2559](https://github.com/Ancienttwo/byok-sdk/issues/2559) 先行落地，并阻塞 #2554。audience 配置与验证入口都属于 [#2559](https://github.com/Ancienttwo/byok-sdk/issues/2559)。
- **snapshotRef 形状**：mock 的 `{ turnId, toolCallId }` 不可行。模型看不到 K8 turnId；`toolCallId` 在事件中是可选字段（`packages/protocol/src/agent-event.ts:86`、`:97`）；现有 adapter 都会设置它（claude、codex、pi、dsh、opencode 在各自的投影中设置，grok 与 antigravity 经共用的 `adapters/acp-turn-buffer.ts:45-56`），Host 可以据此配对 `tool_use` 与 `tool_result`，但它是运行时元数据，没有任何引擎承诺把它作为可复制的内容给模型。v1 采用模型能写出的内容（Owner 已确认，O2）：

  ```ts
  snapshotRef: { server: string; tool: string; input: Record<string, unknown>; pointer?: string }
  ```

- **解析器消费的规范观测**：解析器只读取一种规范形状的 MCP 工具观测，四项内容如下。
  1. **身份**：`tool_use` 与 `tool_result` 都带 `mcp: {server, tool}`，且 `server` 是该 task 冻结的 `requiredToolsets` 中某个 toolset 的 server。依据是 adapter 按自身配置投影的身份，不是模型看到的工具名。
  2. **参数**：`tool_use.input` 就是原始 MCP arguments 对象，不带外层包装。
  3. **成功**：`tool_result.isError !== true`，且协议层状态为成功。
  4. **载荷**：`tool_result.output` 是 MCP `CallToolResult`（`{ content, structuredContent? }`）。有 `structuredContent` 时取它；否则必须恰好有一个 `text` 内容项，其文本按 JSON 解析。都不满足时报 `snapshot_invalid`。
- **adapter 现状**：投影规则归 `packages/client` 的 adapter 所有，Host 不按 adapter 逐一解码，否则会形成第二个投影权威。现状如下：
  - claude 符合：身份、原始参数，`output` 为 `{ content }`（`adapters/claude/projection.ts:207-215`、`:294-302`）。
  - antigravity 带身份（`adapters/antigravity/projection.ts:58-59`），`output` 为 `{ content, exitCode? }`（`acp-turn-buffer.ts:63`），内容项形状待适配 issue 核对。
  - pi 带身份，但 `output` 包成 `{ result }`（`adapters/pi/events.ts:150-162`），且把 `structuredContent` 序列化成额外的 text 块（`adapters/pi/mcp-tools.ts:96-97`）。
  - codex 带身份，但参数嵌在 `input.arguments` 里，`output` 为 `{ result, error, status }`（`adapters/codex/projection.ts:271-297`）。
  - grok（`adapters/grok/projection.ts:78-80` 未传 `mcp`）、dsh（`adapters/dsh/projection.ts:92-110`）、opencode（`adapters/opencode/projection.ts:51-68`）不带 MCP 身份。
  - 让 pi、codex、grok、dsh、opencode 输出规范形状，并核对 antigravity，是一个新的 SDK adapter 子 issue（由 orchestrator 开立，不属于 #2554 或 #2559），它还须检查这些字段的其他使用者。在它落地之前，解析器只接受规范形状的事件，其余报 `snapshot_ref_unavailable`，相应引擎上的 finance widget fail closed；base widget 不用 snapshotRef，不受影响。
- **解析规则**（只在发起调用的同一 task 内）：
  1. 在该 task 的规范观测中找身份等于 `{server, tool}`、参数与 `input` 深相等的 `tool_use`。必须恰好一条：零条报 `snapshot_ref_unresolved`，多条报 `snapshot_ref_ambiguous`。同一 task 内用相同参数调用两次，按此规则一律报 `snapshot_ref_ambiguous`，#2554 为此加一个 golden fixture。
  2. 按 `toolCallId` 配对 `tool_result`。缺 id、失败或输出被 spill 成预览报 `snapshot_ref_unavailable`。inline 上限缺省 64 KiB（`packages/client/src/daemon/event-spill.ts:15`），受 server 活动预算限制（`task-runner.ts:663`），量的是序列化后的整个事件，含包装与元数据（`event-spill.ts:231-238`），所以数据工具可用的载荷略小于 64 KiB。
  3. 对规范载荷应用 `pointer`（RFC 6901，缺省为根），按组件的 snapshot schema 校验，失败报 `snapshot_invalid`。通过后 snapshot 字段原样复制，不做映射（O4：下游 finance 数据工具将改为返回 snapshot 形状的 JSON，整个事件小于 64 KiB）。
  - 只有 host toolset（MCP）结果可作来源，数值只来自 Host 声明的数据工具，不来自 shell 等原生工具。
  - **历史完整性**：活动尾部在 task 进行中也会按条数与字节上限清掉最旧的条目（`packages/server/src/stores/sqlite/activity.ts:204-212`）。两条相同调用中的一条被清掉后，另一条会看似唯一。因此只要该 task 的尾部发生过清除（`floor` 前移），解析器无法证明唯一性，一律报 `snapshot_ref_unavailable`；模型应在新的 task（下一个 Turn）中重新取数并渲染。
  - 后续可以考虑：做一个兼容性测试，让 Host 控制的数据工具在模型可见的结果正文中附带 Host 签发的 handle，验证各引擎能否保留它、用它选中同参数的第二个结果。这只是后续想法，不是 v1 的决定。
- **等待**：daemon 每 250 ms 批量上送进度（`packages/client/src/daemon/progress-batcher.ts:65`），`render_widget` 可能早于数据工具的 `tool_result` 到达 server。Host 在 `server.tasks.events(taskId)` 上等待匹配的那一对，最长 5 s，超时报 `snapshot_ref_unresolved`，不以第一次查不到为准；该 feed 由本实例的提交唤醒（`packages/server/src/index.ts:275-280`）。
- **记录位置**：工具结果的唯一来源是 SDK 已保存的 task 活动尾部 `server.tasks.activity(taskId)`（`packages/server/src/index.ts:263-269`），Host 的 activity 卡片已在读取它（`src/host/activity/domain.ts:64`）。上限为 1000 条、4 MiB，task 结束后保留 10 分钟（`packages/cloud/src/activity.ts:8-10`）。`render_widget` 与数据工具在同一 Turn 内调用，解析时结果通常仍在；被上限清除的情况按上面的「历史完整性」处理。Host 不新建工具结果表，只把校验后的 snapshot 复制进 D2 的 widget 记录：活动尾部会过期，widget 要比它活得久。跨 Turn 引用不在 v1（Owner 已确认，O3）。

### D6. 尺寸上限与错误码

上限集中定义在 `src/widgets/` 的一个模块里，初值如下。调整数值是该模块内的代码变更，附带 fixture 即可，不需要修订本 ADR；两个字节上限的调整除外。

| 项 | 上限 | 理由 |
|---|---|---|
| 模型参数（序列化 JSON） | 32 KiB | finance 不传数值，base 组件的文本与行数已另有上限 |
| 解析后的条目（含 snapshot） | 64 KiB | 与 `submit_result` outcome 上限一致（`docs/spec.md:4262`）；250 根 K 线加均线约 30 KB |
| 每个 Turn 的 widget 数 | 8 | `k8.view` 每次返回整份快照（`service.ts:61-90`），条目数直接决定刷新成本 |
| 每个 widget 的 rev | 100 | 防止模型循环刷新 |
| 块节点 / 嵌套 | 每个 widget 16 个块；`tabs` 只嵌一层，`tabs` 内不允许再有 `tabs`；JSON 深度 8 | 渲染树有界，高度可预知（D2） |
| 表格 | 50 行、8 列；超出时由模型给出总数 M，状态为 `partial` | 对应「showing N of M」，不翻页 |
| list / key_value / 选项 / 表单字段 / tabs | 50 / 30 / 12 / 12 / 6 | 固定高度可控 |
| 序列 | 每条 250 点（`price_chart` 上限），最多 5 条（`peer_comparison` 5 家公司） | 取自 `handoff.md` |
| 字符串 | 标题、标签 120 字符；单元格 200；`text` markdown 4000；动作标签 40 | 卡片排版有界 |

校验失败以工具结果返回，`isError: true`，正文沿用 `submit_result` 拒绝时的形状 `{ error, reason, issues, truncated }`（`packages/client/src/bin/agent-result-mcp-server.ts:60-66`）。`issues` 每项为 `{ pointer, keyword, message }`（`packages/client/src/daemon/control-protocol.ts:603-608`），`pointer` 是 JSON Pointer，最多 20 项，超出时 `truncated: true`。断言无效、传输故障是 JSON-RPC 错误，不是工具结果。

| `error` | 含义 |
|---|---|
| `widget_invalid` | 结构、类型、枚举或计数上限不符；snapshotRef 缺失（finance）或多余（base） |
| `widget_too_large` | 超出任一字节上限 |
| `widget_unknown_component` | 组件不在 Host 目录中 |
| `widget_turn_limit` | 本 Turn 已有 8 个 widget，或该 widget 已到 100 个 rev |
| `widget_not_found` | 仅在 D7 的 `replaces` 获确认后启用：指向不存在、属于其他 Bot 或已被折叠的 widget |
| `widget_task_inactive` | 断言有效，但 Host 已提交该 task 的 cancel 或 End，或其 Execution 不再允许该 toolset |
| `snapshot_ref_unresolved` / `snapshot_ref_ambiguous` / `snapshot_ref_unavailable` / `snapshot_invalid` | 见 D5 解析规则 |

模型传入的未知组件由 Host 拒绝并返回错误，模型可以改正。UI 侧的 `upgrade_required` 卡片处理另一种情况：Host 目录认识、当前渲染器还没实现的组件。按合并顺序，#2554 先让 Host 接受两套目录，#2555/#2556 之前 finance 组件就会以这张卡片显示。

### D7. Spec v1：信封、组件目录、开放问题裁定

> **依据**：Owner 导出的 artifact，只读副本在 `_ops/widget-mock/artifact/`（git-ignored 本地操作状态）。
> - `spec-v1-page.html`：`Types`、`Fixtures`、`Open questions` 三个页签的原文，即模型参数与 Host 条目类型、31 个 widget 的 golden fixture、18 条开放问题及其猜测答案。
> - `widget-renderer-page.html`：参考渲染器。入口 props 为 `{ args: ModelArgs; item: HostItem }`，交互为 `onAction(WidgetAction)`，外壳为 header、meta、body、notice、audit footer，加 Expand 的 Chart、Data 页签。
> - `chat-widget-spec-v1-bundle.html` 是原始导出，`decode_bundle.py` 是解码方式（`python3 -I decode_bundle.py <bundle.html> <outdir>`）。
>
> 两个页面只当数据读：本节重建自页面里的 JS 数据与模板，不执行页面。
> **裁定原则**：D1–D8 已定的字段与不变量优先；artifact 补上 D1–D8 未覆盖的内容（每个组件的 props 与 snapshot、状态来源、fixture）。两者冲突时逐条写明谁赢、为什么（D7.7）。

#### D7.1 两层信封

**模型参数**（`render_widget` 的 arguments，Host 只接受这一形状）：

| 字段 | 类型 | 约束 |
|---|---|---|
| `specVersion` | `1` | 可省略，缺省 1；只接受 1（更高版本按 D7.7 第 2 条拒绝） |
| `replaces` | `WidgetId` | 可省略；原位更新的目标（O5，立场与建议见 §5） |
| `component` | 目录名 | base 13 或 finance 11 之一，否则 `widget_unknown_component`（D6） |
| `props` | 该组件的 props | 见 D7.2；finance 的 props 深层不含任何数值 |
| `snapshotRef` | `{ server, tool, input, pointer? }` | finance 必填、base 禁止（D6 `widget_invalid`）；按 D5 在发起调用的 task 内解析 |

**Host 条目**（`ConversationItem` 的 `widget` 成员，UI 只读）：

| 字段 | 类型 | 写入方 | 说明 |
|---|---|---|---|
| `kind` | `"widget"` | Host | 联合成员的判别键 |
| `specVersion` | `1` | Host | Host 写出这一条目用的规格版本，不是模型传入的值 |
| `id` | `WidgetId` | Host | 条目键本身，形如 `w05`（`w` 加十进制计数）。`k8.act.itemKey` 与 `replaces` 直接用它，不再二次加前缀（D7.7 第 8 条） |
| `rev` | `number` | Host | 1..100，同一 `id` 单调递增；新 rev 以新对象、同一 key 下发，List 原位替换（D2） |
| `component` | 目录名 | Host | 已校验 |
| `props` | 该组件的 props | Host | 已校验，原样取自模型参数 |
| `snapshot` | 该组件的 snapshot 或 `null` | Host | base 恒 `null`；finance 为 D5 从工具结果复制的那一段，不做映射 |
| `state` | 六种 Host 状态 | Host | `loading`、`ready`、`partial`、`empty`、`unavailable`、`degraded`；来源见 D7.5 |
| `notice` | `string?` | Host | muted 提示行，永不用错误色；文案由 Host 写，模型没有这个成员 |
| `source` | `{ label, asOf }?` | Host | 审计页脚，解析 snapshotRef 时由工具身份与数据 as-of 得到 |
| `page` | `{ shown, total }?` | Host | 仅 `state: "partial"` 时出现 |

`failed` 与 `upgrade_required` 都不在上表：它们是渲染器绘制时的投影（画不出来、或版本与组件超出自己的实现集），不写回条目（D7.5、D7.7 第 2 条）。

**工具回答**：成功为 `{ id, rev }`，拒绝为 `isError: true` 与 D6 的 `{ error, reason, issues, truncated }`，两侧都不带 `ok`，与 `submit_result` 一致（D7.7 第 4 条）。最终状态写在条目里，工具回答不带 `state`：渲染结果不是模型能改正的输入。

#### D7.2 组件目录：base 13 个、finance 11 个

每个组件都可带 `CommonProps`：`title?`（≤ 120）、`code?`（header 芯片，例如 ticker，≤ 120）、`asOf?`、`variant?`（`default | muted | positive | negative | warning`）、`size?`（`sm | md | lg`）、`layout?`（`compact | full`）。除这些之外没有样式成员（D8）。

**base（不携带 `snapshotRef`，`snapshot` 恒 `null`）**

| `component` | props（`CommonProps` 之外） | 约束 |
|---|---|---|
| `text` | `markdown` | ≤ 4000 字符；只画段落、列表、粗体、行内代码；链接语法保持纯文本 |
| `key_value` | `rows[]{ label, value: string \| number, variant? }` | ≤ 30 行 |
| `table` | `columns[]{ key, label, type }`、`rows[]`、`total?` | 列 ≤ 8、行 ≤ 50、单元格 ≤ 200 字符；`type` ∈ `text \| number \| percent \| date`；`total > rows.length` 时 Host 置 `partial` |
| `list` | `items[]{ title, detail?, status?{ label, variant } }` | ≤ 50 项；空数组时 Host 置 `empty` |
| `badge` | `items[]{ label, variant }` | 符号 + 文本 + variant，不只靠颜色 |
| `status` | `label`、`detail?`、`variant` | 同上 |
| `progress` | `label`、`value?`（0..100）、`detail?` | 无 `value` 为不确定态 |
| `metric_tiles` | `tiles[]{ label, value: string, delta?, vs? }` | 2..4 块；`Delta{ value, unit: percent \| abs \| pp, direction: up \| down \| flat, sentiment?: positive \| negative \| neutral }`；base 从不使用涨跌色（D1） |
| `choice` | `prompt`、`mode: single \| multi`、`options[]{ id, label }`、`min?`、`max?`、`submit: ActionSpec` | 选项 ≤ 12；`min`/`max` 只用于 `multi`；提交值是所列选项 |
| `form` | `fields[]`、`submit: ActionSpec` | ≤ 12 个字段；字段只有 `{ type: "select", options[], required?, default? }` 与 `{ type: "toggle", default? }`；`select` 的 `default` 必须是某个选项（D8） |
| `confirm_action` | `description`、`action: ActionSpec` | 总是先经 `role=alertdialog` 确认（D4、D8） |
| `tabs` | `tabs[]{ label, blocks[] }` | ≤ 6 个页签、合计 ≤ 16 块；块只能是 `tabs` 以外的 base 组件，禁止嵌套 |
| `link` | `links[]{ label, url }` | 渲染前过 D8 的 URL 判定，被拒的显示为纯文本 |

`ActionSpec` 为 `{ actionId, label（≤ 40）, destructive?, confirm?{ title, body, confirmLabel, cancelLabel? } }`。

**finance（`snapshotRef` 必填；props 深层不含数值）**

| `component` | props（`CommonProps` 之外） | snapshot | 约束 |
|---|---|---|---|
| `metric_compare` | `period`、`against?`、`metrics[2..3]` | `{ currency, unit, values: Record<MetricId, { current, previous }> }` | 2..3 个指标 |
| `statement_chart` | — | `{ currency, unit, metricIds[], periods[1..2]{ periodEnd, metrics } }` | 1..2 期 |
| `price_chart` | — | `{ currency, points[2..250] }`，点为 `[date, close]` | 点 ≤ 250 |
| `price_trend` | — | `{ currency, bars[≤250]{ date, open, high, low, close, volume }, movingAverages[]{ window, values } }` | 收盘加均线 ≤ 5 条序列 |
| `relative_trend` | — | `{ dates[], series[≤5]{ name, role: subject \| benchmark, values } }` | 传入等级值，百分比由渲染器从首日算；基准虚线、可含 `null` 洞 |
| `financial_trend` | — | `{ currency, periods[]{ periodEnd, revenue, parentNetIncome } }` | 原始货币单位（D7.6 第 10 条） |
| `shareholding` | — | `{ holders[]{ name, heldPercent, heldShares }, totalHolders, freeFloatPercent? }` | 原始股数 |
| `peer_comparison` | — | `{ currency, unit, subject, metrics[1..3], companies[≤5], values }` | 1..3 个指标、≤ 5 家公司 |
| `metric_table` | — | `{ currency, unit, metrics[], companies[], cells: Record<MetricId, Record<code, { value, asOf } \| null>> }` | 公司 ≤ 7（列 ≤ 8）、指标 ≤ 50（行） |
| `event_timeline` | — | `{ events[]{ date, type: dividend \| buyback \| split \| bonus \| rights \| placing, title, terms, link? } }` | 卡内显示 3 条，其余是「+N more」，在 Expand 的 Data 页签给全 |
| `change_list` | — | `{ items[]{ code, name, changePercent, series: number[], note } }` | sparkline 定尺寸（D1 的 `Canvas`）；`changePercent: null` 显示 `—` |

两套目录的组件名与 props 由此固定。#2555 的范围因此是 13 个 base 组件、#2556 是 11 个 finance 组件（计数订正见 D7.7 第 1 条）。

#### D7.3 与 D6 上限逐项对照

D6 的数值是权威，集中定义在 `src/widgets/` 的一个模块里；artifact 的 `LIMITS` 与之一致，另有若干组件级基数由本节补入。

| D6 项 | D6 值 | artifact 常量 | 结论 |
|---|---|---|---|
| 模型参数 | 32 KiB | `argsBytes: 32768` | 一致 |
| 解析后的条目 | 64 KiB | `itemBytes: 65536` | 一致 |
| 每个 Turn 的 widget 数 | 8 | `widgetsPerTurn: 8` | 一致 |
| 每个 widget 的 rev | 100 | `revsPerWidget: 100` | 一致 |
| 块 / 页签 / JSON 深度 | 16 / 6 / 8 | `blocksPerWidget`、`tabs`、`jsonDepth` | 一致 |
| 表格 | 50 行、8 列 | `tableRows`、`tableColumns` | 一致 |
| list / key_value / 选项 / 表单字段 | 50 / 30 / 12 / 12 | `listItems`、`keyValueRows`、`choiceOptions`、`formFields` | 一致 |
| 序列 | 250 点、5 条 | `seriesPoints`、`seriesCount` | 一致（`price_trend` 收盘加均线、`relative_trend` 序列、`peer_comparison` 公司） |
| 字符串 | 120 / 200 / 4000 / 40 | `titleChars`、`cellChars`、`markdownChars`、`actionLabelChars` | 一致 |
| — | — | `metric_tiles` 2..4 块 | 补入 |
| — | — | `metric_compare` 2..3 指标、`peer_comparison` 1..3 指标与 ≤ 5 家公司、`metric_table` 公司 ≤ 7 | 补入 |
| — | — | `table` 列类型四选一、`form` select 的 `default` 必须是选项 | 补入 |
| — | — | `event_timeline` 卡内 3 条 | 补入（配合 D2 的固定高度） |

artifact 的运行时校验是 zod schema 的子集：它不校验 `metric_compare.metrics` 的 2..3 与 `event_timeline` 的 3 条，这些基数由 #2554 的 schema 承担。超过上限的组件不得靠「渲染时截断」兜底。

#### D7.4 与 D8 安全边界对照

| D8 条目 | artifact 的成员与行为 | 结论 |
|---|---|---|
| 秘密输入（I1） | `FormField` 联合只有 `select` 与 `toggle`，没有 `text`、`number`、`date`、`masked`、`password`；渲染器提交前要求每个值都在 `options` 内（「That value isn't one of the options.」） | 一致，比 `handoff.md` 的字段表更严 |
| 自由输入 | 自由文本只有 `text.markdown` 与各 `label`/`detail`/`notice` 字符串，都按文本绘制 | 一致 |
| 链接 | `LinkValue { label, url }` 是唯一的链接成员；参考渲染器先判协议（`http:` 与其它非 `https:` 一律拒）再判 origin 白名单，被拒的渲染为纯文本加原因，不产生可聚焦控件 | 一致；白名单归属按 D8（`brand.externalOrigins` 与 `parseAllowedExternalUrl`），artifact 里的 `LINK_ALLOWLIST` 常量只是替身（D7.7 第 6 条） |
| 标记与图片 | 没有图片、`data:`、HTML 成员；`text` 的链接语法保持纯文本 | 一致 |
| 脚本 | 没有表达式、模板或代码成员；渲染器按 `component` 分派，未知名字不猜测 | 一致 |
| 样式 | `CommonProps` 只有 `title`、`code`、`asOf`、`variant`、`size`、`layout`，没有颜色、字体、尺寸字面值 | 一致 |
| 数值来源 | finance props 做深层数字检查（`hasNumber`）；base 的数字是模型自填的展示值（例如 tool-call 计数），不来自 finance 数据 | 一致，与 D1 的「finance 数值走 snapshotRef」相当 |
| 状态与文案 | `state`、`notice`、`source`、`page` 都不在模型参数里 | 一致 |

#### D7.5 状态的来源

`state` 的八个值全部保留（`handoff.md` 要求每个组件都支持），但只有六种由 Host 判定，另外两种是渲染器投影，不写回条目。

| `state` | 产生者 | 条件 |
|---|---|---|
| `loading` | Host | 同一 task 的规范观测中已有唯一匹配的 `tool_use`，但它的 `tool_result` 还没到：Host 先写入 `loading` 条目并回答 `{ id, rev }`，结果到达后写新 rev。D5 的 5 s 等待针对的是「这一对还没出现」，不是「结果还在算」（D7.7 第 9 条） |
| `ready` | Host | base 组件，或 snapshot 通过形状与 `pointer` 校验 |
| `partial` | Host | `table.total > rows.length`，同时写入 `page { shown, total }`；v1 只有 `table` 有这一条（D7.6 第 5 条） |
| `empty` | Host | 通过校验的 `list.items`、`table.rows`、`change_list.items`、`shareholding.holders` 为空 |
| `unavailable` | Host | 一个已写入的 `loading` 条目最终没有可用快照：`tool_result` 为 `isError: true`、被 spill 成预览、task 尾部发生过清除，或 task 在结果到达前结束（D5）。`notice` 用 Host 的固定文案，不解析数据工具的错误正文（D7.7 第 10 条）。写条目时就解不出的引用不进这个状态，它是一次工具错误 |
| `degraded` | Host | snapshot 通过校验，但序列内部有 `null` 洞（例如基准缺 3 个交易日）：`null` 保持空白，不插值、不当 0，`notice` 写明缺口数量 |
| `failed` | 渲染器 | 数据可用但这一份画不出来：退回 Data 表（D1），没有表可退时给固定文案 |
| `upgrade_required` | 渲染器 | 条目的 `specVersion` 高于渲染器，或 `component` 不在渲染器的实现集（合并顺序造成的 Host/渲染器版本差，D6 末段） |

`loading` 与 `ready` 的主体等高、提示行在每种状态都占位，是 D2 的固定高度要求；上表的六种 Host 状态因此不改变卡片总高度。

#### D7.6 artifact 开放问题逐条裁定

| # | 开放问题 | 裁定 | 理由 |
|---|---|---|---|
| 1 | `replaces` 是不是原位更新的正确机制 | 接受机制本身，Host 侧自动刷新在 v1 否决（`replaces` 最终以 O5 为准） | 与 D2 的「Host 盖章 rev、同 key 原位替换」和 D4 的 actionKey 去重相容。自动刷新会造出第二个 rev 写入者（Host 定时器），且 D5 的解析是 task 作用域，task 结束后活动尾部会过期（D7.7 第 11 条） |
| 2 | `replaces` 指向已不存在的 widget | 接受拒绝：映射为 D6 的 `widget_not_found`；可跨 Turn，但必须是同一 Bot、未被折叠 | 追加为新条目会产生重复，tombstone 会成为第二份权威。不新增条目，因此不计入「每个 Turn 8 个」，rev 上限 100 已是界 |
| 3 | `replaces` 能否改 `component` | 接受「不能」，返回 `widget_invalid` | 组件变了就是新 widget；D2 的固定高度与按 `component` 分派都依赖行实例不变 |
| 4 | `specVersion` 放在哪 | 修改：接受「参数可选、条目必填」；否决「更高版本写成 `upgrade_required` 条目」，按 D6 返回 `widget_invalid` | 状态是渲染器对自己实现集的判断，Host 用模型传来的版本号无法判定（D7.7 第 2 条） |
| 5 | `partial` 怎么表示 | 接受 `table.total` → `page { shown, total }`；否决给 `list` 与 `change_list` 加 `total` | finance 的数值不能由模型提供（D1），`change_list` 的总数只能来自 snapshot；`list` 的 50 项已是硬上限 |
| 6 | 动作要不要带 `rev` | 修改：否决把 `rev` 算进 `actionKey` | 键由 UI 生成一次（`crypto.randomUUID`，与现有 `k8.send` 的 `actionId` 同源）并按 widgetId 存 store 复用；Host 的绑定键是 `(widgetId, actionId)`，与 rev 无关，所以 rev 进键会让同一意图在 rev 变化后绕过 D4 的「只接受一次」。哈希派生的键还能被任何人重算 |
| 7 | 提交如何确认，表单是否锁定 | 接受「Host 写的新 rev 就是确认」；补充：提交后控件进入 pending 并保持同一个 `actionKey`，桥接失败就解锁用同一键重试，成功后保持到新 rev 到达 | D4 对已绑定的 `(widgetId, action)` 拒绝不同 key，用户重试若换键会得到 `method_failed` |
| 8 | `select` 怎么画 | 接受「规格定值、不定控件」 | 控件由 nsh-app 选；高度只依赖本 rev 的选项数，不依赖状态（D2） |
| 9 | `metric` 标签归谁 | 接受渲染器拥有的本地化字典 | artifact 的 `METRICS` 是种子，落在 `nsh-app/src/ui`，en / zh-CN / zh-HK 三份；未知 id 显示原样 id，只影响标签，不影响数值 |
| 10 | 金额单位 | 接受 `financial_trend` 用原始货币单位、`shareholding` 用原始股数 | `currency` 与 `unit` 只出现在四个金额快照上；这条钉进 O4 的数据工具契约，工具返回快照形状时按该单位给数 |
| 11 | 百分比是百分数还是分数 | 接受百分数（`1.23` 表示 1.23 %） | 与现有 web 实现的 `heldPercent`、`freeFloatPercent` 同名同义；#2556 以那份实现核对 |
| 12 | base 的 delta 用 direction 还是 sentiment | 接受两者分离 | `direction` 决定箭头，`sentiment` 决定颜色；base 组件从不使用 `price-up` / `price-down`（D1 只把这两个 token 给价格涨跌） |
| 13 | `tabs` 能否放 finance 组件 | 接受不能 | 每块都要自己的 `snapshotRef` 与 `snapshot`，D6 的块上限与 D2 的高度也会失效 |
| 14 | 哪个 as-of 赢 | 接受 `source.asOf` 赢 | `props.asOf` 只作 base 组件的展示兜底，不是权威；`metric_table` 的单元格只在 as-of 与同列最新不同时显示 |
| 15 | 链接白名单在哪、模型是否被告知 | 部分接受：白名单是 Host 配置；否决「告知模型」 | 白名单归 D8 的 `brand.externalOrigins` 与 `parseAllowedExternalUrl`。被拒的 URL 是 Host 配置问题，条目其余内容仍然有效，整条拒绝会丢掉有效数据；用户在卡片上看到「非链接」与原因 |
| 16 | 渲染器本地化哪些字符串 | 接受 | 只本地化 chrome、metric 标签、单位与数字格式；标题与标签由模型用用户语言写 |
| 17 | 序列空洞是 `degraded` 还是 `partial` | 接受 `degraded` 加 `notice` | 空白保持空白，不插值、不当 0；判定由 Host 从 snapshot 的 `null` 洞计算，确定性，不新增契约 |
| 18 | 「+N more」放哪 | 接受放 Expand 的 Data 页签；否决卡内展开 | 卡内切换会改变行高，违反 D2 的固定高度不变量 |

#### D7.7 与 D1–D8 的冲突及裁定

| # | 冲突 | 裁定 | 理由 |
|---|---|---|---|
| 1 | base 组件计数：§1 与 #2552 写 11，artifact 列 13 | artifact 赢，订正为 13 | 11 来自 `handoff.md` 的条目（`badge`/`status` 合写一条）且当时没有 `link`；`link` 是 D8 的 `{label, url}` 规则在目录里的载体，没有它链接规则只能藏在 `text` 与 `event_timeline` 内部，无法作为一个组件验收 |
| 2 | 未知组件与更高 `specVersion`：D6 由 Host 拒绝，artifact 写 `upgrade_required` 条目 | D6 赢 | 未知组件的 props 无法校验，条目会带未经校验的模型数据（D1、D8 的 fail closed）；`upgrade_required` 描述的是渲染器的实现集与版本，Host 拿自己的目录判定永远为假；模型收到 `issues` 指针才能改正。因此条目 `state` 只承载 D7.5 的六种，`UnsupportedItem` 只作为渲染器投影的形状，`requestedSpecVersion` 由条目自己的 `specVersion` 取代。这不动摇 #2552 的「不得静默丢弃」：模型收到带 `issues` 的结构化错误，可以在回复里说明或改正；不支持卡片仍在版本差与已实现集差时出现 |
| 3 | 错误码命名：D6 的 `widget_*` 与 `snapshot_ref_*`，artifact 的 `invalid_args`、`item_too_large`、`unknown_snapshot_ref`、`replaces_target_missing`、`rev_limit`、`turn_widget_limit` | D6 赢，附映射 | 映射：`invalid_args` → `widget_invalid`；`item_too_large` → `widget_too_large`；`unknown_snapshot_ref` → `snapshot_ref_unresolved`（歧义另报 `snapshot_ref_ambiguous`）；`replaces_target_missing` → `widget_not_found`；`rev_limit` 与 `turn_widget_limit` → `widget_turn_limit`。错误码越少，模型能做的补救越明确 |
| 4 | 拒绝正文：D6 的 `{ error, reason, issues, truncated }`，artifact 的 `{ ok: false, error, detail }`；成功 `{ ok: true, id, rev }` | D6 赢，成功体去掉 `ok` 取 `{ id, rev }` | `submit_result` 的拒绝体就是这个形状，且带 JSON Pointer 的 `issues` 才能让模型定位到 `props` 里的具体字段；`detail` 只有一个字符串，无法结构化。`ok` 是 artifact 自己的信封，两侧都去掉以免出现两种成功/失败判别 |
| 5 | `actionKey` 派生（`ak_` 加对 widgetId、rev、actionId 与规范化 values 的哈希）与 D4 的「UI 生成、按 widgetId 存、重试复用」 | D4 赢 | 见 D7.6 第 6 条 |
| 6 | 链接白名单：artifact 的 `LINK_ALLOWLIST` 常量，D8 的 `brand.externalOrigins` 与 `parseAllowedExternalUrl` | D8 赢 | 白名单是 Host 配置，不是规格数据；判定必须在构造链接控件之前跑，mock 的常量只是替身 |
| 7 | 颜色 token：artifact 的 `ColorToken` 用 CSS 变量（`--price-up`、`--price-down`），D1 把两个涨跌 token 放进 `nsh.json` 的 `theme` | D1 赢 | `ColorToken` 是 mock 的样式面，规格只携带 `variant`、`size`、布局提示；nsh-app 做 token 映射 |
| 8 | 条目 id 与前缀：D2 的 `w<widgetId>` 与 artifact 的 `id` 已经是 `w05` | 澄清 | `widgetId` 就是带 `w` 前缀的条目键本身；`k8.act.itemKey` 与 `replaces` 直接用 `item.id`，再加一次前缀会得到 `ww05` |
| 9 | `loading` 与 D5 的 5 s 等待 | 澄清，两者不重叠 | D5 的等待覆盖「这一对规范观测还没出现」（进度每 250 ms 批量上送）；唯一匹配的 `tool_use` 已存在、只是 `tool_result` 还在算时，按 `loading` 记录，不把慢数据当成错误 |
| 10 | `unavailable`：artifact 从数据工具的 `{ error: 'trading_halted' }` 正文推出状态与文案 | D5、D6 赢 | 成功载荷里缺 `pointer` 是 `snapshot_invalid`，`isError: true` 是 `snapshot_ref_unavailable`；O4 没有定义数据工具的错误正文，Host 解析它就是第二个契约权威。`unavailable` 的文案用 Host 的固定文案，原因由模型写进回复正文或一个 base `status` 组件 |
| 11 | Host 侧自动刷新（开放问题 1 的后半：Host 重跑同一数据工具并写新 rev） | v1 否决 | 第二个 rev 写入者需要自己的节奏、生命周期与成本模型；D5 的解析以 task 为界，task 结束后活动尾部过期，Host 手里没有可重跑的依据（不新建工具结果表）。留给后续 spec 版本 |
| 12 | `snapshot_invalid` 的落地：artifact 的注释是「指针落空或形状不符写 `failed` 条目加 notice」 | D6 赢 | 模型收到 `snapshot_invalid` 才能改正 pointer；条目 `failed` 留给渲染器画不出来时退 Data 表 |

#### D7.8 golden fixture 清单

fixture 的权威是 artifact 的 `Fixtures` 页签（`FIXTURE_DOC`）：7 个 Turn、31 个 widget、`w01`–`w31`，每个都有 args 与 item 两层。#2554、#2555、#2556 从 `_ops/widget-mock/artifact/spec-v1-page.html` 复制，不另造。

**正向 fixture**：`ready` 22 个；`degraded` `w06`（基准缺 3 个交易日）；`loading` `w10`（`get_ttm_metrics` 无结果）；`empty` `w15`（`list` 空数组）；`partial` `w26`（`table.total` 1284、12 行）；`unavailable` `w29`（停牌）；`upgrade_required` `w27`、`w28`；`failed` `w30`、`w31`（见负例）。`w19`–`w23` 覆盖 `form`、`choice` 单选与多选、`progress`、`tabs`、`metric_tiles`。`w07`–`w09`、`w11`、`w14` 覆盖其余 finance 组件。

**`replaces` fixture**：`FIXTURE_DOC.liveUpdate` 两条，`w05`（`price_chart`）与 `w22`（`progress`）各带 `replaces`，各得 `rev: 2`，组件不变、snapshot 与 props 更新。

**负例**（每一个都必须在 v1 得到显式结果，不得静默丢弃）：

| fixture | 负例种类 | v1 的期望结果 | 依据 |
|---|---|---|---|
| `w27` `options_chain` | 组件不在任何目录 | Host 拒绝 `widget_unknown_component`，不写条目 | D7.7 第 2 条 |
| `w28` `specVersion: 2` | 高于 Host 的规格版本 | Host 拒绝 `widget_invalid`；`upgrade_required` 只由渲染器投影 | D7.6 第 4 条 |
| `FIXTURE_DOC.rejected[0]` `replaces: "w99"` | 目标不存在 | `widget_not_found`，不渲染，模型可去掉 `replaces` 重发 | D7.6 第 2 条 |
| `w12` 的 `http://` 与 `javascript:` 链接 | 非 https、非白名单 origin | 条目正常写入，这两个链接显示为纯文本加原因，不产生可聚焦控件 | D8、D7.6 第 15 条 |
| `w13` 的 markdown 链接 | `text` 里的链接语法 | 显示为文本，不构造链接控件 | D8 |
| `w29` 与 `C_TMSQ` 的 `{ error: "trading_halted" }` | 数据工具的错误正文 | 写条目时就已经解不出来，所以是工具错误（`snapshot_invalid`）；数据工具应改用 `isError: true`，则报 `snapshot_ref_unavailable`。同一个失败若发生在条目已经以 `loading` 写入之后，条目就落到 `unavailable`。不解析错误正文（D7.5、D7.7 第 10 条） | D5、O4 |
| `C_TTM` 无结果 + `w10` | 结果仍在计算 | 条目 `loading`，结果到达后写新 rev；task 结束仍无结果则为 Host 的 `unavailable` | D7.5、D7.7 第 9 条 |
| `C_PRLR` 的空 `compare.values` | 空 snapshot（artifact 里 `w31` 取的是 `/statement`，所以这份空 `values` 没有被渲染） | `metric_compare` 的 `values` 为空对象仍通过形状校验，渲染出 `—`；它不是 `empty`。`empty` 只在 D7.5 列的四类行列表上出现，#2556 如果要这个用例，须自己加 fixture | D7.5 |
| `C_KWNE` 的 `"n/a"` 与 `null`（`w30`） | 非数字与 `null` | `"n/a"` 使该条 snapshot 校验失败，v1 报 `snapshot_invalid`（artifact 写 `failed` 条目）；`null` 允许，显示 `—` | D7.4、D7.5、D7.7 第 12 条 |
| `w31` `snapshotRef.pointer` 为 `/statement` 而结果里只有 `compare` | 指针落空 | v1 报 `snapshot_invalid`（artifact 写 `failed` 条目）；模型改 pointer 后重发 | D7.7 第 12 条 |

`failed` 作为**条目状态**在 artifact 里没有 fixture：`w30`、`w31` 是 Host 校验失败的例子，而 v1 把这两类失败放在工具错误上，`failed` 只留给渲染器画不出来。参考渲染器的绘制异常分支在 mock 里也没有被触发，#2555 补一个「数据可用但画不出来」的平铺表回退用例。


### D8. 安全边界

- **秘密输入（I1）**：字段类型枚举挡不住一个标签写着「API key」的普通文本框，用户输入后，值会经 D4 的 K8 send 送给 Bot（`src/host/k8/conversation.ts:112-118`）。因此模型定义的 `form` 只允许预设选项字段：`select` 与 `toggle`，提交值只能是规格中列出的选项。自由输入字段（`text`、`number`、`date`）及其标签只能来自 Host 拥有的、非秘密的表单定义，模型只能按 id 引用；v1 不定义任何这类表单。凭据只经 Keys 流程输入。base 目录中 `form` 的描述相应改为「只含预设选项字段」。`ui/Input` 的 `masked` 变体只在 keys 页面使用（ADR-052 D2 方案 A），widget 目录从不传入。
- **链接**：规格中的链接只以结构化的 `{ label, url }` 出现。渲染前先用 `links.ts` 的共享判定 `parseAllowedExternalUrl`（`nsh-app/src/links.ts:10-22`，`https:` 加 `brand.externalOrigins` 白名单）检查：通过才构造 `LinkText` 控件，点击进入 `openAllowedExternalUrl`（`links.ts:28-38`）；被拒的 URL 显示为纯文本，不产生可聚焦或可点击的控件。`text` 组件的 markdown 固定传 `links: false`（`nsh:website/elements/text-view.md:650`），链接显示为文字，不构造链接控件。能力层只放行 https `openUrl`（`nsh-app/nsh.json:9-11`）。
- **脚本**：规格没有表达式、模板或代码成员，目录是按 `component` 分派的固定代码。
- **标记与图片**：`TextView` 默认解析 raw HTML 与图片（`nsh:website/elements/text-view.md:648`、`:651`），`data:` URI 不受能力管控（`nsh:crates/nsh-core/src/access.rs:2233-2238`）。因此规格没有图片成员，目录的 `text` 渲染固定传 `options={{ html: false, images: false, links: false }}`：HTML 显示为文本，图片显示为 alt 文本，链接显示为文字。Host 不解析 markdown，避免出现第二个 markdown 解析器。
- **样式**：规格只携带 `variant`、`size` 与布局提示，颜色、字体、尺寸字面值被 schema 拒绝。

### D9. 与 #2462 Electron cutover 的顺序

- widget 子 issue 不等 cutover。cutover 受 #2458、#2461 S6、三端 Mixed release CI 与 #2479 四个条件约束，在此之前不产出桌面发布产物（#2462 正文「Cutover PR」）。CI 的桌面 job 只为本 runner 打包并做冒烟检查，不上传任何产物（`.github/workflows/ci.yml:2416-2420`；Windows 另用一次性证书签名，`:2456-2469`），Electron 上的临时显示不会到达用户。
- **#2554 要改 Electron 一处**：Electron `Row` 对 `item.kind` 的 switch 没有 default（`src/renderer/conversation/transcript.tsx:38-55`），直接引用 Host 联合类型（`:2`），根 tsconfig 为 `strict` 但没有 `noImplicitReturns`（`tsconfig.json:9`）。新增 `widget` kind 能编译通过，但会什么都不渲染，属于 #2552 禁止的静默丢弃。#2554 增加一个 `case 'widget'`，渲染显式的不支持文本（语义同 NSH 的 `upgrade_required` 卡片），cutover 时随 `src/renderer/**` 一起删除。
- **#2557 不需要 Electron stub**，但要迁移一处调用：删除 `k8.answer` 会使 Electron `QuestionCard`（`transcript.tsx:19`）失效，#2557 在同一 PR 内把它改为 `k8.act`。Electron 不显示 widget 控件，不会发出 widget 动作。
- 合并顺序为 2553、2559、2554、2557、2555、2556（#2559 由 O1 拆出，阻塞 #2554）。若 cutover 先落地，上述两处 Electron 改动随之取消。

## 3. 对下游的约束

| 约束 | 保护的不变量 | 下游怎么在约束内做同一件事 |
|---|---|---|
| 图表只用 `nsh/base/plot` 的 mark 或 `Canvas` 绘制；目录中不出现 `Image`、`data:` 或 SVG 来源；每个 widget 都有 Data 表 | 模型输出到不了 resvg 与 HTML 解析器；三端原生绘制且不新增能力；数值不依赖 hover | 线、面、柱、虚线、坐标轴与标注用 Plot 的 mark 与 `strokeDasharray`；Plot 不覆盖的小图用 `Canvas` `draw`；图标取 `ui/Icon` 的固定集合 |
| 规格类型与校验器只在 `examples/desktop-bot-app/src/widgets/`；TSX 只 `import type`；规格不进入 `packages/*` | Host 边界只校验一次；QuickJS bundle 保持轻量（ADR-052 D3）；公开包 API surface 与发布图不变（ADR-052 §4） | 渲染器按 `component` 分派，遇到未实现的组件或更高的 `specVersion` 显示 `upgrade_required` 卡片；出现第二个独立发布的消费者时，以新 ADR 迁移归属 |
| 规格只携带语义：`variant`、`size`、布局提示、`{label, url}` 链接；模型定义的 `form` 只含 `select`、`toggle` 这类预设选项字段；没有颜色、字体、样式、图片、HTML、表达式、自由输入、掩码或秘密字段 | I1：模型生成的 widget 收集不到凭据；外链只经 `links.ts`；外观由 `ui` 层 token 决定（ADR-052 D6） | 需要强调就用 `variant`；需要用户选择就给预设选项；确需自由输入时，由 Host 拥有的非秘密表单定义提供，模型按 id 引用；凭据只走 Keys 流程；需要链接就给 `{label, url}`，渲染前用 `parseAllowedExternalUrl` 判定，被拒的显示为纯文本；`text` 用 markdown 子集，渲染时 `html`、`images`、`links` 均为 `false` |
| finance 数值只来自同一 task 中 Host 声明的 MCP 数据工具结果，经 snapshotRef 在规范观测上精确匹配；模型参数中的 finance props 不含数值；Host 不按 adapter 解码事件；尾部发生过清除时拒绝 | 每个数字都能追溯到一次数据工具输出；投影规则只有 adapter 一个权威；匹配不到或无法证明唯一时 fail closed，不猜测 | 数据工具返回与组件 snapshot schema 一致的 JSON（可配 `pointer`），整个事件小于 64 KiB；模型在 `render_widget` 中用同样的 `{server, tool, input}` 引用它；引擎缺规范投影时由 adapter 子 issue 补齐 |
| widget 条目的唯一权威是 Host 的 widget 记录；工具结果不另存表；UI 草稿只在 `store.ts`，按 widgetId 存放 | 单一事实来源；List 回收单元格时草稿不丢失 | 需要旧 snapshot 时读 widget 记录；需要表单状态时读 store 中按 widgetId 存放的草稿 |
| 每个组件在所有状态下总高度相同：提示行在每种状态都占位，`loading` 与 `ready` 的主体等高；锚点基数在第一个 rev 写入时确定 | 视口内的状态切换与 rev 替换不移动阅读位置（NSH List 只补偿视口上方的行）；没有 input 条目的 Turn 也有稳定位置 | 状态差异放在固定高度的提示行与主体内部，不改变卡片高度；验收在真 NSH List 中比较切换前后卡片与下一行的 Y 坐标 |
| 交互只经 `k8.act`，带 UI 生成并复用的 actionKey；`k8.answer` 删除并把 `bridgeVersion` 升到 3；同一 `(widgetId, action)` 只接受一次，由 Host 在同一事务中绑定；不可逆动作先在 UI 确认；审批仍走 `activity.*` | 一条交互路径，重试幂等；新旧 shell 与 Host 互相拒绝；审批保留独立的安全路径 | 回答 question 用 `k8.act`（`itemKey: q<id>`、`action: 'answer'`）；widget 动作用 `k8.act`（`itemKey: w<id>`），不可逆的先弹 `alertdialog`；Turn 进行中提交的动作排队成为下一个 Turn |
| `render_widget` 只经 task-scoped host toolset 声明，不写逐 adapter 代码，不为不支持 `mcpToolsets` 的引擎回退；每次调用与重试都用新断言，经 #2559 的单一验证入口核对冻结的 offer | 一种工具声明机制；每次调用都绑定到仍被授权的 task；cancel 或 End 之后不再接纳调用 | 新引擎声明 `mcpToolsets` 即可获得该工具；audience 固定为 `byok-desktop-widgets`；task 绑定经 [#2559](https://github.com/Ancienttwo/byok-sdk/issues/2559) 的 `host-mcp-task-context` 通道落地 |

## 4. 不在本 ADR 内

- Sankey。NSH `2964346` 的 `nsh/base/plot` 已有 `Sankey` mark（`nsh:website/elements/plot.md:861-880`），可用向量原语画出，满足 #2552 设定的前提；但 base 与 finance 两套目录都没有用到它的组件，v1 不纳入。将来增加只需在目录中新增组件并扩展 schema，不涉及新能力。
- #2462 的打包与 Electron cutover 本身。
- 新增 D2 能力。
- 对话回复 `MarkdownView` 的默认 `html`、`images` 选项。它早于本 ADR 存在（`nsh-app/src/ui/MarkdownView.tsx:24-39`），回复中可以出现 `data:` 图片，ADR-052 D2 已承接该解析面。是否同样关闭，由 NSH UI 层另行决定（调研 §7）。

## 5. Owner 问题与裁定

O1–O4 已由 Owner 于 2026-11-27 裁定（[决议记录](https://github.com/Ancienttwo/byok-sdk/issues/2553#issuecomment-7219557886)）。

- **O1（认证路径，已裁定：路径 A）**：`@byok-sdk/server` 增加显式开关，声明 `host-mcp-task-context`，并用 cloud 现有的验证器验证 task 断言；widget toolset 子进程经 loopback 向 Host 证明自己的 task。该切片是独立的 High 级子 issue [#2559](https://github.com/Ancienttwo/byok-sdk/issues/2559)，阻塞 #2554。
- **O2（已裁定：接受）**：snapshotRef 为 `{ server, tool, input, pointer? }`，取代 mock 的 `{ turnId, toolCallId }`。
- **O3（已裁定：接受）**：v1 只在发起调用的 task 内解析 snapshotRef。
- **O4（已裁定）**：下游 finance 数据工具将改为返回 snapshot 形状的 JSON，单个结果小于 64 KiB inline 上限；Host 只复制、不映射字段。
- **O5（待定）**：原位更新是否采用 `replaces: <widgetId>`。artifact 的立场已核（D7.6 第 1–3、6–7 条，D7.7 第 11 条）：`replaces` 是模型发起的 rev 递增，目标必须存在、同 Bot、未折叠、组件不变、rev < 100；替换不新增条目，因此不计入「每个 Turn 8 个」，也不改变锚点基数（D2）。推荐采纳，并把 Host 侧自动刷新排除在 v1 之外。O5 仍需 Owner 裁定，本 ADR 不据此改状态。
- **D7（已补齐）**：spec v1 的信封、组件目录、状态来源、18 条开放问题裁定、与 D1–D8 的冲突裁定和 fixture 清单，见 D7。
