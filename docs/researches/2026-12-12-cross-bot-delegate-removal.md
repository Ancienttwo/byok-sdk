# 跨 Bot `delegate` 移除评估（#3049 Item 11）

- **日期**：2026-12-12
- **追踪 Issue**：`aimpact-inc/byok-sdk#3049`（群组 BBS follow-ups，Item 11）
- **基线提交**：`main @ d63597994`（包版本 `0.52.0`，`0.53.0` 尚未发布）
- **关联契约**：`docs/adr/ADR-0080-remove-rooms.md`、`docs/adr/ADR-0057-bot-threads.md`、`docs/adr/ADR-0041-k8b-cross-bot.md`、`docs/spec.md`、`docs/product-direction.zh-CN.md`

---

## 执行摘要

**结论：建议采用方案 (a) —— 彻底移除 `delegate` 与 `cancel_delegation`（含跨 Bot 委派状态机、fan-in join、委派定时器、回复重整、跨设备在线观测、`hop` 与仅服务于委派的 `rootBudget`），并折叠进尚未发布的 `0.53.0` 格式升级窗口。**

核心依据：

1. **产品模型已收敛且当前存在活跃双轨冲突**：桌面端已由 Rooms 转向基于 `BotCollaboration.forward` 的 BBS 群组（`ADR-0080`），Bot 职责收敛为「拆解 + 派发，`open_thread` 线程执行」。但当前 BBS 群组中，`TopicService.#input` 指示 `main` 用 `@Name` 呼唤同伴 Bot，而 K8 `COORDINATOR_SYSTEM_PROMPT` 与 `bot-turn-outcome.v4` schema 在同一 Turn 中仍提供并引导 `delegate`，一旦模型选择 `delegate` 会直接绕过话题历史、`topic_bots` 成员关系与 `BOT_CALLS_PER_POST = 2` 防环限额。
2. **桌面端从未完整接入跨 Bot `delegate`，却持续支付高额复杂度与指令预算税**：Desktop Host 对全部 Bot 写死 `mainBot: false`、`deliver()` 忽略所有 `delegation:*` 投影、`prompts()` 不渲染 `bot_reply`、Bridge 无任何 `cancelDelegation` / `abandonDelegation` / `setRootBudget` 方法；但 K8 的 `minimumInstructionBytes` 仍为 `bot_reply` 和 `openDelegations` 强制预留 **39,360 bytes（38.44 KiB）**，逼迫 Desktop Host 叠加 `+8 KiB` 的 `HOST_INSTRUCTION_ALLOWANCE_BYTES` 补丁。
3. **跨层耦合极低，删除半径高度收敛**：`packages/client`、`packages/server`（含 K4）、`packages/cloud`、`packages/cloud-dataplane`、`packages/conformance`、Desktop SQLite Store 与 Desktop Bridge RPC 均为 **0 行**委派专属逻辑。全部重量级状态机集中在 `packages/bot-collaboration` 与 `examples/hosted-bot-collaboration`，总计可净删约 **3,800–4,600 行**生产与测试代码（约为 `#3050` 移除 Rooms 体量的一半）。
4. **窗口期机会成本为零**：`0.53.0` 尚未发版且已提升 `bot-turn-outcome.v4`、`K8_FORMAT = 11`、`STORE_VERSION = 10`、`SWITCH_EXPORT_VERSION = 6`（Desktop `SCHEMA_VERSION = 17`、`BRIDGE_VERSION = 31` 甚至无需变动）。在 `0.53.0` 冻结前移除，**零额外格式递增、零额外 AiphaBee 升级轮次**。

> **唯一需 Owner 拍板的边角点（1 行决策闸门）**：`examples/desktop-bot-app/src/skills/deep-research/SKILL.md:19` 指导无 native subagent 工具的 BYOK API-key 会话在多轨调研时使用 executor **自委派续跑**（`delegate` 且 `to === self`）。若 Owner 确认该场景改由 `main` 通过 `open_thread` 拆轨或由运行时自身多步循环承接，直接执行 **方案 (a)**；若确需保留单 executor 线程的跨 Turn 自续跑，则选 **方案 (b1)**（完全删除跨 Bot 委派引擎，仅新增约 40 行的 executor 专用 `continue_thread: { request }` 片段，仍可删去 >95% 的委派代码）。

> **证伪条件（Falsifier）**：除非产品方向重新排入（1）桌面 1:1 DM 无人值守 PM 编排多个远程 Bot 并要求自动 fan-in 汇总，或（2）多机跨设备自动调度提前进入近期交付（`docs/product-direction.zh-CN.md` S3 已明确延后），否则继续维护跨 Bot `delegate` 无正收益。

---

## 1. 代码盘点与行数统计

### 1.1 分区域统计总览

统计口径说明：

- **独占文件**：整个文件仅为委派 / 委派结算 / 委派测试服务，统计文件总行数（`wc -l`）。
- **共享文件**：在非独占文件中匹配委派相关符号与逻辑的精确命中行数（已手动排除误报：`protocol/http-api.ts:225` 的网络 "first-hop" 注释、`client` / `desktop compose.ts` 的 `delegateAdmissionDetection`、`bot-collaboration` 中输入合并的 `inputBatches`、`providers.ts` 的英语注释 "Delegate to..."、`submit-result-measurement/harness.ts` 的 "batches"）。
- 实际 `git diff` 净删行数通常为「独占文件净删 + 共享文件命中行数 × 1.1–1.5」（计入多行分支、类型字段、import 与注释）。

| 区域 | 独占生产文件（文件 / 行） | 共享生产文件（文件 / 命中行） | 独占测试文件（文件 / 行） | 共享测试文件（文件 / 命中行） | API Surface / 存储 / 桥接 |
| :--- | ---: | ---: | ---: | ---: | :--- |
| `packages/protocol` | 0 / 0 | 3 / 24 | 0 / 0 | 1 / 33 | `api-surface/protocol.d.ts` 约 10 项符号/字段 |
| `packages/bot-collaboration` | 2 / 748¹ | 35 / 297² | 15 / 2,120 | 50 / 606³ | `api-surface/bot-collaboration.d.ts` 30+ 导出符号 |
| `packages/client` | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 无（仅通用 `validateResultOutcome`） |
| `packages/server`（含 K4） | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 无（`source: 'bot'` 与 `agentMessage` 为通用原语） |
| `packages/cloud` & `cloud-dataplane` | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 无（`readTaskAgentMessage` 为通用对话原语） |
| `packages/conformance` 及其他包⁴ | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 无 |
| `examples/hosted-bot-collaboration` | 2 / 110 | 9 / 77 | 1 / 560 | 17 / 116 | `layout.ts` / `ddl.ts` 的 `entity_kind_check` 含 `delegation`/`batch` |
| `examples/hosted-bot-collaboration-worker` | 0 / 0 | 1 / 3 | 0 / 0 | 2 / 10⁵ | `worker.ts:211-213` 注入 `replies` / `devices` 端口 |
| Desktop Host (`examples/desktop-bot-app/src/`) | 0 / 0 | 10 / 43 | 0 / 0 | 3 / 11 | SQLite Store **0 表/列**；Bridge **0 RPC 方法** |
| Desktop UI (`examples/desktop-bot-app/nsh-app/`) | 0 / 0 | 8 / 35⁶ | 0 / 0 | 4 / 24 | 3 份 locale 文件各 4 条文案；4 处组件分支 |
| AiphaBee（`byok-sdk` 仓库内可见证据） | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 仅见升级指南与方向文档（见 §1.4） |
| **合计** | **4 / 858** | **66 / 479** | **16 / 2,680** | **77 / 800** | 预估总净删 **~3,800–4,600 行**（生产 ~1,200–1,450 行） |

