---
schemaVersion: archcontext.adr/v1
title: "K8b Cross-Bot: Bot↔Bot delegation in Bot mode"
decidedAt: 2026-10-19
appliesTo:
  - capability.sdk.sdk-root
  - module.sdk.bot-collaboration
---
# ADR-041: K8b Cross-Bot: Bot↔Bot delegation in Bot mode

> **Origin**: PR [#542](https://github.com/Ancienttwo/byok-sdk/pull/542), issue [#540](https://github.com/Ancienttwo/byok-sdk/issues/540); X5/X6 in PR [#578](https://github.com/Ancienttwo/byok-sdk/pull/578) and PR [#579](https://github.com/Ancienttwo/byok-sdk/pull/579). The decisions are §12 Q1–Q12. The other sections are their context.
> **Moved**: #1291 moved this file here from the retired plans directory (`2026-10-19-k8b-cross-bot.md`, title "K8b Cross-Bot: Bot↔Bot delegation in Bot mode (plan)"). The text is unchanged, except links to moved or removed files, which now point to the new path or to the PR that merged the removed file.
> **修订 2026-12-07（[#2856](https://github.com/Ancienttwo/byok-sdk/issues/2856)）**：依据 [#2856](https://github.com/Ancienttwo/byok-sdk/issues/2856)（R1、R2c、R4、R10 及 Owner 2026-12-07 决定）确定按 root 可调的成本与时长预算、对齐 `main` 协调者与并行执行者线程的星形拓扑、允许委派方 Bot 取消自己发起的未结委派，并汇总各项保留限制所保护的不变量与下游做法。线程模型与归属见 [ADR-057](./ADR-0057-bot-threads.md)。

Authority: [docs/spec.md](../spec.md) is product truth. The platform PRD
([2026-10-13_bot-platform-prd.md](../researches/2026-10-13_bot-platform-prd.md),
"platform PRD") and the Bot-mode product PRD v3 (#524, "product PRD") define
the contract. This plan refines that contract. It does not edit either PRD.
Section numbers below use the v3 text on #524 unless marked "main".

## 1. Summary

跨 Bot 委派允许同一团队内的一个 Bot（A）的 `main` 协调者将请求异步交办给另一个 Bot（B）。B 在自己新建的 `delegation` 执行者线程中以 `homeAccess: 'memory-reader'` 并行运行（详见 [ADR-057](./ADR-0057-bot-threads.md) D2、D3、D8），其被接受的回复作为新的 `bot_reply` Turn 返回给 A 的发起线程（`main`），A 随后继续推进。执行者线程本身不发起跨 Bot 委派，仅保留面向本 Bot 的自委派续跑（`to == self`）；需要跨 Bot 协作时经回报交给 `main` 调度。

The flow is the platform PRD §6 「委派」 diagram aligned with the coordinator + parallel thread topology:

```text
A (main) execution ── messageEgress: short ack ("I asked B")
                   └─ submit_result: { delegate: [{ to: "<B botId>", title, request }] }
                        │ A device terminal (task.complete + document)
                        ▼
Host tx (applyOutcome, once per A.taskId):
  delegation row  id = H(A.taskId, 'delegate', index)
  checks: A is main (not room seat), target active, hop ≤ 4, root cost/duration budget (§6.2)
  B delegation thread (title) + B Turn source=bot_request → K4 enqueue(key = Turn id, source 'bot')
                        │ K8 single-active-per-thread & concurrency slots, memory-reader
                        ▼
executions.submit (frozen input, taskId = H(intentKey, generation))
                        │ B device terminal + accepted messageEgress reply
                        ▼
Host tx: settle B Turn → verdict → A main Turn source=bot_reply → K4 enqueue for A
```

### 1.1 What the PRD already fixes, and what this plan adds

Already fixed (platform PRD §6, §9.3, §9.4, §9.6; product PRD §5.2; spec
"Bot turn outcome fragments and routine time points", `docs/spec.md:397`):

- The `delegate` action: `to` is a Host-filled enum, `request` is at most
  1 000 code points, at most 2 items per outcome
  (`BOT_TURN_OUTCOME_LIMITS.delegateMaxItems`,
  `delegateRequestMaxLength`, `packages/protocol/src/bot-turn-outcome.ts:9-11`).
  The fragment is `botTurnOutcomeFragments.delegate({ to })`
  (`bot-turn-outcome.ts:107-108`). 在 `bot-turn-outcome.v4` 中，跨 Bot `delegate` 每项还必填 `title`（≤ 80 个码位，用于命名 B 侧 `delegation` 线程，见 [ADR-057](./ADR-0057-bot-threads.md) D5）。
- Delegation key `H(A.taskId, 'delegate', index)`, hop limit 4, per-root
  configurable cost/duration budget (§6.2), `bot_request` and `bot_reply` Turn
  sources, reply Turn key `H(delegationId)`.
- Verdicts `answered`, `failed`, `cancelled`, `refused`, `expired`,
  `abandoned`, and the open state "uncertain" with no verdict.
- Async delegation. A's execution ends when it hands off. A does not wait.
- Fixed apply order in one transaction: management actions → routine
  actions → `confirmable_action` → `ask_user` → `delegate` (product PRD §5.2
  and platform PRD §9.3, both on #524). #531 does not follow this order yet
  (§3.1).

This plan adds the parts the PRD leaves open:

1. Addressing rules: which ids go into the `to` enum, and when (§2).
2. Exact reply capture: how the Host gets B's accepted reply body (§3.3).
3. A fan-in join for the PM pattern: one A execution per fan-out (§3.5, Q2).
4. 按 root 的成本与时长预算（用户可调）：随所属 root 的各 Turn 结算累加实测费用与累计执行时长，超限时拒绝新委派（`budget_exhausted`），在途委派照常完成并把结论送回发起方（§6.2，Q10）。
5. A durable authority field: work that another Bot requests never gets
   management actions, also through continuations and nested replies (§6.1,
   Q5).
6. A verdict mapping from K4 conclusions (§8.1).
7. A delegation stays open across B's own continuations, along created
   successor Turns only (§3.6).
8. A reply reconcile state of its own in the example (§3.3, §3.10).
9. One delivery of every verdict to A, separate from starting A's model
   (§8.2).
10. Projection events with a revision per status change (§7, §9).
11. An instruction size bound that is proven after encoding (§3.7, Q8).
12. 委派方 Bot 与 Main Bot 均可通过 `cancel_delegation` outcome 片段取消未结委派（§8.8，Q7）。

### 1.2 "Message" versus "delegate"

Decision: there is one action, `delegate`. A plain Bot↔Bot message is a
delegation. B always runs, and B's accepted reply always returns to A.

Reasons:

- A separate `message` kind needs a new fragment in `@byok-sdk/protocol`. That
  changes `BotTurnOutcomeKind` and the api-surface golden. K8 rules say SDK gaps
  get their own issue (platform PRD §13.1, K8 row).
- A fire-and-forget message still makes B run. B's reply then has no place to
  go, or it goes to A and A runs anyway. Both break I8: each delegation has one
  verdict, and the Host reports it to the initiator.
- If B only needs to acknowledge, B replies with one short line. The A turn
  that follows can return `{}` and say nothing new.

See Q1.

### 1.3 The PM pattern

Aimpact asked for a flow where one Bot acts as a PM between Bots. It addresses
other Bots, hands each a request, and gets the answers back into its own
conversation. This plan maps that flow onto the PRD primitives. It does not
copy Grok Bot code and makes no claim about Grok Bot internals.

| PM step | Bot-mode primitive |
|---|---|
| User asks the PM Bot for something | `user` Turn in the PM's `main` thread |
| PM tells the user what it will do | PM `messageEgress` reply (the ack) |
| PM hands parts to other Bots | `delegate` items in the PM `main` outcome, one per target, at most 2 |
| Other Bots work | One `delegation` executor thread (`homeAccess: 'memory-reader'`, parallel under K8 concurrency slots) and `bot_request` Turn per target |
| PM collects answers | One `bot_reply` Turn on the PM that carries all verdicts from that fan-out (join, §3.5) |
| PM answers the user | PM `messageEgress` reply on the `bot_reply` execution |
| PM needs a second round | A new `delegate` from the `bot_reply` execution. Hop and budget bound the rounds |

Any Bot can be the PM. A Main Bot is a natural PM, but delegation needs no
Main Bot privilege (platform PRD §9.3: `delegate` is for all Bots).

## 2. Addressability

### 2.1 Identity

- The address is the Host `botId`. In the reference Host, `BotProfile.id` is
  also the `agentId` of the Bot's `AgentRef`
  (`examples/bot-collaboration/src/team.ts:37` on #531).
- The `to` enum holds `botId` values only. Display names never enter the
  schema. Names can change and can collide.
- The ContextPack roster maps names to ids. #531 already sends
  `roster: [{ id, name, role, mainBot }]` for active Bots
  (`examples/bot-collaboration/src/schema.ts:58` on #531). The model reads the
  roster and picks an id from the enum.
- At apply time the Host resolves `botId` to the current `AgentRef`
  (`agentId`, `profileRevision`) and that Bot's `deviceId`. The frozen B input
  keeps that revision. A later profile change applies to the next B execution
  (platform PRD §14.2, row "Main Bot changes B's profile").

### 2.2 Enum contents

按 [ADR-057](./ADR-0057-bot-threads.md) D2 的星形拓扑，Bot X 的非房间 Turn 依角色填充 `delegate` 枚举：

- **`main` 协调者 Turn**：Host 构造 `delegate({ to: [...others] })`，仅含跨 Bot 目标，不含 `X`（`main` 不做自委派续跑）。`others` is every active, non-archived Bot in X's team, except X, whose persona was applied at least once (`readyRevision` is set on #531), in roster order. A target with a newer pending profile stays in the enum. Its Turn waits without a K4 intent until the persona is ready (`host.ts:262-264` on #531). §8.8 covers cancel in that state.
- **执行者线程 Turn（`owner`、`bot`、`delegation`、`routine`、`watch`）**：Host 仅构造 `delegate({ to: [X] })`（`to == X` 表示自委派续跑，不含 `others`）。执行者线程需要其他 Bot 协作时，经回报信箱交给本 Bot 的 `main`，由 `main` 发起跨 Bot `delegate`。
- Room-seat Turns get no `delegate` fragment (§5).
- A team has at most 24 active Bots (`team.ts:31` on #531). The enum then has
  at most 24 ids. The Host still runs `composeBotTurnOutcomeSchema`. On
  `schema-over-budget` it does not cut the enum without notice (product PRD
  §5.2). It blocks the Turn with a visible reason.

### 2.3 Scope and visibility

- Same team only. One reference ledger holds one team and one owner
  (`examples/bot-collaboration/README.md:97-99` on #531). Cross-team and
  cross-owner delegation are out of scope.
- A Main Bot sees the same roster as other Bots. It has no extra address scope.
- No per-Bot allowlist in v1. Every active team Bot can address every other
  active team Bot (Q4).

### 2.4 Archived and deleted targets

- Archived Bots leave the enum on the next schema build.
- An offer frozen before the archive can still name the archived Bot. At apply
  time the Host rechecks (platform PRD §9.2 item 7). The delegation gets the
  verdict `refused` (reason `target_archived`). No B Turn is created.
- Archive after acceptance is in §8.4.

## 3. Delivery

### 3.1 Apply transaction (A's terminal)

K4 calls `applyOutcome(document, tx)` inside the ledger transaction, once per
`taskId` (`examples/host-execution-core/src/core.ts:340-358` on #532).
#531 applies management first (`examples/bot-collaboration/src/host.ts:93`),
then `delegate` (`:99`), `ask_user` (`:109`), `confirmable_action` (`:116`)
and the routine actions (`:122`). X1 first changes this to the fixed order
of §1.1, so `delegate` runs last. Cross-Bot then replaces the
`Target is not this Bot` refusal with this branch, per item `i`:

1. `delegationId = H(A.taskId, 'delegate', i)`. If the row exists, stop. This
   makes a re-applied terminal a no-op.
2. `to == A`（仅限执行者线程，`main` 不提供自委派续跑，见 [ADR-057](./ADR-0057-bot-threads.md) D2）：keep the K8a continuation path, with three changes. The new
   Turn inherits the origin `threadId`, the origin hop (§6.2), the origin authority (§6.1) and the
   origin `delegationId` (§3.6). `addTurn` takes the hop and the authority as inputs.
3. Duplicate `to` in the same outcome: the `bot-turn-outcome.v4` contract
   refuses it at `submit_result` (#1375), so the apply transaction never sees
   one.
4. Initiator & target check: 跨 Bot 委派（`to != A`）仅允许由非房间席位的 `main` Turn 发起；房间席位拒绝（`room_seat`），非 `main` 执行者线程上的旧冻结 offer 携带跨 Bot 项时拒绝（`not_main_thread`）。Target must be active, not archived, same team; otherwise `refused` (`target_archived`).
5. Hop: `hop = A.turn.hop + 1`. If `hop > 4`, `refused` (`hop_limit`).
6. Fan-out: until X3 ships the join, X1 accepts one cross-Bot item per
   outcome. A second cross-Bot item gets `refused` (`fan_out_not_enabled`).
7. 预算校验：检查 `A.turn.root` 在 `budgets[root]` 中是否已达到用户配置的成本或时长上限（`rootBudget`，§6.2）。已超限时记为 `refused`（`budget_exhausted`）。
8. Insert the delegation row (§4.1), 在 B 下新建 `origin = 'delegation'`、标题为 `action.title` 的执行者线程（[ADR-057](./ADR-0057-bot-threads.md) D8），and insert the B Turn into that thread:
   `id = delegationId`, `botId = B`, `source = 'bot_request'`,
   `authority = 'bot'`, `root = A.turn.root`, `hop`, `delegationId`, and
   `request` = the action's `request` text.
9. Publish the projection event `delegation:<delegationId>:<revision>` with
   status `queued` (§7).

A refusal is a verdict. It is written into the delegation row and a projection
event. A receives it exactly once (§8.2).

### 3.2 B's Turn to B's execution

The existing `sync` loop turns a Turn without an intent into a K4 intent
(`host.ts:280-291` on #531). Cross-Bot reuses it with three changes:

- `source` maps to K4 `IntentInput.source = 'bot'`
  (`examples/host-execution-core/src/model.ts:13` on #532). No K4 change. B 的 `delegation` 线程以 `homeAccess: 'memory-reader'` 与 B 的其他线程并行运行，并发与单线程单活由 K8 控槽位（[ADR-057](./ADR-0057-bot-threads.md) D3）。
- B's ContextPack is B's own `delegation` thread context: B's recent turns in that thread (truncated per §3.7),
  roster, team notes, B's rejected actions, and one `delegation` block:
  `{ delegationId, from: { botId, name }, hop, request }`. A's history never
  enters B's ContextPack.
- B's frozen input sets `messageEgress.maxBytes` to `BOT_REPLY_MAX_BYTES`
  (8 192, Q8). The Host owns this offer field. `consumeMessage` also refuses
  a body over 8 192 UTF-8 bytes, so the bound in §3.7 does not depend on how
  the SDK counts. The `agentMessageContext.destinationBinding` is B's
  conversation id. `freshnessCursor` is B's Turn id (platform PRD §9.1).

`executions.submit` is called by K4 `core.submit` with the persisted input
(`core.ts:248-261` on #532). A crash between the ledger write and the submit
recovers by `tasks.offer` readback and the same input. This is the §14.2 row
"Host crashes after the delegation write and before submit".

### 3.3 B's reply capture

`answered` needs B's accepted reply (platform PRD §9.4 item 4). The reference
Host does not store reply bodies today. Its tests accept every message
(`examples/bot-collaboration/src/team.test-support.ts:21` on #531). X1 adds:

- `BotCollaboration.consumeMessage(message)`. The Host wires it as the
  server's `agentMessage` consumer (`createByokServer({ agentMessage })`,
  `packages/server/src/index.ts:364`). In one ledger transaction it checks the
  exact binding (taskId, AgentRef, `destinationBinding`, I9), runs first
  acceptance versus cancel arbitration (conversation PRD §5), and stores the
  accepted body by `taskId`.
- The Host acceptance record from `consumeMessage` is the body authority.
  SDK readback is transport evidence only
  (`packages/cloud/src/task-agent-message.ts:10`).
- The example's server port type adds `tasks.agentMessage`. The #532
  `ExecutionServer` type does not include it yet (`core.ts:11` on #532).
- At B's success terminal, K4 settles the intent and removes its outbox row
  (`core.ts:348-350`, `transitions.ts:26` on #532). K4 then arms no scan for
  it (`core.ts:216-220`). So the example does not wait for a K4 scan. It
  sets `delegation.status = 'reply_pending'` in the same transaction and
  reconciles on its own (§3.10).
- Reconcile rule for a `reply_pending` delegation:
  - A Host acceptance record exists for B's `taskId`: verdict `answered`.
    This also holds when the SDK disposition is not committed yet.
  - No Host record: read `server.tasks.agentMessage(taskId, deviceId,
    agentRef)` (`packages/server/src/index.ts:216`; protocol "Host discovery
    of the first Agent message", `docs/protocol.md:2780`).
  - Pending: stay `reply_pending` and check again at the next retry time.
  - No message: verdict `failed` (`no_reply`).
  - Held: status `reply_held`. There is no automatic verdict. A read does not
    release held (`packages/cloud/src/inbound.ts:252`; conversation
    reliability addendum,
    `docs/researches/2026-09-09_conversation-turn-mode-host-reliability-addendum.md:129`).
    The UI shows the held state with "End". When the owner ends it, the
    verdict is `abandoned` (`reply_held`). An operator can use the existing
    held exit path from the addendum.

The Host never derives the reply from the outcome document or from model text
(I10).

### 3.4 Reply to A (single delegation)

At B's verdict, in one transaction:

- Set the delegation verdict once (compare-and-set from empty).
- Insert A's Turn in A's initiating (`main`) thread: `id = H('bot_reply', delegationId)`, `botId = A`,
  `source = 'bot_reply'`, `authority` = the origin Turn's authority,
  `root = A.turn.root`, `hop = A.turn.hop` (the origin hop, not `hop + 1`),
  and the reply list
  `[{ delegationId, from, request, verdict, reason?, reply? }]`. §3.7 gives
  the encoding into A's instruction and its size bound.
- Set `delegation.replyTurnId`. This field is written once, so A receives at
  most one report per delegation.
- Skip the Turn if A is archived (§8.5).

The reply hop is the origin hop because the chain returns to A. It does not go
deeper. A PM that runs many rounds is bounded by the root budget (§6.2).

### 3.5 Fan-in join (PM fan-out)

One outcome can hold two cross-Bot `delegate` items. Without a join, A runs
twice and may answer the user twice. With a join, the Host enqueues one A Turn
per fan-out:

- Batch = all accepted cross-Bot delegations from one A outcome. X1 allows
  one per outcome. X3 allows two and ships the join.
- The batch reply Turn id is `H('bot_reply', A.taskId)`. The Host creates it
  when every delegation in the batch has a verdict or is uncertain, and at
  least one has a verdict.
- No empty batch. If every delegation in the batch is uncertain, the Host
  creates no batch Turn. Each delegation then reports later in its own Turn.
- The batch Turn carries every verdict in the batch, including apply-time
  refusals from the same outcome.
- A delegation that is uncertain at batch release reports later in its own
  Turn `H('bot_reply', delegationId)`.
- `delegation.replyTurnId` stays the one-report guard. Each delegation is in
  exactly one reply Turn.
- Worst case: a batch of `n` accepted delegations makes at most `n` A reply
  Turns (one batch Turn and `n − 1` late reports, or `n` late reports). An
  outcome with no accepted item makes one refusal report Turn (§8.2). So one
  A outcome makes at most `max(n, 1)` A reply Turns.
- 成本与时长预算按 `root` 累加实际消耗，不对执行次数做固定预扣；已经接受的委派（包括因 `uncertain` 延迟回报的条目）不受后续预算耗尽阻断，其结论照常送回 A（Q10，§6.2）。

This refines platform PRD §9.4 item 3 ("reply Turn key `H(delegationId)`").
A batch of one keeps that key. A batch of two uses the batch key. Aimpact
decided Q2 (§12). The PRD text changes in a separate follow-up docs PR, not in
this PR.

### 3.6 B's continuation keeps the delegation open

B may answer a long request with an ack and a self `delegate` (K8a long-task
rule, product PRD §5.6). The ack is then not the answer. Rule:

- A continuation Turn created from a Turn with `delegationId` inherits that
  `delegationId`, the origin hop and the origin authority.
- The chain moves only along a created successor. The apply transaction that
  inserts the continuation Turn also appends its id to
  `delegation.chainTurnIds`. A self `delegate` in the outcome is only a
  proposal until that insert commits.
- The chain ends at a Turn whose apply created no successor. That is the case
  when the outcome has no self `delegate`, or when the Host refused it: the
  continuation budget is used up, a cancel is recorded (§8.8), or a recheck
  failed.
- At the chain end, the verdict comes from that Turn. Its accepted reply gives
  `answered`. No accepted reply gives `failed` (`no_reply`). A refused
  continuation is visible: the reply entry carries `continuation_refused`, and
  the refusal is in B's `rejectedActions`.
- 续跑次数按 [ADR-057](./ADR-0057-bot-threads.md) D5 独立计数（每线程上限 4，同一 root 合计 ≤ 16），不改变 `hop`；每次续跑 Turn 结算后的实际费用与执行时长计入所属 `root` 的 `rootBudget`（§6.2）。
- A failed, cancelled or missing-outcome successor gives `failed` or
  `cancelled` for the delegation.

### 3.7 Context budget

The 2026-10-19 rulings apply to `bot_request` and `bot_reply` Turns the same
way as to group and 1:1 history:

- History is recent-N, truncated by the token budget, with an explicit
  truncation notice. The Host never blocks on history.
- The Host blocks only when the current request alone exceeds the budget.
- Q8 requires a size bound on the final encoded instruction, so that the
  "block only if the current request alone exceeds the budget" rule never
  blocks a Cross-Bot Turn because of encoding growth. The first draft said two
  8 KiB replies always fit the 32 KiB default (`DEFAULT_CONTEXT_MAX_BYTES`,
  `examples/bot-collaboration/src/schema.ts:33` on #530). Codex P1-4 showed
  that this is false: JSON escaping made two 8 192-byte newline replies a
  32 945-byte request and a 49 395-byte minimal ContextPack.
- Means: no second JSON string encoding. The instruction has three parts:
  the system prompt (`P` bytes), the `Request:` section, and the ContextPack
  JSON. The reply bodies and the `bot_request` text go into the `Request:`
  section once, as raw UTF-8 text in length-framed blocks
  (`--- reply <i> (<bytes> bytes) ---`). They are not put into the
  ContextPack again. The ContextPack entry for the current Turn holds
  metadata only. Each metadata line is canonical JSON, bounded at 6 bytes per
  code point (the K8-S rule, product PRD §5.2).
- Budget unit: `instructionMaxBytes`, the UTF-8 byte length of the final
  instruction string that goes into `executions.submit`.
- Current request bounds, from these caps:

  | Part | Cap | Encoded bound |
  |---|---|---|
  | Reply body | 8 192 UTF-8 bytes (Q8, checked in `consumeMessage`) | 8 192 bytes, raw |
  | Reply metadata line | two 64-hex ids, target name ≤ 40 code points, verdict, reason, flags, request excerpt ≤ 200 code points | ≤ 2 048 bytes (`REPLY_META_MAX_BYTES`, asserted when the line is built) |
  | Framing | one header and one end line | ≤ 96 bytes |
  | Entries per reply Turn | at most 2 (`delegateMaxItems`; an entry is an accepted or a refused item of one outcome) | — |
  | `bot_reply` request `R_reply` | 2 × (8 192 + 2 048 + 96) | ≤ 20 672 bytes |
  | `bot_request` request `R_req` | text ≤ 1 000 code points (≤ 4 000 UTF-8 bytes) + metadata ≤ 2 048 + framing ≤ 96 | ≤ 6 144 bytes |

- Fixed ContextPack part `F`: the roster (≤ 24 Bots; id 64 bytes, name ≤ 40
  and role ≤ 80 code points at 6 bytes each, plus keys) and the truncation
  notice. `F_max` ≤ 24 × 848 + 256 = 20 608 bytes. Every other ContextPack
  field is history or background: turns, team notes, rooms, routines, cards,
  questions and `rejectedActions`. It is truncated recent-N, oldest first,
  with an explicit notice.
- Construction check: the Host computes `P` and refuses an
  `instructionMaxBytes` below `P + max(R_reply, R_req) + F_max`. The
  reference default is 65 536 bytes, the same as the #531 ContextPack cap
  (`ROOM_CONTEXT_BYTES`).
- Proof: instruction = `P` + request + `F` + history. The request is at most
  `max(R_reply, R_req)`, `F` is at most `F_max`, and history truncates to fit
  the rest, which is never negative. So a Cross-Bot Turn never blocks because
  of encoding. The block rule can still apply to user input, as the ruling
  says.
- Acceptance (X1): a generator builds worst-case Turns (control characters
  and quotes in every text field, maximum names, 24 Bots, two 8 192-byte
  replies, full history). Each encoded instruction is at most
  `instructionMaxBytes`, no Cross-Bot Turn blocks, and `executions.submit`
  accepts the input.
- B sees only its own conversation and the `delegation` block. This matches
  the late-join rule: a Bot never sees history it was not part of.

### 3.8 Wakes, routines, busy targets

- Messages and callbacks never enter the wake queue (platform PRD §4, §9.2
  item 9). Cross-Bot adds no wake key family.
- K4 keeps its own wait limit and scan wake `host-scan:<hash(tenant)>:<n>`
  for open intents (`core.ts:216-235` on #532). Delegation timers do not use
  it, because K4 cancels that wake when no intent is open (`core.ts:216-220`).
  Delegation timers use the collaboration Host timer and restart scan
  (§3.10).
- **routine 线程与跨 Bot 委派**：每个 routine 在自己的 `routine` 执行者线程中运行（[ADR-057](./ADR-0057-bot-threads.md) D8），该线程不直接发起跨 Bot `delegate`。需要其他 Bot 协助时，由 `routine` 线程经回报信箱交给 A 的 `main`（回报 Turn 继承该 routine Turn 的 `root`），再由 `main` 发起跨 Bot `delegate`。routine occurrence 仍在原 routine Turn 终态结算；回复作为 `bot_reply` Turn 回到 A 的 `main` 线程，而不是 `routine` Turn。
- **B 正在处理其他工作时的并发与排队**：B 的 `delegation` 线程以 `homeAccess: 'memory-reader'` 与 B 的 `main` 及其他执行者线程并行运行，不因 B 在其他线程忙碌而串行阻塞。K8 负责单线程单活及并发槽位计数（每 Bot `BOT_THREAD_CONCURRENCY = 8`、设备 `DEVICE_CONCURRENCY = 16` 且为 `main` 预留 1 槽，见 [ADR-057](./ADR-0057-bot-threads.md) D3）；槽位已满时暂不提交 K4，线程状态为 `waiting`（`concurrency_full`），绝不把 daemon 的 `agent_home_reader_busy` 拒绝当作队列。若 K4 仍收到设备侧 busy 拒绝，其重试代策略（`core.ts:340-358`）保持不变，同时记为 Host 审计事件。
- 同线程内 owner 输入优先于排队中的自治 Turn（不打断正在执行的 Turn）；K4 内部队列顺序保持不变，跨 Bot 委派不另设独立优先级策略。

### 3.9 Topology L and H, cross-device

- One reference ledger runs the K4 core for the whole team. The K4 FIFO key is
  `(tenant, deviceId, agentId)` (`transitions.ts:14` on #532). Bots on two
  devices already have separate FIFOs in one ledger.
- Same-device delegation (Topology L): one embedded server, one daemon.
- B on another device: X5 runs B on a second enrolled `deviceId` whose daemon
  has no Host code. This covers the §14.2 row "A delegates to B on another
  device (Topology H); B's device has no Host code". The embedded server must
  accept two devices for this test. Server tests already pair more than one
  device per tenant (`packages/server/src/__tests__/tenant-pairing-isolation.test.ts`),
  but X5 must prove the exact path (inferred, not run).
- The K4 reference covers device-local Topology L only
  (`docs/host-execution-core.md:312-313` on #532). A Host-service K4 adapter
  over `submitAgentExecution` is not in K8b. The real Topology H service rows
  belong to the downstream Host, as K4 rows do (product PRD Q19).
- Two device-local Host processes (Topology L on two devices) sync through
  the Host service, with one sync interval per hop at most (platform PRD §9.4
  item 7). K8b documents that relay contract only (Q11): an outbox row
  `delegation.request` keyed by `delegationId`, and an outbox row
  `delegation.verdict` keyed by `delegationId`. The receiver inserts each row
  idempotently. The delegation row's authority is the initiator's ledger. The
  B Turn's authority is the target's ledger.
- Acceptance gap. X5 proves only the two-device embedded-server path. The
  §14.2 cross-device row stays not covered for the hosted
  `submitAgentExecution` path and for two Topology L Host processes. Product
  PRD Q19 covers K4 rows only. It does not waive §14.2. The validation record
  must keep these rows open until a ruling or evidence closes them.

### 3.10 Example reconcile loop

The collaboration Host owns a reconcile loop for delegation state that K4 does
not track. #531 uses the same shape for seats and persona projections: state in
the ledger, an in-process timer, and a full scan at start.

- Persisted work items: `reply_pending` checks (§3.3), uncertain thresholds
  (§8.3), undelivered cancels (§8.8), and refusal reports not yet inserted
  (§8.2).
- Each item stores its next check time in the delegation row. At start, the
  Host scans every unresolved delegation and rebuilds the timer.
- `reply_pending` retries back off from 1 s, doubling to 60 s. #531 uses the
  same backoff for persona projections. After 30 min without convergence the
  delegation shows `uncertain` (§8.3). It gets no verdict by timeout.
- Each step runs in one ledger transaction under the Host's `exclusive()`
  chain.

## 4. Persistence

### 4.1 Delegation row

New map `CollaborationState.delegations: Record<string, Delegation>` in
`examples/bot-collaboration/src/model.ts`:

| Field | Meaning |
|---|---|
| `id` | `H(A.taskId, 'delegate', index)` |
| `root` | Root Turn id (user input, answer, routine, or watch Turn) |
| `fromBotId`, `fromTurnId`, `fromTaskId`, `index` | Initiator identity |
| `toBotId`, `toAgentRef`, `toDeviceId` | Target, resolved at apply |
| `request` | The action text（跨 Bot `delegate` 同时携带 `title` ≤ 80 码位命名 B 侧 `delegation` 线程） |
| `hop` | `fromTurn.hop + 1` |
| `requestTurnId` | B's Turn id (equals `id`, inside B's `delegation` thread) |
| `chainTurnIds` | B's Turn ids in this delegation, in order. Appended only when a successor Turn is inserted (§3.6) |
| `batch` | `fromTaskId` (join group, §3.5) |
| `status` | `queued` · `waiting_device` · `running` · `reply_pending` · `reply_held` · `uncertain` · `resolved` |
| `revision` | Counter for projection events. It increases on each status or verdict change (§7) |
| `cancel` | `{ requestedAt, targetTurnId, delivered }`, frozen in the arbitration transaction (§8.8) |
| `nextCheckAt` | Next reconcile time (§3.10) |
| `verdict` | `answered` · `failed` · `cancelled` · `refused` · `expired` · `abandoned`; set once |
| `reason` | Code: `target_archived`, `hop_limit`, `budget_exhausted`, `no_reply`, `busy`, `user_cancelled`, `initiator_cancelled`, `main_bot_cancelled`, `claim_raced_deadline`, `initiator_archived`, `room_seat`, `not_main_thread`, `fan_out_not_enabled`, `continuation_refused`, `reply_held` |
| `reply` | Accepted reply body reference (B's `taskId`) when `answered` or `cancelled` after acceptance |
| `replyTurnId` | A's reply Turn id; set once |
| `uncertainSince`, `resolvedAt` | Timers and audit |

### 4.2 Turn changes

- `Turn.source` adds `'bot_request' | 'bot_reply'` to the #531 union
  (`model.ts:5-9` on #531).
- `Turn.delegationId?` on `bot_request` Turns and their continuations.
- `Turn.authority: 'owner' | 'bot'`, set at insert and never changed (§6.1).
- `addTurn` takes `hop` and `authority` as inputs. It no longer writes
  `hop: 0` (`host.ts:67` on #530, `host.ts:70` on #531).
- `bot_reply` Turns keep the reply list as Turn data, not as a JSON string in
  `request`. The instruction encoding is in §3.7.
- `budgets[root]` 记录该 root 的累计实测费用与累计执行时长（`spentCost`、`spentDurationMs`，对应用户可调的 `rootBudget: { maxCost?, maxDurationMs? }`，§6.2），以及按 [ADR-057](./ADR-0057-bot-threads.md) D5 拆分的线程、发话与续跑计数器。

### 4.3 Accepted replies and audit

- `replies: Record<taskId, { body, contentType, acceptedAt }>` holds accepted
  bodies written by `consumeMessage`.
- A terminal or message that arrives after the verdict goes to
  `state.audit` with the delegation id and the task id. It goes into B's
  conversation as an audit note only. It is never forwarded to A (platform
  PRD §9.4 item 5).

## 5. Group versus 1:1

- 按 [ADR-057](./ADR-0057-bot-threads.md) D2 的星形拓扑，跨 Bot 委派（`to != self`）仅由 Bot 的 `main` 协调者 Turn 发起（非房间席位，如 `user`、`answer`、`bot_reply`、`thread_report` 及转发 Turn）。执行者线程 Turn（`owner`、`bot`、`delegation`、`routine`、`watch`，含 `bot_request`、`continuation`、`action_result`）仅提供自委派续跑（`to == self`），不提供跨 Bot `delegate`；需要其他 Bot 协作时经回报交给 `main` 发起。若非 `main` 执行者线程上的旧冻结 offer 携带跨 Bot `delegate`，apply 时拒绝（`not_main_thread`）。
- Room-seat Turns (`room_slot`) get neither `delegate` nor `cancel_delegation` fragments. #531 already
  builds room seats with `speech` and `room_call` only, and its room prompt
  says the seat "cannot ... request a continuation" (`schema.ts` on #531).
  Cross-Bot keeps this.
- Bot-to-Bot addressing inside a room stays `room_call`: public, in-room,
  inside the round budget (platform PRD §9.5).
- A room member cannot delegate privately from a room seat in v1 (Q6). A
  private hand-off would take room content into B's 1:1 conversation, and the
  reply would land in the member's 1:1 conversation, not in the room. The user
  then sees an answer in a place that does not match the question.
- An offer frozen with an older schema can still carry `delegate` on a room
  seat. Apply rejects it (`room_seat`), as #531 rejects management on seats
  (`host.ts:93-97` on #531).
- Non-@ room messages stay background only. They never create a
  `bot_request`.
- Room membership does not limit 1:1 delegation. Any active team Bot is a
  target.

## 6. Auth, ACL and limits

### 6.1 Who may message whom

- Schema gate: the `to` enum (§2.2). The model cannot name a Bot outside the
  team.
- Apply gate: the Host rechecks target state and team at apply time.
- Authority gate (Q5). A check on `source === 'bot_request'` is not enough.
  B can continue itself, and the continuation has source `continuation`. In
  #531 every non-room Main Bot Turn gets management fragments
  (`schema.ts:44`), and apply checks only the role (`host.ts:93`,
  `team.ts:70`). So each Turn stores a durable `authority`:
  - `owner` for `user` and `answer` Turns.
  - `bot` for `bot_request` Turns.
  - A continuation inherits the authority of the Turn that created it.
  - A `bot_reply` Turn inherits the authority of its origin Turn.
  - An `action_result` Turn inherits the authority of the Turn that created
    the card.
  - A routine records the authority of the Turn that created it. Its routine
    Turns inherit that value.
  - `thread_open` 继承发起 Turn 的 `authority`（[ADR-057](./ADR-0057-bot-threads.md) D5）；`thread_message` 为 `bot`；转发 Turn 取转发方与原文作者两者中较低的 `authority`（`bot < owner`，[ADR-057](./ADR-0057-bot-threads.md) D7）；执行者线程经回报信箱并入 `main` 的 `thread_report` Turn 取所含全部回报来源中最低的 `authority`（`bot < owner`），确保来自 `delegation` 线程（`authority = 'bot'`）的回报到达 `main` 时不会提升权限。
- Management fragments, `create_routine.target`, and team-wide `cancel_delegation` for other Bots' delegations are offered only when the
  Bot is a Main Bot in a non-room `main` Turn with `authority = owner`. Apply checks the same stored
  field, so an offer frozen before a change cannot bypass it. 委派方 Bot 取消自己发起的未结委派不要求 `authority = owner` 或 Main Bot 权限（§8.8）。
- Another Bot's request text therefore never drives `create_room`,
  `update_room`, `team_note` or `create_routine.target`, at any depth (direct
  Bot management actions were removed in [ADR-057](./ADR-0057-bot-threads.md) /
  [#3021](https://github.com/aimpact-inc/byok-sdk/issues/3021)). The
  Main Bot keeps management on its owner-rooted Turns, including the
  `bot_reply` Turns of its own fan-out.
- `confirmable_action` and `ask_user` stay available on `bot_request` Turns.
  Cards and questions appear in B's conversation, and the owner decides (A1).
  The delegation verdict still comes from B's terminal.
- No user opt-in per pair and no per-Bot allowlist in v1 (Q4). One owner owns
  every Bot in the ledger.

### 6.2 Budgets and loop prevention

每条 Bot 触发的 Turn 都有唯一 `root`（用户输入、回答、routine 或 watch Turn，详见 [ADR-057](./ADR-0057-bot-threads.md) D1），没有无 root 的委派链。跨 Bot 委派预算按 `root` 计数。

- **按 root 的成本/时间预算（用户可调，Q10）**：
  - Host 为每个 `root` 维护可配置的成本上限与执行时长上限：`rootBudget: { maxCost?, maxDurationMs? }`。默认 `maxDurationMs` 为 2 小时，`maxCost` 不设（owner 2026-12-07 决定）；用户可在设置中按团队并发度与任务体量调整两者。
  - 随着属于该 `root` 的各 Turn 结算，Host 在账本事务中累加实际观测到的模型费用（若有计费或估算读数，写入 `budgets[root].spentCost`）与累计执行时长（`endedAt - startedAt`，写入 `budgets[root].spentDurationMs`）。同一 intent 的重试代（generations）按实际发生的消耗累加；对不回报单次金额的订阅制账号，时间预算（`maxDurationMs`）提供跨所有 runtime 一致的兜底上限。
  - **准入检查**：在 `applyOutcome` 接受新的跨 Bot 委派项前，Host 检查该 `root` 的 `budgets[root]` 是否已达到配置的 `maxCost` 或 `maxDurationMs`。已超限时，新委派项记为 `refused`（`budget_exhausted`），记入发起线程的 `rejectedActions` 并向 A 报告一次（§8.2）。
  - **在途委派照常送达**：已经接受并在途的委派（包括因 `uncertain` 延迟回报的条目）不受后续预算耗尽阻断，照常完成并把结论送回 A（守住 I8）；若该 `root` 预算已耗尽且整次 outcome 无任何接受项，拒绝报告 Turn 仅作送达记录（`delivery only`）进入 A 的下一个 ContextPack，不再启动新的模型调用（§8.2）。
  - **保护的不变量**：防止并行多线程与多轮跨 Bot 委派造成失控消费或无界后台执行，同时避免固定次数门槛阻断正常的并行扇出。
  - **下游如何在此限制内完成同样的事**：在设置中按实际成本承受力与任务周期调整每 `root` 的 `maxCost` 与 `maxDurationMs`；触顶后可由 owner 调高预算，或发送新消息开启新 `root` 继续工作。
- **跳数上限 `hop ≤ 4`（防循环）**：
  - `bot_request.hop = origin.hop + 1`；若 `hop > 4`，在 apply 阶段记为 `refused`（`hop_limit`）。
  - 执行者线程的续跑通过 `addTurn`（§4.2）继承父 Turn 的 `hop`，不增加跳数；`bot_reply` Turn 恢复发起 Turn 的 `hop`（返回不增加深度）；执行者线程经回报信箱发往 `main` 的 `thread_report` Turn 继承合并回报中最大的 `hop`，确保经 `main` 中转后再向外委派仍受跳数约束（例如位于 hop 4 的委派线程续跑并回报 `main` 后，由 `main` 再向外委派会得到 hop 5 而被 `hop_limit` 拒绝）。
  - `A → B → A` 在跳数上限内允许，且每次跨 Bot 委派递增 `hop`；`A ↔ B` 多轮往返同时受 `rootBudget` 约束。
  - **保护的不变量**：防止跨 Bot 委派链形成无限递归或无界嵌套循环（如 `A → B → C → A`），保证任一条委派链的嵌套深度恒 ≤ 4。
  - **下游如何在此限制内完成同样的事**：采用星形协调模式——由发起方 Bot 的 `main` 向各专家 Bot 委派，`bot_reply` 返回后 `hop` 恢复原值，在 `rootBudget` 允许范围内可开展任意多轮协作，无需串成超过 4 层的链式转交。
- **独立动作计数与并发边界**：
  - 自委派续跑（`continuation`）、开线程（`open_thread`）与发话（`message_thread`）的计数按 [ADR-057](./ADR-0057-bot-threads.md) D5 独立管理（续跑每线程 ≤ 4、每 root 合计 ≤ 16；开线程每 root ≤ 4；发话每 root ≤ 8），不改变 `hop`；它们产生的实际费用与执行时长仍计入所属 `root` 的 `rootBudget`。
  - 并发度由 K8 的单线程单活、每 Bot 线程并发上限（`BOT_THREAD_CONCURRENCY = 8`）与设备总并发槽位（`DEVICE_CONCURRENCY = 16`，其中 1 槽预留给 `main`，见 [ADR-057](./ADR-0057-bot-threads.md) D3）控制；跨 Bot 委派不另设固定时间窗口限流。

## 7. Idempotency

| Fact | Key | Duplicate behavior |
|---|---|---|
| Delegation row | `H(A.taskId, 'delegate', index)` | Second apply of A's terminal finds the row and does nothing. K4 also applies once per `taskId` (`state.applied`) |
| B request Turn | `delegationId` | `turns[id] ??=` keeps the first Turn |
| B intent | `intentKey = Turn id`; `taskId = H(intentKey, generation)` | K4 `enqueue` is idempotent by canonical equality; a different payload throws (`transitions.ts:4-20` on #532) |
| B submit | frozen input | Crash or lost response: `tasks.offer` readback, same input, no second B execution |
| Accepted reply | B `taskId` with exact binding | Same body returns the stored result. A different body or a stale generation is refused |
| Verdict | compare-and-set on `delegation.verdict` | A replayed terminal or message after the verdict goes to audit |
| Reply Turn | `H('bot_reply', delegationId)` or batch `H('bot_reply', A.taskId)` | `replyTurnId` is set once; at most one report per delegation |
| Projection event | `delegation:<id>:<revision>` | K4 `project()` has no upsert. A different value under a pending id throws `Projection identity conflict` (`model.ts:92-96` on #532). So each status change is a new event with the next `revision`. `card:<id>:<state>` on #530 uses the same idea. The receiver dedups by the full event id and keeps the highest revision per delegation id |

Retries come only from K4 rules: busy decline after a terminal, or a failure
the retry policy allows (`DEFAULT_RETRY`, `model.ts:10` on #532). The Host
never resubmits a delegation on its own.

## 8. Failure modes

### 8.1 K4 conclusion to verdict

| B side evidence | Verdict | Reason |
|---|---|---|
| `succeeded` and the accepted reply is read back | `answered` | — |
| `succeeded`, no message | `failed` | `no_reply` |
| `succeeded`, message pending | none yet | `reply_pending`; the example reconcile loop retries (§3.3, §3.10) |
| `succeeded`, message held | none yet | `reply_held`; the owner can end it → `abandoned` (§3.3) |
| `failed`, or no `submit_result` (K7 `task.fail`) | `failed` | B's actions are not applied |
| `declined` after K4 retries | `failed` | `busy` or decline code |
| `expired` (cancelled, no claim at deadline) | `expired` | — |
| `cancelled` with Host cancel reason `expired` (claim raced the deadline; WO-05 ruling) | `expired` | `claim_raced_deadline` |
| `cancelled` after cancel arbitration (§8.8) | `cancelled` | `user_cancelled` / `initiator_cancelled` / `main_bot_cancelled` |
| Target archived after acceptance | `refused` | `target_archived` (§8.4) |

Execution settlement (SDK evidence) and the verdict (Host) stay separate
records (I8).

### 8.2 Refusal at apply time

The platform PRD requires that A receives each verdict once (I8; §14.2 row
"hop limit → `refused`, A receives it once"). A future ContextPack alone does
not meet that: if no user input follows, A never reads it. The plan therefore
separates delivery from model start.

- Delivery. Every verdict, including an apply-time refusal, is delivered once
  as an entry in a `bot_reply` Turn. `delegation.replyTurnId` is set once.
  Refusals with accepted siblings go into that outcome's reply Turn: the
  single reply Turn in X1, the batch Turn in X3.
- If no item of an outcome was accepted, the Host inserts one refusal report
  Turn `H('bot_reply', A.taskId)` with all refusals of that outcome. Delivery
  never waits for budget.
- Model start. A refusal report Turn starts A's model at most once per A
  outcome. Its schema has no `delegate` fragment, so it cannot make a new
  refusal. This bounds the loop: each refusal report comes from one earlier A
  execution and cannot make another report.
- 预算（Q10）：当该 `root` 未超出用户配置的成本/时长预算（`rootBudget`）时，拒绝报告 Turn 正常启动 A 的模型执行一次；若该 `root` 预算已耗尽，拒绝报告 Turn 仅作送达记录（`delivery only`）留在 A 的发起线程中，不启动模型，待进入 A 的下一个 ContextPack（§6.2）。
- Refusals also stay in `rejectedActions`, which #531 filters per Bot.

This meets the §14.2 rows "hop limit → `refused`, A receives it once" and
"over budget → later delegations `refused`, reason shown".

### 8.3 Uncertain and abandoned

- Uncertain when either: a cancel was requested and no terminal arrived in
  `cancelGraceMs` (default 60 s), or B's attempt is claimed and no terminal
  arrived in `uncertainAfterMs` (default 30 min) (Q9).
- Both conversations show "uncertain". The Host does not resubmit. No new
  generation.
- A batch releases without the uncertain item (§3.5).
- A later terminal gives the normal verdict and its own reply Turn.
- The user can end it: `abandonDelegation(id)` sets `abandoned`. It also
  writes a K4 cancel if the attempt can still run. A terminal that arrives
  later goes to audit only.

### 8.4 Target archived after acceptance

| B state | Host action | Verdict |
|---|---|---|
| Turn queued, intent not submitted | The K4 intent gets `cancelReason = 'cancelled'` (#531 already does this for archived Bots) | `refused`, `target_archived` |
| Submitted, not claimed | `tasks.cancel`, then `tasks.attempt` readback | `refused` when the attempt reads back cancelled |
| Claimed or running | `tasks.cancel`; wait for the terminal | `refused` at the terminal; the body goes to audit only |
| No terminal | Uncertain rules (§8.3) | `abandoned` if the user ends it |

The PRD gives `refused` for delegations that point to a deleted Bot (platform
PRD §9.6 item 3). The Host does not delete B's home.

### 8.5 Initiator archived

- B's work continues, unless the owner cancels it in B's conversation.
- The verdict is still written. No reply Turn is created (platform PRD §9.4
  item 6). The projection shows `initiator_archived`.

### 8.6 Device offline

- B's device is offline before the claim: the status is `waiting_device`.
  After the wait limit (K4 `waitUntil`, 300 s in #531), K4 cancels and reads
  back. Without a claim the verdict is `expired`, and A receives one reply.
  This is the §14.2 row "B's device is offline".
- B's device drops after the claim: §8.3.
- A's device is offline when the reply Turn is ready: the reply intent waits
  in A's FIFO and follows A's own wait limit. If it expires, A's reply Turn
  shows the expiry. The delegation verdict does not change.

### 8.7 Over-budget context

Per §3.7. History never blocks. The encoded bound and the construction check
keep every `bot_request` and `bot_reply` request inside the budget, so no
Cross-Bot Turn blocks because of its size.

### 8.8 Cancellation arbitration

- The user can cancel from A's delegation chip or from B's `bot_request` Turn.
  Both call `cancelDelegation(id)`.
- One Host arbitration transaction persists the cancel fact:
  `cancel = { requestedAt, targetTurnId, delivered }`. `targetTurnId` is the
  chain Turn that is current at that moment, and it stays frozen. The same
  transaction closes first acceptance for that Turn and blocks new
  successors: a later continuation apply is refused.
- No K4 intent yet: the Turn is queued, or its target waits for persona
  readback (`host.ts:262-264` on #531). The transaction closes the Turn's
  queue eligibility, so `sync` never enqueues it, and sets the verdict
  `cancelled`. The Host does not call `core.cancel`, which throws when the
  intent is missing (`core.ts:78-84` on #532).
- K4 intent exists: the transaction sets `delivered = false`. After the
  commit, the Host calls `core.cancel(targetTurnId)` and then sets
  `delivered = true`. A crash between the two leaves `delivered = false`.
  At start, the reconcile loop (§3.10) delivers every undelivered cancel to
  its frozen target. It never selects a new current Turn.
- Cancel and B's first message acceptance meet in one Host transaction
  boundary (conversation PRD §5, "取消与首次接受"):
  - Cancel commits first: a later B message is refused. Verdict `cancelled`
    with no reply.
  - Acceptance commits first: the cancel stops only the rest of the
    execution. The verdict is `cancelled`. The reply Turn carries the accepted
    body and marks it partial.
- **委派方 Bot 与 Main Bot 取消（Q7、[#2856](https://github.com/Ancienttwo/byok-sdk/issues/2856) R10）**：两者共用 `@byok-sdk/protocol` 的 `cancel_delegation` outcome 片段，每项为 `{ delegationId }`（`delegationId` 由 Host 填充枚举；单次 outcome 上限 `BOT_TURN_OUTCOME_LIMITS.cancelDelegationMaxItems = 2`，与 `delegateMaxItems` 一致，见 Q12）：
  - **委派方 Bot 取消自己发起的未结委派**：任何 Bot 在非房间席位的 Turn 中，只要本线程存在由本 Bot 发起且尚未结案的委派，outcome 即提供 `cancel_delegation` 片段（不要求 `authority = owner`，也不要求 Main Bot 权限）。枚举列出本线程内由本 Bot 发起的未结委派，按最新优先至多 24 项；若超出 24 项，在 ContextPack 中写明未列出数量，不静默截断（product PRD §5.2），用户仍可在界面取消其余委派。Apply 时复核 `delegation.fromBotId === turn.botId` 且来源线程匹配，执行与 `cancelDelegation` 相同的取消仲裁事务，原因码 `initiator_cancelled`。
  - **Main Bot 团队级取消**：Main Bot 在 `authority = owner` 且非房间席位的 `main` Turn 中，除自己发起的未结委派外，其 `cancel_delegation` 枚举还包含团队内其他 Bot 的未结委派（合计按最新优先至多 24 项；超出时在 ContextPack 写明未列出数量）。Apply 时复核 Main Bot 角色与存储的 `authority = owner`（§6.1），取消其他 Bot 的委派记原因码 `main_bot_cancelled`（取消自己发起的委派记 `initiator_cancelled`）。
  - **应用顺序与已结案处理**：`cancel_delegation` 在单事务中排在管理动作之后、routine 动作之前。对已结案委派发起 `cancel_delegation` 时，不改写原结论，并在发起线程的下一 ContextPack 中记入被拒动作 `already_resolved`。
- B's staged outcome is never applied after a cancel. K7 sends no document
  with a cancelled terminal.

## 9. Host UI surface

The reference Host has no UI. It publishes projections through K4 `project()`,
like `question:<id>`, `card:<id>:<state>` and `blocked:<id>`. Cross-Bot adds
the events `delegation:<id>:<revision>` with `{ id, revision, fromBotId,
toBotId, request, status, verdict?, reason?, replyTurnId? }` (§7), and two
owner APIs: `cancelDelegation(id)` and `abandonDelegation(id)`.

A product Host renders at minimum:

| Where | What the user sees |
|---|---|
| A's conversation, after A's ack | One chip per delegation: target name, first line of the request, status. Status text: queued, waiting for device, running, uncertain, then the verdict. Refusals show the reason. |
| Chip controls | "Cancel" while queued, waiting, running or reply pending. "End" while uncertain or reply held (this sets `abandoned`). No control after a verdict. A Bot cancel (`initiator_cancelled` / `main_bot_cancelled`) shows "cancelled by <Bot name>". |
| A's conversation, reply Turn | One card per reply Turn: each target's name, verdict and accepted reply. Then A's own new message. |
| B's conversation | A "Request from A" Turn with the request text and a link to A's conversation. Then B's reply. A partial or late result shows as an audit note. |
| Both | "Uncertain" on both sides while uncertain (platform PRD §9.4 item 5). |

B's reply has no draft lane in A's conversation. Drafts (#500) show only in B's
conversation, for B's own execution.

## 10. Reuse

| Reused | How |
|---|---|
| K4 core (#532): per-Agent FIFO, `enqueue`, `HostLedger`, `applyOutcome` transaction, `cancel`, expiry by `tasks.cancel` and `tasks.attempt`, `armScan`, projections | Unchanged. `bot_request` and `bot_reply` are `source: 'bot'` intents |
| `executions.submit` (K5) | Via `core.submit`, with the frozen input |
| K6 busy `code` | Via the K4 retry rule |
| K7 `submit_result` and `bot-turn-outcome.v4` | `delegate` fragment with a wider `to` enum; `composeBotTurnOutcomeSchema`; `validateResultOutcome` at apply |
| `messageEgress` and `send_agent_message` | B's reply channel, with a Host-set `maxBytes` |
| `createByokServer({ agentMessage })` and `tasks.agentMessage` | Reply acceptance and exact readback (§3.3) |
| `enqueueAgentHomeProjection` and `readAgentHomeProjection` | Not used directly by Cross-Bot. #531 already gates new Bots on persona readback (`home-projections.ts` on #531). A target enters the enum after its first persona readback (§2.2) |
| K2 wake queue | Only through the K4 scan wake for open intents. Delegation timers use the example reconcile loop (§3.10). No new wake keys |
| #530 continuation, budgets, `rejectedActions`, ContextPack truncation | Extended, not replaced |
| #531 roster, team archive, room seat schema | Roster feeds the enum. Archive feeds refusals |

Coding-agent messaging (Session mode) is not reused. `LocalTeamWorkspace` is
local-only and has no cloud protocol, so platform PRD §9.7 rejects it as a
base. Cross-Bot does not carry intent in `agent.message.publish` bodies either:
the intent goes through `submit_result`, and the body is only B's reply text.
One pattern is borrowed. `send_agent_message` takes no routing parameter
(`packages/client/src/bin/agent-message-mcp-server.ts:17-33`): the Host owns
the destination binding. Cross-Bot keeps the same split. The model picks an id
from a Host enum, and the Host owns where the request and the reply go.

## 11. Non-goals

- External-bot beta Cross-Bot: beta v1 does not add `byok_agent_message` or
  Cross-Bot for external Bots (#536, #539; ruling 2026-10-19 ~14:15 HKT).
- Coding-agent messaging: `send_agent_message` as a Session-mode team helper,
  `team`, `LocalTeamWorkspace`, and `agent.message.publish` bodies as intent
  carriers. Platform PRD §9.7 rejects the last two as a base, and this plan
  keeps that ruling.
- herdr on the execution path. Delivery is Host ledger → K4 →
  `executions.submit` → daemon.
- Main Bot routine `target` (`create_routine.target` for another Bot). It does
  not use delegation. It stays a later K8b work order (PRD-revisions
  2026-10-19).
- A separate `message` outcome kind or a higher `delegateMaxItems` (> 2).
  Q1 and Q3 exclude them; any change needs its own SDK issue.
- A run-time action channel to the Host (K9). Synchronous delegation (platform
  PRD §9.7).
- Cross-team or cross-owner delegation. Moving a Bot to another device.
  Reading another Bot's memory.
- A Host-service (Topology H) K4 adapter and the two-process Topology L relay
  code. These belong downstream (§3.9).

## 12. Decided questions

Aimpact decided Q1–Q12 on 2026-10-19; Q7 and Q10 reflect the 2026-12-07 Owner
decisions in [#2856](https://github.com/Ancienttwo/byok-sdk/issues/2856).

| # | Question | Decision | Status | Rationale |
|---|---|---|---|---|
| Q1 | Do we need a separate "message, no reply" action? | No. One action, `delegate`; a plain message is a delegation with a short reply | Decided (Aimpact, 2026-10-19 14:59 HKT) | A new kind is an SDK change and a fire-and-forget message breaks the one-verdict rule (I8) |
| Q2 | Should the Host join a fan-out into one reply Turn? | Yes. One `bot_reply` Turn per A outcome; uncertain items report later on their own | Decided (Aimpact, 2026-10-19 14:59 HKT) | The PM answers the user once with all results, and the fan-out uses one A execution, not two |
| Q3 | Is a fan-out of 2 per outcome enough? | Yes for v1. Keep the frozen `delegateMaxItems = 2`; more targets take another round | Decided (Aimpact, 2026-10-19 14:59 HKT) | The cap is frozen public API since #525; raising it is an SDK change with no data yet |
| Q4 | Who can a Bot address? | Any active Bot in the same team. No per-Bot allowlist, no cross-team | Decided (Aimpact, 2026-10-19 14:59 HKT) | One owner owns every Bot in a ledger; the enum and the apply-time recheck already bound the scope |
| Q5 | May a Main Bot use management actions on a `bot_request` Turn? | No. `bot_request` Turns never get management fragments | Decided (Aimpact, 2026-10-19 14:59 HKT) | Another Bot's request text must not be able to create, delete or rewire Bots |
| Q6 | May a group member delegate privately from a room seat? | No. In-room addressing stays `room_call` | Decided (Aimpact, 2026-10-19 14:59 HKT) | A private hand-off moves room content into 1:1 conversations and puts the answer where the user did not ask |
| Q7 | 谁可以取消委派？ | 用户（owner）、委派方 Bot（在非房间席位 Turn 取消本线程自己发起的未结委派，不要求 `authority = owner` 或 Main Bot 权限，原因码 `initiator_cancelled`）或 Main Bot（在非房间席位且 `authority = owner` 的 `main` Turn 取消团队内其他 Bot 的未结委派，原因码 `main_bot_cancelled`）；Bot 取消均走 `cancel_delegation` 片段（§8.8） | 已决定（Owner，2026-12-07，[#2856](https://github.com/Ancienttwo/byok-sdk/issues/2856)） | 委派方 Bot 应能直接取消自己发起的未结委派；Main Bot 保留团队级管理取消权限；owner 随时可在界面取消 |
| Q8 | What is the reply size cap, and how is the context bound proven? | `BOT_REPLY_MAX_BYTES = 8 192`. The size bound is proven on the final encoded instruction: raw framed request text with no second JSON encoding, metadata at 6 bytes per code point, `R_reply ≤ 20 672` and `R_req ≤ 6 144` bytes, and a construction check `instructionMaxBytes ≥ P + max(R_reply, R_req) + F_max` (§3.7) | Decided (Aimpact, 2026-10-19 ~15:07 HKT reopen) | Encoding growth can then never trip the "block only if the current request alone exceeds the budget" rule (Codex P1-4) |
| Q9 | When does a delegation become uncertain? | Cancel requested with no terminal for 60 s, or claimed with no terminal for 30 min | Decided (Aimpact, 2026-10-19 14:59 HKT) | It is display-only and enables "End"; 30 min avoids marking normal long runs as uncertain |
| Q10 | 跨 Bot 委派按 root 如何受预算约束？ | 按 `root` 配置用户可调的成本与时长预算（`rootBudget: { maxCost?, maxDurationMs? }`），随所属 `root` 的各 Turn 结算累加实测费用与累计执行时长，订阅制账号由时间预算兜底；超限时拒绝新委派（`budget_exhausted`），在途委派照常完成并送回结论；预算耗尽后的纯拒绝报告 Turn 仅作送达记录（`delivery only`），不启动模型（§6.2、§8.2） | 已决定（Owner，2026-12-07，[#2856](https://github.com/Ancienttwo/byok-sdk/issues/2856)） | 防止并行多线程与多轮委派导致失控消费或无界后台执行，同时不阻断正常并行扇出与在途回报 |
| Q11 | Is two-process Topology L sync in K8b? | No. K8b documents the relay contract; the Host service implements it downstream | Decided (Aimpact, 2026-10-19 14:59 HKT) | The §14.2 rows run in one ledger; the sync transport is Host-service work, as for K4 (Q19) |
| Q12 | What is the `cancel_delegation` item cap per outcome? | 2, the same as `delegateMaxItems` (`cancelDelegationMaxItems = 2`) | Decided (Aimpact, 2026-10-19 16:01 HKT) | It matches the fan-out cap, so one outcome can cancel a full fan-out |

Follow-up: Q2 needs a separate PRD docs PR for platform PRD §9.4 item 3. The
reply Turn key becomes `H('bot_reply', A.taskId)` for a fan-out batch. A
single delegation or a late uncertain report keeps the PRD key `H(delegationId)`,
written here with a domain tag as `H('bot_reply', delegationId)` (§3.4, §3.5).
This PR does not edit the PRD.

## 13. 对下游的限制

下表汇总本 ADR 对下游 Host 与使用方保留的全部限制、每条限制所保护的不变量，以及下游在限制内完成同样目标的做法。

| 限制 | 保护的不变量 | 下游如何在此限制内完成同样的事 |
| --- | --- | --- |
| 跨 Bot 沟通只提供单一 `delegate` 动作，不提供无回执的 `message` 动作（§1.2、Q1） | 每条跨 Bot 委派恰有一个结论（verdict）并向发起方报告一次（I8），不产生无处落脚的后台执行 | 只需通知对方时，目标 Bot 回复一句简短确认即可，发起方收到 `bot_reply` Turn 后返回空 outcome `{}` |
| 跨 Bot `delegate` 仅由 `main` 协调者发起，执行者线程只保留面向本 Bot 的自委派续跑（§1、§2.2、§5，对齐 [ADR-057](./ADR-0057-bot-threads.md) D2） | 协调者掌握本 Bot 全部跨 Bot 委派的全局视野，避免多个执行者线程无协调地各自向外扇出或串线 | 执行者线程需要其他 Bot 协作时，将需求写入回报交给本 Bot 的 `main`，由 `main` 发起跨 Bot `delegate` 并将结果经 `message_thread` 回传 |
| `to` 枚举仅含同团队活跃未归档 `botId`（≤ 24 个 Bot，不含显示名、不跨团队/跨 owner）；单次 outcome 最多 2 个 `delegate` / 2 个 `cancel_delegation`；`cancel_delegation` 枚举至多列 24 条未结委派并提示省略数量（§2、§3.7、§8.8、Q3、Q4、Q12） | 寻址唯一且不跨租户/团队，单轮 outcome schema 与编码后指令体积在构造期有确定上界（`instructionMaxBytes ≥ P + max(R_reply, R_req) + F_max`），不会因编码膨胀或静默截断出错 | 通过 ContextPack `roster` 展示名称与角色；需要委派或取消多于 2 个目标时分批在后续 Turn 派出，或在界面由 owner 取消其余未结委派 |
| 房间席位（`room_slot`）不提供 `delegate` 与 `cancel_delegation`（§5、Q6） | 群聊内容不经私密委派泄入 1:1 线程，回复不会落在用户未提问的频道 | 群内 Bot 互叫使用公开的 `room_call`（受房间轮次预算约束）；需要私下委派其他 Bot 时，在 1:1 线程由 `main` 发起 |
| 持久 `Turn.authority` 门禁：`bot_request` 及其续跑恒为 `bot`；`thread_report` 取所含回报来源中最低 authority（`bot < owner`）；团队管理动作与取消他人委派仅限 Main Bot 在非房间 `owner` 权限 `main` Turn 执行（§6.1、§8.8、Q5、Q7） | 其他 Bot 的请求文本在任意跳数、续跑深度与回报中转下都不能触发创建/修改/删除 Bot、修改房间、为他人建 routine 或取消他人委派 | 团队配置变更由 owner 在主对话向 Main Bot 发起；被委派 Bot 需要用户决策时，在自己的 `delegation` 线程使用 `ask_user` 或确认卡；委派方 Bot 取消自己发起的未结委派走 `initiator_cancelled` 路径，不要求 `owner` 权限 |
| 跳数上限 `hop ≤ 4`（§6.2） | 防止跨 Bot 委派链形成无限递归或无界嵌套循环（如 `A → B → C → A`），保证任一条委派链深度恒 ≤ 4 | 采用星形协调模式——由发起方 `main` 向各专家 Bot 委派，`bot_reply` 返回后 `hop` 恢复原值，在 `rootBudget` 内可开展任意多轮协作 |
| 按 `root` 可调的成本与时长预算 `rootBudget: { maxCost?, maxDurationMs? }`（§6.2、§8.2、Q10） | 防止并行多线程与多轮跨 Bot 委派导致失控消费或无界后台执行，同时保证已在途的委派结论总能送回发起方（I8） | 在设置中按团队并发度与任务体量调整 `maxCost` 与 `maxDurationMs`（订阅制账号由 `maxDurationMs` 兜底）；超限后由 owner 调高预算或发新消息开启新 `root` |
| 回复正文上限 `BOT_REPLY_MAX_BYTES = 8 192` 字节且仅由 `consumeMessage` 捕获，不从 outcome 或模型自由文本推导；A 的历史永不进入 B 的 ContextPack（§3.2、§3.3、§3.7、Q8） | 回复正文拥有单一接受权威（I10）并与取消仲裁共享同一事务边界，编码后指令永不超预算，且维持 Bot 间对话隐私边界 | 超长交付物写入线程产物或资源文件夹，在回复正文中给出摘要与路径引用；需要跨 Bot 共享的背景显式写入 `delegate.request` 或团队笔记 |
| 委派只支持异步送达（不提供 K9 运行时同步通道），且不经 `herdr` 绕过 Host 账本与 K4 派发（§1.1、§10、§11） | 发起方执行不被目标方不可预测的耗时阻塞，委派状态、重试、取消仲裁与幂等去重均以 Host 账本和 K4 为单一事实来源 | 发起方提交 `delegate` 后结束当前 Turn，待 Host 经扇入汇总（§3.5）投递 `bot_reply` Turn 后继续推进 |
