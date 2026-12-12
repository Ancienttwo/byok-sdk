---
schemaVersion: archcontext.adr/v1
title: 决定卡写明能否撤回与到期默认；完成须带证据
decidedAt: 2026-12-12
appliesTo:
  - capability.sdk.sdk-root
  - capability.desktop.desktop-bot-app
---

# ADR-0082：决定卡写明能否撤回与到期默认；完成须带证据

追踪 [#3049](https://github.com/aimpact-inc/byok-sdk/issues/3049)（第 5a、6 项）。

## 决策

### 1. `ask_user` `single_choice` 决定卡标明可撤回性与到期默认

- `bot-turn-outcome.v4` 的 `AskUserAction`（`answerKind: 'single_choice'` 分支）新增必填字段 `undoable: boolean` 与可选字段 `expires?: { minutes: integer (5..10080), default: string }`。
- `bot-turn-outcome-contract` 在 `validateBotTurnOutcomeContract` 中增加 `default-not-option` 校验（位于 `/ask_user/expires/default`），要求 `expires.default` 必须是 `options[].id` 之一，与 `recommended-not-option` 同源校验。
- K8 在记录带 `expires` 的问题时，按 Host 时钟在 `Question` 上写入 `expiresAt = now + minutes * 60_000`。
- 回答写入（无论 owner 主动回答还是到期自动回答）统一走 `recordQuestionAnswer`：在 `Question` 上同时记录 `answer`、`answeredBy: 'owner' | 'expiry'` 与 `answeredAt: number`（Host 时钟 `now`），插入同 `id = hash(['answer', question.id])` 的 `answer` Turn（`request` JSON 携带 `answeredBy`），并发布 `question:<id>:answered` 投影。
- 到期自动回答复用 K8 既有的定时与恢复路径：`questionDue` 并入 `collaborationDue`，`expireQuestions` 在 `syncHead` 中于 Turn freeze 之前执行。Host 重启后 `recover()` 会立即补答已逾期的问题。Owner 在到期前的回答获胜；到期回答幂等，后续相同回答不覆盖 `answeredBy` 与 `answeredAt`，不同回答按既有规则拒绝（`Answer identity conflict`）。已关闭问题/线程及已归档/挂起 Bot 的问题不参与到期调度，避免空转。
- 确认卡（`confirmable_action` `Card`）在 `decide` 转为 `confirmed` 或 `rejected` 时记录 `decidedAt: number`（Host 时钟 `now`），重复同决定保持原时间戳不变，逾期/拒绝的决定不写 `decidedAt`。

### 2. `resolve_thread` 强制提交完成证据

- `ResolveThreadAction` 新增必填字段 `evidence: Array<{ kind: 'link' | 'diff' | 'test' | 'file'; ref: string (1..200 code points); note?: string (1..80 code points) }>`，数组长度 `1..3`（单次 outcome 的 `resolveThreadMaxItems` 保持 4）。`bot-turn-outcome.v4` Schema 与契约（含 `blank-text`）在边界一次校验并拒绝无证据或空白证据的 `resolve_thread`，K8 直接存入已通过边界校验的类型化 `ResolveThreadEvidence[]`（跨宿主切换导入边界 `migration.ts` 保留 untrusted 输入校验）。
- K8 将证据存入已关闭线程的 `Thread.evidence`，在 `reopenThread` 重新打开线程时清除旧证据，避免过时证据误导后续工作。
- `RESULT_OUTCOME_MAX_BYTES` 保持 128 KiB（`131_072`）不变。将每条 `resolve_thread` 的证据收紧为最多 3 项、`ref` ≤ 200 码点、`note` ≤ 80 码点后，按 `resultOutcomeMaxBytes`（6 字节/码点最坏 JSON 转义上界）测得最大 `mainBot` outcome 上界为 `124,130` 字节，在 128 KiB 上限下保留 `6,942` 字节余量，可同时容纳同一版 schema 新增的其他动作（如 `propose_rule`）。

### 3. Host 投影、模型提示与桌面 Bridge

- K8 的 `ThreadFacts`（`threadFacts` 与 `stateThreadFacts`）通过 `questionFacts: ThreadQuestionFact[]` 暴露每条问题的 `undoable`、`expiresAt`、`default`、`answer`、`answeredBy`、`answeredAt`，通过 `cardFacts: ThreadCardFact[]` 暴露每张确认卡的 `state`、`expiresAt`、`decidedAt`、`conclusion`，并通过 `evidence` 暴露线程完成证据，供桌面 Host 与群组决定记录（#3049 后续工作项）直接读取，无需从账本反推时间戳。
- 桌面 Host 将上述字段透出到既有 `board.view` 结构：`QuestionChoice` 增加 `undoable`、`expiresAt?`、`default?`；`ConversationItem`（`question`）增加 `expiresAt?`、`answeredBy?`、`answeredAt?`；`CardItem` 增加 `decidedAt?`；`ThreadSummary` 增加 `evidence?`；`phone-sanitize` 按白名单同步透传。
- 更新 protocol 字段描述与 K8 的 `COORDINATOR_SYSTEM_PROMPT` / `EXECUTOR_SYSTEM_PROMPT`，要求模型如实填写 `undoable`、仅在存在合理默认值时设置 `expires`，且仅在附带真实完成证据时调用 `resolve_thread`。

## 约束与不变量

- **禁止无证据的 `resolve_thread`**：保护「完成声明可核查」的不变量。如果下游任务没有外部链接、diff 或测试输出，可将产出文件路径或可复核的记录以 `kind: 'file'` 写入 `evidence`（至少 1 项），或由 owner 手动 `close_thread` 关帖（不经 `resolve_thread`）。
- **禁止 `single_choice` 省略 `undoable` 或填写不在选项中的 `expires.default`**：保护「用户做决定前明确后果与默认路径」的不变量。下游 Bot 在生成 `single_choice` 时显式声明 `undoable`，不需要自动超时时直接省略 `expires` 字段即可。

## 发布与格式版本

本次所有变更并入尚未发布的 0.53.0 升级，不再次递增任何版本号：Outcome 保持 `bot-turn-outcome.v4`，K8 账本格式保持 11，托管存储保持 10，switch export 保持 6，桌面 Host 库保持 schema 17，shell/Host bridge 保持 31。不提供迁移路径（沿用 ADR-057 D9 start-fresh 规则）。