¹ `packages/bot-collaboration/src/rules/delegation.ts`（692 行）+ `src/delegation.ts`（56 行）中约 **80 行**为非委派共享类型/辅助函数（见 §1.3），移除时需迁出保留，净删约 668 行。  
² 35 个共享生产文件中，有 6 个文件（`team.ts`、`rules/cards.ts`、`rules/watches.ts`、`commit.ts`、`watches.ts`、`rules/frame.ts`）仅引用了待迁出的 `Publish` / `intentRows` 或 1 处错误文案，其余 **29 个核心共享文件（287 命中行）**承载实质委派/续跑/预算逻辑。  
³ 含 `commit-vectors.test-support.ts` 中 **400 行连续的委派 vector 套件**（`settlementVectors` L338–558 = 221 行、`replyVectors` L559–656 = 98 行、`deviceVectors` L833–913 = 81 行），以及 `thread-lifecycle-vectors.test-support.ts` 中的续跑/`rootBudget`/`hop_limit` 用例。  
⁴ 其余已核查 0 行的包：`packages/core`、`packages/keys`、`packages/testkit`、`packages/watch-worker`、`packages/market-data`。  
⁵ `examples/hosted-bot-collaboration-worker/src/two-devices.test.ts` 的 L692–811 为 **120 行**完整的跨设备 A→B→A 委派集成测试块（关键词命中 9 行）。  
⁶ 含 5 个 TS/TSX 文件（23 命中行）与 3 份 locale JSON（`en.json`、`zh-Hans.json`、`zh-Hant.json` 各 4 行 = 12 行）。

---

### 1.2 按六大能力维度的精确代码落点

#### (1) `delegate` 协议契约、提案与状态流转

- **`packages/protocol`**（生产 24 行，测试 33 行）：
  - `src/bot-turn-outcome.ts`（18/328 行）：`BOT_TURN_OUTCOME_LIMITS` 中的 `delegateMaxItems: 2`、`delegateRequestMaxLength: 1000`、`delegateTitleMaxLength: 80`、`cancelDelegationMaxItems: 2`；`botTurnOutcomeFragments.delegate()` / `cancelDelegation()`；`BotTurnOutcomeKind`、`DelegateAction`、`CancelDelegationAction`、`BotTurnOutcome.delegate` / `cancel_delegation`。
  - `src/bot-turn-outcome-contract.ts`（5/126 行）：`delegate` 的 `duplicate-target` 规则与 `cancel_delegation` 的 `duplicate-id` 规则。
  - `src/index.ts`（1/613 行）：导出 `DelegateAction`。
  - `src/__tests__/bot-turn-outcome.test.ts`（33/530 行）：片段 schema 与校验用例。
- **`packages/bot-collaboration`**：
  - `src/rules/delegation.ts:299-369`（71 行）：`applyDelegate()`，包含自委派分支（L314–334，21 行）与跨 Bot 委派分支（L335–369，55 行，创建 `Delegation` + `Batch` + 目标 Bot 的 `origin: 'delegation'` 线程与 `source: 'bot_request'` Turn）。
  - `src/rules/schema.ts`（27/446 行）：`TURN_ACTIONS` 中的 `'delegate', 'cancel_delegation'`（L60）、`MAIN_ACTIONS` 中的 `'cancel_delegation'`（L62）、`COORDINATOR_SYSTEM_PROMPT`（L255）与 `EXECUTOR_SYSTEM_PROMPT`（L264, L269）提示词、executor 自委派 schema 注入（L391–394）、coordinator 跨 Bot 委派与取消 schema 注入（L411–416, L435–443）。
  - `src/rules/outcome.ts`（19/204 行）：处理 `outcome.cancel_delegation`、`applyDelegate()`、`observeStart()` 与 `endChain()`。
  - `src/rules/turn.ts`（20/212 行）：`TurnSource` 中的 `'continuation' | 'bot_request' | 'bot_reply'`、`Turn.{hop, delegationId, replies, refusalReport}`、`ReplyEntry`、`Budget` 续跑与根预算字段。
  - `src/rules/threads.ts`（10/670 行）：`ThreadOrigin` 中的 `'delegation'`、`delegationThreadId()`、`ThreadStatusReason` 中的 `'delegation'`、`ThreadFacts.delegations`。
  - `src/rules/context.ts`（16/400 行）：`DELEGATION_BACKGROUND`、`crossBotRequest()`、`delegationBlock()`、`openDelegationsContext()`、`isCrossBot()`。
  - `src/rules/autonomy.ts`（3/77 行）：`WouldDoAction` 包含 `'delegate'`（受监督 Bot 记录待批准委派）。
  - `src/rules/priority.ts`（1/75 行）：`bot_request` 优先级分类；`src/rules/compaction.ts`（6/52 行）：未结清委派阻止日志压缩；`src/retention.ts`（9/243 行）与 `src/migration.ts`（1/561 行）：`delegations` / `batches` 保留与切换导出键。

#### (2) `cancel_delegation`、取消仲裁与 `abandonDelegation`

- `packages/bot-collaboration/src/rules/delegation.ts`：
  - `DelegationCancel`（L19）、`resolveCancel`（L404–415）、`CANCELLABLE` / `cancellable`（L416, L493）、`DelegationCancelResult` / `DelegationError` / `delegationCancelAnswer`（L423–479）、`openDelegations` / `openDelegationsContext`（L499–525）、`arbitrateCancel`（L527–545）、`abandonDelegation`（L611–621）。
