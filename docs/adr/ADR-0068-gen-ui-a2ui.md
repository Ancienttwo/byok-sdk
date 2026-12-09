---
schemaVersion: archcontext.adr/v1
title: 生成式 UI 改用 A2UI v1.0：开源 gen-ui 渲染包、Host 绑定 profile 与可插拔目录
decidedAt: null
appliesTo:
  - capability.sdk.sdk-root
  - module.sdk.ui-runtime
  - module.sdk.protocol
---

# ADR-068：生成式 UI 改用 A2UI v1.0

> **来源与追踪**：[#2968](https://github.com/aimpact-inc/byok-sdk/issues/2968)。评估与探针见 [A2UI 评估记录](../researches/2026-12-09-2968-a2ui-genui-evaluation.md)（[#2969](https://github.com/aimpact-inc/byok-sdk/pull/2969)，下称「评估」）。
> **承接与修订**：[ADR-052](./ADR-0052-desktop-native-ui-nsh-mixed.md) §4 的归属规则、[ADR-053](./ADR-0053-chat-dynamic-widgets.md)、[ADR-056](./ADR-0056-desktop-dynamic-reports.md)、[ADR-061](./ADR-0061-nsh-kline-chart.md) D5、[ADR-062](./ADR-0062-report-patches.md)。逐条处置见 §3。
> **签核记录**：草稿。第 1 轮 council（2026-12-09，carbon 与 astra；fable 因额度未参加）的意见已并入本稿：重试路径、读取语义与无迁移器依据的事实修正，D3 的绑定漏洞，S0 的可观察门槛，以及 §3 的逐条处置。§6 的 Owner 问题裁定后填写 `decidedAt`。本文对现有实现的陈述以 `main @ 2baa92121` 为基线，ADR 原文与代码不一致时以代码为准。

## 1. 背景

公版桌面应用的生成式 UI 用的是自己的契约：
- ADR-053 规定 `render_widget`，目录有 13 个 base 组件和 13 个 finance 组件（`examples/desktop-bot-app/src/widgets/spec.ts:191-249,325-476`）。
- ADR-056 与 ADR-062 规定多块研报的布局层 L1，以 `@byok-sdk/protocol/report-layout` 发布。AiphaBee 在三处消费它：云端 Worker（`/ask`、`BotConversationDO`）、Web 画布、基于公版的定制桌面版（ADR-062 D7）。
- 渲染层在 `nsh-app/src/features/conversation/{widgets,reports,finance}`，不含测试与夹具共 3,363 行，直接依赖 `store.ts`、`brand.config.ts`、`i18n.ts` 和应用的 `ui/`。

Owner 要把生成式 UI 做成可复用的 NSH 包并开源，给 Owner 自己的其他项目和外部开发者共用。
- **包的位置**：[aimpact-inc/gen-ui](https://github.com/aimpact-inc/gen-ui)，Apache-2.0，与 A2UI、NSH 的许可证一致。
- **已知的两个独立消费者**：公版桌面应用，和 AstroZi 的命理应用。AstroZi 的 NSH 组件 `@iching/ui`、`@iching/bazi-ui` 目前在 `astrozi-ai/bazi`，之后迁到 `astrozi-ai/mingli-ui` 与 `astrozi-ai/fengshui-ui`。
- **外部使用者**：开源后，使用者会带着自己的 Agent 和自己的目录来，不一定有我们的 Host，也不一定在意数字来源。

评估的结论（评估 §1–§7）：
- A2UI v1.0 的「一份协议、各平台原生渲染器、一致性测试套件、版本独立的目录」与 NSH 相符，A2UI 还没有 NSH 渲染器。
- A2UI 协议本身不能保证模型写的数字进不了数据组件：几乎所有值都可以填字面值，模型也能写数据模型（评估 §2）。这一保证要靠 Host 一侧的规则补上。
- `@a2ui/web_core` 0.17.0 在 `nsh test` 的加固环境下能处理 v1.0 消息，并按目录拒收字面值。它的 release 包有 331.5 KB，带 zod 3；公版与 AiphaBee 用 zod 4（评估 §3）。
- json-render 的价值主要在 JS 框架渲染器，NSH 用不上（评估 §4）。

## 2. 决定

### D1. 分层与原则

| 层 | 内容 | 权威 | 谁会用 |
|---|---|---|---|
| A2UI v1.0 | 协议、消息、目录格式 | 上游 a2ui-project，不分叉 | 所有人 |
| gen-ui 渲染层 | A2UI v1.0 的 NSH 渲染器与 gen-ui 标准目录 | gen-ui | 所有 NSH 使用者 |
| gen-ui Host 入口 | 严格的 v1.0 校验，可选的 Host 绑定 profile（D3） | gen-ui | 需要数字来源保证的 Host |
| 领域目录 | 组件 schema、实现、快照校验 | 各领域仓库（D5） | 按需注册 |
| 应用 | 模型面工具、观测解析、证据来源、禁词、存储、目录政策 | 各应用 | — |

原则：
- **在 A2UI 上扩展，不分叉。** 线路、消息和目录格式照 A2UI v1.0。我们需要的额外规则写成目录之外的 profile 声明和 Host 检查，不往 A2UI 的 schema 里加私有字段。规则在两个消费者上验证后，再以扩展提案的形式交给上游。
- **gen-ui 是通用的。** 渲染层完整支持 A2UI v1.0 的语义，包括双向绑定、函数和多目录 surface。gen-ui 不依赖 byok-sdk，也不内置金融或命理的概念。
- **限制属于应用。** D3 的 profile 由 Host 选择启用。D4 列出的组件排除是 byok-sdk 桌面版的目录政策，别的应用可以注册不同的目录。
- **Host 是唯一的授权点。** 一个 surface 的每次创建或修改，都要先经 Host 的准入检查，再提交。

### D2. 线路：A2UI v1.0

- **一个条目一个 surface。** transcript 里的每个生成式 UI 条目对应一个 surface。Host 保存它的权威状态：组件表、绑定、块尝试和 `rev`。
- **两种呈现。** 条目带 Host 记录的 `presentation`：
  - `card`：今天的 widget。在 transcript 里内联，固定高度，有自己的上限与配额；
  - `report`：今天的研报。transcript 只放不超过 2 KiB 的摘要信封，打开后才读完整 surface；块按自然高度显示，可导出。
  - 两种呈现的上限、配额与允许的组件分开计算（ADR-053 D6，ADR-056 D5/D6）。
- **读取当前修订。** 渲染层按 `(botId, itemKey)` 读条目，Host 返回当前已提交 `rev` 的完整快照：一条 `createSurface`，内联 `components` 与 `dataModel`（`a2ui:specification/v1_0/json/agent_to_renderer.json:57`）。今天的读取也只传 `botId` 与 `itemKey`，返回当前行（`examples/desktop-bot-app/nsh-app/src/store.ts:1370-1380`）。渲染层收到的 `rev` 不是它缓存的那一个时，丢弃这次结果并重读。Host 不保留历史修订。
- **换修订时保留本地状态。**
  - 同一 `surfaceId` 再次 `createSurface` 是 `INTEGRITY_ERROR`（`a2ui_protocol.md:178`），所以 A2UI 层的 `surfaceId` 由条目 id 与 `rev` 组成，例如 `w12.r3`。
  - 换 `rev` 时，gen-ui 把旧 surface 的 `/ui` 本地状态搬到新 surface。NSH 节点以 `(itemKey, componentId)` 为 key 原位更新，所以 K 线的缩放与十字线、筛选、标签页、草稿和焦点都留着。固定高度的卡片在 `List` 里高度不变（ADR-053 D2）。
- **两类回传，两条路径。**
  - 用户提交（选择、表单、确认）走 `thread.act`，产生 Bot 输入。`actionKey` 的幂等与首次受理重放不变（`examples/desktop-bot-app/src/host/store/store.ts:603-626`）。
  - 单块重试走 `thread.retryReportBlock`。它是 Host 自己的动作，不调用模型，不产生 K8 输入，不占 Turn 配额（`examples/desktop-bot-app/src/bridge/domains/thread.ts:69`，`examples/desktop-bot-app/src/host/reports/service.ts:315-380`）。
  - Host 按已存组件的身份和目录声明的字段构造动作。渲染层的 action context 里只有声明过的字段被采用。
  - 已受理动作（`acceptedActions`）可以在 `rev` 不变时变化，所以它沿用今天的条目投影，不放进按 `rev` 缓存的 surface。
- **不回传数据模型。** `sendDataModel` 固定为 false。渲染层的 A2UI `error` 消息只进诊断日志，不进模型上下文。
- **不做流式传输。** bridge 上不逐条传 `updateComponents`。

### D3. Host 绑定 profile

profile 要保证：带「已核实数据」外观的组件，显示的每个数字、单位和标签都来自 Host 核实过的数据。今天这一点靠 `snapshotRef` 加 finance 组件的封闭 props 实现（`spec.ts:478-511`）。profile 是 gen-ui Host 入口提供的可选规则集；byok-sdk 桌面版与 AiphaBee 启用它。

#### D3.1 角色声明

- 每个目录可以有一份 profile 声明，以 `catalogId` 和组件名为键，与 `catalog.json` 同仓库、同版本发布。它不改动 A2UI 的目录格式。
- 声明内容：
  - 哪些组件是 Host 绑定组件；
  - 每个这类组件的数据 props；
  - 可作为证据的绑定字段，以及可信的数据来源（MCP server 与 tool）；
  - 组件能否被引用（cite）。
- Host 的检查从声明生成。一个组件要声明为 Host 绑定组件，`catalog.json` 里必须满足：
  - 至少一个 prop 只接受绑定；
  - 没有数字字面值、`DynamicNumber` 或函数调用类型的 prop；
  - 其余字面值 prop 只有枚举、布尔、标识符数组，或 D3.5 管控的文字。
  - 不满足就拒绝注册。

#### D3.2 绑定语法

Host 绑定组件的数据 props 有四条要求：
- **只收 `{"@path": string}`。** 绑定对象只有这一个键（`a2ui:specification/v1_0/json/common_types.json:104-114`）。不带 `@` 的 `{path}` 一律拒绝：web_core 0.17.0 把它当作绑定，A2UI v1.0 把它当作字面值对象。
- **不收函数调用。** 包括只读的格式化函数，因为它们同样能把模型写的字面值显示出来。格式化由组件实现完成。
- **路径要绝对，且落在绑定之下。** 路径解码 RFC 6901 的转义后逐段比较，必须等于 `/bindings/<name>`，或以 `/bindings/<name>/` 开头。`<name>` 符合 `^[A-Za-z0-9_-]{1,64}$`。
- **不能放在 `template` 子项里。** 模板子项的相对路径相对于容器的 `dataBinding` 解析，会跳出 `/bindings/<name>`。

#### D3.3 绑定来源

模型给的绑定名，要满足下面四点才写入 `/bindings/<name>`：
1. 它的 `snapshotRef` 解析到恰好一个成功、在本 task 范围内的观测。ADR-053 D5 的规则保留，包括：单次 task 断言、`isError === false`、`exposure: "direct"`、提交前不让出执行。
2. 按 pointer 选出值，值通过该组件的封闭快照校验器（D5）。今天由 `examples/desktop-bot-app/src/widgets/validate.ts:137-162` 完成。
3. `/bindings/<name>` 只存校验过的快照根，不存原始工具结果。这样回显请求参数的工具没法把模型自己写的数字带进来。
4. 来源在 profile 声明的可信来源里。一次回显输入的调用只证明发生过回显。

跨 Turn 编辑时，已有绑定不重新解析，原样保留（ADR-062）。新绑定只在当前 Turn 解析。

#### D3.4 写入者

- 模型通道不能带 `updateDataModel`，也不能带 `createSurface.dataModel`。
- 只有 Host 写 `/bindings/*` 与 `/status/*`。gen-ui 启用 profile 时，这两棵子树在渲染层只读。
- 渲染层的本地写入（输入组件、筛选）只落在 `/ui/` 下，具体路径由 gen-ui 按组件 id 推出，例如 `/ui/filters/<id>`、`/ui/drafts/<componentId>`，不用模型给的路径。`sendDataModel: false` 只管不回传，管不了本地写入，所以要有这一条。
- 组件级的 `@catalogId` 只能指向本条目已安装的目录。
- 目录不声明从字面值写数据模型的函数，例如 A2UI MCP 目录的 `updateDataModel`（`a2ui:catalogs/mcp/v1/catalog.json:176-194`）。

#### D3.5 文字字段

- **所有文字都要过检查。** 模型写的每个文字 prop（标题、标签、说明、无障碍文本），包括筛选隐藏的分支，在创建与每次编辑时都过禁词检查。在 `report` 呈现里，还要过叙述数字检查（`packages/protocol/src/report-layout-numbers.ts:186-217`）。今天的 `reportTexts`（`packages/protocol/src/report-layout.ts:561`）只覆盖布局与叙述元素，不覆盖 finance 组件的 `title`。
- **豁免只来自绑定的数据。** 数字检查里的标的代码豁免，只从已绑定的快照取。今天 `subjectsOf` 把模型写的 `props.code` 也算进去（`examples/desktop-bot-app/src/host/reports/defaults.ts:166-171`），模型写 `HK.9999` 就能让 9999 免检。
- **已核实数据组件上的单位、标签、无障碍文本来自快照，或由 Host 生成。** 模型写的标题按模型文字的外观显示，不当作已核实数据。

#### D3.6 证据与呈现

- 叙述的数字证据只来自已挂载、被引用、状态为就绪的块，用它固定下来的数据（ADR-056 D3/D11）。引用与未引用的证据范围照旧。
- 模型填写的组件（表格、键值、指标卡等）照旧可以带模型写的数字，只能出现在 `card` 呈现里，不作证据，不做数据块（ADR-056 O4、O11）。`report` 呈现只收布局、叙述、提示框、筛选与 Host 绑定组件。

### D4. 渲染包 gen-ui

- **形态。** gen-ui 是开源的 NSH 包，经 `nsh.json` 的 `github` 依赖引用，与 `fin-ui` 相同（`nsh-app/nsh.json:135-138`）。它不进 byok-sdk 的 `packages/*`（ADR-052 §4），也不依赖任何 `@byok-sdk/*` 包。
- **渲染层内容。**
  - A2UI v1.0 surface 状态：组件表、数据模型、路径解析、模板子项、双向绑定与函数。
  - NSH 适配层：把解析好的节点交给目录实现，结构参照 A2UI Swift 渲染器（评估 §4）。
  - 目录注册 API。
  - 块状态、重试与 `upgrade_required` 的外观。
  - profile 开关（D3.4 的只读子树与 `/ui` 路径规则）。
- **标准目录**：
  - 布局（列、行、卡片、标签页、列表）；
  - 带 `citations` 的叙述与提示框；
  - 表格、键值、指标卡、徽章、状态、进度、链接、选择、表单、确认、筛选（D6）；
  - A2UI basic 目录里的媒体与自由文本输入组件，也作为可选组件提供。
  - ADR-056 D8 里与平台无关的视觉不变量放在标准目录：AI 解读外观的隔离、缺值留白并给屏幕阅读器「无数值」、报告与块的「数据截至」、失败状态的弱化外观。
- **一致性。**
  - 钉住上游 `a2ui-project/a2ui@5086aa3`。gen-ui 跑 `core/adapter_conformance.yaml`（22 个 `render_surface` 用例）与 `core/accessibility.yaml`。
  - 用上游的 `conformance/scripts/check_executed_cases.py` 记录执行的用例 id、断言、跳过与退出码。
  - 只用 `allowed_skips.yaml` 列明的理由跳过（`a2ui:conformance/allowed_skips.yaml:1-36`）。`axeCore` 需要 DOM，登记为不支持，但保留原生的无障碍断言。校验类用例由 Host 入口的 harness 运行。
  - 上游要求未知子组件不占布局并发出诊断（`adapter_conformance.yaml:667-721`）。适配层保持这一行为；`upgrade_required` 卡片在应用边界显示。
  - 开源发布时以这份执行记录声明一致性范围，不声称完整一致。
- **由应用注入。** i18n、品牌 token（经 `nsh.json` `"theme"`）、外链白名单源、导出钩子（D6）。
- **byok-sdk 桌面版的目录政策。** ADR-053 D8 的 I1 规则只允许预设的选择与开关，ADR-052 D2 不允许模型控制的图片、SVG 与 `data:`。所以桌面版不安装自由文本、数字、日期输入、`Slider`、`Image`、`Video`、`AudioPlayer`。这是应用的安装清单，不是 gen-ui 的限制。
- **上游。** S1 之后，把 gen-ui 作为 A2UI 的社区 NSH 渲染器登记；D3 的 profile 在两个消费者上跑通后，向 a2ui-project 提扩展提案。

### D5. 目录

- **目录定义是组件 props 的唯一来源。**
  - 每个目录一份 A2UI `catalog_definition` JSON（`catalog.json`）。Host 校验与给模型的说明（`instructions`）都从它生成，应用里不再另写组件的 zod schema。
  - `catalog.json` 表达不了快照的跨字段约束，例如日期单调、序列长度对齐、矩阵键覆盖（`spec.ts:131-189,273-476`）。所以每个 Host 绑定组件在领域包里配齐四样，以 TypeScript 发布：
    - 封闭快照校验器；
    - 证据提取器；
    - 表格投影；
    - 可选的打印图表投影。
  - 组件 props 与绑定数据是两份不同的数据，各有一个来源。
- **归属。**
  - **gen-ui 标准目录**（D4）。
  - **fin-ui 金融目录**：今天的 13 个 finance 组件，包括 ADR-061 D5 收窄后的 K 线快照（OHLCV，叠加与指标由 Rust 计算）。
  - **astrozi-ai 的命理目录**：在 `mingli-ui` 与 `fengshui-ui`。
  - **外部使用者的目录**：用同一套注册 API。
- **版本与未知目录。**
  - `catalogId` 是不透明字符串，带主版本号，例如 `aimpact-inc/gen-ui/standard/v1`。
  - 不认识的目录（`CATALOG_NOT_FOUND`）或组件（`UNKNOWN_COMPONENT_TYPE`）一律显示 `upgrade_required`，不猜着渲染。三种情况分开处理：整个条目未知、整份布局未知、单个领域块未知（ADR-056 D10）。
- **宿主绑定由声明判定。** D3.1 的声明取代 `ReportBlockRegistry.kindClass` 的手写分类（`examples/desktop-bot-app/src/host/reports/defaults.ts:38`）。`resolve` 与 `rerun` 两个扩展点仍由应用提供：应用负责把绑定解析成数据，以及重跑单块。

### D6. 筛选、可见性与导出

- **筛选组件。** A2UI v1.0 没有条件可见。标准目录提供 `FilterBar`，以及一个可选的通用 prop `visibleWhen: { filter, in }`，挂在可筛选组件上，承接 ADR-056 D16。不用包装容器，所以不增加嵌套深度，也不破坏 `Tabs`→`TabPanel`、网格子项的类型检查（`packages/protocol/src/report-layout.ts:119-127`）。
- **筛选值留在本地。** 筛选值写在 `/ui/filters/<id>`，不回传 Host。
- **一条选择规则。** 校验、渲染与打印用同一条筛选规则。
  - 任何筛选组合下显示的容器都要有可见子元素（`filter_empty_container`），这条留作 Host 规则。
  - 编辑 `visibleWhen` 时整条替换。
- **导出。**
  - Data 页与 CSV（ADR-056 D17）覆盖全部块，包括被筛选隐藏的块；打印（D18）按读者当前的筛选。
  - 表格数据来自目录的表格投影，取代今天的 `blockTables`。数值保持数值，CSV 的公式防护保留。
  - 打印图表来自目录的打印投影。打印 HTML 的外壳与 CSP 留在应用。
  - `shell.saveFile` 与 `shell.print` 两个 bridge 方法不变。

### D7. Host store

- **schema 升版。** `SCHEMA_VERSION` 从 14（`examples/desktop-bot-app/src/host/store/store.ts:36`）升一版，存 surface：组件表、绑定、呈现、`rev` 与块尝试。
- **不写迁移器。** 按 ADR-057 D11 不写迁移器：旧 store 打开即拒绝，并提示新建 store 与 K8 账本（`store.ts:156-166`）。旧文件原样留着，新建时不删除也不覆盖。用户的旧对话与其中的 widget、研报不会带过来。
- **GA 前提。** 这一代价只在桌面版 GA 之前可以接受。如果 GA 早于 S4，要重新评估。

### D8. 前置门 S0 与证伪条件

S0 在 gen-ui 仓库内完成，用两份已提交的目录夹具：一份包装钉住版本的 `fin-ui` 组件，一份包装 `astrozi-ai/bazi` 现有的 `PaipanGrid` 或 `FortuneTable`。完整目录要到 S2/S5 才有，但 S0 不用等它们。下列各门都通过后才开始 S1。

| 门 | 通过的证据 |
|---|---|
| 运行环境 | Host 入口加载同一份 `catalog.json`，在 Node/Bun 与 `workerd` 下运行，后者不允许运行时生成代码。加固的 `nsh test` 挂载两个真实领域组件，在渲染结果里观察到预期的数值 |
| 绑定与写入者 | 同一组夹具在创建与更新时都拒收：字面值、不带 `@` 的 `{path}`、多余键、错误的绑定或字段、相邻前缀（`/bindings/b10` 对 `b1`）、模板内的 Host 绑定组件、函数调用、模型写数据模型、回显的输入。读者操作只改 `/ui`，已核实的值与 `rev` 不变 |
| 研报行为 | 引用只接受可用的固定证据。移除证据会让整次编辑被拒，即使剩下的文字已被隐藏。失败块能重试，不影响兄弟块，也不开 Turn。还要覆盖：`binding_unavailable`、尝试次数上限、过期的 `baseRev`、重试进行中块被重新绑定。被拒的编辑不改变内容、`rev` 和配额。同一组夹具在桌面与 AiphaBee 都跑 |
| 换修订 | 在真实的 NSH `List` 里，视口内的条目换 `rev` 后下一行的 Y 坐标不变，`/ui` 状态、标签页与焦点保留 |
| 一致性与升级 | 按 D4 记录执行的用例与跳过。三种未知情况分别得到 `upgrade_required` |

S0b 在 S1 之前完成，只在 O1 选 (a) 时需要：
- 测量新工具在 `tools/list` 上的字节数，对照 `TOOL_ENTRY_BUDGET_BYTES`（`examples/desktop-bot-app/scripts/report-checks/tools-list.ts:31`）。今天四个工具约 31.2 KB。
- 确认 OpenAI、Anthropic、GLM 的 strict schema 都接受它（根 schema 不能是 union，`spec.ts:541-543`）。
- 跑一个两轮的真实模型 smoke 测试。付费调用要 Owner 批准。

证伪条件分三种结果：
- 任何一份真实目录需要私有的线路方言，或者已核实的输出能被绑定数据以外的东西影响，或者引用、重试、`upgrade_required` 要改 A2UI 的语义才放得进去：停止切换，保留现有契约，在 #2968 记录原因。
- 某个校验库在某个运行环境加载失败：只否定这个库的放置（O2），不否定方向。
- AiphaBee 没准备好：只阻塞 S4。

### D9. 分片

| 分片 | 仓库 | 内容 | 前置 |
|---|---|---|---|
| S0 | gen-ui | D8 的各门 | O1–O3 裁定 |
| S0b | byok-sdk | 模型面的预算与 smoke（D8） | O1 选 (a) |
| S1 | gen-ui | 渲染层、标准目录、Host 入口、一致性 harness，开源发布 | S0、S0b |
| S2 | fin-ui | `catalog.json`、profile 声明、快照校验器与投影 | S1 |
| S3 | byok-sdk | 真实模型检查，做法同 ADR-056 D14 | S1。付费调用需 Owner 批准 |
| S4 | byok-sdk | 切换，一个工作包（见下） | S2、S3；AiphaBee 同一 train（O4） |
| S5 | astrozi-ai | 命理目录与 AstroZi 接入 | S1 |

S4 的内容：
- Host 工具、准入与存储（D7）；bridge 升版与 `bridge-contract.json`；nsh-app 改用 gen-ui。
- 删除前先迁走仍在用的规则：快照校验、动作检查、应用钩子、导出防护先迁到新的归属，然后才删 `src/widgets/` 里被取代的部分与旧渲染层。
- 移除 `@byok-sdk/protocol/report-layout` 与 `./report-layout/testing`。保留的比较器行为与黄金用例迁到新的归属。
- 同一工作包里更新：`packages/protocol/package.json`、`api-surface/protocol.d.ts`、`packages/client/upgrade-manifest.json`（`impact: "breaking"`）、`docs/spec.md`、受影响的夹具导入。版本按 0.x 规则升 minor（ADR-044）。
- 跑完整的必需检查，外加一次旧 store 的拒绝检查。

## 3. 对现有决定的处置

### ADR-052

| 决定 | 处置 |
|---|---|
| §4 前半条：UI 与渲染代码不进 `packages/*` | 不变 |
| §4 后半条：无 UI schema 有多个消费者时进 protocol 子路径 | 按 O3 修订 |
| D2：Shell 进程不解析模型控制的媒体 | 不变，由桌面版的目录政策落实（D4） |

### ADR-053

| 决定 | 处置 |
|---|---|
| D1 图表原语与 Data 表兜底 | 由目录实现采用；图表渲染出错时退到 Data 表的行为保留 |
| D2 transcript 位置、`rev`、固定高度 | 保留。位置与 `rev` 是 Host 规则；固定高度由 `card` 呈现与目录实现保证；换修订时高度不跳（D2） |
| D3 规格归属在应用内 | 取代：目录（D5） |
| D4 bridge 动作 | 保留为 `thread.act`，由 A2UI `action` 映射；重试另走 `thread.retryReportBlock`（D2） |
| D5 `snapshotRef` 解析、单次 task 断言、提交前不让出执行、观测索引上限、`isError` 与 `exposure` 规则 | 全部保留为 Host 规则；结果写入 `/bindings/<name>`（D3.3） |
| D6 上限与错误码 | 上限数值保留为 Host 规则（`examples/desktop-bot-app/src/widgets/limits.ts:7-49`），按呈现分开；错误码随 O1 重定 |
| D7.1 模型参数与工具结果 | 随 O1 重定 |
| D7.2 状态与产生者（`partial`、`empty`、`degraded` 由 Host 判定） | 保留为 Host 规则，状态写 `/status/<componentId>` |
| D7.3 base 目录 | 移入 gen-ui 标准目录；每张卡片只有一个动作区 |
| D7.4 finance 目录、快照封闭校验、`asOf` 来自快照 | 移入 fin-ui；快照校验器随组件发布（D5） |
| D7.5 交互：`actionKey` 重放、破坏性确认、`replaces` 规则 | 保留为 Host 与应用规则 |
| D7.6–D7.9 上限核对、开放问题、夹具、参考渲染器 | 上限并入 D6 行；夹具迁到目录仓库；其余为历史记录 |
| D8 安全边界（封闭对象、I1、外链白名单、inert Markdown） | 保留：封闭 schema 由目录表达；I1 与媒体排除由桌面版目录政策落实；外链白名单与 inert Markdown 由应用注入 |
| D9 与 Electron cutover 的顺序 | 已完成，无影响 |

### ADR-056

| 决定 | 处置 |
|---|---|
| D1 范围与角色 | 扩展点角色保留；块注册表的分类由 profile 声明取代（D5） |
| D2 L1 的位置 | 取代，S4 移除；去向见 O3 |
| D3 `compose_report` 只带布局、同 Turn 引用 | 随 O1 重定；证据范围（引用与未引用）保留（D3.6） |
| D4 块身份、尝试与单块重试 | 保留为 Host 规则；重试走 `thread.retryReportBlock`；固定的快照 digest 保留 |
| D5 存储、摘要信封、`envelope: null` 降级卡片、`bot.library` 投影 | 存储随 D7 改；信封与降级卡片保留为 Host 投影 |
| D6 上限 | 保留为 Host 规则（`packages/protocol/src/report-layout.ts:23-35`）。快照内联进 surface 后，跨 bridge 的字节数要在 S1 重新测量 |
| D7 bridge | S4 升 `BRIDGE_VERSION`（今天为 29，`examples/desktop-bot-app/src/bridge/protocol.ts:33`）；`thread.report` 与 `thread.retryReportBlock` 保留 |
| D8 nsh-app 渲染 | 渲染器取代为 gen-ui。四条视觉不变量移入标准目录（D4）；宽度达 1100 pt 时用 Inspector、否则用 Sheet，`RestoreFocus`、文案规则（不出现 Host、BYOK 等）、三语系和键盘与读屏验收留在 nsh-app |
| D9 AI 解读语义 token | 保留：标准目录的叙述组件读取 `ai-narrative*` token |
| D10 兼容 | `upgrade_required` 仍是唯一回退，分三种情况（D5） |
| D11 安全（含 `redactSecrets`） | 保留为应用的 Host 规则 |
| D12 四个扩展点 | 证据来源、禁词表、存储出口保留；块注册表由 profile 声明取代，`resolve` 与 `rerun` 保留 |
| D13 上游未定项 | 并入 O4 |
| D14 分期与验收 | 由本 ADR 的 D8、D9 取代；真实模型检查的做法沿用到 S3 |
| D15 关键指标条与估值敏感性 | 移入 fin-ui 目录 |
| D16 筛选与 `visibleWhen` | 移入标准目录与 Host 规则（D6） |
| D17 CSV 导出 | 保留为应用功能；数据来自表格投影，公式防护保留（D6） |
| D18 打印导出 | 保留为应用功能；外壳与 CSP 留在应用，图表来自打印投影（D6） |

### ADR-061

| 决定 | 处置 |
|---|---|
| D1–D4 `nsh-kline` | 不变 |
| D5 K 线快照收窄为 OHLCV | 保留在 fin-ui 目录的快照校验器里 |

### ADR-062

| 决定 | 处置 |
|---|---|
| D1 单一权威 | 保留：Host 准入是唯一授权点（D1） |
| D2 封闭操作集与路径文法 | 随 O1 重定为按组件 id 与绑定名的封闭编辑（O1） |
| D3 全有或全无、单一校验器、每次全量重校验（含未改动的文字） | 保留为 Host 规则 |
| D4 统一 `rev`、冲突时返回 `currentRev`、补丁与重试共用 `rev` | 保留；还要规定重试完成时块已被移除或重新绑定的结果（S0 研报门） |
| D5 上限与配额：每 Turn 补丁数、每份修订数、只计成功、不阻塞重试 | 保留为 Host 规则 |
| D6 物化存储、已有绑定与块身份不可变、`block_id_reused` 禁止 | 保留；跨 Turn 保留的绑定不重新解析（D3.3） |
| D7 AiphaBee 需求（云端与桌面共用引擎、Web 画布、出口幂等再发布） | 共用引擎改为 gen-ui Host 入口（O3）；迁移时间见 O4 |
| D8 实施切片 | 已完成，无影响 |
| 跨 Turn 的读取与列表、模型读取不含原始快照、`visibleWhen` 整条编辑、共享黄金夹具 | 保留；黄金夹具迁到 Host 入口，桌面与 AiphaBee 共用 |

## 4. 对下游的约束

| 约束 | 保护的不变量 | 下游怎么在约束内做同一件事 |
|---|---|---|
| 启用 profile 的 Host：Host 绑定组件的数据 props 只收严格的 `@path` 绑定，模型通道不写数据模型 | 已核实数据组件上的数字都能追溯到 Host 核实过的数据 | 要展示模型写的数字，用模型填写组件，带「AI 解读」外观；要新的数据，让数据工具返回，再由 Host 绑定 |
| 组件 props 只来自目录的 `catalog.json`；Host 绑定组件的快照校验器随组件发布 | Host 校验、模型说明与渲染判断对同一个组件用同一份定义 | 改组件就改目录并升目录版本；领域组件放在自己的目录仓库，向 gen-ui 注册 |
| 目录不改 A2UI 的格式；profile 写在独立的声明里 | gen-ui 与任何 A2UI 渲染器、Agent 都能互通 | 需要新的语义时，先写进 profile 声明或 Host 规则；两个消费者用过后向上游提案 |
| 渲染层的本地写入只落在 gen-ui 推出的 `/ui/` 路径，不回传 Host | Host 保存的条目状态不随读者的操作变化 | 需要按筛选取不同数据时，开新 Turn 由模型重新组织 |
| gen-ui 不依赖 byok-sdk，也不内置领域概念 | 外部使用者不用带上我们的产品就能用 gen-ui | 领域规则（单位、标的代码、配额）放在领域目录或应用的 Host 里 |
| 其他宿主要数字来源保证时，同样在自己的 Host 一侧做 D3 | 每个条目在渲染层只有一个权威 | 用 gen-ui Host 入口，由应用提供观测解析、可信来源与证据 |

## 5. 不在本 ADR 内

- bridge 上的流式渲染（D2 传快照）。
- AiphaBee 定制版的目录与扩展点实现。
- AstroZi 应用的接入细节。
- A2UI MCP 目录的 `McpApp` 组件：它是 iframe 里的 HTML，NSH 不渲染。
- gen-ui 的 Rust 宿主 SDK：A2UI 仓库没有 Rust 实现。
- 不用 A2UI、直接抽出现有渲染层的方案：它是 D8 证伪后的退路，不是并行路线。

## 6. Owner 问题

| # | 问题 | 选项 | 建议 |
|---|---|---|---|
| O1 | 模型面的形状 | (a) 模型直接给出 A2UI 组件 JSON 与一份绑定表（名字 → `snapshotRef`），Host 用目录校验。widget 与研报合并为一组 surface 工具：创建（带 `presentation`）、按 `baseRev` 编辑、读取与列表。编辑以组件 id 与绑定名为键：增改组件、删组件、加绑定、删绑定；已有绑定不可变。(b) 保留现有四个工具的参数形状，由 Host 翻译成 A2UI | (a)：只有一份 schema；目录的 `instructions` 直接做模型说明；新增目录不用改工具。(b) 要一个永久的翻译层。(a) 的根 schema 要扁平、不用 union；模型读取不含原始快照；上下文丢失后靠列表重新发现条目。代价是 S0b 与 S3 |
| O2 | 校验库与渲染层校验 | (a) Host 用钉住版本的 `@a2ui/web_core`，渲染层不校验。(b) Host 与渲染层都用 web_core。(c) gen-ui Host 入口自带严格的 v1.0 校验器（zod 4 或纯 TS），web_core 只作为开发依赖做差异对照 | (c)：D3.2 的语法要求（只收 `@path`、拒收 `{path}`、逐段比较前缀、禁函数调用）web_core 都不做，Host 怎样都要自己写；(c) 只有一种 `@path` 文法，不带 zod 3，在 Node/Bun、`workerd` 与 QuickJS 行为一致，还能逐字段返回 JSON Pointer 错误。web_core 用作对照，在 CI 里跑上游 YAML 用例做差异测试。council 意见不一：astra 暂定 (a)，carbon 建议 (c) |
| O3 | Host 规则代码放哪，ADR-052 §4 后半条怎么改 | (a) 新的 `@byok-sdk/protocol` 子路径，只给 byok-sdk 与 AiphaBee 用。(b) gen-ui 的 Host 入口，以 npm 发布 | (b)：AstroZi 与外部使用者都需要 D3。Host 入口不含 UI，要证明打包产物在 `workerd` 下不带 NSH、DOM 或 Node 专属依赖就能加载。入口里放通用部分：目录准入、绑定语法、写入者规则、研报的通用语义与比较器。观测访问、可信来源、证据提取、禁词、存储、重跑留在各应用；金融单位与标的代码豁免放在 fin-ui，AstroZi 用不到。归属规则改为：跨产品的生成式 UI 契约由 gen-ui 发布；byok-sdk 产品内共享的无 UI schema 仍进 protocol 子路径。npm 包名待定 |
| O4 | AiphaBee 何时离开 L1 | — | 要求一个协调好的 train，覆盖云端 `/ask`、Web 画布、定制桌面版与 byok-sdk。AiphaBee Owner 要同意：确切的包与目录版本、已存研报的处置、上线顺序；AiphaBee 自己的 CI 要跑通两边共用的夹具。S0–S2 与 S5 不等它；它没准备好，L1 就继续服务，S4 延后 |
