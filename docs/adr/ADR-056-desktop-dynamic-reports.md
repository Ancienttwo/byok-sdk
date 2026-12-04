---
schemaVersion: archcontext.adr/v1
title: BYOK Bots 桌面多块动态研报：上游布局层 L1、compose_report 只带布局、块身份与单块重试、四个扩展点
status: proposed
decidedAt: 2026-12-04
appliesTo:
  - sdk-root
---

# ADR-056：桌面多块动态研报

> **来源与追踪**：[#2704](https://github.com/Ancienttwo/byok-sdk/issues/2704) 的 D13（多块研报，RFC v3），总 issue [#2694](https://github.com/Ancienttwo/byok-sdk/issues/2694)。AiphaBee 答复的摘要见 [#2704 评论](https://github.com/Ancienttwo/byok-sdk/issues/2704#issuecomment-7399539745)；AiphaBee 的执行版是 Ancienttwo/aiphabee#2448（`docs/plans/dynamic-report-genui.md`，`main @ 2075fd1`）。证据整理在 [研报调研记录](../researches/2026-12-04-d13-dynamic-reports-aiphabee.md)（下称「调研」）。本 ADR 只做设计，不含应用代码；实现 issue 在本 ADR 晋升后开。
> **承接**：[ADR-053](./ADR-053-chat-dynamic-widgets.md)（widget 契约：`render_widget` host toolset、`snapshotRef`、`w<id>` 加 `rev`、固定高度、D6 上限、D8 安全、`upgrade_required`），[ADR-054](./ADR-054-nsh-platform-semantic-tokens.md)（语义 token，只有 `src/ui/tokens.ts` 按平台分支），[ADR-052](./ADR-052-desktop-native-ui-nsh-mixed.md) D2（能力集）与 D6（UI 层规范）。
> **Owner 决定**：2026-12-04 Owner 同意 AiphaBee 的更正（[决议记录](https://github.com/Ancienttwo/byok-sdk/issues/2704#issuecomment-7399706040)），并裁定 L1 放在 `@byok-sdk/protocol` 的 `./report-layout` 子路径，要求「使用最干净最统一的方式，不要硬兼容」「文档可以修正」。据此本 ADR 同时就地修正了 ADR-053 D3 与 ADR-052 §4（见两文末的 2026-12-04 修订）。
> **状态说明**：`proposed`。L1 的位置已定；仍为 `proposed` 只因为 L1 的内容要等 AiphaBee 交付草案与黄金夹具（AiphaBee Phase 1a）才冻结。`dynamic_report.v1` 冻结并经 byok-sdk Owner 批准本 ADR 与 §5 的其余问题后晋升 `accepted`。冻结前 L1 的 schema、上限与规则都是草案，本 ADR 只引用它们的名字和行为，不把草案数值当作本仓库的权威。

## 1. 背景

ADR-053 让模型在对话里放单个 widget。D13 要的是多块研报或看板：模型给出章节、多栏、标签页，加上带引用的解读文字，数据仍由 Host 绑定。AiphaBee 为自己的云端 `/ask` 写了 RFC v3，并就桌面端答复了两次（2026-12-04，[调研](../researches/2026-12-04-d13-dynamic-reports-aiphabee.md) §1）。答复把研报拆成三层：与产品无关的布局层 L1（`dynamic_report.v1`）、各宿主自己的块注册表、各宿主自己的证据守门。

第二次答复（更正）改变了前提：AiphaBee owner 决定（AiphaBee D3）在 BYOK Bots 公版桌面应用之上定制自己的设备端版本，byok-sdk 是上游；并建议 L1 由 byok-sdk 发布（AiphaBee D8；byok-sdk 一侧已由 Owner 裁定，见 D2）。所以本 ADR 不再是「独立宿主复制 AiphaBee 的布局层」，而是「公版实现 L1、渲染与单块重试，并给定制版留出可替换的扩展点」。

L1 不替换今天存在的任何东西：公版没有多块研报，所以没有旧路径需要兼容，也不设 v0 过渡。

上游仍未定的事：AiphaBee D1（云端工具方案 A–D）、D2、Phase 0b 之后的 `REPORT_LIMITS`、D5（「AI 解读」语义角色的名字）、D7（定制版用哪套块）。AiphaBee D8（L1 由 byok-sdk 发布）在 byok-sdk 一侧已由 Owner 裁定（D2）。

## 2. 决定

### D1. 范围与角色

- 公版（`examples/desktop-bot-app`）实现：消费 L1、`compose_report` 工具与 Host 校验、研报存储与投影、nsh-app 渲染、单块重试。
- 公版把四件事做成扩展点（D12）：块注册表、数字白名单的证据来源、禁词表、研报的存储出口。定制版只替换这四处，不改 L1、校验顺序、渲染层或 bridge。
- 公版不受 AiphaBee Phase 3 与 AiphaBee spec §9.15 #4 约束。这两条约束的是 AiphaBee 定制版接入扩展点的方式。公版代码、文案、测试与默认配置里不出现 AiphaBee、`BotConversationDO`、`turns.template` 或其配方名。
- 版本门槛：`LOCAL_BOT_MIN_AGENT_BUILD` 只约束 AiphaBee 定制版。公版用自己的门槛：bridge 版本（D7）、Host store schema 版本，以及渲染层的 `upgrade_required`（D10）。
- 与 AiphaBee D3 的关系：D3 已定为「基于公版定制」，所以扩展点是必需的。若 AiphaBee 以后改回两个独立宿主，公版不需要改：扩展点只是保持默认实现，没有任何默认实现依赖 AiphaBee。若 AiphaBee 定制版以后整体取代其 `apps/local-agent`，影响也只在定制版的扩展点实现里（它的存储出口写 `turns.template`，载荷上限取 `REPORT_LIMITS.maxPayloadBytes` 与 128 KiB 的较小值，块用其设备模板的种类），公版不变。

### D2. L1 的来源与位置

- L1 包括 `dynamic_report.v1` 的 zod schema 与 JSON Schema 快照、`REPORT_LIMITS`、纯函数 `validateReportLayout` 与规则枚举、四个报告级错误码、数字白名单比较器、信封类型、块失败格式与块尝试记录（D4），以及每条规则一个非法样例的黄金夹具。它只依赖 zod，不含 UI、Host 状态或产品词表。
- **位置（Owner 已裁定）**：`packages/protocol/src/report-layout*.ts`，以 `@byok-sdk/protocol/report-layout` 导出，与 `./constants`、`./agent-memory` 并列。这是 L1 唯一的一份：
  - 不新建包；
  - `examples/` 下不放副本；
  - 桌面应用不做再导出的转接层，Host 与 nsh-app（`import type`）直接引用该子路径；
  - AiphaBee 删除自己的 `packages/report-layout`，引用同一个子路径。
- **理由**：
  - 归属不变量（本 ADR 就地写进 ADR-053 D3 与 ADR-052 §4）：UI 与渲染代码不进 `packages/*`；不含 UI 的 schema 或校验器，有不止一个消费者时放进 `@byok-sdk/protocol`。L1 不含 UI，有两个消费者（公版桌面应用；AiphaBee 的 Worker 与定制版），符合这条。
  - `@byok-sdk/protocol` 已经依赖 zod（`packages/protocol/package.json`），已经有子路径导出，AiphaBee 已按 0.48.0 依赖它（先例：它引用 `RESIDENT_MEMORY_MAX_BYTES`）。放进去不给任何消费者增加依赖边，不给发布列车增加包。
  - 子路径只依赖 zod，不引用 protocol 的其他模块，所以 `@byok-sdk/protocol` 主入口的使用者不会把 L1 打进自己的 bundle。
- **备选（否决）**：新包 `@byok-sdk/report-layout`。它要在发布列车、`registry-expectations.json` 与 README 版本提及里各加一项，并做 npm 首发，换来的只是一个与 protocol 子路径等价的边界。
- **子路径带来的门禁**：
  - `packages/protocol/package.json` 的 `exports` 加 `./report-layout`，`tsup.config.ts` 的 `entry` 加 `src/report-layout.ts`。
  - `api-surface/entries.json` 加一条 `@byok-sdk/protocol/report-layout` 记录，写法同 `@byok-sdk/protocol/agent-memory`（`kind: "exports"`、`purpose`、`budgetBytes`、`nodeBuiltins` 全为 false），区别是 `zod: true`、`thirdParty: ["zod"]`；`budgetBytes` 由 `check:api-surface -- --update` 实测后定。`api-surface/protocol.d.ts` 新增 `// entry @byok-sdk/protocol/report-layout` 一节。
  - `packages/client/upgrade-manifest.json` 加一条 `impact: additive` 的条目，覆盖新导出（`check:upgrade-manifest` 要求每个新增的公开导出都属于一条已写的条目）。
  - `check:version-authority` 与 `check:release-graph` 不受影响：它们只按 `packages/*/package.json` 的包名与列车版本检查，子路径不增加包名，版本仍是列车版本（现为 0.48.0）。
  - `docs/spec.md` 增加该子路径的契约一节（产品事实以 spec 为准）。
- **版本对齐**：AiphaBee 交付的黄金夹具逐字放进 `packages/protocol` 的测试；对 `z.toJSONSchema` 的输出做快照测试。schema 一变，快照与 `api-surface/protocol.d.ts` 都会在同一个提交里变化。AiphaBee 随列车版本升级依赖。
- 块仍是 ADR-053 的目录（13 个 base、11 个 finance），由公版块注册表（D12）接入。
- **widget 规格是否也该迁移（核对结果，后续项）**：`examples/desktop-bot-app/src/widgets/` 是不含 UI 的 zod schema 与校验器（`spec.ts`、`validate.ts`、`limits.ts`），符合「不含 UI」。但它目前只有一个消费者：引用它的全在 `examples/desktop-bot-app` 内（Host 的 `src/host/**` 与 nsh-app 的 `import type`）；AiphaBee 云端用自己的目录（RFC v3 §1 G4 的 `packages/financial-facts/src/widgets.ts`），定制版是同一应用的定制构建，不是独立消费者。所以本 ADR 不迁移它。若 AiphaBee D7 选择公版的 11 个 finance 组件或合并两套，AiphaBee 就成为第二个消费者，届时按同一不变量把规格与校验器迁到 `@byok-sdk/protocol/widgets`，同一 PR 删除应用内的那份并改所有引用；迁移时 `validate.ts` 的 `Buffer.byteLength` 换成 `TextEncoder`，因为该子路径的 `nodeBuiltins` 应为 false。建议在 AiphaBee D7 定案时开这个后续 issue。

### D3. Host 契约：`compose_report` 只带布局（方案 D）

采用 AiphaBee 执行版的方案 (D)：`compose_report` 与 `render_widget` 在同一个 widget toolset 里，只带布局；每个数据块引用本 Turn 已成功的 `render_widget` 结果（`widgetId`）。`render_widget` 的参数、结果与 ADR-053 的全部规则不变。

- **声明**：`byok-desktop-widgets` server 增加第二个工具 `compose_report`。toolset id、audience `byok-desktop-widgets`、`taskContext`、`DaemonConfig.hostReservedToolsets` 的登记方式都沿用 ADR-053 D5；`approveTools` 加上 `compose_report`；每次调用和重试都换新断言，经同一个验证入口。K8 执行模板已经要求这个 toolset，不需要改。
- **参数**：L1 的 `composeReportArgs`，但 `blocks[]` 的每一项是 `{ blockId, widgetId }`（`widgetId` 为 ADR-053 的 `w<n>`）。如果冻结的 L1 把块引用的形状交给宿主定义，公版按此定义；如果 L1 固定了引用形状，公版的块注册表把它映射到 `w<n>`，不在布局层加字段。工具描述写明：先用 `render_widget` 渲染每个数据块，最后调用一次 `compose_report`。
- **Host 校验顺序**：
  1. 断言验证（同 `render_widget`）。cancel 或 End 之后报 ADR-053 的 `widget_task_inactive`。
  2. 序列化参数超过 `REPORT_LIMITS.maxSpecBytes` 即拒绝，不再做 schema 校验（ADR-053 D7.1 先量字节的做法）。错误码按冻结的 L1 规则。
  3. `validateReportLayout(args)`（L1 纯函数）：树结构、嵌套、引用闭合、上限。失败报 `REPORT_SPEC_INVALID`。
  4. 以下各步与写入在同一个同步步骤里完成：先 `await server.tasks.attempt(taskId)`，随后同步执行读块记录、各项检查、`BEGIN IMMEDIATE`、事务内 K8 活跃检查、写入、`COMMIT`，中间没有 `await`（与 ADR-053 D5「等待与写入原子步」相同），这样并发的 `replaces` 不会在检查与写入之间改变被引用的 rev。
     - 块注册表解析每个 `widgetId`（D12）：必须属于同一 Bot、同一 Turn、未被 clear 折叠；组件不能是 `choice`、`form`、`confirm_action`（每个 widget 只有一个操作面，ADR-053 D7.3），也不能是 `tabs`（研报有自己的标签页，避免两层标签和 ADR-053 的深度 8 问题）；同一个 `widgetId` 只能被一个块引用。失败报 `REPORT_SPEC_INVALID`，`rule` 用公版自己的 `block_ref_*` 枚举，与 L1 的规则枚举分开。
     - 禁词（D12 扩展点）：作用于各级标题、`narrative.markdown`、`callout.title` 与 `callout.body`。命中报 `REPORT_SPEC_INVALID`，`rule` 按 L1 的禁词规则名。
     - 数字白名单：用 L1 比较器，证据来自 D12 的证据来源。命中不了证据的数字报 `REPORT_NARRATIVE_UNSUPPORTED_NUMBER`。
     - 没有任何块处于 `ready`、`partial` 或 `degraded`（全是 `empty`）报 `REPORT_NO_READY_BLOCK`。
     - 组装载荷（D5），超过 `REPORT_LIMITS.maxPayloadBytes` 报 `REPORT_PAYLOAD_LIMIT`；信封超过 `maxEnvelopeBytes` 是 Host 缺陷（标题有上限），按内部错误处理。
     - 每个 Turn 至多 1 份研报：第二次被接受的调用报 `report_turn_limit`。这一条也挡住了引擎传输重试造成的重复研报（`compose_report` 没有 actionKey）。
     - 经存储出口写入（D5、D12）。
- **数字白名单的默认证据**：被引用块中 finance 条目的快照数值。这些快照按 ADR-053 D5 从本 Turn 自己的 MCP 观测中复制而来，正是模型看过的工具结果被 `pointer` 选中的部分，也是用户在该块里能核对的数字。不取整份工具结果：那样叙述里会出现任何块都没显示的数字，用户无从核对。base 条目的数字是模型自己写的（ADR-053 D7.3，`snapshot: null`），**不算证据**，否则模型可以先把编造的数字写进 `key_value`，再在叙述里引用它。豁免项（日期年份、期间标签、引用标的代码、序号）、四舍五入与单位换算都按 L1 比较器，公版不另写规则。是否放宽 base 块见 §5 O4。
- **错误**：工具结果沿用 ADR-053 D6 的拒绝正文 `{ error, reason, issues, truncated }`，`isError: true`。
  - `error` 取 L1 的报告级码：`REPORT_SPEC_INVALID`、`REPORT_NARRATIVE_UNSUPPORTED_NUMBER`、`REPORT_PAYLOAD_LIMIT`、`REPORT_NO_READY_BLOCK`；或 Host 状态码：`widget_task_inactive`（沿用 ADR-053 D6）、`report_turn_limit`（新增，含义与 `widget_turn_limit` 平行）。L1 的报告级码集合是固定的，Host 状态不属于布局层，所以用 Host 码。
  - L1 的 `{ field, rule }` 转成 `issues` 的一项：`pointer` 是由 `field` 换算的 JSON Pointer，`keyword` 是 `rule`。`REPORT_NARRATIVE_UNSUPPORTED_NUMBER` 的 `message` 带上 `token`：那是模型自己写的文字，改正时需要它；Host 不记日志。
  - 块级失败码沿用 ADR-053 D6 的码，写成 L1 的块失败格式时转为大写（`snapshot_ref_unavailable` → `SNAPSHOT_REF_UNAVAILABLE`），以满足 L1 的 `/^[A-Z][A-Z0-9_]{2,63}$/`。渲染层遇到不认识的码显示通用失败。
- **成功结果**：`structuredContent` 为 `{ id }`（`r<n>`，D5），不带任何数值，与 `render_widget` 只回 `{ id, rev }` 一致。
- **若 AiphaBee D1 落到 (C)**：(C) 是 AiphaBee 云端 `/ask` 的工具选择，公版的工具契约由本 ADR 决定，只要冻结的 L1 允许宿主定义块引用，公版仍用 (D)。若冻结的 L1 要求 `blocks[]` 内嵌 `render_widget` 参数（(C) 的形状），公版改为让 `compose_report` 在调用内按 ADR-053 D5 逐块绑定（块失败照 D4 进研报），而 `render_widget` 变为单块研报。这会改变 ADR-053 的工具契约，须修订 ADR-053 并把 widget 规格升到 `specVersion` 2，同一个 PR 里删除 (D) 的路径，两者不并存。

### D4. 块身份、尝试与单块重试

按 AiphaBee 执行版 §3.5（更正的补充节）：

- **块身份**：每块一个稳定的 `blockId`，被接受后不再改变。块保留它的原始绑定和 `attempts[]`；每次尝试记录状态与失败码，只有成功的那次带 `widgetId` 与快照摘要。`blockId` 由模型在布局里给出还是由 Host 发放，按冻结的 L1；无论哪种，Host 在接受时固定它。
- **失败块**：第一次就失败的块也进研报，状态 `failed`，保留原始绑定以供重试；从没取到数据的块是 `unavailable`。
- **单块重试**：Host 用该块的原始绑定重跑一次，追加一个 attempt，只替换该块的当前 attempt；`blockId`、布局、其他块与叙述文字都不变，`digest` 重算，研报 `rev` 加 1。重试不经模型，不经 K8，不产生输入条目。被重试的块原先没有证据，叙述的白名单不可能依赖它，所以重试后不重做白名单检查。在方案 (D) 下，默认注册表的「原始绑定」就是该块那一次 `render_widget` 调用的已校验参数，重跑即走同一条 校验 → 解析 `snapshotRef` → 构建条目 的路径。
- **默认注册表的实际边界（与 AiphaBee 设想不同之处）**：
  - (D) 下块只引用已成功的 `render_widget` 结果。失败的调用不写条目、不返回 id（ADR-053 D7.1、D7.2），模型拿不到可引用的句柄；模型也看不到可复制的 `toolCallId`（ADR-053 D5）。所以默认注册表的块在接受时都是成功的，不会出现 `failed` 块。
  - finance 绑定只能在发起调用的 task 内、经进程内 MCP 观测索引解析；task 拆除后索引清空（ADR-053 D5「记录位置」、O3，`docs/spec.md:3007-3009`），Host 也不自己调用数据工具（ADR-053 Q1）。所以默认注册表的重跑只在原 task 仍活跃时可能成功，Turn 结束后必然是 `SNAPSHOT_REF_UNAVAILABLE`。
  - 因此：默认注册表对每个块声明是否可重试，原 task 结束后为不可重试，渲染层不显示重试按钮，只显示静音失败状态。重试机制本身完整实现，供绑定可以重跑的注册表使用（定制版的配方、或 D1 落到 (C) 后的内嵌绑定）。默认注册表要不要支持失败块入报、要不要在 Turn 结束后重跑，见 §5 O3。
- **上限**：每块至多 10 次尝试，研报 `rev` 至多 100（与 ADR-053 的 rev 上限同值）。超出时重试报 `method_failed`。
- **并发**：同一块同时只有一次重试在跑；第二次请求等同一结果。重试时块已不在 `failed` / `unavailable`（已有成功尝试）就直接返回当前 `rev`，因此重复点击是幂等的。
- **验收**：L1 黄金夹具中的「一块成功、一块失败 → 仍成报 → 只重试失败块 → 成功块与布局不变」序列（AiphaBee 交付时的夹具名为准）是公版单块重试的验收用例。公版用一个绑定会先失败后成功的测试注册表跑这组夹具，断言成功块的尝试与快照摘要、布局、叙述字节不变，失败块追加一次尝试，`digest` 重算，研报 `rev` 加 1。

### D5. 存储、信封与 `k8.view`

- **Host store**：新增 `reports` 表与 `report_seq` 计数器，store schema 从 5 升到 6，带迁移；更旧的 Host 打开新 store 时按现有规则拒绝（`src/host/store/store.ts:91-98`）。每份研报一行：`bot_id`、`turn_id`、锚点基数、`rev`、L1 载荷（布局与每块的绑定和 `attempts[]`）、信封，以及每个成功尝试所引用的条目副本。
- **为什么复制被引用的条目**：叙述的数字是对着接受时那一 rev 的快照核对的。之后另一个 Turn 用 `replaces` 改写被引用的 widget（ADR-053 O5 允许跨 Turn 替换），研报若跟随新 rev，叙述就会和数字对不上。所以每个成功尝试固定 `(widgetId, rev)` 与快照摘要，Host 在研报行里保存该 rev 的条目副本。widget 记录仍是 widget 当前状态的唯一权威；研报行里的副本是「研报引用了什么」的权威，由摘要寻址，二者是不同的事实。`render_widget` 不因被引用而多出任何拒绝。
- **信封**：L1 的信封（草案 ≤2 KiB：`schemaVersion`、报告 id、`status`、`title`、`layout`、`digest`、`summary` 中的标的、块数、就绪块数、降级块数、`asOf`、`staleDatasets`），字段与兼容规则以冻结的 L1 为准。公版只写被接受的研报，所以默认存储出口写出的 `status` 总是完成；被拒绝的调用不写任何东西（与 ADR-053 相同）。
  - `summary.asOf`：取各成功 finance 块 `source.asOf` 中最早的一个；base 块的 `props.asOf` 是模型写的，不参与。
  - `staleDatasets`：按冻结的 L1 定义计算。若 L1 要求宿主给出过期阈值，公版默认不判过期（空列表），阈值另由 Owner 决定。过期数据照常显示。
- **`k8.view`**：每份研报在 transcript 中是一个条目，`kind: 'report'`，key 为 `r<n>`（Host 计数器的十进制值，不补零，与 `e`、`t`、`q`、`w` 前缀互不相交），带 Host 盖章的 `rev`、L1 `schemaVersion` 与信封，`folded` 与 widget 同规则。条目不带载荷：`k8.view` 每次返回整份快照（ADR-053 D6），完整研报经 D7 的 `k8.report` 按需读取。新 rev 以新对象、同一 key 下发，List 原位替换。
- **锚点**：基数的确定方式同 ADR-053 D2（第一次写入时固定，没有 input 条目时取当时该 Bot 最大的 entry `seq`），位置为 `seq + 0.6875`：在本 Turn 所有 widget（`seq + 0.625`）之后，question（`seq + 0.75`）与 reply 之前。
- **被引用的 widget 仍留在 transcript**：每个 widget 照 ADR-053 显示自己的卡片，研报摘要卡跟在后面。把被引用的卡片折叠进研报会在 Turn 进行中移除视口内的行，违背 ADR-053 D2 的「不移动阅读位置」。是否折叠见 §5 O5。

### D6. 上限

- 布局层上限一律用冻结的 `REPORT_LIMITS`，公版不覆盖。草案为 `maxElements` 40、`maxDepth` 4、`maxBlocks` 8、`maxSpecBytes` 16 KiB、`maxPayloadBytes` 64 KiB、`maxEnvelopeBytes` 2 KiB，Phase 0b 后可能调整；重新落地 L1 时随包更新，公版不改代码。
- Host 自己的配额集中在 `src/widgets/` 的上限模块：每 Turn 1 份研报、每块 10 次尝试、每份研报 100 个 rev。调整数值附夹具即可，不需要修订本 ADR。
- 两处耦合，在冻结时核对：
  - (D) 下每个块消耗本 Turn 一个 widget 配额（ADR-053 D6 每 Turn 8 个，`src/widgets/limits.ts:77`）。草案 `maxBlocks` 8 与之相等；若 Phase 0b 调高 `maxBlocks`，实际块数仍受 widget 配额限制，提高 widget 配额要按 ADR-053 D6 处理。
  - 若冻结的 L1 把块数据计入 `maxPayloadBytes`，草案的 64 KiB 与 ADR-053 单个条目的 64 KiB 上限相同，一个满额的 finance 块就会占满载荷。公版在默认存储出口中只把 L1 载荷（布局与尝试记录）计入，条目副本按 ADR-053 的条目上限各自有界（最多 8 × 64 KiB），由 `k8.report` 按需读取。若 L1 坚持计入块数据，由 §5 O6 决定。

### D7. Bridge

- 新增两个方法，`rendererMethods` 与 `hostMethods` 都加入，类型在 `src/bridge/domains/*.ts`：

  ```ts
  'k8.report': {
    params: { botId: string; itemKey: string };            // itemKey 为 r<n>
    result: { rev: number; payload: Json; items: Json[] }; // L1 载荷，加上各成功尝试引用的条目副本
  };
  'k8.retryReportBlock': {
    params: { botId: string; itemKey: string; blockId: string };
    result: { rev: number };
  };
  ```

- 错误码沿用 `BridgeErrorCode`：未知条目、未知块、块不可重试或不在 `failed` / `unavailable` 为 `invalid_params`；尝试或 rev 达上限为 `method_failed`。不新增错误码。
- `bridgeVersion` 在实现时取当时的值加 1（写本 ADR 时为 8，见 `src/bridge/protocol.ts:22`、`native/byok-shell/src/contract.rs:15`），`schemaVersion` 不变（文件结构没变）。同一 PR 改 `BRIDGE_VERSION`、Rust `EXPECTED_BRIDGE_VERSION` 与版本相关夹具，并通过 bridge 契约测试。

### D8. nsh-app 渲染

先在 `nsh-app/DESIGN.md` 写好研报摘要卡与完整视图的 motion inventory，再写页面代码（ADR-052 D6）。

- **摘要卡（transcript）**：一张 `Card`，所有状态下总高度相同（ADR-053 D2）：标题与副标题各一行（截断），一行计数（块数、降级块数、失败块数，文字加符号），一行报告级「Data as of」，一个固定高度的提示行，页脚是「Open report」按钮。卡片不显示叙述文字和图表。验收照 ADR-053 D2：在真 NSH List 中让视口内的摘要卡换 rev，卡片与下一行的 Y 坐标不变。
- **完整视图**：复用 P7 的 detail 路由（#2702 D11）：窗口至少 1100 pt 时在 inspector 列，较窄时在右侧 `Sheet`，关闭后焦点回到「Open report」（`RestoreFocus`）。`store.ts` 的 `WidgetDetail.widgetId` 改为 `itemKey`（`w<n>` 或 `r<n>`），所有用处在同一个 PR 改完，不保留旧字段。视图有「Report」与「Data」两个标签页，`Technical details`（`Disclosure`）里放 `r<n> · revision <r>`、`dynamic_report.v1`、各块的 `w<n>` 与尝试次数（Owner D12 的做法）。载荷经 `k8.report` 读取，按 `(itemKey, rev)` 存在 `store.ts`，rev 变化时重读。
- **节点映射**（只组合 `src/ui`，缺的外观在 `src/ui` 加 variant）：
  - `report_root`：视图头部（标题、副标题、报告级 Data as of）与纵向堆叠。
  - `section`：节标题与说明（`muted-foreground`），节之间 `Separator tone="subtle"`。
  - `grid`：按 `columns` 分栏；内容宽度不足两栏时退成一栏（inspector 列的 `w-70` 总是一栏）。
  - `tabs` / `tab_panel`：`ui/Tabs`，与 widget 的 `tabs` 同一外观与键盘行为。
  - `narrative`：新的 `ui` 组件（暂名 `AiNarrative`），内部是 `MarkdownView`，固定 `html: false, images: false, links: false`，与 ADR-053 D8 的 `text` 相同；正文下方列出所引用块的标题。
  - `callout`：同一个 `AiNarrative` 外观，带 tone 符号（`info` 为 ⓘ，`caution` 为 ▲ 用 `warning` 色，`neutral` 无符号）与标题；不用 `Notice`，因为 `Notice` 的底色表示应用自己的状态，不应拿来装模型文字。
  - `data_block`：块的主体，复用 widget 卡片的 body 绘制（`WidgetBody` 与目录分派），不带卡片页脚的 Expand（已在展开视图中）。`emphasis: primary` 用该组件的完整主体高度，`compact` 用 `layout: 'compact'`。finance 块下方显示来源与块级 Data as of。
- **四条视觉不变量**（AiphaBee 答复第 7 题，与平台无关）：
  1. 「AI 解读」隔离：`narrative` 与 `callout` 一律在 `AiNarrative` 外观里，带「AI 解读」标签（文字加符号，三种语言都有），与已核验的数据块在底色和左侧竖线上分开。base 块是模型写的，在研报里同样标注为模型撰写（同一标签与外观），不与 finance 块混为已核验数据。
  2. 缺失值留空：研报中的缺失值显示为空，`accessibilityLabel` 读作「无数值」。ADR-053 目前规定显示 `—`（ADR-053 D7.2、D7.3、D7.4；`nsh-app/src/features/conversation/widgets/data.ts:34`、`finance/format.ts:25`），同一个值在研报里和单独卡片里显示不同不可取，是否整体改为留空见 §5 O7。
  3. Data as of：报告级（视图头部与摘要卡）与块级都显示；过期数据照常显示，不隐藏。
  4. 块失败用静音状态：`failed`、`unavailable` 与渲染层的绘制失败都用 `muted` / `muted-foreground` 加符号与文字，不用 `destructive`。
- 用户可见文案不出现 Host、BYOK、OAR 等词；`upgrade_required` 文案用 `{app}` 占位。每条新文案同时进 `en.json`、`zh-Hans.json`、`zh-Hant.json`。只用键盘、只用读屏能打开研报、在标签页间切换、读到「AI 解读」标签与每块的 Data as of，是验收项。

### D9. 语义 token：AI 解读外观

在 ADR-054 的三层结构里加一组语义 token（ADR-054 D2 当时写明「不加 `ai-surface`（#2694 D13）」，本 ADR 即 D13 的答案）。名字暂定，AiphaBee D5 定名后对齐改名，同一个 PR 改完，不保留旧名：

| Token | 用途 | Light | Dark | `theme.test.tsx` 门槛 |
|---|---|---|---|---|
| `ai-narrative` | `AiNarrative` 底色 | `#f2f1fc`（`systemIndigo` 8% 叠在 `card` 上） | `#34344b`（暗色 `systemIndigo` 16% 叠在 `card` 上） | 与 `card` 的差别由竖线承担，不设对比度门槛 |
| `ai-narrative-foreground` | 叙述正文与「AI 解读」标签文字 | `#000000` | `#ffffff` | 对 `ai-narrative` ≥ 4.5:1（约 18.8 / 12.1） |
| `ai-narrative-rule` | 左侧竖线与标签符号（非文字） | `#5856d6`（`systemIndigo`） | `#7d7aff` | 对 `ai-narrative` 与 `card` ≥ 3:1（约 5.1 / 3.5，对 `card` 约 5.7 / 4.1） |

- `muted-foreground` 在 `ai-narrative` 上（引用块标题）也纳入 4.5:1 门槛（约 4.7 / 4.8）。
- 两种外观都给值，写进 `nsh.json` `"theme"` 与 `DESIGN.md` §3；不分平台，不进 `tokens.ts` 的平台表。组件只用 `bg-ai-narrative`、`text-ai-narrative-foreground`、`border-ai-narrative-rule`。定制版按 ADR-054 §3 只覆盖这三个 token 换主题。

### D10. 兼容

- 公版的 shell 与 Host 一起发布，bridge 版本不同时 `hello` 互相拒绝（D7）；更旧的 Host 拒绝打开新 store（D5）。所以旧桌面不会收到研报。
- 同一构建内渲染层落后于 Host（合并顺序，或定制版的块注册表新增了渲染层没有的块种类），以及载荷的 `schemaVersion` 或某个节点类型不被渲染层认识时：摘要卡显示 ADR-053 的 `upgrade_required` 外观（「This report needs a newer version of {app}.」与「Check for updates…」，组件与版本只进 Technical details），不猜着渲染。完整视图中单个未知块种类显示该块的 `upgrade_required`，其余照常。
- Host 只接受它认识的 `schemaVersion`；未知版本是 `REPORT_SPEC_INVALID`，不写条目（与 ADR-053 D7.1 对 `specVersion` 的处理一致）。
- `upgrade_required` 是唯一的回退。公版今天没有研报，L1 不替换任何现有路径，所以没有 v0 格式、没有旧研报的读取分支，也不为没有 `attempts[]` 的块保留形状。

### D11. 安全

继承 ADR-053 D8，不放宽：

- 规格没有 HTML、图片、链接、表达式或样式成员。叙述与 callout 的 markdown 渲染固定 `html: false, images: false, links: false`；AI 文字中的链接只显示为文字，不构造链接控件。Host 不解析 markdown。
- `citations` 只能是同一研报的 `blockId`，由 L1 的引用闭合规则检查。
- 研报不含交互块（D3），不经研报收集任何输入；重试是 Host 自己的动作，不向 Bot 发送消息。
- 默认禁词表至少拦截凭据形状的字符串（O2），保护 ADR-053 I1：模型不能借研报正文回显凭据。

### D12. 扩展点

四个扩展点各是 Host 侧的一个接口加一个默认实现，组装在 `src/host/compose.ts`；定制版只替换实现，不改调用方。L1、校验顺序（D3）、渲染层与 bridge 不是扩展点。

| 扩展点 | 默认实现 | 接口要点 |
|---|---|---|
| 块注册表 | ADR-053 目录，按本 Turn 的 `widgetId` 解析（D3、D4） | 解析块引用为已校验条目或失败尝试；声明块是否已核验（数值来自宿主绑定）、是否可重试；重跑原始绑定 |
| 数字白名单证据 | 被引用的已核验块的快照数值（D3） | 对一个块返回模型看过、且该块会显示的数值 |
| 禁词表 | 凭据形状的字符串，其余见 §5 O2 | 返回规则名与命中位置 |
| 存储出口 | Host store 的 `reports` 表（D5） | 在 D3 的事务里写入；重试时替换块的当前尝试；`k8.view`、`k8.report` 与重试只从 Host store 读 |

约束与理由见 §3。

### D13. 上游未定项及其后果

| 上游项 | 本 ADR 的处理 |
|---|---|
| AiphaBee D1（A–D） | 公版先按 (D) 设计。落到 (C) 的后果见 D3 末条 |
| `REPORT_LIMITS`（Phase 0b 后） | 引用不复制；冻结后随包更新（D6） |
| AiphaBee D5（「AI 解读」角色名） | 暂用 `ai-narrative*`，定名后改名（D9） |
| AiphaBee D7（定制版用 6 个 `ResearchWidgetKind`、11 个 finance 组件或合并） | 不影响公版：块注册表是扩展点，定制版注册自己的块种类与渲染；公版渲染层遇到不认识的种类按 D10 处理 |
| AiphaBee D8（L1 由 byok-sdk 发布） | byok-sdk 侧已裁定为 `@byok-sdk/protocol/report-layout`（D2）；AiphaBee 删除自己的 `packages/report-layout` |
| `patch_report`（AiphaBee Phase 2） | 推迟。v1 只有 D4 的单块重试，不对外暴露通用 patch |

### D14. 分期与验收

实现在本 ADR 晋升后开始，切片如下，各自一个 PR：

1. **L1（`@byok-sdk/protocol/report-layout`）**：zod schema、`REPORT_LIMITS`、`validateReportLayout`、比较器、信封、块尝试格式；AiphaBee 的黄金夹具逐字放入测试，每条规则一个非法样例全部通过；`z.toJSONSchema` 快照测试；按 D2 更新 `exports`、`tsup` 入口、`api-surface/entries.json` 与 `protocol.d.ts`、`upgrade-manifest.json` 与 `docs/spec.md`，跑 `check:api-surface`、`check:upgrade-manifest`、`check:version-authority`、`check:release-graph`。
2. **Host**：`compose_report` 工具、四个扩展点接口与默认实现、store schema 6 迁移、`report` 条目投影、`k8.report` 与 `k8.retryReportBlock`、`bridgeVersion` 加 1。测试覆盖：每个 `REPORT_*` 码与 `report_turn_limit`、`widget_task_inactive`；`block_ref_*` 的每种情形（其他 Turn、其他 Bot、已折叠、交互组件、`tabs`、重复引用）；白名单（四舍五入、`%`、倍、x、万、亿、bn、m、k，豁免项，base 块不算证据）；跨 Turn `replaces` 后研报内容不变；载荷与信封上限；D4 的重试验收夹具、尝试上限、并发与幂等；默认注册表在 task 结束后报不可重试。
3. **nsh-app**：先写 `DESIGN.md` 的 motion inventory；`AiNarrative`、摘要卡、完整视图、节点映射、三个 token 与 `theme.test.tsx` 门槛、三种语言文案。测试覆盖：真 NSH List 中摘要卡换 rev 不移动下一行；1100 pt 两侧的 inspector 与 `Sheet` 切换和焦点返回；未知 `schemaVersion`、未知节点、未知块种类的 `upgrade_required`；四条视觉不变量各一个用例；只用键盘与只用读屏完成打开与阅读；light 与 dark。
4. **真实模型检查**：至少 claude、codex、pi 三个已有规范投影的引擎，用 AiphaBee case 集改写的研报场景（单标的、双标的、看板扩展）跑完整 Turn。记录 `tools/list` 中两个工具的 schema 字节数、每份研报的工具调用次数、各拒绝码的比例（特别是白名单拒绝），结果写进 `docs/researches/`。若白名单拒绝过多，按 O4 回到 Owner。

## 3. 对下游的约束

| 约束 | 保护的不变量 | 下游怎么在约束内做同一件事 |
|---|---|---|
| L1 只在 `@byok-sdk/protocol/report-layout` 中有一份；公版与定制版都直接引用该子路径，不复制、不做再导出转接、不在 L1 加产品字段 | 所有宿主对同一份研报做同样的校验与渲染判断；schema 变化在一个提交里可见（api-surface golden 与 JSON Schema 快照） | 需要新的节点或规则时向上游提出，随 L1 新版本发布；产品专属的东西放进四个扩展点 |
| 块注册表是唯一决定「一个块是什么、数据从哪来、是否已核验、能否重试」的地方；被标为已核验的块，其数值必须来自宿主绑定的数据，不能来自模型参数 | 用户看到的「已核验」数据都能追溯到宿主绑定，模型写的内容总是带「AI 解读」外观 | 定制版注册自己的块种类（例如设备模板的配方），提供它的绑定、重跑与已核验标记；模型撰写的块注册为未核验，渲染层自动加标签 |
| 数字白名单的证据只能是被引用块中、模型看过且该块会显示的数值；证据来源不能返回「全部放行」 | 叙述中的每个非豁免数字，用户都能在所引用的块里找到 | 定制版替换证据来源，返回其块数据（例如配方结果）中模型看过且显示的数值；需要比例或增长率时，由数据工具或配方把它作为数据给出，不由模型推算 |
| 禁词表只决定词表，不改变命中后的处理（`REPORT_SPEC_INVALID`）；默认表中的凭据形状规则保留 | 模型不能借研报正文回显凭据（ADR-053 I1）；命中的处理在所有构建中一致 | 定制版替换为自己的业务词表，并在其中保留凭据形状规则 |
| 存储出口在 D3 的事务里写入；Host store 仍是桌面 transcript、`k8.report` 与重试读取的唯一来源；发布到别处的副本不读回 | 桌面上每份研报只有一个权威；重试与投影不依赖外部服务是否可用 | 定制版的出口先写默认的 Host store，再在提交后以研报 id 为幂等键发布到自己的后端（例如设备回复接口），重试后以同一 id 再发布 |
| 研报只引用已提交的 widget 条目副本，不在 `render_widget` 上加新的拒绝 | ADR-053 v1 的契约不变；研报内容与叙述在接受后不随 `replaces` 漂移 | 需要更新数据时开新 Turn，重新渲染块并组成新研报 |
| 「AI 解读」外观只经 `ai-narrative*` 语义 token | 换主题不需要改组件；定制版的外观与公版的隔离规则一致 | 定制版按 ADR-054 §3 覆盖这三个 token |

## 4. 不在本 ADR 内

- `patch_report` 与通用 RFC 6902 补丁（AiphaBee Phase 2）；`filter_bar`、`visibleWhen`、`kpi_strip`、`valuation_sensitivity`；CSV 与打印导出。
- 流式输出与客户端联动筛选。
- AiphaBee 定制版的扩展点实现、其 `LOCAL_BOT_MIN_AGENT_BUILD`、其 spec §9.15 #4 修订。
- 研报的跨 Turn 引用与跨 Bot 引用。
- ADR-053 回复 `MarkdownView` 默认选项的问题（ADR-053 §4 已列出）。

## 5. Owner 问题

O1 已裁定；O2–O9 待 Owner 决定。

| # | 问题 | 选项与影响 | 建议 |
|---|---|---|---|
| O1 | L1 放在哪里（AiphaBee D8 的 byok-sdk 侧） | **已裁定（2026-12-04）**：`@byok-sdk/protocol/report-layout`，不新建包、不留副本（[D8 决议](https://github.com/Ancienttwo/byok-sdk/issues/2704#issuecomment-7399718666)） | 见 D2 |
| O2 | 公版默认禁词表 | 只拦凭据形状（API key 前缀、Bearer token 等）；或再加投资建议措辞（「买入」「卖出」「目标价」）。公版是通用桌面应用，投资措辞是金融产品规则 | 默认只拦凭据形状；投资措辞由定制版自己加 |
| O3 | 默认注册表要不要支持失败块入报与 Turn 结束后的重试 | (i) v1 不支持：默认注册表的块都是成功结果，重试只供可重跑的注册表使用（D4）。(ii) Host 在活跃 task 内记录失败的 `render_widget` 调用，模型用 `{ component, snapshotRef }` 指认它，失败块入报，重试只在 task 活跃时有效。(iii) 允许 Host 在 Turn 结束后自己按 `snapshotRef` 重新调用数据工具：需要修订 ADR-053 D5 与 Q1，并在 SDK 中提供 task 之外运行 toolset 的途径 | (i)。(ii) 的重试窗口在研报组成后几乎立即关闭；(iii) 新增一条数据来源，应另立 ADR |
| O4 | base 块的数字能否作为白名单证据 | 不能（默认）：通用研报的叙述无法引用模型自己写的数字。能：叙述可以引用 base 块的数字，二者都带「AI 解读」外观，但白名单不再证明数字来自数据工具 | 不能；真实模型检查后若通用研报被频繁拒绝，再议 |
| O5 | 被引用的 widget 卡片是否折叠进研报 | 留在 transcript（默认，不移动阅读位置，但卡片与摘要卡重复）；或研报接受后从 transcript 投影中隐藏（更整洁，但 Turn 进行中视口内的行会消失） | 留在 transcript |
| O6 | 若冻结的 L1 把块数据计入 `maxPayloadBytes` | 接受 64 KiB（一个满额 finance 块即占满）；或请上游提高；或公版在默认出口中不计入条目副本（D6 的做法），与 L1 的计法不同 | 请上游只计布局与尝试记录；不行则在冻结前回到 Owner |
| O7 | 缺失值的显示 | 研报与单独 widget 卡片统一改为留空（修订 ADR-053 D7.2–D7.4 的 `—`，同一个 PR 改渲染与测试）；或研报内留空、卡片仍为 `—` | 统一留空，读屏读作「无数值」 |
| O8 | 是否在 AiphaBee D1 定案前采用 (D) | 现在按 (D) 实现；或等 D1 | 按 (D)。公版的工具契约不依赖 AiphaBee 云端的选择，只依赖 L1 允许宿主定义块引用（D3） |
| O9 | 每 Turn 研报数 | 1（默认，挡住重复调用）；或更多 | 1 |