- `packages/bot-collaboration/src/rules/commands.ts`（22/576 行）：`cancel_delegation` / `abandon_delegation` 命令分发、`cancelTurn` 触发下游委派级联取消。
- `packages/bot-collaboration/src/rules/thread-actions.ts`（14/444 行）：`closeThread` 级联取消该线程发出的未结清委派、`AUTO_CLOSE_ORIGINS` 含 `'delegation'`。
- `packages/bot-collaboration/src/host.ts`（34/792 行）：对外 API `cancelDelegation()`、`abandonDelegation()`、`settleChain()`、`deliverCancels()`。
- `packages/bot-collaboration/src/host-intents.ts`（11/464 行）：`deliverDelegationCancels()`（向 K4 投递取消意图）、`askFromTaskInHost()` 拒绝已取消/已结算委派上的提问。
- `packages/bot-collaboration/src/rules/terminal-facts.ts`（6/113 行）：`delegation?.cancel` 对终端结论的覆盖判断。
- `examples/hosted-bot-collaboration/src/{store,entry,intents,reconcile}.ts`：Hosted 端 `cancelDelegation` / `abandonDelegation` / `deliverCancels` 路径。

#### (3) Delegation Join（扇入汇合与 `bot_reply` 回流）

- `packages/bot-collaboration/src/rules/delegation.ts:43, 217-292`（76 行）：`Batch` 结构、`publish()`、`close()`、`entry()`、`report()`、`deliver()`、`resolveDelegation()`。一次最多扇出 2 个目标，等待同一 `Batch` 内全部委派结算后，向发起方原线程创建一条 `source: 'bot_reply'` 的汇报 Turn，并将各目标回复以 `frame()` 打包进 `replies: ReplyEntry[]`；若任一子委派触及 `rootBudgetExhausted` 或全部拒绝则生成 `refusalReport: true`（禁用下一轮 `delegate`）。
- `packages/bot-collaboration/src/rules/delegation.ts:547-555`：`endChain()`（目标 Turn 结束但未产生有效回复时收尾）。
- `packages/bot-collaboration/src/rules/delegation.ts:673-692`：`delegationBlock()`、`crossBotRequest()`（拼装 `bot_request` 与 `bot_reply` 请求正文）。

#### (4) Delegation Timers、回复重整（`reply_pending` / `reply_held`）与指令下限税

- `packages/bot-collaboration/src/rules/delegation.ts`：
  - 定时器常量与结算：`REPLY_RETRY_MAX_MS = 60_000`、`REPLY_UNCERTAIN_AFTER_MS = 30 * 60_000`、`DEFAULT_CANCEL_GRACE_MS = 60_000`、`DelegationTimers`、`uncertain()`（L396–403）、`settleDelegations()`（L574–610）、`delegationDue()`（L623–630）。
  - 回复重整：`BOT_REPLY_MAX_BYTES = 8,192`、`reconcileReply()`、`retryReply()`、`replyCheckDue()`、`checkReply()`（L632–672）。
  - 指令下限公式（L115–147）：
    - `REPLY_REQUEST_MAX_BYTES = 2 * (8,192 + 2,048 + 96) = 20,672 bytes`
    - `OPEN_DELEGATIONS_MAX_BYTES = 24 * 768 + 256 = 18,688 bytes`
    - 仅此两项即在 `minimumInstructionBytes()` 中永久占用 **39,360 bytes（38.44 KiB）**，占 `DEFAULT_INSTRUCTION_MAX_BYTES = 65,536` 的 **60.1%**。
- `packages/bot-collaboration/src/rules/message.ts`（12/58 行）与 `rules/sync.ts`（10/417 行）：`consumeMessage` 在 `state.replies[taskId]` 中额外缓存 `body`（上限 8 KiB）并处理 `delegation_resolved` / `delegation_cancelled` 拒收码。
- `packages/bot-collaboration/src/rules/due.ts`（7/46 行）、`host-config.ts`（10/323 行）、`host-flush.ts`（12/365 行）、`host-sync.ts`（6/400 行）：`BotOptions.{cancelGraceMs, uncertainAfterMs}`、`flushDelegationReplies()` 与下一次唤醒时间计算。
- `examples/hosted-bot-collaboration/src/replies.ts`（52 行独占）：`HostedReplyChecker` 轮询 Cloud `readTaskAgentMessage` 并调用 `checkReply()`。
- `examples/hosted-bot-collaboration/src/passes.ts`（L7, L19, L28, L70, L74）与 `examples/hosted-bot-collaboration-worker/src/worker.ts:211-212`：将 `HostedReplyChecker` 编入每个 scope 的同步 pass。

#### (5) 跨设备委派与 `waiting_device` 在线观测

- `packages/bot-collaboration/src/rules/delegation.ts:372-395`（24 行）：`observeStart()`、`observeDevices()`（当 K4 将任务 offer 给不在线设备时，将委派置为 `waiting_device`）。
- `packages/bot-collaboration/src/delegation.ts:31-35, 42-44`：`offeredTo()` K4 适配器与 `observeDevices()` 包装。
- `packages/bot-collaboration/src/host-flush.ts`、`host.ts`：`refreshDelegationDevices()` / `refreshDevices()`。
- `examples/hosted-bot-collaboration/src/devices.ts`（58 行独占）：`HostedDeviceObserver` 拉取租户在线态并回调 `store.observeDevices()`。
- `examples/hosted-bot-collaboration/src/{passes,store}.ts` 与 `worker.ts:213`：注入 `devices` readiness 观测端口。
- `examples/hosted-bot-collaboration-worker/src/two-devices.test.ts:692-811`（120 行测试）：双设备 A→B→A 跨设备委派端到端用例；`packages/bot-collaboration/SECOND-DEVICE.md`（76 行，5 处委派描述）。

#### (6) `rootBudget`、`hop` 与自委派续跑（`to === self`）

- **`rootBudget`**：
  - `packages/bot-collaboration/src/rules/delegation.ts:96-114, 153-215`（84 行）：`DEFAULT_ROOT_MAX_DURATION_MS = 2h`、`RootBudgetPolicy`、`rootBudgetPolicy()`、`reserveRootBudget()`、`releaseRootBudget()`、`settleRootBudget()`、`rootBudgetSpent()`、`rootBudgetExhausted()`。
  - `rules/turn.ts`：`Budget.{spentDurationMs, spentCost, active, settled}`；`rules/sync.ts`、`rules/commands.ts`、`rules/thread-actions.ts`：随执行生命周期记账/释放；`host.ts`：`BotOptions.rootBudget`、`setRootBudget()`；`examples/hosted-bot-collaboration/src/{store,reconcile}.ts`：透传 `rootBudget`。
  - **关键实证**：全仓检索确认，`rootBudgetExhausted()` **仅在两处被调用**——`rules/delegation.ts:248`（生成 `refusalReport` 的 `deliveryOnly` 判断）和 `rules/delegation.ts:350`（拒绝跨 Bot `delegate`）。`open_thread`、`message_thread`、`forward_to_thread`、自委派 `continuation` 与 `ownerForward` **均不检查 `rootBudgetExhausted()`**。
