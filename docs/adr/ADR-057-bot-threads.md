---
schemaVersion: archcontext.adr/v1
title: K8 Bot 线程：一个 Bot 一个 Agent、多个线程，共用一条写队列；新增 open_thread 动作，不重载 delegate
status: proposed
decidedAt: 2026-12-04
appliesTo:
  - sdk-root
---

# ADR-057：K8 Bot 线程

> **来源与追踪**：[#2708](https://github.com/Ancienttwo/byok-sdk/issues/2708)，总 issue [#2707](https://github.com/Ancienttwo/byok-sdk/issues/2707)（Board > Bot > Thread 工作区改版）。实现是 [#2712](https://github.com/Ancienttwo/byok-sdk/issues/2712)（阶段 2），下游是 Ancienttwo/aiphabee#2461。
> **承接**：[ADR-046](./ADR-046-bot-shape-agent-unit.md)（Agent 是核心包的单位；K8 是 1:1 参考实现，不加模式开关）。本 ADR 不改 ADR-046 的任何一条决定，理由见 §3。
> **评审**：2026-12-04 四席只读 council 评审了改版方案（agy · gemini-4-carbon、codex · gpt-6-astra、两席 Claude fable）。它们对线程模型的共同意见是本 ADR 的输入：
> - 自委派不是任务；
> - 不要重载 `delegate`；
> - 合并、准入和历史都要带线程身份；
> - 单 writer 规则要写清；
> - 账本格式变更要 fail-closed；
> - 下游要先改 spec。
> **修订**：2026-12-04 按 Owner 在 PR #2717 的评审意见，D3 增加按 root 的线程预算。
> **修订**：2026-12-04 按 Owner 要求按「唯一事实来源、禁止兼容、第一性原理」复核，见 §2a；产品未上线，账本不迁移（D9），AiphaBee 同步改用线程（D11）。
> **状态说明**：`proposed`。§6 的三个问题 Owner 已于 2026-12-04 裁定，ADR 整体待 Owner 书面签核。签核前不改 `docs/spec.md` 和代码；spec 的改动随阶段 2 的 PR 一起落地。

## 1. 背景

改版要让一个 Bot 像 Claude Projects 一样同时有好几件事在做，每件事有自己的上下文、状态和产物，能单独关闭。今天的 K8 做不到这一点，原因有五个：

- **一个 Bot 只有一段对话。** 历史按 `botId` 选（`packages/bot-collaboration/src/rules/context.ts:123-129`）。输入合并的键也只有 Bot，注释直接写明「This reference has one 1:1 conversation per Bot」（`src/rules/coalesce.ts:66-69`）。
- **自委派不产生任务。** `delegate` 的 `to` 指向自己时只追加一个 `continuation` Turn，没有 Delegation 记录和状态机，每个 root 最多 4 次（`src/rules/delegation.ts:243-252`）。合约还拒绝重复的 `delegate` 目标（含本 Bot，`docs/spec.md:929-930`），所以一轮最多一个自委派。系统提示也正是这样教模型续跑的。
- **一个 Agent home 同时只有一个 writer。** 第二个 writer 会同时写 `MEMORY.md`、`notes/` 和 `.git`（`docs/spec.md:3335-3340`）。K4 按 Agent 排一条 FIFO，K8 的一个 Bot 对一个 agentRef（README「A Host intent shares the FIFO of its Agent」）。
- **用户输入只会插到排队中的后台工作前面。** 被插队的只有 routine 和 bot_request（`src/rules/priority.ts:4-7`），已经在执行的不会被打断。
- **账本格式写死。** `K8_FORMAT = 3`，格式不符的账本直接拒绝打开（`src/compaction.ts:30`、`src/host.ts:262`）。

## 2. 决定

**D1. 线程是 K8 的记录，每个 Turn 属于一个线程。**

- `Thread` 有这些字段：`id`、`botId`、`title`（≤ 80 个码位）、`origin`、`state`（`open` | `closed`）、`createdAt`、`closedAt?`。
- `origin` 取 `main` | `owner` | `bot` | `delegation` | `routine`。
- `Turn` 新增 `threadId`，插入时设定，之后不再改。continuation、answer、action_result 继承所在 Turn 的线程。
- 每个 Bot 恰有一个 `main` 线程，它就是今天的那段对话，不能关闭。没有缺省线程：每条输入都必须写明 `threadId`。IM 适配器的入站由 Host 的路由表明确写到 `main`，桌面端的输入框也明确带上当前线程。
- Room 的发言不进线程。Room 仍是群聊，本 ADR 不改。

**D2. 一个 Bot 仍对一个 Agent。所有线程共用这个 Agent 的 home 和它唯一的 writer 队列。**

- 线程只切分对话，不切分执行身份。所以 ADR-046 D2、D5 不变：K8 仍是 1:1 参考实现，也不新增模式开关，因为每个 Bot 都有线程，没有「无线程模式」。
- 同一个 Bot 的线程依次执行，不并行。并行发生在 Bot 之间：Bot 把可以同时做的工作委派给别的 Bot。同一 Bot 内不做并行（Owner 2026-12-04 裁定，见 §6）。
- owner 输入仍插到排队中的后台工作（routine、bot_request、Bot 自开线程的 Turn）前面，见 D7；不打断正在执行的 Turn。
- Host 投影要让 owner 看到排队原因，例如「排在『騰訊 Q3 業績摘要』之后」。这是阶段 1 和阶段 2 的界面验收项。

**D3. 新增 outcome 动作 `open_thread`，不重载 `delegate`。**

- 合约升为 `bot-turn-outcome.v2`，v1 一并删除，不同时支持两版。v2 加一个片段 `openThread`：可选数组 `open_thread`，1–4 项（`BOT_TURN_OUTCOME_LIMITS.openThreadMaxItems = 4`）。每项是封闭对象 `{ localId, title, request }`，`localId` 来自 Host 提供的槽位。
- 合约规则拒绝空白的 `title`/`request` 和重复的 `localId`。
- Host 应用时在本 Bot 下建一个 `origin: 'bot'` 的线程，再插入它的第一个 Turn。这个 Turn 的 `source` 是新值 `'thread_open'`，`authority` 和 `hop` 继承开线程的那个 Turn。
- **按 root 限额。** 新线程的第一个 Turn 沿用开线程那个 Turn 的 `root`，线程里后续的 Turn 也属于同一个 root。所以子线程再开线程，扣的是最初那条请求的预算。
  - `Budget`（`src/rules/turn.ts:60`）加计数 `thread`，每个 root 上限 `THREAD_OPEN_LIMIT = 4`。continuation 已有 root 级上限（`delegation.ts:247`），这里同样处理。
  - 每接受一个 `open_thread`，就在同一个写事务里加 1。
  - 到顶时按 index 从后往前拒绝：不建线程，不插 Turn，记为被拒动作（原因码 `thread_budget_exhausted`），下一个 ContextPack 里模型能看到，界面上也显示原因。
  - 单 writer 只保证不并行，这个上限保证派生会停。
  - owner 用 `openThread` 开的线程是新 root，不受这个上限约束。
- `delegate` 及其「指向自己即 continuation」的语义完全不变，系统提示里续跑的教法也不变。
- **不加能力位，也不做片段协商。** 今天 daemon 遇到不认识的合约名时只做 schema 校验、不跑规则（`packages/protocol/src/result-schema.ts:367`）。这一版改为：凡是 `bot-turn-outcome.` 开头、而 daemon 不认识的合约名，claim 之前就拒绝（fail-closed）。Host 在应用 outcome 时重跑全部规则，它是状态检查的唯一权威；设备上的规则只用于让模型在同一轮内自行改正。
- **委派标题。** `delegate` 每项加必填的 `title`（≤ 80 个码位），B 侧用它给 `delegation` 线程命名。没有缺省值，也不由 Host 截取 request 来补。

**D4. 合并、准入和历史都按线程分开。**

- 合并键加 `threadId`。发往两个线程的输入永远不会合进同一个 Turn。「Bot 忙」的判定仍按 Bot（`coalesce.ts:11`），因为写队列是 Bot 的。
- 准入记录输入的目标线程。线程已关闭时，拒绝并给出可见原因，不静默改投 `main`。
- 一个 Turn 的历史只选同一线程的 Turn、卡片、问题和被拒动作（`context.ts:123-129` 的过滤条件从 `botId` 改为 `botId` 加 `threadId`）。
- **新线程的背景。** 新线程的第一个 Turn 带一段背景，放进 ContextPack 现有的 `background` 数组，预算不够时最先裁掉。背景按线程来源取：
  - `bot` 线程：开它的那个线程最近 8 个 Turn。
  - `delegation` 线程：委派请求本身，加 A 侧 `replies` 的约定。
  - `owner` 线程：不带。
- 记忆不按线程分。线程共用 Agent home 的 `MEMORY.md` 和 `notes/`（D2），所以「每个 Bot 有自己的记忆」自然成立。

**D4a. 每个线程是一个信箱：输入、回复和待答事项都不串线。**

owner 会同时和同一个 Bot 开几个话题。线程就是这些话题的信箱，规则如下：

- **输入进各自的信箱。** 每条输入都带目标线程（D7 的 `input(..., { threadId })`），Host 按线程记录。Bot 忙时，同一线程里连续的输入合成一个 Turn（D4）；不同线程的输入各自成 Turn，按到达顺序排进 Bot 的写队列。一个线程的连续输入只占一个 Turn，所以不会把别的线程长时间挤在后面。
- **回复回到原线程。** Turn 的回复、卡片、ask_user、审批和被拒动作都记在这个 Turn 的 `threadId` 下，只出现在这个线程里。owner 回答 ask_user 产生的 `answer` Turn 继承问题所在的线程，不会落到 `main` 或别的线程。IM 渠道的回复仍按现有路由回到原消息，线程只决定它记在哪里。
- **模型只看本线程。** 一个 Turn 的 ContextPack 只含本线程的历史和待答事项（D4），所以模型不会把 A 话题的内容答到 B 话题里。共享的只有 Bot 的记忆。
- **排队看得见。** 线程在排队时，`threadStatus` 返回 `waiting`，原因写明排在哪个线程之后、前面还有几个 Turn（D6），界面在线程列表和线程里都显示出来。
- **在 `main` 里换话题。** owner 在 `main` 里提出一个新话题时，Bot 可以用 `open_thread` 把它分出去（D3），并在 `main` 里回一句链接。是否分出由模型判断，Host 不自动拆分。
- 验收用例包括：
  - 同一个 Bot 上有两个 owner 线程，输入交替到达，两个线程的历史、回复和 ask_user 各自独立；
  - 一个线程的回答不会出现在另一个线程；
  - 排队中的线程显示排在谁后面。

**D4b. 转发：按引用转发，并保留来源。**

转发把一条已有的消息放进另一个信箱，界面上显示为「转发自 main」或「转发自 某线程」。它分两种：

- **owner 转发。** 新增 owner API `forward(messageRef, { botId, threadId })`，目标线程必填，界面可以预选 `main`。被转发的可以是 owner 自己的输入，也可以是 Bot 的回复；目标可以是同一个 Bot 的别的线程，也可以是另一个 Bot 的某个线程。转发在目标信箱里算一条 owner 输入，`authority` 是 owner，按 D4a 排队和合并。
- **Bot 转发。** 新增 outcome 动作 `forward_to_thread`，1–4 项，每项是 `{ messageRef, threadId, note? }`。
  - 典型用法：协调者在 `main` 里收到一条属于某个已开线程的话，就把它转过去。
  - `messageRef` 取自 Host 提供的枚举，只含当前线程里 owner 最近的输入。`threadId` 取自本 Bot 已打开的线程。
  - Bot 只能引用，不能改写原文，所以转发出去的内容就是 owner 原话，带原作者和原 authority。Bot 附的 `note` 单独显示，authority 是 bot。
  - Bot 不能转发给别的 Bot；跨 Bot 仍用 `delegate`（D5）。
- **来源。** 每条转发只记 `forwardedFrom { turnId, inputId? }`，即被引用的那条消息。来源的 Bot、线程、作者和 authority 都从被引用的记录推导，不另存一份。ContextPack 里把它标成转发内容。Bot 的回复被转发时按数据处理，不当作指令，原文的 authority 不随转发提升。
- **防循环。** 同一条消息转进同一个线程只算一次，按 `(messageRef, 目标线程)` 去重。被转发的内容再转发时，来源仍指向最初那条消息。
- **预算。** Bot 转发和 `open_thread` 扣同一个 root 预算（D3）。owner 转发不扣。
- 验收用例包括：
  - `main` 里的话被转进线程后，只在目标线程触发回复；
  - 转发 Bot 回复时，接收方看到的是数据标记；
  - 重复转发被去重；
  - Bot 无法引用别的线程或伪造原文。

**D5. 跨 Bot 委派在 B 侧是一个线程。**

- B 收到的 `bot_request` 链（请求 Turn 及其 continuation）属于 B 的一个 `delegation` 线程，标题取 D3 的 `title`。
- A 侧不新建线程，委派与回复仍出现在发起它的线程里。
- Delegation 的状态机、跳数、回复上限都不变。

**D6. 线程状态是 Host 的纯函数。**

- `./rules` 导出 `threadStatus(thread, facts)`。facts 包括：
  - 线程的 Turn；
  - 未答的 ask_user 和审批；
  - 线程里打开的委派；
  - routine 的下次时间；
  - owner 对该线程的最后查看时间。
- 返回值是 `needs_you` | `working` | `ready_for_review` | `waiting` | `idle` | `resolved`，加一个结构化原因，如等哪个问题、哪个委派、排在哪个线程之后。
- 状态不存储，每次都由 `threadStatus` 算出。`resolved` 当且仅当 `Thread.state` 是 `closed`；线程记录里不另存状态字段，Board 和界面也不缓存。
- `ready_for_review` 的判定：线程最近一次结束的 Turn 晚于 owner 最后一次查看该线程。为此新增 Host 事实 `lastViewedAt`，按线程和 owner 记录。
- 已定时的线程和常驻监察线程在没有别的原因时是 `idle`，原因里写下次运行时间或最后检查时间。
- outcome 新增可选 `status_note`（≤ 120 个码位），只在没有结构原因时显示。模型不能设置状态。
- 规则附 fixture 向量，和现有的 `*-vectors.test-support.ts` 一样。
- 验收用例包括「子线程再开子线程」：同一个 root 第 5 次 `open_thread` 被拒，原因可见，账本里没有新线程和新 Turn。

**D7. owner 线程 API 与后台线程的优先级。**

- `BotCollaboration` 新增五个方法：
  - `openThread(botId, { title, request })`：建 `owner` 线程并插入第一个 Turn，source 为 `user`。
  - `input(..., { threadId })`：`threadId` 必填。
  - `closeThread(threadId)`：排队中的 Turn 走现有的取消仲裁，`main` 拒绝关闭。
  - `reopenThread(threadId)`。
  - `markThreadViewed(threadId, at)`。
  - `forward(messageRef, { botId, threadId })`（D4b），`threadId` 必填。
- `isAutonomous` 增加 `source === 'thread_open'` 及其后续 Turn（`priority.ts:5-7`）。这样 Bot 自己开的线程不会挡在 owner 输入前面；owner 开的线程按普通用户输入排队。

**D8. routine 的线程。**

- 每个 routine 有一个 `routine` 线程，在 routine 创建时建立。它的 occurrence Turn 进这个线程。
- 时间点模型 `(routineId, version, t)` 不变（`docs/spec.md:990-1000`）。
- 事件与监察触发另由 [#2710](https://github.com/Ancienttwo/byok-sdk/issues/2710) 的 ADR 定。

**D9. 账本格式升到 `K8_FORMAT = 4`，不写迁移器。**

- 产品还没正式上线，没有需要保留的线上账本（Owner 2026-12-04：「该干净重构就重构，不留技术债」）。所以不写 3 → 4 的迁移器，也不保留读格式 3 的路径。
- 格式 4 的账本从建立起就带线程：每个 Bot 建好时就有 `main` 线程，每个 routine 建好时就有它的 `routine` 线程。
- 打开格式 3 的账本按现有规则拒绝（`src/host.ts:262`，#2286 起就是格式不符即拒绝），错误信息写明要新建账本。旧版本打开格式 4 时同样拒绝。
- owner 切换导出（`SWITCH_EXPORT_VERSION`，`src/migration.ts:46`）升到 3，记录带上线程；导入只接受 3，版本 2 按现有检查拒绝（`migration.ts:316`）。
- 测试覆盖：新账本里每个 Bot 都有 `main`；打开格式 3 的账本被拒且不写任何东西；版本 2 的导出被拒。

**D10. 版本与发布。**

- protocol（`bot-turn-outcome.v2`）、bot-collaboration（线程、账本格式 4、规则）和 client（daemon 的 v2 规则和 fail-closed 规则）在同一个 train 发布，K8 包 MINOR 升级。
- `check:api-surface` 和 `check:version-authority` 都必须通过，升级清单（`check:upgrade-manifest`）写明格式 3 的账本不能打开、需要新建。

**D11. 下游。**

- 本 ADR 给下游的限制有两条：
  - 线程只能经 K8 的 API 建立和关闭；
  - 状态只能取 `threadStatus`。
- 这两条保护的是「线程状态只有一个权威」这个不变量。下游要做自己的展示，就读 `threadStatus` 的结果和原因，再按自己的界面映射，不要另算一套。
- AiphaBee 的 spec 目前写的是每个 Bot 一段对话（`aiphabee/docs/spec.md` 约 1348 行），要在升级前先改。
- 不提供「只有一段对话」的模式。AiphaBee 在同一次升级里改用线程：输入写明 `threadId`，界面读 `threadStatus`。
- 升级走 AiphaBee 的 `update:byok` 和 `LOCAL_BOT_MIN_AGENT_BUILD`。

## 2a. 原则核对（唯一事实来源、禁止兼容、第一性原理）

**唯一事实来源。**

- 线程状态只由 `threadStatus` 算出，不存储、不缓存；`resolved` 由 `Thread.state` 推出（D6）。
- outcome 规则的权威是 Host 应用时的检查；设备上的同一套规则只帮模型在本轮自行改正，两处调用的是 `@byok-sdk/protocol` 的同一个 `validateResultOutcome`（`packages/bot-collaboration/src/rules/outcome.ts:44`），预算这类账本相关的检查只在 Host（D3）。
- 转发只存引用 `forwardedFrom { turnId, inputId? }`，作者、线程和 authority 从原记录推导（D4b）。
- 线程归属只有 `Turn.threadId` 一处，不可变；合并键和历史都从它推出（D1、D4）。
- 线程运行在 K8 账本里；Board 只读投影，不另存线程（D11）。

**删掉的兼容路径。**

| 原设计 | 为什么是兼容路径 | 现在 |
|---|---|---|
| 设备能力位 `bot-thread-outcome`，老设备不给 `openThread` 片段 | 新老 daemon 长期并存，同一合约两种形态 | 删除。合约升 v2、删 v1；daemon 遇到不认识的 `bot-turn-outcome.*` 在 claim 前拒绝 |
| `delegate.title` 可选，缺省截 request 前 80 个码位 | 为旧 outcome 留的回退，标题有两个来源 | 删除。`title` 必填 |
| `input`、`forward` 不带 `threadId` 就进 `main` | 为「一段对话」时代的调用方保留的隐式路由 | 删除。`threadId` 必填，IM 入站由 Host 路由表显式写 `main` |
| AiphaBee 升级后可以只用 `main` | 下游长期保留单对话模式，界面要两套 | 删除。AiphaBee 同一次升级改用线程 |
| `forwardedFrom` 冗存 Bot、线程、作者 | 同一事实存两份，会漂移 | 删除冗余，只存引用 |

账本也不迁移（D9）：产品未上线，格式 3 的账本直接拒绝打开，不写迁移器。这和 #2286 以来「格式不符即拒绝」的做法一致。

**第一性原理。** 用户要的是「同时聊几个话题不串」。最小的必要改动是给 Turn 一个不可变的线程归属，让合并、历史和回信都按它分开。Agent 仍是一个，写队列仍是一条，Owner 已裁定同一 Bot 不并行（§6），所以不引入多 Agent、多 writer 或线程级记忆，这些都不是这个需求所必需的。

## 3. 为什么不违反 ADR-046

ADR-046 D3 把「单 Bot + Channel」映射为「每个会话一个 Agent」（1:N），D6 要等有下游写清三件事才做这个参考实现。本 ADR 没有走这条路：

- 线程不是身份。一个 Bot 仍对一个 Agent，persona、记忆、home 都只有一份，K8 仍是 1:1 参考实现。
- 线程不是模式开关。每个 Bot 都有线程，规则里没有按模式分叉的地方，D5 保护的「一个状态机一套语义」不受影响。
- 核心包不新增任何 Bot 状态（D4）。线程全在 K8 包和 `@byok-sdk/protocol` 的无状态片段里。

## 4. 后果

- **好处。** owner 能按线程看工作，Bot 能把一件大事拆成几个有名字、有状态的线程，跨 Bot 委派在对方那里也有自己的线程。记忆仍然统一。
- **代价。** 同一个 Bot 的线程不能并行。Bot 自开的线程排在 owner 输入后面，但会挡住同一个 Bot 的其他后台线程。界面必须显示排队原因（D2），这是阶段 1 和阶段 2 的验收项。
- **规模。** 线程数不增加 Agent 数，所以 ADR-046 §3 列的 home 回收和 N 次 persona 投影问题不会出现。线程只增加账本行数，按现有保留规则（`src/retention.ts`）回收；关闭超过保留期的线程随 Turn 一起归档。
- **改动范围。** 涉及 protocol 合约 v2、daemon 合约规则和 fail-closed 规则、K8 的模型、合并、准入、历史、优先级、账本格式、切换导出、`./rules` 和 README，以及 spec 的 K8 和 outcome 章节。

## 5. 不采用的方案

- **线程 = 独立 Agent（ADR-046 D3 的 1:N）。** 能并行，但记忆按 home 分裂，每个线程都要投影 persona，home 越积越多，正是 ADR-046 §3 列出的问题。它也需要 D6 要求的下游 issue。
- **线程用 `memory-reader` Attempt 并行执行。** reader 在 `<home>/.byok/runs/<taskId>/` 下运行，可以和 writer 并行，最多 4 个（`docs/spec.md:3335-3345`）。但它不能写记忆，durable Pi 和部分 runtime 不支持，而且线程要在「能写记忆」和「能并行」之间二选一，规则会分叉。不做：Owner 2026-12-04 裁定并行靠委派给别的 Bot，同一 Bot 内不需要并行。
- **重载 `delegate`（自委派即线程）。** 会改变 continuation 的语义和系统提示的教法，还受「重复目标」和「每 root 4 次」限制，council 四席都反对。
- **只在桌面 Host 里投影线程，不改 SDK。** 线程身份进不了合并和历史，两个「线程」的输入仍会合并、历史仍混在一起，状态没有单一权威。

## 6. Owner 裁定（2026-12-04）

1. `bot` 线程的背景取开它的线程最近 8 个 Turn（D4）：同意。
2. 开线程的上限是 4：每个 outcome 最多 4 个，每个 root 最多 4 个（D3）。所以一次就能开满 4 个，之后这个 root 下不能再开。
3. 同一个 Bot 内不做并行。需要并行时，Bot 把工作委派给别的 Bot（D2）；§5 的只读线程方案不做。
