# ADR-041：K8b 跨 Bot 委派

> **来源与追踪**：PR [#542](https://github.com/Ancienttwo/byok-sdk/pull/542)、issue [#540](https://github.com/Ancienttwo/byok-sdk/issues/540)；X5/X6 见 PR [#578](https://github.com/Ancienttwo/byok-sdk/pull/578)、[#579](https://github.com/Ancienttwo/byok-sdk/pull/579)。线程归属见 [ADR-057](./ADR-057-bot-threads.md) D5。
> **修订 2026-12-07（[#2856](https://github.com/Ancienttwo/byok-sdk/issues/2856)）**：依据 [#2856](https://github.com/Ancienttwo/byok-sdk/issues/2856)（R2c、R4、R10 及 Owner 2026-12-07 决定）采用按 root 的成本/时间预算（用户可调）、保留跳数上限 4 防循环并写明不变量、允许委派方 Bot 取消自己发起的委派。
> **状态说明**：`accepted`。

## 1. 概述与 PM 模式

跨 Bot 委派允许同一团队内的一个 Bot（A）向另一个 Bot（B）异步交办请求。B 在自己的 `delegation` 线程中以执行者身份运行，其被接受的回复作为新的 `bot_reply` Turn 返回给 A 的发起线程，A 随后继续推进。

```text
A 执行 ── messageEgress：简短确认（如「已请 B 处理」）
       └─ submit_result: { delegate: [{ to: "<B botId>", title, request }] }
            │ A 设备终态（task.complete + document）
            ▼
Host 事务（applyOutcome，每个 A.taskId 至多执行一次）：
  delegation 记录  id = H(A.taskId, 'delegate', index)
  校验：目标活跃且同团队、hop ≤ 4、未超出 root 成本/时间预算、非房间席位
  在 B 侧建 delegation 线程（标题取 title）并插入 B Turn（source = 'bot_request'）
  → K4 enqueue(key = Turn id, source = 'bot')
            │
            ▼
executions.submit（冻结输入，taskId = H(intentKey, generation)）
            │ B 设备终态 + 经 consumeMessage 接受的回复
            ▼
Host 事务：结算 B Turn → 写入 verdict → 在 A 发起线程插入 bot_reply Turn → K4 enqueue
```

### 1.1 核心契约与固定应用顺序

- **单一 `delegate` 动作。** 跨 Bot 沟通只有 `delegate` 一种动作，不另设无回执的 `message` 动作。B 总是会执行，且其结论（verdict）总是回报给 A 一次（I8）。只需知会对方时，B 回复一句简短确认即可，A 在随后的 `bot_reply` Turn 可返回空 outcome `{}`。
- **异步委派。** A 提交 outcome 后该次执行即结束，不阻塞等待 B。
- **参数与上限。** `delegate` 每项含 Host 填充的枚举 `to`、必填 `title`（≤ 80 个码位，用于 B 侧 `delegation` 线程标题）与 `request`（≤ 1 000 个码位）；单次 outcome 最多 2 项（`BOT_TURN_OUTCOME_LIMITS.delegateMaxItems = 2`）。
- **标识与结论。** 委派主键 `H(A.taskId, 'delegate', index)`；Turn 来源为 `bot_request` 与 `bot_reply`；结论取 `answered`、`failed`、`cancelled`、`refused`、`expired`、`abandoned`，另有开放中间态 `uncertain`（无结论）。
- **单事务固定应用顺序。** 管理动作 → `cancel_delegation` → routine 动作 → `confirmable_action` → `ask_user` → `delegate`。

### 1.2 PM 协调模式

任何 Bot 都可以充当 PM，不需要 Main Bot 权限：

| PM 步骤 | Bot 模式原语 |
| --- | --- |
| 用户向 PM Bot 提出需求 | PM 线程里的 `user` Turn |
| PM 告知用户分工计划 | PM 的回复消息 |
| PM 把子任务派给其他 Bot | outcome 中的 `delegate` 项（每个目标一项，单轮最多 2 项） |
| 其他 Bot 各自执行 | 每个目标在自己的 `delegation` 线程中运行 `bot_request` Turn |
| PM 收拢回复 | PM 发起线程收到一条汇总的 `bot_reply` Turn（扇入汇总，§3.4） |
| PM 回复用户 | PM 在 `bot_reply` Turn 中给出整合后的答复 |
| PM 发起下一轮委派 | 在 `bot_reply` Turn 中再次 `delegate`，受跳数上限与 root 成本/时间预算约束 |

## 2. 寻址与可见性

- **标识。** 寻址键是 Host 的 `botId`（引用 Host 中同时也是 `AgentRef.agentId`）。`to` 枚举只放 `botId`，不放显示名，避免改名或重名歧义。模型通过 ContextPack 中的 `roster`（`[{ id, name, role, mainBot }]`）把名称映射到 `botId`。
- **枚举内容。** 对非房间席位、允许续跑/委派的 1:1 Turn，Host 构造 `delegate({ to: [X, ...others] })`（`main` 协调者 Turn 按 [#2856](https://github.com/Ancienttwo/byok-sdk/issues/2856) R1 不做自委派续跑，仅列出 `others`）：
  - `to == X` 表示自委派续跑（continuation）。
  - `others` 为同团队内除 X 外所有活跃、未归档且 persona 至少完成过一次投影（`readyRevision` 已就绪）的 Bot，按 roster 顺序排列。目标有待生效的新 profile 时仍留在枚举中，其 Turn 等待 persona 就绪后再提交 K4。
  - 房间席位（`room_slot`）不提供 `delegate` 片段（§5）。
  - 团队最多 24 个活跃 Bot。若组合后的 outcome schema 超预算（`schema-over-budget`），Host 阻塞该 Turn 并显示明确原因，不静默截断枚举。
- **范围与归档目标。** 仅限同团队、同 owner 内的委派，v1 不设按 Bot 配对的白名单。已归档 Bot 在下一次 schema 构建时移出枚举；若旧冻结 offer 仍指向已归档 Bot，Host 在 apply 时重查并记 `verdict = 'refused'`（`reason = 'target_archived'`），不创建 B 侧 Turn。

## 3. 送达与执行流程

### 3.1 Apply 事务（A 的终态）

K4 在账本事务中对每个 `taskId` 至多调用一次 `applyOutcome`，按 §1.1 的顺序在最后处理 `delegate` 的每一项 `i`：

1. **幂等键。** 计算 `delegationId = H(A.taskId, 'delegate', i)`；记录已存在则跳过。
2. **自委派（`to == A`）。** 走续跑路径：新 Turn 继承原 Turn 的 `threadId`、`hop`、`authority` 与 `delegationId`（§3.5）。
3. **重复目标。** 同一 outcome 中重复的 `to` 已在 `submit_result` 合约校验阶段拒绝。
4. **目标校验。** 目标须为同团队活跃且未归档 Bot，否则记 `refused`（`target_archived`）。
5. **跳数校验。** `hop = A.turn.hop + 1`。若 `hop > 4`，记 `refused`（`hop_limit`）。
6. **预算校验。** 检查 `A.turn.root` 是否未超出用户配置的成本或时间预算（§6.2）。已超限则记 `refused`（`budget_exhausted`）。
7. **写入记录。** 插入 `Delegation` 记录，在 B 下建立 `origin = 'delegation'`、标题为 `action.title` 的线程，并插入 B 侧 `bot_request` Turn（`id = delegationId`、`botId = B`、`source = 'bot_request'`、`authority = 'bot'`、`root = A.turn.root`、`hop`、`delegationId`、`request = action.request`）。
8. **发布投影。** 发布投影事件 `delegation:<delegationId>:<revision>`，状态 `queued`（§7）。

apply 阶段的拒绝也是结论（verdict），写入 `Delegation` 记录和投影事件，并保证向 A 报告一次（§8.2）。

### 3.2 B 侧执行与输入

- B 侧 Turn 以 K4 `IntentInput.source = 'bot'` 入队，在 B 自己的 `delegation` 线程中运行。
- B 的 ContextPack 只含 B 自身的线程上下文、团队 roster、团队笔记、B 的 `rejectedActions` 以及一个 `delegation` 块 `{ delegationId, from: { botId, name }, hop, request }`。A 的对话历史永不进入 B 的 ContextPack。
- Host 在 B 的冻结输入中设置 `messageEgress.maxBytes = BOT_REPLY_MAX_BYTES`（`8 192` UTF-8 字节），同时在 `consumeMessage` 中复验该上限，确保指令体积上界（§3.6）不依赖外部计数方式。
- `executions.submit` 经 K4 `core.submit` 提交冻结输入；写入账本后、提交前崩溃由 `tasks.offer` 回读恢复，使用同一冻结输入。

### 3.3 B 侧回复捕获

- `BotCollaboration.consumeMessage(message)` 作为服务器 `agentMessage` 消费者，在单个账本事务内校验精确绑定（`taskId`、`AgentRef`、`destinationBinding`，I9），执行首次接受与取消的仲裁（§8.5），并按 `taskId` 存储已接受的回复正文。
- `consumeMessage` 落盘的接受记录是回复正文的唯一权威；Host 永不从 outcome 文档或模型自由文本推导回复正文（I10）。
- B 成功终态时，若账本尚无对应接受记录，Host 在同一事务将委派状态置为 `reply_pending`，由协作 Host 的对账循环（§3.7）调用 `server.tasks.agentMessage(taskId, deviceId, agentRef)` 核对：
  - 已有接受记录：`verdict = 'answered'`。
  - 传输仍待定：保持 `reply_pending`，按退避重试。
  - 无消息：`verdict = 'failed'`（`no_reply`）。
  - 处于 `held`：状态 `reply_held`，不自动给结论；界面提供「结束」操作，由 owner 主动结束时记 `verdict = 'abandoned'`（`reply_held`）。

### 3.4 回复 A 与扇入汇总（fan-in join）

单次 outcome 最多派出 2 个跨 Bot 委派。扇入汇总让一次 fan-out 只触发一次 A 的回复处理：

- 同一 A outcome 接受的跨 Bot 委派构成一个 `batch`（`batch = A.taskId`）。
- 单个委派的回复 Turn 主键为 `H('bot_reply', delegationId)`；2 项 fan-out 的汇总回复 Turn 主键为 `H('bot_reply', A.taskId)`。
- 当 batch 中每个已接受委派都已有结论或进入 `uncertain`，且至少有一个已有结论时，Host 释放 batch 并创建一条 `bot_reply` Turn，携带该批目前全部结论（包括同一次 outcome 中 apply 阶段被拒的项）。
- **无空 batch。** 若所有已接受委派都处于 `uncertain`，不创建 batch Turn，各委派后续各自产生结论时按 `H('bot_reply', delegationId)` 单独回报。
- `bot_reply` Turn 写入 A 的发起线程，继承发起 Turn 的 `root`、`hop`（回到原跳数，不再加 1）与 `authority`。若 A 已归档或发起线程已关闭，只记结论与 `undelivered` 原因，不建 Turn。
- `delegation.replyTurnId` 只写一次，确保每条委派至多向 A 报告一次。

### 3.5 B 侧续跑保持委派打开

- 由带 `delegationId` 的 Turn 产生的续跑 Turn 继承同一个 `delegationId`、原 `hop` 与原 `authority`。
- 委派链只在续跑 Turn 实际写入账本时前进，同时将其 id 追加到 `delegation.chainTurnIds`。
- 委派链在某个 Turn 的 apply 未产生后继续跑时结束（无自委派、续跑预算用尽、已记录取消或重查失败），结论取自该终结 Turn 的已接受回复（或无回复报 `no_reply`）。若自委派被拒，回复条目带 `continuation_refused` 且记入 B 的 `rejectedActions`。
- 续跑预算按 [#2856](https://github.com/Ancienttwo/byok-sdk/issues/2856) R4 独立计数（每线程最多 4 次，每 root 合计 ≤ 16 次），不改变 `hop`。

### 3.6 上下文预算与编码上界证明

跨 Bot Turn 与普通对话沿用同一截断原则：历史按 recent-N 截断并附截断提示，永不因历史阻塞；仅当当前请求本身超出预算时才阻塞。为保证跨 Bot Turn 永不因 JSON 转义膨胀而被阻塞，指令采用以下编码结构：

- 指令由三部分拼接：系统提示（`P` 字节）、`Request:` 段（原始 UTF-8 长度定界块 `--- reply <i> (<bytes> bytes) ---`，不做二次 JSON 转义）、以及 `ContextPack` JSON（当前 Turn 条目只含元数据，每个码位按规范 JSON 至多 6 字节计）。
- 预算单位是提交给 `executions.submit` 的最终指令 UTF-8 字节长 `instructionMaxBytes`（默认 `65 536` 字节）。

| 组成部分 | 上限 | 编码上界 |
| --- | --- | --- |
| 回复正文 | `8 192` UTF-8 字节（`BOT_REPLY_MAX_BYTES`，`consumeMessage` 强制校验） | `8 192` 字节（原始文本） |
| 回复元数据行 | 两个 64-hex id、目标名 ≤ 40 码位、结论、原因、标记、请求摘要 ≤ 200 码位 | ≤ `2 048` 字节（`REPLY_META_MAX_BYTES`） |
| 定界头尾 | 头行与尾行 | ≤ `96` 字节（`FRAME_MAX_BYTES`） |
| 单条 `bot_reply` 条目数 | 最多 2 项（`delegateMaxItems`） | — |
| `bot_reply` 请求 `R_reply` | `2 × (8 192 + 2 048 + 96)` | ≤ `20 672` 字节 |
| `bot_request` 请求 `R_req` | 请求文本 ≤ 1 000 码位（≤ 4 000 字节）+ 元数据 ≤ 2 048 + 定界 ≤ 96 | ≤ `6 144` 字节 |

- 固定 `ContextPack` 部分 `F`（最多 24 个 Bot 的 roster、截断提示及开放委派摘要）具有确定上界 `F_max`。Host 在构造期校验 `instructionMaxBytes ≥ P + max(R_reply, R_req) + F_max`，否则拒绝构造。历史与背景字段按最旧优先裁切以装入剩余空间，因此跨 Bot Turn 在编码上界内永不阻塞。

### 3.7 唤醒、对账与跨设备拓扑

- **不新增 K2 唤醒键。** 委派定时器（`reply_pending` 1 秒到 60 秒指数退避、`uncertain` 阈值、崩溃后未送达的取消重投、未插入的拒绝报告）由协作 Host 自己的对账循环管理，每步在 `exclusive()` 账本事务内执行，重启时全量扫描未结委派并重建定时器。
- **routine 触发的委派。** routine Turn 可以委派，其 `root` 为该 routine Turn；回复作为 `bot_reply` Turn 返回，不作为 routine Turn。
- **跨设备与 Topology L / H。** K4 按 `(tenant, deviceId, agentId)` 维护队列，单账本多设备场景天然隔离；两进程 Topology L 之间经 Host 服务中继的契约由两条按 `delegationId` 幂等落盘的 outbox 记录构成（`delegation.request` 与 `delegation.verdict`），发起方账本拥有 `Delegation` 记录权威，目标方账本拥有 B 侧 Turn 权威。

## 4. 持久化模型

- **`CollaborationState.delegations: Record<string, Delegation>`**：保存 `id`、`root`、`fromBotId`、`fromTurnId`、`fromTaskId`、`index`、`toBotId`、`toAgentRef`、`toDeviceId`、`request`、`hop`、`requestTurnId`、`chainTurnIds`、`batch`、`status`（`queued` | `waiting_device` | `running` | `reply_pending` | `reply_held` | `uncertain` | `resolved`）、`revision`、`cancel`（`{ requestedAt, targetTurnId, delivered }`）、`nextCheckAt`、`verdict`、`reason`、`reply`、`replyTurnId`、`uncertainSince`、`resolvedAt`。
  - `reason` 取值：`target_archived`、`hop_limit`、`budget_exhausted`、`no_reply`、`busy`、`user_cancelled`、`initiator_cancelled`、`main_bot_cancelled`、`claim_raced_deadline`、`initiator_archived`、`room_seat`、`continuation_refused`、`reply_held`。
- **`Turn` 字段**：`source` 含 `'bot_request' | 'bot_reply'`；`delegationId?` 标记 `bot_request` 及其续跑；`authority: 'owner' | 'bot'` 写入后不可变；`hop` 与 `authority` 由 `addTurn` 显式传入；`bot_reply` 将回复列表作为结构化数据保存。
- **`budgets[root]`**：记录该 root 累计花费与执行时长（`spentCost`、`spentDurationMs`）以及续跑等计数器（§6.2），不设固定执行次数台账。
- **`replies` 与 `audit`**：`replies[taskId]` 存 `consumeMessage` 接受的正文；结论确定后才到达的迟到终态或消息仅写入 `state.audit` 与 B 侧审计备注，永不再次转发给 A。

## 5. 群聊（Room）与 1:1 边界

- 跨 Bot 委派只从 1:1 线程 Turn 发起。房间席位（`room_slot`）的 schema 不提供 `delegate` 与 `cancel_delegation`；若旧冻结 offer 仍携带 `delegate`，apply 时以 `room_seat` 拒绝。
- 群内 Bot 互叫继续走公开的 `room_call`，受房间轮次预算约束；非 `@` 群消息仅作背景，不触发 `bot_request`。
- **保护的不变量**：群聊上下文不会经私密委派泄入 1:1 线程，回复也不会落在用户未提问的频道。
- **下游如何在此限制内完成同样的事**：群内协作使用公开的 `room_call`；需要某位 Bot 私下执行独立工作时，在 1:1 线程发起委派。

## 6. 权限、预算与防循环

### 6.1 权限与持久 `authority`

每个 Turn 存储不可变的 `authority: 'owner' | 'bot'`：

- `user`、`answer` Turn 为 `owner`；
- `bot_request` Turn 为 `bot`；
- `continuation` 继承父 Turn 的 `authority`；
- `bot_reply` 继承发起 Turn 的 `authority`；
- `action_result` 继承创建卡片的 Turn 的 `authority`；
- routine 记录创建它的 Turn 的 `authority`，其 occurrence Turn 继承该值。

团队管理动作（`create_bot`、`update_bot`、`delete_bot`、`create_room`、`update_room`、`team_note`、`create_routine.target`）与跨 Bot 团队级 `cancel_delegation` 仅在「Main Bot + `authority = owner` + 非房间席位」时提供，并在 apply 时复核存储的 `authority`。`confirmable_action` 与 `ask_user` 在 `bot_request` Turn 中保持可用，卡片和问题呈现在 B 的线程中由 owner 决定。

- **保护的不变量**：其他 Bot 的请求文本在任意跳数和续跑深度下都不能触发团队管理动作。
- **下游如何在此限制内完成同样的事**：需要变更团队成员、房间或他人 routine 时，由 owner 在主对话向 Main Bot 发起，或由被委派 Bot 在线程内通过 `ask_user` 请 owner 确认后再由 owner 发起。

### 6.2 按 root 的成本/时间预算与跳数上限

每条 Bot 触发的 Turn 都有唯一 `root`（owner 输入、回答或 routine/watch Turn），没有无 root 的委派链。

- **按 root 的成本/时间预算（用户可调）。**
  - Host 为每个 root 维护可配置的成本上限与执行时长上限（`rootBudget: { maxCost?, maxDurationMs? }`，Host 提供默认值，用户可在设置中调整）。
  - 随着属于该 root 的各 Turn 结算，Host 累加实际观测到的模型费用（若有计费/估算读数）与累计执行时长（`endedAt - startedAt`）。对不回报单次金额的订阅制账号，时间预算提供跨所有 runtime 一致的兜底上限。
  - **准入检查。** 在 `applyDelegate` 接受新的跨 Bot 委派前，Host 检查该 root 是否已达到配置的 `maxCost` 或 `maxDurationMs`。已超限时，新委派项记为 `refused`（`budget_exhausted`），记入 `rejectedActions` 并向 A 报告一次。
  - **在途委派不悬空。** 已经接受并在途的委派照常完成并把结论送回 A（守住 I8）；预算耗尽后，拒绝报告 Turn 仅作送达记录（`delivery only`）进入 A 的下一个 ContextPack，不再启动新的模型调用。owner 可在设置中调高预算，或发送新消息开启新 root。
  - **保护的不变量**：防止并行多线程与多轮跨 Bot 委派导致失控消费或无界后台执行，同时不因固定次数门槛阻断正常的并行扇出。
  - **下游如何在此限制内完成同样的事**：根据团队并发度与任务体量在设置中调整每 root 的成本或时长预算；超限后可由 owner 提高上限，或发起新输入开启新 root 继续。
- **跳数上限 `hop ≤ 4`（防循环）。**
  - `bot_request.hop = origin.hop + 1`，`hop > 4` 时在 apply 阶段拒绝（`refused`，`hop_limit`）。
  - 续跑继承原 Turn 的 `hop`，`bot_reply` 回到发起 Turn 的 `hop`（返回不增加深度）。例如位于 hop 4 的 Bot 自身续跑后再向外委派会得到 hop 5 而被拒绝。
  - **保护的不变量**：防止跨 Bot 委派链形成无限递归或无界嵌套循环（例如 `A → B → C → A`），保证任一条委派链的深度恒 ≤ 4。
  - **下游如何在此限制内完成同样的事**：采用星形协调模式——由发起方或协调者 Bot 向各专家 Bot 委派，`bot_reply` 返回后 `hop` 回到原值，在成本/时间预算内可以开展任意多轮协作，无需串成超过 4 层的链式转交。
- **续跑预算。** 独立于跨 Bot 委派的成本/时间预算，按 [#2856](https://github.com/Ancienttwo/byok-sdk/issues/2856) R4 执行（每线程最多 4 次，每 root 合计 ≤ 16 次）。

## 7. 幂等性

| 事实 | 键 | 重复到达时的行为 |
| --- | --- | --- |
| Delegation 记录 | `H(A.taskId, 'delegate', index)` | 二次 apply 发现已存在即 no-op；K4 亦按 `taskId` 去重 |
| B 请求 Turn | `delegationId` | `turns[id] ??=` 保留首条 |
| B intent | `intentKey = Turn id`；`taskId = H(intentKey, generation)` | K4 `enqueue` 按规范等价幂等 |
| B submit | 冻结输入 | 崩溃或回执丢失经 `tasks.offer` 回读恢复，不重复执行 |
| 已接受回复 | B 的 `taskId` + 精确绑定 | 同正文返回已存记录；不同正文或旧代拒绝 |
| Verdict | 对 `delegation.verdict` 执行 compare-and-set | 已有结论后的迟到终态或消息仅记审计 |
| 回复 Turn | `H('bot_reply', delegationId)` 或 `H('bot_reply', A.taskId)` | `replyTurnId` 只写一次，每条委派至多报告一次 |
| 投影事件 | `delegation:<id>:<revision>` | 每次状态或结论变更递增 `revision`，消费方按最大 `revision` 覆盖 |

重试只由 K4 策略驱动，协作 Host 不自行重复提交委派。

## 8. 失败模式与取消仲裁

### 8.1 K4 结论到 verdict 映射

| B 侧证据 | Verdict | Reason |
| --- | --- | --- |
| `succeeded` 且读到已接受回复 | `answered` | — |
| `succeeded` 但无消息 | `failed` | `no_reply` |
| `succeeded` 且消息 pending | 暂无 | `reply_pending`，对账循环重试（§3.3） |
| `succeeded` 且消息 held | 暂无 | `reply_held`，owner 结束时置 `abandoned` |
| `failed` 或缺少 `submit_result` | `failed` | 不应用 B 的 outcome 动作 |
| K4 重试后仍 `declined` | `failed` | `busy` 或 decline 码 |
| `expired`（截止前未 claim） | `expired` | — |
| `cancelled` 且取消原因为 `expired`（claim 与截止竞态） | `expired` | `claim_raced_deadline` |
| 取消仲裁后 `cancelled` | `cancelled` | `user_cancelled` / `initiator_cancelled` / `main_bot_cancelled` |
| 接受后目标被归档 | `refused` | `target_archived` |

### 8.2 Apply 期拒绝与单次送达

每条结论（含 apply 期拒绝）都必须向 A 送达一次，因此送达与启动模型分离：

- 同一次 outcome 中既有接受项又有拒绝项时，拒绝项随该批的回复 Turn 一起送达。
- 若整次 outcome 无任何接受项，Host 插入一条拒绝报告 Turn `H('bot_reply', A.taskId)` 携带全部拒绝项；送达不等待预算。
- 拒绝报告 Turn 的 schema 不提供 `delegate` 片段，确保报告本身不会再生新拒绝，循环有界。若 root 成本/时间预算已耗尽，拒绝报告 Turn 仅作送达记录（`delivery only`）进入 A 的下一个 ContextPack，不启动模型。所有拒绝项同时记入 A 的 `rejectedActions`。

### 8.3 Uncertain 与 abandoned

- 已请求取消且超过 `cancelGraceMs`（默认 60 秒）无终态，或 B 已被 claim 且超过 `uncertainAfterMs`（默认 30 分钟）无终态时，状态转为 `uncertain`。
- 双方会话显示 `uncertain`，Host 不重提新代；batch 不等待 `uncertain` 项即可先释放，迟到的终态后续单独回报。
- owner 可调用 `abandonDelegation(id)` 主动置为 `abandoned` 并对仍在途的尝试下发 K4 取消；之后的迟到终态仅进审计。

### 8.4 目标归档、发起方归档与设备离线

- **目标归档**：未提交 intent 的排队 Turn 直接以 `refused`（`target_archived`）结束；已提交或运行中的下发 `tasks.cancel`，终态记 `refused`（不删 B 的 home）。
- **发起方归档**：B 的工作继续（除非 owner 在 B 侧取消），结论照常记账但不建 A 侧回复 Turn，投影显示 `initiator_archived`。
- **设备离线**：B 的设备在 claim 前离线进入 `waiting_device`，超等待上限后记 `expired` 并回报 A；claim 后掉线走 §8.3；A 设备离线时回复 Turn 在 A 队列等待，不改变已确定的委派结论。

### 8.5 取消仲裁（owner、委派方 Bot 与 Main Bot）

三种合法取消入口共用同一套 Host 取消仲裁事务：

1. **Owner 取消。** owner 随时可从 A 的委派卡片或 B 的 `bot_request` 线程调用 `cancelDelegation(id)`，原因码 `user_cancelled`。
2. **委派方 Bot 取消自己发起的委派。** 任何 Bot 在非房间席位的 Turn 中，只要本线程存在由本 Bot 发起且尚未结案的委派，outcome 即可提供 `cancel_delegation` 片段（`BOT_TURN_OUTCOME_LIMITS.cancelDelegationMaxItems = 2`），枚举列出本线程由本 Bot 发起的未结委派（按最新优先最多 24 项，超出时在 ContextPack 标明未列出数量）。Apply 时核对 `delegation.fromBotId === turn.botId` 且来源线程匹配，原因码 `initiator_cancelled`。委派方取消自己派出的工作不需要 Main Bot 权限，也不改变团队配置。
3. **Main Bot 团队级取消。** Main Bot 在 `authority = owner` 且非房间席位的 Turn 中，除自己发起的委派外，其 `cancel_delegation` 枚举还可包含团队内其他 Bot 的未结委派（合计按最新优先最多 24 项，超出在 ContextPack 标明省略数量），原因码 `main_bot_cancelled`。

仲裁规则：

- Host 在单个账本事务内写入 `cancel = { requestedAt, targetTurnId, delivered }`，将当前链尾 Turn 冻结为 `targetTurnId`，关闭该 Turn 的首次回复接受窗口并阻断后续续跑。
- 尚无 K4 intent（排队中或等待 persona 就绪）时，直接关闭排队资格并记 `verdict = 'cancelled'`，不调用 `core.cancel`。
- 已有 K4 intent 时先置 `delivered = false`，提交后再调 `core.cancel(targetTurnId)` 并置 `delivered = true`；中途崩溃由对账循环重启后向已冻结的 `targetTurnId` 补发取消。
- 取消与 B 首次消息接受在同一事务边界仲裁：取消先提交则拒绝后续消息，记 `cancelled` 无回复；消息先接受则取消只终止剩余执行，记 `cancelled` 并携带已接受正文且标为 partial。
- 对已结案委派发起 `cancel_delegation` 时，记入被拒动作 `already_resolved`，不改写原结论。取消后的暂存 outcome 不被应用。

## 9. Host 界面投影与复用

- 协作 Host 通过 K4 `project()` 发布 `delegation:<id>:<revision>`（含 `id`、`revision`、`fromBotId`、`toBotId`、`request`、`status`、`verdict?`、`reason?`、`replyTurnId?`），并暴露 `cancelDelegation(id)` 与 `abandonDelegation(id)`。
- 产品 Host 至少展示：A 线程中的委派状态标签（支持进行中「取消」、`uncertain` / `reply_held` 下「结束」，取消时显示取消方）与汇总回复卡片；B 线程中的「来自 A 的请求」及返回链接；双方在 `uncertain` 时的明确提示。
- 复用边界：直接复用 K4 核心队列与事务、K5 `executions.submit`、K7 `submit_result`、回复通道 `messageEgress` / `send_agent_message`、persona 回读门禁与上下文截断；不复用仅限本地的 Session 模式 `LocalTeamWorkspace`，也不用 `agent.message.publish` 正文承载委派意图。

## 10. 对下游的限制

| 限制 | 保护的不变量 | 下游如何在此限制内完成同样的事 |
| --- | --- | --- |
| 仅提供单一 `delegate` 动作，不提供无回执 `message` | 每条委派恰有一个结论并向发起方报告一次（I8） | 只需通知对方时，目标回一句简短确认，发起方收到后可返回 `{}` |
| `to` 枚举仅含同团队活跃 `botId`，单次 outcome 最多 2 个 `delegate` / 2 个 `cancel_delegation` | 寻址唯一且不跨租户/团队，单轮回复指令体积在构造期可证不阻塞 | 通过 ContextPack `roster` 展示名称与角色；需要委派多于 2 个 Bot 时分批派出 |
| 房间席位（`room_slot`）不提供 `delegate` 与 `cancel_delegation` | 群聊内容不私密流入 1:1 对话，回复不落错渠道 | 群内协作使用公开的 `room_call`，私密委派在 1:1 线程发起 |
| `bot_request` 及其续跑的持久 `authority` 恒为 `bot` | 其他 Bot 的请求文本永远不能触发团队管理动作或取消他人委派 | 团队管理由 owner 在主对话向 Main Bot 发起；被委派 Bot 需用户决策时使用 `ask_user` 或确认卡 |
| 跳数上限 `hop ≤ 4` | 防止跨 Bot 委派链形成无限递归或无界嵌套深度 | 采用星形协调模式，由发起方收集 `bot_reply`（`hop` 恢复原值）后再发起下一轮委派 |
| 按 root 的成本/时间预算上限（用户可调） | 防止并行线程与多轮跨 Bot 协作造成失控花费或无界后台执行 | 在设置中调整每 root 的成本/时长预算；超限时由 owner 调高上限或发新消息开启新 root |
| 回复正文上限 `8 192` 字节且仅由 `consumeMessage` 捕获 | 回复正文有单一接受权威（I10）且编码后指令不超 `instructionMaxBytes` | 超长交付物写为线程产物或文件，在回复正文中给出摘要与路径引用 |

## 11. 不在本 ADR 内

- 跨团队或跨 owner 委派、跨设备迁移 Bot、直接读取另一个 Bot 的记忆。
- 运行时同步委派通道（K9）或经 `herdr` 绕过 Host 账本派发。
- 下游 Host 服务的 Topology H K4 适配器与双进程 Topology L 中继传输代码实现（本 ADR 仅规定 §3.7 的中继契约）。