- **`hop`**：
  - `HOP_LIMIT = 4`（`rules/delegation.ts:115`），跨 Bot `delegate` 时 `hop: turn.hop + 1`（`rules/delegation.ts:340`），并通过 `rules/mailbox.ts`（8 处）随线程信箱透传。
  - **关键实证**：全仓唯一递增 `hop` 的位置就是 `rules/delegation.ts:340`。移除跨 Bot `delegate` 后，所有 Turn 的 `hop` 恒为 `0`。
- **自委派续跑（`to === self`）**：
  - `THREAD_CONTINUATION_LIMIT = 4`、`ROOT_CONTINUATION_LIMIT = 16`（`rules/delegation.ts:93-94`），`applyDelegate()` L314–334（21 行），`Budget.{continuation, threadContinuations}`，`TurnSource: 'continuation'`，仅对 `role === 'executor'` 开放（`rules/schema.ts:393`）。
  - 仓内唯一真实业务引用：`examples/desktop-bot-app/src/skills/deep-research/SKILL.md:19`。

#### (7) Desktop Host & Desktop UI 落点

- **Desktop Host (`examples/desktop-bot-app/src/`)**（0 独占文件，10 共享文件 43 命中行，3 测试文件 11 命中行）：
  - `src/host/threads/project.ts`（21/371 行）：`ThreadReason` 的 `'delegation'` 分支、`ThreadSummary.from`、`ThreadIndex` 中 `d<delegationId>` 卡片索引。
  - `src/host/k8/conversation.ts`（6/610 行）：`TURN_ACTIONS` 包含 `'delegate', 'cancel_delegation'`（L41）；`widgetCaller()` 校验 `delegation?.cancel` / `verdict`（L339–346）；`HOST_INSTRUCTION_ALLOWANCE_BYTES = 8 * 1024`（L20, L184）系由 K8 39.4 KiB 委派下限间接倒逼。
  - `src/host/conversation/{service,view}.ts`（1 + 4 行）：`PromptItem.origin` 含 `'bot_request'`。
  - `src/host/connect/phone-sanitize.ts`（4/1310 行）：手机端投影白名单放行 `'delegation'` 与 `'bot_request'`。
  - `src/host/autonomy/view.ts`（3/50 行）：`SuggestionView` 的 `action: 'delegate'`。
  - `src/host/groups/service.ts:418`（1/489 行）：话题摘要过滤 `delegations: all.delegations.filter(...)`。
  - `src/bridge/domains/bot.ts`（1 注释行）、`src/skills/deep-research/SKILL.md:19`（1 行）、`src/host/store/fixtures/README.md:14`（1 行 `hop: 0`）。
  - 测试：`src/host/widgets/widgets.test.ts:338-353`（9 行，mock 委派取消阻断 widget）、`src/host/host.test.ts:100` 与 `src/host/k8/conversation.test.ts:721`（仅夹具字段 `hop: 0`）。
- **Desktop UI (`examples/desktop-bot-app/nsh-app/`)**（8 生产文件 35 行，4 测试文件 24 行）：
  - `src/features/shell/workspaceContract.ts`（11 行）& `WorkspaceContract.tsx`（4 行）：工作区输入子组 `delegations`。
  - `src/features/conversation/ThreadChat.tsx`（3 行）：`origin === 'delegation'` 头部文案。
  - `src/features/threads/copy.ts`（3 行）& `Suggested.tsx`（2 行）：`case 'delegation'` / `case 'delegate'`。
  - `locales/{en,zh-Hans,zh-Hant}.json`（各 4 键共 12 行：`autonomy.delegate`、`conversation.prompt.bot_request`、`threads.reason.delegation`、`threads.reason.delegations`）。
  - 测试：`Threads.test.tsx`（10）、`WorkspaceContract.test.tsx`（7）、`components.test.tsx`（6）、`Routines.test.tsx`（1）。

---

### 1.3 必须保留的共享原语（防误删清单）

以下设施目前存放在委派相关文件或共用命名中，但承担非委派的核心职责，移除时**必须迁出保留**：

| 设施 | 当前位置 | 非委派真实消费者 | 移除时的处理方式 |
| :--- | :--- | :--- | :--- |
| `Turn.authority` 与 `lowerAuthority` | `rules/turn.ts` | BBS 群组 `ownerForward`（Bot `@Name` 必须降为 `bot` 权限，`ADR-057 D4b` / `ADR-0080`）、`message_thread`、`watch`、`thread_report` | **原样保留** |
| `state.replies[taskId]` 收据元数据（`turnId` / `messageId` / `contentHash` / `contentType` / `acceptedAt`）与 `server.tasks.agentMessage` | `rules/delegation.ts:48-54`、`rules/message.ts`、`k8/conversation.ts:595-608` | Desktop Host `deliver()` 回读每个成功 Turn 的回复正文并校验 `contentHash`；`ownerForward` 校验源消息哈希（`rules/thread-actions.ts:181`）；`migration.ts:406-418` 切换导出校验 | **迁出 `AcceptedReply` 类型，仅删掉 `body` 字段与 8 KiB 缓存和 `delegation_*` 拒收分支** |
| `CancelOutcome`、`TurnCancelResult`、`HostIntentError`、`IntentCancelResult`、`hostIntentCancelAnswer`、`turnCancelAnswer` | `rules/delegation.ts:421-491`（约 45 行） | `host-intents.ts` 与 `commands.ts` 的普通 Turn 取消和 Host Intent（AskUser / ConfirmableAction）取消 | **迁至 `rules/cancel.ts` 或 `rules/commands.ts`** |
| `Publish`、`Conclusion`、`IntentFact`、`IntentFacts.intent`、`intentRows()` | `rules/delegation.ts:74-80, 149`、`src/delegation.ts:15-41` | `team.ts`、`rules/cards.ts`、`rules/watches.ts`、`commit.ts`、`watches.ts`、`host-intents.ts`、`host-sync.ts` | **迁至 `rules/turn.ts`（或 `rules/types.ts`）与 `src/intents.ts`** |
| `frame()` 与 `REPLY_META_MAX_BYTES` | `rules/frame.ts`（11 行） | `rules/coalesce.ts`、`rules/mailbox.ts`、`rules/thread-actions.ts`（转发与合并消息的定长帧编码） | **原样保留，仅将 L9 报错词 `Delegation metadata` 改为 `Frame metadata`** |
| `DEFAULT_INSTRUCTION_MAX_BYTES`、`ROSTER_ENTRY_MAX_BYTES`、`CONTEXT_FIXED_MAX_BYTES`、`instructionOverhead`、`minimumInstructionBytes` | `rules/delegation.ts:116-147` | `host-config.ts`、`rules/context.ts` | **迁至 `rules/context.ts` 并删除 `REPLY_REQUEST_MAX_BYTES` 与 `OPEN_DELEGATIONS_MAX_BYTES` 两项** |
| K4 `IntentInput.source: 'bot'` | `packages/server/src/execution-core/model.ts` | `thread_open`、`thread_message`、`thread_report`、`forward`、`action_result` | **原样保留** |

