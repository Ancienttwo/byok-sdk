---
schemaVersion: archcontext.adr/v1
title: K8 Bot 线程：一个 Bot 一个 Agent、多个线程，共用一条写队列；新增 open_thread 动作，不重载 delegate
status: accepted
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
> **修订**：2026-12-04 按 Fable 只读评审（Mac mini，effort max，基于 c2be9c3）逐条核对代码后修订 D1、D3、D4、D4a、D4b、D6、D7 和 §4，见 §2b。
> **修订**：2026-12-05 按 [#2751](https://github.com/Ancienttwo/byok-sdk/issues/2751) Part B 增加 Bot 对人类输入消息的表情回应（`bot-turn-outcome.v2` `react` 动作、`ThreadsState.reactions` 事实、历史消息行回显与账本格式 8），见 §7。
> **状态说明**：`accepted`。Owner 于 2026-12-04 在项目对话中书面签核（「批准」），签核范围是本文含 §2a、§2b 修订后的全文。`docs/spec.md` 的改动随阶段 2（#2712）的 PR 一起落地。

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
- `Turn` 新增 `threadId`，插入时设定，之后不再改。continuation、answer、action_result、bot_reply 继承所在 Turn 的线程。
- **root 规则写全。** 今天 owner 输入、answer、routine occurrence 都是新 root（`rules/turn.ts:79`、`rules/commands.ts:310`、`routines.ts:193`）。本 ADR 沿用：`continuation`、`bot_reply`、`action_result`、`thread_open` 和 Bot 转发产生的 Turn 继承 root；`user`、`answer`、`routine`、`bot_request` 和 owner 转发产生的 Turn 是新 root。所以「线程」和「root」是两回事：一个线程里可以有很多个 root。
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
- **两道上限。**
  - 按 root：`Budget`（`src/rules/turn.ts:60`）加计数 `thread`，每个 root 上限 `THREAD_OPEN_LIMIT = 4`，在接受 `open_thread` 的同一个写事务里加 1。`thread_open` Turn 继承 root（D1），所以子线程再开线程扣的是同一个预算。
  - 按 Bot：同一个 Bot 同时打开的 `bot` 线程最多 `BOT_THREAD_OPEN_MAX = 8`。只有按 root 的上限挡不住 routine：每次 occurrence 都是新 root，各自又能开 4 个。按 Bot 的上限保证线程总数有界，owner 关掉线程后才能再开。
  - 到顶时按 index 从后往前拒绝：不建线程，不插 Turn，记为被拒动作（原因码 `thread_budget_exhausted` 或 `bot_thread_limit`），下一个本线程的 ContextPack 里模型能看到，界面上也显示原因。
  - continuation 预算不按线程分：一个 root 开出的线程共用这个 root 的 4 次 continuation（`delegation.ts:246-248`）。这是有意的，派生出的工作总量仍按 root 封顶。
  - owner 用 `openThread` 开的线程是新 root，不扣按 root 的预算，也不计入 `bot` 线程上限。
  - observe 模式下 `open_thread` 只记 would-do，不建线程。
- `delegate` 及其「指向自己即 continuation」的语义完全不变，系统提示里续跑的教法也不变。
- **不加能力位，也不做片段协商。** 今天 daemon 遇到不认识的合约名时只做 schema 校验、不跑规则（`packages/protocol/src/result-schema.ts:367`）。这一版改为：凡是 `bot-turn-outcome.` 开头、而 daemon 不认识的合约名，claim 之前就拒绝（fail-closed）。Host 在应用 outcome 时重跑全部规则，它是状态检查的唯一权威；设备上的规则只用于让模型在同一轮内自行改正。
- **委派标题。** `delegate` 每项加必填的 `title`（≤ 80 个码位），B 侧用它给 `delegation` 线程命名。没有缺省值，也不由 Host 截取 request 来补。

**D4. 合并、准入和历史都按线程分开。**

- **合并。** `InputBatch` 加 `threadId`，合并键加 `threadId`。今天一个 Bot 只有一个 open batch（`coalesce.ts:83-86`），换线程的输入会以 `key_changed` 封掉前一个（`:135`），交替输入就一条也合不了。改为每个（Bot, 线程）最多一个 open batch；封口后按 batch 打开的先后进 Bot 的写队列。「Bot 忙」的判定仍按 Bot（`coalesce.ts:38-42`），因为写队列是 Bot 的。
- **准入。** 准入记录输入的目标线程。线程已关闭时，拒绝并给出可见原因，不静默改投 `main`。
- **历史（本账本）。** 一个 Turn 的历史只选同一线程的 Turn、卡片、问题和被拒动作（`context.ts:123-129` 的过滤条件从 `botId` 改为 `botId` 加 `threadId`）。
- **历史（外部权威）。** 下游可以用 `history` 读口提供历史，这时注入的行整体替换本账本的 Turn（`context.ts:126`），AiphaBee 就是这样用的。所以读口改为 `{ botId, threadId, turnId }`，`ContextTurn` 加必填的 `threadId`，Host 收到不属于这个线程的行就拒绝整段历史（和现有「形状不对就拒绝」同一个规则）。没有这一条，「模型只看本线程」在外部历史模式下不成立。
- **被拒动作。** `Rejection`（`rules/turn.ts:58`）加 `threadId`，只被同一线程的下一个 Turn 消费（今天是同一个 Bot 的下一个 Turn 全部消费，`rules/sync.ts:266`）。这样 A 线程的 `thread_budget_exhausted` 不会出现在 B 线程。
- **新线程的背景。** 新线程的第一个 Turn 带一段背景，放进 ContextPack 现有的 `background` 数组，预算不够时最先裁掉。背景按线程来源取：
  - `bot` 线程：开它的那个线程最近 8 个 Turn，从同一个历史来源读（本账本，或带 `threadId` 的 `history` 读口）。本账本不存普通回复正文（`rules/context.ts:24`），所以本账本模式下背景是请求和 outcome 摘要，外部历史模式下才有回复原文。
  - `delegation` 线程：委派请求本身，加 A 侧 `replies` 的约定。
  - `owner` 线程：不带。
- **仍按 Bot 共享的。** Agent home 和记忆（`MEMORY.md`、`notes/`，D2）、dream、写队列和「Bot 忙」、Bot 配置、routine 登记、room 席位。其中 dream 按 Bot 读全部线程，所以一个线程里的内容可以经记忆影响别的线程；这是「一个 Bot 一份记忆」的应有之义。dream 读到的转发内容和 Bot 回复仍带数据标记（D4b），不当作 owner 指令写进记忆。

**D4a. 每个线程是一个信箱：输入、回复和待答事项都不串线。**

owner 会同时和同一个 Bot 开几个话题。线程就是这些话题的信箱，规则如下：

- **输入进各自的信箱。** 每条输入都带目标线程（D7 的 `input(..., { threadId })`），Host 按线程记录。Bot 忙时，同一线程里连续的输入合成一个 Turn（D4）；不同线程的输入各自成 Turn，按到达顺序排进 Bot 的写队列。一个线程的连续输入只占一个 Turn，所以不会把别的线程长时间挤在后面。
- **回复回到原线程。** Turn 的回复、卡片、ask_user、审批和被拒动作都记在这个 Turn 的 `threadId` 下，只出现在这个线程里。owner 回答 ask_user 产生的 `answer` Turn 继承问题所在的线程，不会落到 `main` 或别的线程。
- **IM 渠道只承载 `main`。** IM 的会话键和推送路由按 Bot（`delivery-routing.ts:27-30,85-87`），入站消息也没有回复指向（`channel.ts:50-61`）。如果把别的线程的提问推到 IM，owner 的文字回答会落进看不到这个问题的 `main`。所以：IM 只投递 `main` 的回复和问题；其他线程在 IM 里只发一条通知（线程标题、状态和打开链接），回答、审批和后续对话在应用里完成。
- **`closeThread` 的处置。**

  | 在途事项 | 关闭时 |
  |---|---|
  | 排队中的 Turn | 走现有的取消仲裁 |
  | 正在执行的 Turn | 执行完；它的 outcome 照常应用，但新建的 Turn、线程和转发都以 `thread_closed` 拒绝 |
  | 待批卡片 | 置为 `expired` |
  | 未答问题 | 关闭，之后的回答以 `thread_closed` 拒绝 |
  | 本线程发起、未结的委派 | 按现有 `cancel_delegation` 取消；之后到达的回复按现有 `delegation_cancelled` 拒绝（`rules/message.ts:35`） |
  | open batch | 丢弃，输入记为被拒并显示原因 |
  | `action_result` | 记账，不再起 Turn |

  `reopenThread` 只恢复线程，不恢复上面任何一项。
- **委派的作用域。** `cancel_delegation` 的可选项今天列出这个 Bot 所有打开的委派（`rules/schema.ts:199`），改为本 Bot 自己的委派只列本线程发起的。其他 Bot 的委派不属于本 Bot 的任何线程，仍是 Main Bot 的团队管理范围（§8.8），从它的任一线程都可取消。
- **模型只看本线程。** 一个 Turn 的 ContextPack 只含本线程的历史和待答事项（D4），所以模型不会把 A 话题的内容答到 B 话题里。共享的只有 Bot 的记忆。
- **排队看得见。** 线程在排队时，`threadStatus` 返回 `waiting`，原因写明排在哪个线程之后、前面还有几个 Turn（D6），界面在线程列表和线程里都显示出来。
- **在 `main` 里换话题。** owner 在 `main` 里提出一个新话题时，Bot 可以用 `open_thread` 把它分出去（D3），并在 `main` 里回一句链接。是否分出由模型判断，Host 不自动拆分。
- 验收用例包括：
  - 同一个 Bot 上有两个 owner 线程，输入交替到达，两个线程的历史、回复和 ask_user 各自独立；
  - 一个线程的回答不会出现在另一个线程；
  - 排队中的线程显示排在谁后面。

**D4b. 转发：按引用转发，并保留来源。**

转发把一条已有的消息放进另一个信箱，界面上显示为「转发自 main」或「转发自 某线程」。一个 Turn 只有一个 `authority`，管理动作只看它（`rules/outcome.ts:77`），所以转发的核心规则是：**转发不能提升 authority。** 新 Turn 的 `authority` 取「转发方 Turn 的 authority」和「原文作者的 authority」中较低的一个（bot 低于 owner）。

- **owner 转发。** 新增 owner API `forward(messageRef, { botId, threadId, note? })`，目标线程必填，界面可以预选 `main`。
  - 被转发的可以是 owner 自己的输入，也可以是 Bot 的回复；目标可以是同一个 Bot 的别的线程，也可以是另一个 Bot 的某个线程。
  - 转发 owner 输入：新 Turn 的 authority 是 owner。转发 Bot 回复：新 Turn 的 authority 是 bot，Bot 回复按数据处理，不能驱动管理动作；owner 想要的操作写在 `note` 里，`note` 也按这个 authority 处理。owner 要授权管理动作，就直接在目标线程里输入。
  - 本账本不存普通回复正文，只存 `contentHash`（`rules/message.ts:39-40`）。所以转发 Bot 回复时由调用方给出正文，K8 用账本里的 `contentHash` 校验，不符就拒绝。
  - owner 转发产生的 Turn 是新 root，按普通 owner 输入排队，不扣预算。
- **Bot 转发。** 新增 outcome 动作 `forward_to_thread`，1–4 项，每项是 `{ messageRef, threadId, note? }`。
  - 典型用法：协调者在 `main` 里收到一条属于某个已开线程的话，就把它转过去。
  - 只在 authority 为 owner、source 为 `user` 的 Turn 里提供；`messageRef` 只能取本 Turn 的 `inputIds`。Bot 不能引用更早的、别的线程的或别人的消息，也就不能把一句「好，执行」重放到别的线程。
  - `threadId` 取自 Host 给的枚举：本 Bot 最近活动的 8 个打开的线程。枚举有上限，否则 schema 超预算会把这个 Bot 的 Turn 全部 block（`rules/sync.ts:245-246`）。
  - Bot 只能引用，不能改写原文。Bot 附的 `note` 单独显示，按 bot authority 处理。
  - 新 Turn 继承 root（D1）、扣 D3 的按 root 预算、算后台工作（D7）、不参与合并，也不能再被 Bot 转发。
  - Bot 不能转发给别的 Bot；跨 Bot 仍用 `delegate`（D5）。
- **来源。** 每条转发只记 `forwardedFrom { turnId, inputId? }`，即被引用的那条消息。来源的 Bot、线程、作者和 authority 都从被引用的记录推导，不另存一份。ContextPack 里把它标成转发内容。
- **防循环。** 同一条消息转进同一个线程只算一次，按 `(messageRef, 目标线程)` 去重。被转发的内容再转发时，来源仍指向最初那条消息。Bot 转发产生的 Turn 不能再转发，加上按 root 预算，接力有界。
- 验收用例包括：
  - `main` 里的话被转进线程后，只在目标线程触发回复；
  - owner 转发 Bot 回复后，目标 Turn 是 bot authority，管理动作被拒；
  - 正文和 `contentHash` 不符的转发被拒；
  - 重复转发被去重；
  - Bot 无法引用本 Turn 以外的消息，也无法伪造原文。

**D5. 跨 Bot 委派在 B 侧是一个线程。**

- B 收到的 `bot_request` 链（请求 Turn 及其 continuation）属于 B 的一个 `delegation` 线程，标题取 D3 的 `title`。
- A 侧不新建线程，委派与回复仍出现在发起它的线程里。
- Delegation 的状态机、跳数、回复上限都不变。

**D6. 线程状态是 Host 的纯函数。**

- `./rules` 导出 `threadStatus(thread, facts)`。facts 包括：
  - 线程的 Turn 及其状态；
  - 未答的 ask_user 和待批卡片；
  - 线程里打开的委派；
  - 本线程的 open batch；
  - 这个 Bot 写队列里排在前面的项：别的线程的 Turn、dream、open batch（排队原因从这里算）；
  - routine 的下次时间；
  - owner 对该线程的最后查看位置。
- 返回值是 `needs_you` | `working` | `ready_for_review` | `waiting` | `idle` | `resolved`，加一个结构化原因，如等哪个问题、哪个委派、排在哪个线程之后。
- 同时满足几个时按这个优先序取第一个：`resolved` > `needs_you` > `working` > `waiting` > `ready_for_review` > `idle`。
- 状态不存储，每次都由 `threadStatus` 算出。`resolved` 当且仅当 `Thread.state` 是 `closed`；线程记录里不另存状态字段，Board 和界面也不缓存。
- `ready_for_review` 的判定用账本提交序号，不用时间：Turn 没有时间字段（`rules/turn.ts:12-42`）。新增 Host 事实 `lastViewedSeq`，按线程和 owner 记录；线程最近一次结束的 Turn 的提交序号大于它时，就是 `ready_for_review`。
- 已定时的线程和常驻监察线程在没有别的原因时是 `idle`，原因里写下次运行时间或最后检查时间。
- outcome 新增可选 `status_note`（≤ 120 个码位），只在没有结构原因时显示。模型不能设置状态。
- 规则附 fixture 向量，和现有的 `*-vectors.test-support.ts` 一样。
- 验收用例包括「子线程再开子线程」：同一个 root 第 5 次 `open_thread` 被拒，原因可见，账本里没有新线程和新 Turn；以及同一个 Bot 第 9 个打开的 `bot` 线程被拒。

**D7. owner 线程 API 与后台线程的优先级。**

- `BotCollaboration` 新增六个方法：
  - `openThread(botId, { requestId, title })`：只建 `owner` 线程，不插 Turn；第一条消息和之后的一样经 `input(..., { threadId })` 进 K8。`requestId` 是幂等键，同一个键重复调用不会建第二个线程。这样线程可以在任何消息执行前建立、关闭、重开（离线时「新建 → 关闭 → 上线」不执行首条消息），只走模板或澄清分支、没有 Turn 进 K8 的线程也有 K8 线程和 `threadStatus`。2026-12-04 按 Owner 在 [aiphabee#2468](https://github.com/Ancienttwo/aiphabee/pull/2468) 的评审（P2）修订。
  - `input(..., { threadId })`：`threadId` 必填。
  - `closeThread(threadId)`：按 D4a 的处置表处理在途事项，`main` 拒绝关闭。
  - `reopenThread(threadId)`。
  - `markThreadViewed(threadId)`：记下当前的账本提交序号。
  - `forward(messageRef, { botId, threadId, note? })`（D4b），`threadId` 必填。
- `isAutonomous` 增加 `source === 'thread_open'` 和 Bot 转发产生的 Turn（`priority.ts:5-7`），所以它们排在 owner 输入后面；owner 开的线程按普通用户输入排队。这些 Turn 之后的 continuation、answer、bot_reply 按现规则保持 FIFO 位置（`commit.ts:66-67`），不再被插队。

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

## 2b. Fable 评审的处理（2026-12-04）

Fable（effort max，plan 模式，只读）评审了 c2be9c3，结论是有条件通过，置信度约 75%。D1、D2、D5 没有异议，§6 的裁定不动。下面是逐条处理，代码引用都已在本分支核对。

| 意见 | 处理 |
|---|---|
| 外部 `history` 读口绕过线程隔离 | 采纳。读口和 `ContextTurn` 加 `threadId`，不符整段拒绝（D4） |
| 被拒动作没有线程身份 | 采纳。`Rejection` 加 `threadId`，只被同线程消费（D4） |
| root 规则写错，routine 能无限开线程 | 采纳。D1 写全 root 规则，D3 加按 Bot 的 `bot` 线程上限 8 |
| 4 个线程共用 root 的 continuation 预算 | 采纳并写明是有意的（D3） |
| D9 迁移与账本打开契约冲突，train 缺 `server` | 已不适用：按 Owner「不留技术债」不写迁移器，格式 3 照现有契约拒绝，K4 不改，所以 train 不需要 `server`（D9） |
| 转发能提升 authority、能接力 | 采纳。authority 取较低者；Bot 转发只引用本 Turn 的 owner 输入、继承 root、不可再转（D4b） |
| 本账本不存 Bot 回复正文 | 采纳。转发 Bot 回复由调用方给正文，按 `contentHash` 校验（D4b） |
| 目标枚举无上限会 block Bot | 采纳。枚举最多 8 个（D4b） |
| 一个 Bot 只有一个 open batch，交替输入合不了 | 采纳。每个（Bot, 线程）一个 open batch（D4） |
| IM 会话按 Bot，线程提问的文字回答落进 `main` | 采纳。IM 只承载 `main`，其他线程只发通知（D4a） |
| `closeThread` 没写在途事项去向 | 采纳。补处置表（D4a） |
| `cancel_delegation` 枚举是全局的 | 采纳。只列本线程发起的委派（D4a） |
| 状态 facts 不全、Turn 无时间字段 | 采纳。补 facts 和优先序，查看位置用账本提交序号（D6） |
| D7「及其后续 Turn」与 FIFO 规则冲突 | 采纳。改为只有 `thread_open` 和 Bot 转发 Turn 算后台（D7） |
| 保留窗口按 Bot 算 | 采纳。改为按线程算（§4） |
| dream 经记忆跨线程 | 写明是一份记忆的应有之义，转发内容在 dream 输入里仍带数据标记（D4） |
| 裁定 1 的背景在本账本模式下没有回复正文 | 写明（D4） |
| 裁定 3 的并行受 `delegateMaxItems: 2` 限制 | 写进 §4 代价 |
| `openThread` 缺幂等键、「五个方法」实列六个、`coalesce.ts:11` 行号 | 已改（D7、D4） |

## 3. 为什么不违反 ADR-046

ADR-046 D3 把「单 Bot + Channel」映射为「每个会话一个 Agent」（1:N），D6 要等有下游写清三件事才做这个参考实现。本 ADR 没有走这条路：

- 线程不是身份。一个 Bot 仍对一个 Agent，persona、记忆、home 都只有一份，K8 仍是 1:1 参考实现。
- 线程不是模式开关。每个 Bot 都有线程，规则里没有按模式分叉的地方，D5 保护的「一个状态机一套语义」不受影响。
- 核心包不新增任何 Bot 状态（D4）。线程全在 K8 包和 `@byok-sdk/protocol` 的无状态片段里。

## 4. 后果

- **好处。** owner 能按线程看工作，Bot 能把一件大事拆成几个有名字、有状态的线程，跨 Bot 委派在对方那里也有自己的线程。记忆仍然统一。
- **代价。** 同一个 Bot 的线程不能并行。Bot 自开的线程排在 owner 输入后面，但会挡住同一个 Bot 的其他后台线程。界面必须显示排队原因（D2），这是阶段 1 和阶段 2 的验收项。
- **代价（并行）。** 并行靠委派给别的 Bot，而一个 outcome 最多 2 个 `delegate`（`packages/protocol/src/bot-turn-outcome.ts:12`），所以一轮最多同时派出两件；更多要分几轮。
- **规模。** 线程数不增加 Agent 数，所以 ADR-046 §3 列的 home 回收和 N 次 persona 投影问题不会出现。线程只增加账本行数。保留窗口今天按 Bot 算（`src/retention.ts:69-90`），一个冷线程还要读的 Turn 会被别的线程挤出窗口，所以改为按线程算：每个打开的线程都保留它下一个 ContextPack 需要的 Turn。关闭的线程不再有 ContextPack，它的 Turn 按现有规则在 root 确认后回收；这里没有「保留期」。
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

## 7. 修订：Bot 消息表情回应（#2751）

2026-12-05 经 [#2751](https://github.com/Ancienttwo/byok-sdk/issues/2751) 修订（修正原 PR #2759 误做为 owner 路径的问题）：

- **单一事实来源与归属。** 表情回应是 **Bot** 对本线程内人类（owner `user`）输入消息的回应工具，不是 owner 命令。回应作为 K8 账本事实存在 `ThreadsState.reactions[reactionMessageKey(ref)] = string[]`（该消息所属线程的 Bot 按添加顺序保存的 emoji 集合，空桶不存）。桌面端与下游 Host（如 AiphaBee）只读 K8 投影，不得在 Host store 中另存一份回应，也不暴露 owner 侧写入路径。
- **Turn outcome `react` 与 Turn 末落地。** `bot-turn-outcome.v2` 新增可选动作 `react`（1–3 项 `{ messageRef, emoji }`，`BOT_TURN_OUTCOME_LIMITS.reactMaxItems = 3`），Host 在冻结 schema 时枚举本线程最近存活的至多 16 条人类输入 `messageRef`（`REACT_TARGETS_MAX = 16`，外部历史模式下排除清屏前的历史）。`emoji` 复用 `@byok-sdk/protocol` 的单一规则 `isReactionEmoji`（单个 RGI emoji grapheme 且 UTF-8 ≤ `REACTION_EMOJI_MAX_BYTES` = 32 字节），合约规则拒绝非 RGI emoji（`invalid-emoji`）与重复 `(messageRef, emoji)` 项（`duplicate-reaction`）。K8 在 Turn 结束执行 `applyTurnOutcome` 时与其他 outcome 动作一起应用 `react`（不做 Turn 中途写入）：校验线程仍为 `open`（否则 `thread_closed`）、`messageRef` 属于本 Bot 本线程存活的非转发 owner `user` 输入（否则 `not_reactable`）、单轮上限 3 与单条消息上限 8（`REACTION_MAX_PER_MESSAGE`，否则 `reaction_limit`）；对已存在的 emoji 幂等跳过。
- **上下文回显与保留。** 删除 owner 回应的独立 ContextPack `reactions` 段与 `set_reaction` 无键命令；当前人类输入 Turn 的 `ContextPack` 携带 `messageRefs`，历史上已回应过的人类消息行在 `ContextPack.history` 末尾附带简短 `[reacted: …]` 标记，使 Bot 看见自己已贴过的表情而不重复。回应随所属 Turn 存活，不阻止 root 回收；retention 移除 Turn 时一并移除其回应。
- **账本格式。** `K8_FORMAT` 升至 8（H 示例 `STORE_VERSION` 升至 7），不提供迁移器，旧格式账本（含格式 7 的 owner 回应结构）按 D9 拒绝打开。
- **对下游的限制。** 下游 Host 只在 Turn outcome offer 中开放 `react` 并通过 K8 `reactions` + `reactionMessageKey` 在人类输入消息行投影回应，不自建回应表、不提供 owner 回应写入命令；这保护「Bot 回应作为 Turn 末提交的单一事实，与模型上下文和保留窗口一致」的不变量。下游界面在输入消息行按 K8 返回的顺序只读展示 Bot 回应。
