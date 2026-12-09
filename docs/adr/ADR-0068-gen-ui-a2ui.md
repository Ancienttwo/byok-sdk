---
schemaVersion: archcontext.adr/v1
title: 生成式 UI 改用 A2UI v1.0：gen-ui 渲染包、Host 绑定规则与可插拔目录
decidedAt: null
appliesTo:
  - capability.sdk.sdk-root
  - module.sdk.ui-runtime
  - module.sdk.protocol
---

# ADR-068：生成式 UI 改用 A2UI v1.0

> **来源与追踪**：[#2968](https://github.com/aimpact-inc/byok-sdk/issues/2968)。评估与探针见 [A2UI 评估记录](../researches/2026-12-09-2968-a2ui-genui-evaluation.md)（[#2969](https://github.com/aimpact-inc/byok-sdk/pull/2969)，下称「评估」）。
> **承接与修订**：[ADR-052](./ADR-0052-desktop-native-ui-nsh-mixed.md) §4 的归属规则、[ADR-053](./ADR-0053-chat-dynamic-widgets.md)、[ADR-056](./ADR-0056-desktop-dynamic-reports.md)、[ADR-062](./ADR-0062-report-patches.md)。逐条处置见 §3。
> **签核状态**：草稿。§6 的 Owner 问题裁定后，填写 `decidedAt` 并合并。本文对现有实现的陈述以 `main @ 2baa92121` 为基线并标出 `file:line`；ADR 原文与代码不一致时，以代码为准。

## 1. 背景

公版桌面应用的生成式 UI 用的是自己的契约：
- ADR-053 规定 `render_widget`，目录有 13 个 base 组件和 13 个 finance 组件（`examples/desktop-bot-app/src/widgets/spec.ts:191-249,325-476`）。
- ADR-056 与 ADR-062 规定多块研报的布局层 L1，以 `@byok-sdk/protocol/report-layout` 发布。
- 渲染层在 `nsh-app/src/features/conversation/{widgets,reports,finance}`，不含测试与夹具共 3,363 行，直接依赖 `store.ts`、`brand.config.ts`、`i18n.ts` 和应用的 `ui/`。

Owner 要把生成式 UI 做成可复用的 NSH 包，一次做完，给其他项目的 Agent 功能共用。
- **包的位置**：[aimpact-inc/gen-ui](https://github.com/aimpact-inc/gen-ui)，Apache-2.0。Owner 的项目自 2026-12-09 起默认用 Apache-2.0。
- **已知的两个独立消费者**：公版桌面应用，和 AstroZi 的命理应用。AstroZi 的 NSH 组件 `@iching/ui`、`@iching/bazi-ui` 目前在 `astrozi-ai/bazi`，之后迁到 `astrozi-ai/mingli-ui` 与 `astrozi-ai/fengshui-ui`。

评估的结论（评估 §1–§7）：
- A2UI v1.0 的「一份协议、各平台原生渲染器、一致性测试套件」与 NSH 相符。
- A2UI 协议本身不能保证模型写的数字进不了数据组件：几乎所有值都可以填字面值，模型也能写数据模型（评估 §2）。这一保证要靠 Host 规则补上。
- `@a2ui/web_core` 0.17.0 在 `nsh test` 的加固环境下能处理 v1.0 消息，并按目录拒收字面值。它的 release 包有 331.5 KB，带 zod 3；公版现在用 zod 4（评估 §3）。
- json-render 的价值主要在 JS 框架渲染器，NSH 用不上（评估 §4）。

## 2. 决定

### D1. 分层与权威

| 层 | 内容 | 权威 |
|---|---|---|
| 模型面 | 模型调用的 MCP 工具及其参数 | Host。形状见 O1 |
| Host 规则 | 数据绑定、叙述数字证据、禁词、上限、`rev`、单块重试、存储 | Host。代码放哪见 O3 |
| 线路 | Host 到渲染层的消息 | A2UI v1.0（D2） |
| 渲染 | NSH 组件树 | gen-ui（D4） |
| 目录 | 组件 schema 与实现 | 各领域仓库（D5） |

### D2. 线路：A2UI v1.0

- **一个条目一个 surface。** transcript 里的每个生成式 UI 条目（今天的 widget 或研报）对应一个 surface。Host 保存它的权威状态：组件表、数据模型、`rev` 和块尝试。
- **按 `rev` 传快照。** 渲染层按 `(botId, itemKey, rev)` 读条目时，Host 返回该 `rev` 的完整快照：一条 `createSurface`，内联 `components` 与 `dataModel`（v1.0 允许内联，`a2ui:specification/v1_0/json/agent_to_renderer.json:57`）。
  - 同一 `surfaceId` 再次 `createSurface` 是 `INTEGRITY_ERROR`（`a2ui_protocol.md:178`），所以 `surfaceId` 由条目 id 与 `rev` 组成，例如 `w12.r3`。渲染层换 `rev` 时丢弃旧 surface。
  - bridge 上不流式传 `updateComponents`。nsh-app 今天按 `rev` 重读的方式不变（`nsh-app/src/store.ts:895-924`）。
- **回传只有 action。**
  - `sendDataModel` 固定为 false。
  - 渲染层只回传 `action`，由 Host 映射到 `thread.act`。`actionKey` 的幂等规则不变（`examples/desktop-bot-app/src/host/store/store.ts:603-626`）。
  - 渲染层的 A2UI `error` 消息只进诊断日志，不进模型上下文。

### D3. Host 绑定规则

三条规则合起来，保证数据组件显示的数字都来自 Host 绑定的数据。这正是今天 `snapshotRef` 加 finance 组件封闭 props（`spec.ts:478-511`）提供的保证。

1. **宿主绑定组件的数据 props 只接受绑定。** 目录 schema 给这些 props 的类型只有 `DataBinding`（`{"@path": string}`，`additionalProperties: false`，`a2ui:specification/v1_0/json/common_types.json:104-114`），没有字面值分支。评估的探针显示 web_core 会对这种 prop 上的字面值报 `VALIDATION_FAILED`。
2. **数据模型只由 Host 写。**
   - 模型通道不能带 `updateDataModel`，也不能带 `createSurface.dataModel`。
   - Host 把解析后的绑定写到保留路径 `/bindings/<name>`，块状态写到 `/status/<componentId>`。今天的绑定是 `snapshotRef` 从本 task 的 MCP 观测里解析出的结果（`examples/desktop-bot-app/src/host/widgets/snapshot.ts:87-100`）。
   - 宿主绑定组件的 `@path` 必须落在它所用绑定的 `/bindings/<name>` 之下。这一条由 Host 校验，不依赖目录 schema 的 `pattern`（未验证，评估 §2）。
3. **目录不声明从字面值写数据模型的函数**，例如 A2UI MCP 目录的 `updateDataModel` 函数（`a2ui:catalogs/mcp/v1/catalog.json:176-194`）。

模型填写的组件（表格、键值、指标卡等）照旧可以带模型写的数字。这些数字不作为叙述的证据，也不能做数据块（ADR-056 O4、O11 不变）。

叙述数字检查（`packages/protocol/src/report-layout-numbers.ts:186-217`）与禁词检查在 Host 写入前运行，与线路格式无关，所以保持不变。

### D4. 渲染包 gen-ui

- **形态。** gen-ui 是 NSH 包，经 `nsh.json` 的 `github` 依赖引用，与 `fin-ui` 相同（`nsh-app/nsh.json:135-138`）。它不进 `packages/*`（ADR-052 §4）。
- **内容。**
  - v1.0 surface 状态：组件表、数据模型、路径解析与模板子项。
  - NSH 适配层：把解析好的节点交给目录实现，结构参照 A2UI Swift 渲染器（评估 §4）。
  - 目录注册 API。
  - 块状态与重试的外观。
  - `upgrade_required` 外观。
- **一致性。**
  - gen-ui 跑 A2UI 的 `core/adapter_conformance.yaml` 与 `core/accessibility.yaml`。`axeCore` 检查需要 DOM，登记为不支持。
  - 校验类用例由 Host 一侧的 harness 运行。gen-ui 在 `allowed_skips.yaml` 里用「由另一个 harness 运行」这一允许理由登记（`a2ui:conformance/allowed_skips.yaml:1-36`）。
- **由应用注入。** i18n、品牌 token（经 `nsh.json` `"theme"`）、外链白名单源、导出钩子（CSV 与打印，D6）。
- 渲染层是否自带校验见 O2。

### D5. 目录

- **目录定义是唯一来源。** 每个目录一份 A2UI `catalog_definition` JSON（`catalog.json`）。它是组件 schema 的唯一来源，Host 校验和给模型的说明（`instructions`）都从它生成。应用里不再另写组件的 zod schema。
- **归属。**
  - **gen-ui 标准目录**：布局（列、行、卡片、标签页、列表）、带 `citations` 的叙述与提示框、表格、键值、指标卡、徽章、状态、进度、链接、选择、表单、确认、筛选（D6）。
  - **fin-ui 金融目录**：今天的 13 个 finance 组件。
  - **astrozi-ai 的命理目录**：在 `mingli-ui` 与 `fengshui-ui`。
- **版本与未知目录。**
  - `catalogId` 是不透明字符串，带主版本号，例如 `aimpact-inc/gen-ui/standard/v1`。
  - 不认识的目录（`CATALOG_NOT_FOUND`）或组件（`UNKNOWN_COMPONENT_TYPE`）一律显示 `upgrade_required`，不猜着渲染（ADR-056 D10 的做法不变）。
- **宿主绑定由目录判定。**
  - 一个组件的数据 props 只接受绑定，它就是宿主绑定组件。
  - 这取代 `ReportBlockRegistry.kindClass` 的手写分类（`examples/desktop-bot-app/src/host/reports/defaults.ts:38`）。

### D6. 筛选、可见性与导出

- **筛选组件。** A2UI v1.0 没有条件可见。标准目录提供 `FilterBar` 和容器组件 `Show { filter, in, child }`，承接 ADR-056 D16 的 `filter_bar` 与 `visibleWhen`。
- **筛选值留在本地。** 筛选值是渲染层的本地状态，写在 `/ui/filters/<id>`。`sendDataModel` 为 false，所以筛选值不回传 Host。
- **穷举检查。** 任何筛选组合下显示的容器都要有可见子元素（`filter_empty_container`）。这一检查留作 Host 规则。
- **导出。** CSV（ADR-056 D17）与打印（D18）仍由应用实现。表格数据从目录实现提供的表格投影读取，取代今天的 `blockTables`。`shell.saveFile` 与 `shell.print` 两个 bridge 方法不变。

### D7. Host store

- **schema 升版。** `SCHEMA_VERSION` 从 14（`examples/desktop-bot-app/src/host/store/store.ts:36`）升一版，存 surface：组件表、绑定、`rev` 与块尝试。
- **不写迁移器。** 按 ADR-057 D9 不写迁移器：旧 store 打开即拒绝，并提示新建（`store.ts:157-165`）。升级后，用户的旧对话与其中的 widget、研报不会带过来。

### D8. 前置门 S0 与证伪条件

S0 在 gen-ui 仓库内完成，下列各项全部成立后才开始 S1。

1. **渲染证明。** gen-ui 用 A2UI 消息在 NSH 中渲染 fin-ui 与 `@iching/bazi-ui` 两个目录。宿主绑定 props 拒收字面值。adapter conformance 子集通过。
2. **运行环境。** web_core 的 `Catalog.fromJson` 在三处跑通：NSH 加固环境、Host 所在的 Node/Bun、AiphaBee 所在的 Cloudflare Workers（不允许运行时生成代码）。评估只在 NSH 下用手写 zod schema 跑过 web_core。
3. **语义可表达。** 下列三项都能用目录 props、数据模型状态或 Host 规则表达，不改 A2UI 的语义：
   - 引用（`citations`）；
   - 块尝试与单块重试（ADR-056 D4）；
   - `upgrade_required`。

任何一项不成立就停止切换，保留现有契约，并在 #2968 记录原因。

### D9. 分片

| 分片 | 仓库 | 内容 | 前置 |
|---|---|---|---|
| S0 | gen-ui | D8 的三项证明 | O1–O3 裁定 |
| S1 | gen-ui | 渲染层、标准目录、一致性 harness | S0 |
| S2 | fin-ui | `catalog.json` 与组件实现 | S1 |
| S3 | byok-sdk | 真实模型检查（O1 改变模型面时）；做法同 ADR-056 D14 | S1。付费调用需 Owner 批准 |
| S4 | byok-sdk | 切换，一个工作包：Host 工具与校验、store（D7）、bridge 升版、nsh-app 改用 gen-ui；删除 `src/widgets/`、旧渲染层与 `@byok-sdk/protocol/report-layout`（去向见 O3） | S2、S3；AiphaBee 迁移（O4） |
| S5 | astrozi-ai | 命理目录与 AstroZi 接入 | S1 |

S4 删除 `@byok-sdk/protocol/report-layout` 是破坏性变更：AiphaBee 云端与定制版都引用它（ADR-056 D2，ADR-062 D7）。按无双路径规则，S4 要与 AiphaBee 的迁移同一 train 发布。这个时间由 AiphaBee 决定，所以记为 S4 的阻塞项。

## 3. 对现有决定的处置

| 决定 | 处置 |
|---|---|
| ADR-052 §4 归属规则（UI 不进 `packages/*`；无 UI schema 有多个消费者时进 protocol 子路径） | 前半条不变；后半条按 O3 修订 |
| ADR-053 D1 图表原语 | 不变，由目录实现采用 |
| ADR-053 D2 `w<id>` 加 `rev`、固定高度 | `rev` 保留为 Host 规则；条目 id 进入 `surfaceId`（D2）；固定高度移入目录实现 |
| ADR-053 D3 规格归属在应用内 | 取代：目录（D5） |
| ADR-053 D4 bridge `k8.act` | 保留（今天是 `thread.act`），由 A2UI `action` 映射（D2） |
| ADR-053 D5 `snapshotRef` 在 MCP 观测索引解析 | 保留为 Host 规则，结果写入 `/bindings/<name>`（D3） |
| ADR-053 D6 上限与错误码 | 上限数值保留为 Host 规则（`examples/desktop-bot-app/src/widgets/limits.ts:7-49`）；错误码随 O1 的模型面重定 |
| ADR-053 D7 Spec v1 | 取代：目录与 A2UI 组件 JSON |
| ADR-053 D8 安全边界 | 保留：封闭 schema 改由目录表达；外链白名单与 inert Markdown 由应用注入 gen-ui |
| ADR-053 D9 与 Electron cutover 的顺序 | 已完成，无影响 |
| ADR-056 D1 范围与角色 | 扩展点角色保留；块注册表由目录判定取代（D5） |
| ADR-056 D2 L1 位置 | 取代，去向见 O3 |
| ADR-056 D3 `compose_report` 只带布局 | 随 O1 重定 |
| ADR-056 D4 块身份与单块重试 | 保留为 Host 规则；状态写 `/status/<componentId>`，重试由 action 触发（D8 第 3 项须证明） |
| ADR-056 D5 存储与信封 | 存储随 D7 改；摘要信封保留为 Host 投影 |
| ADR-056 D6 上限 | 保留为 Host 规则（`packages/protocol/src/report-layout.ts:23-35`） |
| ADR-056 D7 bridge | S4 升 `BRIDGE_VERSION`（今天为 29，`examples/desktop-bot-app/src/bridge/protocol.ts:33`） |
| ADR-056 D8 nsh-app 渲染 | 取代：gen-ui（D4） |
| ADR-056 D9 AI 解读语义 token | 保留：`ai-narrative*` token 由标准目录的叙述组件读取 |
| ADR-056 D10 兼容 | 保留 `upgrade_required` 为唯一回退（D5） |
| ADR-056 D11 安全 | 保留为 Host 规则 |
| ADR-056 D12 四个扩展点 | 证据来源、禁词表、存储出口保留；块注册表由目录判定取代 |
| ADR-056 D13 上游未定项 | 并入 O4 |
| ADR-056 D14 分期与验收 | 由本 ADR 的 D9 取代；真实模型检查的做法沿用到 S3 |
| ADR-056 D15 关键指标条与估值敏感性 | 移入 fin-ui 目录 |
| ADR-056 D16 筛选与 `visibleWhen` | 移入标准目录与 Host 规则（D6） |
| ADR-056 D17 CSV 导出、D18 打印导出 | 保留为应用功能，数据来源改为目录的表格投影（D6） |
| ADR-062 `patch_report`（RFC 6902 封闭子集、单一校验器、统一 `rev`、物化存储） | 补丁形状随 O1 重定；统一 `rev` 与乐观并发保留为 Host 规则；「每次变更重跑全量校验」与「物化当前修订」保留 |

## 4. 对下游的约束

| 约束 | 保护的不变量 | 下游怎么在约束内做同一件事 |
|---|---|---|
| 宿主绑定组件的数据 props 只接受绑定；模型通道不能写数据模型 | 用户在数据组件里看到的数字都能追溯到 Host 绑定的数据 | 要展示模型写的数字，用模型填写组件，带「AI 解读」外观；要新的数据，让数据工具返回，再由 Host 绑定 |
| 组件 schema 只来自目录的 `catalog.json`，应用里不另写一份 | Host 校验、模型说明与渲染判断对同一个组件用同一份定义 | 改组件就改目录并升目录版本；领域组件放在自己的目录仓库，向 gen-ui 注册 |
| 目录不声明从字面值写数据模型的函数 | 同第一条 | 需要客户端计算时，用只读的目录函数（如格式化），结果只用于显示 |
| 筛选值只在渲染层本地，不回传 Host | Host 保存的条目状态不随读者的操作变化 | 需要按筛选取不同数据时，开新 Turn 由模型重新组织 |
| 渲染层只显示 Host 交来的快照，不另起数据来源 | 每个条目在桌面上只有一个权威 | 其他宿主（例如 AstroZi）同样先在自己的宿主一侧做 D3 的校验与绑定，再交给 gen-ui |

## 5. 不在本 ADR 内

- bridge 上的流式渲染（D2 传快照）。
- AiphaBee 定制版的目录与扩展点实现。
- AstroZi 应用的接入细节。
- A2UI MCP 目录的 `McpApp` 组件：它是 iframe 里的 HTML，NSH 不渲染。
- gen-ui 的 Rust 宿主 SDK：A2UI 仓库没有 Rust 实现。

## 6. Owner 问题

| # | 问题 | 选项 | 建议 |
|---|---|---|---|
| O1 | 模型面的形状 | (a) 模型直接输出 A2UI 组件 JSON，外加一份绑定表（名字 → `snapshotRef`），Host 用目录校验；widget 与研报合并为一种 surface，`render_widget`、`compose_report`、`patch_report`、`read_report` 改为一组 surface 工具（创建或按 `baseRev` 更新、读取）。(b) 保留现有四个工具的参数形状，由 Host 翻译成 A2UI | (a)：只有一份 schema；目录的 `instructions` 直接做模型说明；新增目录不用改工具。代价是 S3 的真实模型检查，以及 ADR-056 D3「只带布局」的流程改变 |
| O2 | 校验库与渲染层校验 | (a) Host 用钉死版本的 `@a2ui/web_core`，渲染层不带校验。(b) Host 与渲染层都用 web_core。(c) gen-ui 自写 v1.0 解析器 | (a)：校验只在 Host 一处做；Node 上包体积不是问题；zod 3 与 331.5 KB 不进 QuickJS 包。S0 第 2 项先证明 `Catalog.fromJson` 可用 |
| O3 | Host 规则代码放哪，以及 ADR-052 §4 后半条怎么改 | (a) 新的 `@byok-sdk/protocol` 子路径，只给 byok-sdk 与 AiphaBee 用。(b) gen-ui 的 Host 入口，以 npm 发布，AstroZi 的宿主也能用 | (b)：AstroZi 也需要 D3 的校验，跨产品的生成式 UI 契约应由 gen-ui 一处发布。归属规则改为：跨产品的生成式 UI 契约由 gen-ui 发布；byok-sdk 产品内共享的无 UI schema 仍进 protocol 子路径。移入 gen-ui 的是通用部分：目录驱动的绑定校验、上限、叙述数字比较器。证据来源与禁词表仍由各应用提供（评估 §6）。npm 包名待定 |
| O4 | AiphaBee 何时离开 L1 | — | S4 删除 `report-layout` 的那一步等 AiphaBee 确认同一 train；在 AiphaBee 协调 issue 中提出 |