---

### 1.4 AiphaBee 下游可见使用盘点

说明：本评估仅基于 `byok-sdk` 仓库内可见资料（无法直接读取独立仓库 AiphaBee 源码），已核查 `docs/releases/host-upgrade-0.49.0-aiphabee.md`、`docs/researches/2026-12-04-d13-dynamic-reports-aiphabee.md`、`docs/product-direction.zh-CN.md` 及 `docs/adr/ADR-0057-bot-threads.md`：

1. **接入形态**：AiphaBee 运行 **Topology L**（`packages/byok-host` → `apps/local-agent`），并通过 `update:byok` 与 `LOCAL_BOT_MIN_AGENT_BUILD` 跟随 `byok-sdk` 正式 tag 升级（`host-upgrade-0.49.0-aiphabee.md:10-20`）；其桌面壳同步参考 `examples/desktop-bot-app`。
2. **已知耦合面**：升级手册明确指出下游通常对联合类型做详尽 `switch`（`TurnAction`、`WouldDoAction`、`TurnSource`、`ThreadOrigin`、`ThreadStatusReason`、`Command`，见 `host-upgrade-0.49.0-aiphabee.md:56-62`）。若这些枚举删除委派分支，下游仅需删除对应 `case` 分支（编译期由 TypeScript 精确提示，无静默破坏）。
3. **无真实跨 Bot `delegate` 依赖证据**：
   - `docs/product-direction.zh-CN.md`（S1 明确 AiphaBee 优先、S4 明确多 Bot 协作收敛到 `#3048` 群组 BBS 与 `#3049` 移除 `delegate` 评估、S3 明确暂不做多机分布式调度）。
   - `host-upgrade-0.49.0-aiphabee.md` 与 D13 调研均未提及 AiphaBee 使用 `cancelDelegation`、`abandonDelegation`、`setRootBudget`、跨设备委派或 `bot_reply` 裁决卡。
   - **唯一待确认风险**：若 AiphaBee 私有代码中存在自定义 Skill 模仿了 `deep-research/SKILL.md:19` 的自委派续跑，或硬编码了 `TURN_ACTIONS` 含 `'delegate'`，会在 `0.53.0` 升级清单中暴露并一次性清理。

---

## 2. `delegate` 相对「Owner Forward + `open_thread`」的增量能力与真实需求

### 2.1 先看现状缺陷：BBS 群组中的活跃双轨冲突与 Desktop 未接线现状

在讨论「增量能力」之前，必须正视当前 `main @ d63597994` 上的两个客观事实：

1. **BBS 群组里存在活跃的双轨提示冲突**：
   - `examples/desktop-bot-app/src/host/groups/service.ts:336` 在 BBS 群组发言输入中明确告知 Bot 的 `main` Turn：`"To bring in another Bot, write @ followed by its exact roster name in your reply; it then reads the whole topic. At most 2 such calls follow each owner post..."`
   - 但同一 Turn 同时携带 K8 的 `COORDINATOR_SYSTEM_PROMPT`（`rules/schema.ts:255`：`"To ask another team Bot, delegate to its roster id with a short title and clear request."`）以及包含 `delegate: { to: peers }` 的冻结输出 schema（`k8/conversation.ts:41`、`rules/schema.ts:415`）。
   - 一旦模型在群组话题中选择了 `delegate` 而不是 `@Name`：
     - 目标 Bot **不会**加入 `topic_bots`，也看不到话题上下文；
     - 目标 Bot 的回复**不会**发到 BBS 话题里，人类和其他 Bot 看不见；
     - 绕过群组的 `BOT_CALLS_PER_POST = 2` 防循环上限；
     - 归档话题时不会关闭由 `delegate` 开出的子线程；
     - Desktop Host 的 `deliver()`（`k8/conversation.ts:576`）直接丢弃 `delegation:*` 投影，且 Bridge 没有任何 `cancelDelegation` / `abandonDelegation` 方法——一旦委派进入 `uncertain` 或 `reply_held`，桌面端用户根本无法查看或终止它。
2. **Desktop Host 实际从未完整接线跨 Bot `delegate`**：
   - `teamSnapshot()`（`k8/conversation.ts:122`）把所有 Bot 的 `mainBot` 设为 `false`，导致 `ADR-0041 §8.8` 的 Main Bot 全局 `cancel_delegation` 在桌面端完全是死代码；
   - `conversation/service.ts:668-691` 的 `prompts()` 渲染了 `bot_request`，但**未渲染 `bot_reply`**；
   - `examples/desktop-bot-app/src/host/k8/conversation.test.ts`（2,380 行）中 **0 条**跨 Bot 委派功能测试。

### 2.2 增量能力逐项对比

| 能力维度 | `delegate` 提供的机制 | 「Owner Forward（BBS `@Name`）+ `open_thread`」现状 | 今日是否存在真实需求？ |
| :--- | :--- | :--- | :--- |
| **1. Fan-in Join / 等待结果自动回流** | 一次 `delegate` 最多扇出 2 个同伴 Bot（共享 `Batch`），K8 跟踪全部子委派并在全部终结后自动向发起方注入 `bot_reply` Turn（含最多 8 KiB 回复正文与失败/拒收裁决）。 | 单 Bot 内多路并行由 `main` 调多个 `open_thread` 完成，各线程完成后以 `thread_report` 回流 `main`；跨 Bot 协作在 BBS 话题中通过 `@Name` → `ownerForward` 顺序/并行发帖，全部回复对人与群内 Bot 公开可见，无需 K8 隐式聚合。 | **否**。单 Bot 多路拆解已由 `open_thread` + `thread_report` 完整取代；跨 Bot 协作已收敛至公开透明的 BBS 话题（`ADR-0080`），不再需要 1:1 DM 里的黑盒 PM 自动扇入。 |
| **2. 取消与不确定态仲裁** | `cancel_delegation`（含 Main Bot 跨 Bot 取消）、`cancelGraceMs = 60s`、`uncertainAfterMs = 30m`、`uncertain` 中间态与人工 `abandonDelegation`。 | `cancelTurn` 取消任意正在跑的 Turn；`closeThread` 归档线程并取消其活动 Turn；BBS 归档话题关闭关联状态。桌面端没有「委派实体」，故不需要二次取消仲裁与 `abandon`。 | **否**。桌面端甚至没有暴露 `cancelDelegation` / `abandonDelegation` Bridge 接口；普通 Turn 取消（`cancelTurn`）与线程关闭（`closeThread`）已覆盖全部真实中止操作。 |
| **3. 预算与防循环（`rootBudget` + `hop ≤ 4`）** | `HOP_LIMIT = 4` 防 A→B→A 乒乓；`rootBudget`（默认 `maxDurationMs = 2h`、`maxCost` 可选）在跨 Bot 链上累计时长/费用，耗尽时拒绝后续 `delegate` 并下发 `refusalReport`。 | BBS 用 `BOT_CALLS_PER_POST = 2`（`groups/service.ts:23`）硬限制每条人类发言最多触发 2 次 Bot 互唤；线程层用 `BOT_ACTIVE_THREADS_MAX`、`THREAD_OPEN_LIMIT`、`THREAD_MESSAGE_LIMIT` 控扇出。 | **否（对委派形态而言）**。实证 `rootBudgetExhausted` **仅门控 `delegate`**，根本不约束 `open_thread` / `message_thread` / BBS（`ownerForward` 每次新建 root，不共享根预算）。若未来需要按话题/按日费用上限，应建在线程/话题/使用量层，而不是寄生在委派规则里。 |
| **4. 跨设备委派与离线观测** | `waiting_device` 状态、`HostedDeviceObserver`（轮询租户设备在线态）、`HostedReplyChecker`（独立回复回读重试），支持 Topology H 下设备 1 的 Bot A 委派设备 2 的 Bot B。 | Desktop & AiphaBee 均为单机本地 Topology L；跨设备场景目前仅停留在 Topology H 参考示例与 Worker 测试（`two-devices.test.ts`）。 | **否**。`docs/product-direction.zh-CN.md` S3 明确将多机协同调度推迟到后续阶段，当前 AiphaBee 与桌面端均为单机单 Host，不需要为跨设备委派维护两套常驻轮询 pass。 |
| **5. 权限边界（`Turn.authority`）** | 被委派 Bot 收到的 `bot_request` 以 `authority: 'bot'` 运行，禁止越权执行仅 owner 可用的管理动作。 | `ownerForward` 已直接复用 `Turn.authority` + `lowerAuthority`：BBS 中 Bot `@Name` 转发给同伴 Bot 时以 `authority: 'bot'` 运行，人类发帖以 `authority: 'owner'` 运行（`groups/service.ts:6, 295`、`ADR-057 D4b`）。 | **需要，但已与 `delegate` 解耦**。`Turn.authority` 是 `rules/turn.ts` 的通用原语，移除 `delegate` 完全不影响该安全不变量。 |
| **6. 自委派续跑（`to === self`）** | executor 线程调用 `delegate({ to: [self] })` 在同一线程开启下一 Turn（每线程 ≤4 次、每根 ≤16 次，不增 `hop`），并附带 `title`（续跑时实际被忽略）。 | `main` 本身即可通过 `open_thread` 拆分 3–5 条并行调研线程；whitelisted 执行运行时（Claude Code / Codex / agy / Pi）单 Turn 内部已具备多步工具循环与原生 subagent；`thread_report` → `message_thread` 也可由 `main` 发起下一轮。 | **极弱（仅 1 处边界）**。全仓仅 `deep-research/SKILL.md:19` 为无 subagent 的 BYOK API-key 会话写了自委派续跑。且用带必填 `title` 和 `to` 的 `delegate` 承载自续跑本身就是 K8a 时代的语义过载。 |

---

## 3. 方案对比

除 Brief 要求的 `(a)`、`(b)`、`(c)` 外，将 `(b)` 进一步细分为现实可行的 **(b1) 仅保留轻量自续跑** 与 **(b2) 保留 `rootBudget`（剔除委派）** 以便精确评估。

| 维度 | 方案 (a)：彻底移除 `delegate` & `cancel_delegation`（推荐） | 方案 (b1)：删除全部跨 Bot 委派，仅留 executor `continue_thread` | 方案 (b2)：删除全部委派，单独保留并改造 `rootBudget` 管线程 | 方案 (c)：保留 `delegate`（或仅在 BBS 屏蔽） |
| :--- | :--- | :--- | :--- | :--- |
| **删除/变更成本** | **中低（约 1–2 天，5 切片）**：净删 ~3,800–4,600 行（生产 ~1,200–1,450 行），删 4 个生产文件、16 个测试文件；迁出 ~80 行共享取消/收据辅助函数。 | **中（略高于 a）**：删除 95%+ 的委派代码，额外在 `protocol` + `bot-collaboration` 新增约 40–60 行干净的 `continue_thread: { request }` 片段并保留 `source: 'continuation'` 与 4/16 上限。 | **高（扩大范围）**：`rootBudget` 当前不接入 `open_thread` / `message_thread` / BBS，保留它等于**新设计并实现一套线程/话题预算语义与拒绝态**，超出 #3049 范围。 | **最低短期成本（<0.5 天）**，但长期持续支付 ~1,300+ 行生产代码、~3,400 行测试、39.4 KiB 指令下限与双轨心智负担。 |
| **指令预算收益** | `minimumInstructionBytes` 立刻下降 **39,360 bytes（38.44 KiB）**，可评估移除 Desktop Host 的 `+8 KiB` `HOST_INSTRUCTION_ALLOWANCE_BYTES` 补丁。 | 与 (a) 完全相同（**-39,360 bytes**）。 | 与 (a) 相同，但保留 `Budget` 记账字段与 `setRootBudget` API。 | **0 收益**，继续背负 39.4 KiB 预留（占 64 KiB 默认上限 60%）。 |
| **行为与回归风险** | **低**。唯一业务影响是 `deep-research/SKILL.md:19` 的 BYOK API-key 续跑引导需改写为 `open_thread` 分轨或单 Turn 步数控制。共享取消/收据迁出有既有单测与 `commitVectors` 护航。 | **极低**。同时消除跨 Bot 冲突与 `deep-research` 续跑疑虑，但多保留一个 `bot-turn-outcome` 动作种类和 `continuation` 状态分支。 | **中高**。未验证线程被 `rootBudget` 拒绝后的 UX（当前无线程预算拒绝卡），容易引入半成品状态机。 | **中高（活跃缺陷）**。若不改 Desktop，BBS 持续双轨冲突；若仅在 BBS 隐藏 `delegate`，1:1 DM 仍与 `open_thread` 语义重叠且 Desktop 依旧无法取消/查看 `uncertain` 委派。 |
| **格式版本影响（`0.53.0` 窗口）** | **若在 `0.53.0` 发版前合入：0 次额外格式递增**——直接折叠进已递增的 `bot-turn-outcome.v4`、`K8_FORMAT = 11`、`STORE_VERSION = 10`、`SWITCH_EXPORT_VERSION = 6`；Desktop `SCHEMA_VERSION = 17` / `BRIDGE_VERSION = 31` 无需变更。若拖到 `0.54.0`：需再递增 v5 / 12 / 11 / 7。 | 与 (a) 相同：在 `0.53.0` 前折叠进 v4 / 11 / 10 / 6；拖到 `0.54.0` 需再递增。 | 需在 `0.53.0` 前完成新语义设计，否则延误 `0.53.0` 发版或拖入 `0.54.0`。 | 0 递增，但若以后再删会触发一次新的全栈大版本破坏（v5 / 12 / 11 / 7）。 |
| **AiphaBee 影响** | **随 `0.53.0` 一次性吸收**：AiphaBee 本身已需跟进 `0.53.0`（去 Rooms + BBS + `bot-turn-outcome.v4` + `K8_FORMAT = 11`），只需在同一次 `update:byok` 中删除 `switch` 里的 `delegate` / `cancel_delegation` / `delegation` / `bot_request` / `bot_reply` / `continuation` 分支即可。无数据迁移（start-fresh，`ADR-057 D9`）。 | 与 (a) 基本相同（`switch` 仅需处理 `continue_thread` 而非删除 `continuation`）。 | AiphaBee 需同步适配新的线程预算 UI/错误态。 | 无立即变更，但把破坏性清理推给未来的 `0.54.0` 单独升级。 |

**为什么不选 (b2) 和 (c)**：

- **不选 (c)**：违背「Bot = 拆解 + 派发，线程执行」「单一真相源」「发布前不留兼容/历史包袱」原则；在 BBS 上线后继续保留两套跨 Bot 协议，只会让 prompt 与 schema 自相矛盾，且持续浪费 38.4 KiB 的指令预算空间。
- **不选 (b2)**：现行 `rootBudget` 的语义与 `refusalReport` 强绑定于跨 Bot 委派链，并不保护 `open_thread` 或 BBS 话题。若未来确实需要成本/时长预算，应以全新的线程/话题/租户维度设计，而不是保留一套目前对主路径无效的记账代码。

---

## 4. 推荐结论与分片移除计划（Slice Plan）

### 4.1 推荐决策

1. **主推荐：执行方案 (a)——在 `0.53.0` 发布前彻底移除 `delegate` 与 `cancel_delegation`**，折叠进现有 `bot-turn-outcome.v4` / `K8_FORMAT = 11` / `STORE_VERSION = 10` / `SWITCH_EXPORT_VERSION = 6` 升级窗口。
2. **Owner 确认项（开工前 1 分钟确认）**：
   - 是否接受将 `examples/desktop-bot-app/src/skills/deep-research/SKILL.md:19` 改写为「主线程用 `open_thread` 拆轨 / 单线程按步数预算汇报中间结果与剩余缺口，不再自委派」？
   - **若同意 → 按下方切片直接执行方案 (a)**；
   - **若否决（坚持保留单 executor 线程自续跑）→ 在 Slice 1/2 中按方案 (b1) 改为独立的 `continue_thread: { request }`（~40 行）**，其余 Slice 2–5 对跨 Bot 委派、join、timers、回复重整、跨设备观测、`hop`、`rootBudget` 的删除完全不变。

### 4.2 分片移除计划（按依赖顺序）

参照 `#3050` 移除 Rooms（`ADR-0080` + `archive/rooms`）的成熟实践，全过程拆为 **Pre-step + 5 个串行/半并行切片**，均在 `0.53.0` 切 tag 前合入：

#### Pre-step：归档基线与 ADR 落盘

- **动作**：
  - 在 `main` 上打归档 tag `archive/cross-bot-delegate`（便于日后若重做多机调度时从 Git 完整追溯 `ADR-0041` 实现）。
  - 新增 `docs/adr/ADR-NNNN-remove-cross-bot-delegate.md`，正式取代 `ADR-0041`，并在同一 commit 中回链/修订 `ADR-0057`（D2、D5、D8、D9、D10）中关于 `delegate`、`hop`、`rootBudget` 与自续跑的条款。
- **验收**：纯文档与 tag，不阻塞构建。

#### Slice 1：`@byok-sdk/protocol`（契约清理，折叠进 `bot-turn-outcome.v4`）

- **改动范围**：
  - `packages/protocol/src/bot-turn-outcome.ts`：删除 `delegateMaxItems`、`delegateRequestMaxLength`、`delegateTitleMaxLength`、`cancelDelegationMaxItems`、`delegate()`、`cancelDelegation()`、`DelegateAction`、`CancelDelegationAction`，从 `BotTurnOutcomeKind` 与 `BotTurnOutcome` 移除 `'delegate' | 'cancel_delegation'`（若是方案 b1，则新增 `continue_thread: { request }`）。
  - `packages/protocol/src/bot-turn-outcome-contract.ts`：删除 `delegate` / `cancel_delegation` 校验规则；`BOT_TURN_OUTCOME_CONTRACT` 保持 `'bot-turn-outcome.v4'`。
  - `packages/protocol/src/index.ts`：移除 `DelegateAction` 导出。
  - `packages/protocol/src/__tests__/bot-turn-outcome.test.ts`：清理对应断言。
- **验收**：`packages/protocol` 单测与类型检查全绿。

#### Slice 2：`@byok-sdk/bot-collaboration`（核心摘除，折叠进 `K8_FORMAT = 11` / `SWITCH_EXPORT_VERSION = 6`）

- **改动范围**：
  - **第一步（迁出共享原语，见 §1.3）**：将 `Publish`、`Conclusion`、`IntentFact`、`IntentFacts`（仅留 `intent`）、`AcceptedReply`（去掉 `body`）、`CancelOutcome`、`TurnCancelResult`、`HostIntentError`、`IntentCancelResult`、`hostIntentCancelAnswer`、`turnCancelAnswer` 从 `rules/delegation.ts` 迁至 `rules/cancel.ts` / `rules/turn.ts`；将 `intentRows` 从 `src/delegation.ts` 迁至 `src/intents.ts`；将 `DEFAULT_INSTRUCTION_MAX_BYTES`、`instructionOverhead`、`minimumInstructionBytes` 迁至 `rules/context.ts` 并移除 `REPLY_REQUEST_MAX_BYTES` 与 `OPEN_DELEGATIONS_MAX_BYTES`；修改 `rules/frame.ts:9` 错误文案。
  - **第二步（删除独占文件）**：删除 `src/rules/delegation.ts`（692 行）、`src/delegation.ts`（56 行）及 **15 个独占测试文件（2,120 行）**。
  - **第三步（清理共享模块）**：
    - `model.ts` / `migration.ts` / `retention.ts` / `rules/compaction.ts`：移除 `delegations`、`batches`；
    - `rules/turn.ts` / `rules/mailbox.ts` / `rules/priority.ts`：移除 `bot_request`、`bot_reply`（方案 a 同时移除 `continuation`）、`hop`、`delegationId`、`replies`、`refusalReport`、`ReplyEntry` 以及 `Budget` 中的 `spentDurationMs` / `spentCost` / `active` / `settled`（方案 a 同时移除 `continuation` / `threadContinuations`）；
    - `rules/threads.ts` / `rules/thread-actions.ts` / `thread-status.ts`：移除 `origin: 'delegation'`、`delegationThreadId`、`ThreadStatusReason` 的 `'delegation'` 与 `ThreadFacts.delegations`；
    - `rules/schema.ts` / `rules/outcome.ts` / `rules/commands.ts` / `rules/context.ts` / `rules/autonomy.ts` / `rules/due.ts` / `rules/message.ts` / `rules/sync.ts` / `rules/terminal-facts.ts` / `rules/index.ts`：清理所有委派分支、`TURN_ACTIONS` / `MAIN_ACTIONS` 项、`WouldDoAction` 的 `'delegate'`、`BOT_REPLY_MAX_BYTES` 与 `reply.body` 缓存、`cancel_delegation` / `abandon_delegation` 命令；
    - `host.ts` / `host-config.ts` / `host-flush.ts` / `host-intents.ts` / `host-sync.ts` / `host-kit.ts` / `adapter-steps.ts`：移除 `BotOptions.{cancelGraceMs, uncertainAfterMs, rootBudget}`、`cancelDelegation`、`abandonDelegation`、`setRootBudget`、`flushDelegationReplies`、`refreshDelegationDevices`、`deliverDelegationCancels`；
    - `commit-vectors.test-support.ts` & `testing.ts`：删除 `settlementVectors`、`replyVectors`、`deviceVectors`（400 行）及对应类型；清理 `thread-lifecycle-vectors.test-support.ts` 等共享测试中的委派用例。
- **验收**：`packages/bot-collaboration` 全量 vitest 套件全绿；`minimumInstructionBytes(SYSTEM_PROMPT_MAX)` 实测下降约 39.4 KiB。

#### Slice 3：`examples/hosted-bot-collaboration` & `examples/hosted-bot-collaboration-worker`（折叠进 `STORE_VERSION = 10`）

- **改动范围**：
  - 删除 `examples/hosted-bot-collaboration/src/replies.ts`（52 行）、`src/devices.ts`（58 行）与 `src/settlement.test.ts`（560 行）。
  - `layout.ts`：从 `MAPS` 移除 `['delegation', ['delegations']]` 与 `['batch', ['batches']]`（自动收窄 `ddl.ts` 的 `entity_kind_check`，`STORE_VERSION` 保持 `10`）。
  - `store.ts` / `entry.ts` / `intents.ts` / `passes.ts` / `reconcile.ts` / `due.ts` / `scheduler.ts` / `index.ts`：移除 `cancelDelegation`、`abandonDelegation`、`replyChecks`、`settleReplyCheck`、`awaitsDevice`、`observeDevices`、`deliverCancels`、`HostedReplyChecker`、`HostedDeviceObserver` 及 `timers`/`rootBudget` 透传。
  - `examples/hosted-bot-collaboration-worker/src/worker.ts:211-213`：移除 `HostedPasses` 的 `replies` / `devices` 端口配置。
  - `examples/hosted-bot-collaboration-worker/src/two-devices.test.ts:692-811`：将双设备集成测试从跨设备 `delegate` 改写为双设备 `forward`（保留双设备 Topology H Worker 回归覆盖，不丢测试能力）。
- **验收**：`hosted-bot-collaboration` 与 `hosted-bot-collaboration-worker` 测试全绿。

#### Slice 4：`examples/desktop-bot-app`（Host + Skills + `nsh-app` UI；`SCHEMA_VERSION = 17` / `BRIDGE_VERSION = 31` 不变）

- **Host 侧改动**：
  - `src/host/k8/conversation.ts`：从 `TURN_ACTIONS` 删除 `'delegate', 'cancel_delegation'`；简化 `widgetCaller()` 移除 `delegations` 查询；评估移除或收窄 `HOST_INSTRUCTION_ALLOWANCE_BYTES`。
  - `src/host/threads/project.ts`：移除 `ThreadReason` 的 `'delegation'`、`ThreadSummary.from` 与 `d<delegationId>` 索引。
  - `src/host/conversation/{service,view}.ts`、`src/host/connect/phone-sanitize.ts`、`src/host/autonomy/view.ts`、`src/host/groups/service.ts:418`、`src/bridge/domains/bot.ts`、`src/host/store/fixtures/README.md`：清理剩余委派联合分支与 `hop: 0` 夹具。
  - `src/skills/deep-research/SKILL.md:19`：按 Owner 决策改写为基于 `open_thread` 拆轨或步数预算收尾（方案 a）或 `continue_thread`（方案 b1）。
  - 清理 `src/host/widgets/widgets.test.ts:338-353` 与夹具 `hop: 0`。
- **UI 侧改动（`nsh-app/`，由桌面 UI 负责人同步执行）**：
  - `workspaceContract.ts` / `WorkspaceContract.tsx`、`ThreadChat.tsx`、`Suggested.tsx`、`threads/copy.ts`、3 份 locale JSON（各 4 键）与 4 个 UI 测试文件。
- **验收**：Desktop Host vitest、UI 测试与类型检查全绿；验证 BBS 群组中 Bot `main` Turn 的冻结 schema 不再含 `delegate` / `cancel_delegation`。

#### Slice 5：API Surface、升级清单、文档与 AiphaBee 交接

- **改动范围**：
  - CI 生成并提交更新后的 `api-surface/protocol.d.ts` 与 `api-surface/bot-collaboration.d.ts`。
  - 新增 `docs/releases/next/3049-remove-delegate.{json,md}` 与 `docs/changelog.d/3049-remove-delegate.breaking.md`，列出移除的导出符号与下游 TypeScript `switch` 清理清单（与 `remove-rooms.{json,md}` 同构）。
  - 更新 `docs/spec.md`、`packages/bot-collaboration/README.md` 与 `packages/bot-collaboration/SECOND-DEVICE.md`。
  - 随 `0.53.0` 正式发版，AiphaBee 在一次 `update:byok` + `LOCAL_BOT_MIN_AGENT_BUILD` 升级中一并完成去 Rooms、接 BBS 与去 `delegate` 的收敛。
- **验收**：全仓 CI（`build`、`typecheck`、`test`、`check:api-surface`、`check:version-authority`）全绿后切 `0.53.0` tag。
