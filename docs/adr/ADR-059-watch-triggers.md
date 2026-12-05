---
schemaVersion: archcontext.adr/v1
title: 监察触发：数值型 watch 只在用户 Cloudflare 的 Worker 里检查，Host 出站读收件箱，命中是常驻线程里一个只能回复和提问的 Turn
status: accepted
decidedAt: 2026-12-04
appliesTo:
  - sdk-root
---

# ADR-059：监察触发（watch）

> **来源与追踪**：[#2710](https://github.com/Ancienttwo/byok-sdk/issues/2710)，总 issue [#2707](https://github.com/Ancienttwo/byok-sdk/issues/2707) 阶段 5。改版方案文档：[byok-sdk 桌面端 UI/UX 改版方案](https://claude.ai/artifact/No9vaadDX7QRsdJNrAPGBJ) 的 Routines 一节；技能草稿 `cloudflare-watch-routines/SKILL.md`（项目共享文件夹）。
> **承接**：[ADR-057](./ADR-057-bot-threads.md)（线程、`threadStatus`、D8 的 routine 时间点模型不变）；[ADR-058](./ADR-058-external-effect-tools.md)（#2709，[PR #2718](https://github.com/Ancienttwo/byok-sdk/pull/2718)，外部操作工具）定「写到用户 Cloudflare 账号的动作都是 `confirmable_action`，由 `byok-cloudflare-custody` 角色进程执行，connector 是 `start` + `settleCard` 两段」，以及 `cloudflare_connect`、`cloudflare_upgrade_template`、`cloudflare_put_secret`、`cloudflare_rotate_inbox_key`、`cloudflare_disconnect` 五个分支。本 ADR 只引用它，不重复。
> **评审**：2026-12-04 四席只读 council（agy · gemini-4-carbon、codex · gpt-6-astra、两席 Claude fable）对 Routines 的共同意见是本 ADR 的输入：
> - 桌面唤醒走出站拉取，不用 Tunnel，不开入站端口；
> - 凭据由 custody 持有，不进 Host 内存，也不进模型；
> - 部署和配置写入由 Host 强制确认，不能只靠技能文字；
> - 命中 Turn 不带效应动作；
> - 额度是声明，不是实测；约束是每次调用的 CPU、子请求和 DO 行写入，不是每日请求数；
> - v1 只做数值型 watch；外部自由文本不能驱动 Bot；
> - `requiredSkills` 只在 Pi RPC 生效，工具名不能带点，桌面 Skills 库不装 pack。
> **Owner 已定（2026-12-04，项目对话）**：v1 只做数值型监察；监察只在 Cloudflare 上跑，没有本地轮询回退，不连 Cloudflare 的用户改用普通定时 routine；桌面端主动拉取命中，不用 Tunnel 或 webhook；频率按数据源实际节奏；用量不实测，写清楚声明，是否订阅由用户决定，Bot 不主动推订阅。
> **状态说明**：`accepted`。Owner 于 2026-12-04 在项目对话中书面签核（「批准。」「其他按建议」），签核范围是本文全文，含 §6 的四点：第 1 点之前已单独确认，第 2–4 点按本文建议定。`docs/spec.md` 的改动随阶段 5 的实现 PR 一起落地。

## 1. 背景

- **routine 是时间点。** 一次 occurrence 由 `(routineId, version, t)` 标识，`t` 是 Host 在设备上用 `nextRoutineOccurrence` 算出的时刻；SDK 的任何运行时组件都不解释周期日程（`docs/spec.md:990-1000`）。K4 只按 Host 给的时刻记 occurrence（`packages/server/src/execution-core/routines.ts:192`），K8 的 routine Turn 由 occurrence hook 写入（`packages/bot-collaboration/src/routines.ts:193`）。监察的命中不是事先算得出的时刻，是在别处检查后才知道的事实。
- **桌面没有能用的入站口。** `listenLoopback` 只监听 `127.0.0.1`，要求精确的 `Host` 头，并写明「不是认证」（`docs/spec.md:36-58`）。
- **Bot 的 Turn 都在设备上执行。** 桌面 Host 和 AiphaBee 的 Local Agent 都是 Topology L。AiphaBee 的 `byok-host` 是设备侧库（`aiphabee/packages/byok-host/package.json:66-73` 只依赖 SDK 包），云端的 `BotConversationDO` 只保存投影，「bot 在绑定设备的 Local Agent 上……回复」（`aiphabee/docs/spec.md:1348-1350`）。SDK 有 Topology H（`docs/hosted-host-contract.md`），但目前没有下游在 H 上跑 K8 的监察。
- **外部文本驱动 Bot 已被关掉。** AiphaBee 的外部助手提问于 2026-10-28 关闭，原因是外部正文能让在主人电脑上执行命令的 runtime 动手（`aiphabee/docs/spec.md:1352`）。SDK 也不接收外部事件，IM 由 Host 的适配器接入（`docs/host-im-adapter.md:4`）。
- **Bot 能用的接口。** Bot 改变外部状态只能经 `confirmable_action`，而且分支由 Host 按动作声明，每个分支带自己的 draft schema（`packages/bot-collaboration/src/rules/schema.ts:38-61`，`packages/protocol/src/bot-turn-outcome.ts:108-118`）。按 Turn 种类收窄 outcome 片段已有先例：room 席位只给 `speech` 和 `room_call`（`rules/schema.ts:166`）。
- **技能和工具的现状。** `requiredSkills` 只在普通 Pi RPC 生效（`docs/spec.md:2819`）；桌面 Skills 库不装 pack（`examples/desktop-bot-app/src/host/settings/skills-controller.ts:94`）；可授权的工具名不能带点（`packages/client/src/mcp/observation.ts:30`）。
- **已有上限。** 每个 Bot 最多 8 个未完成的 routine（`routines.ts:97`）。SDK 没有按小时的运行次数上限。
- **Cloudflare 免费档（按 2026-12-04 的官方文档，未实测）。**
  - Workers：每天 10 万次请求，00:00 UTC 重置，超出后返回错误 1027；每次调用 10 ms CPU；每次调用 50 个外部子请求、1,000 个 Cloudflare 内部子请求；每个账号 5 个 Cron Trigger。
  - Durable Objects：免费档只有 SQLite 后端；每天 10 万次请求（含 alarm 调用；WebSocket 入站消息按 20:1 计，出站不计），500 万行读，10 万行写，共 5 GB 存储；超出任何一项，该类操作报错，直到 00:00 UTC 重置。DO 文档对免费档每次调用的 CPU 上限前后不一致，本 ADR 按 10 ms 设计。
  - 来源：[Workers limits](https://developers.cloudflare.com/workers/platform/limits/)（2026-11-25 更新）、[Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)、[Durable Objects limits](https://developers.cloudflare.com/durable-objects/platform/limits/)（2026-11-13 更新）。

## 2. 决定

**D1. 监察是 K8 的记录 `Watch`，不是 K4 routine。命中是 K8 的记录 `WatchHit`。**

- `Watch`：`id`、`botId`、`threadId`、`version`、`config`（D3）、`state`（`active` | `paused` | `removed`）、`createdAt`。每个版本的 `config` 写入后不再改；改配置就是新版本。
- `WatchHit`：`watchId`、`version`、`seq`、`checkedAt`、`asOf`、`value`、`previous?`。主键是 `(bindingId, generation, seq)`：`seq` 是 Worker 收件箱的单调序号（D6），`generation` 是这个绑定的 DO 代数（D5）。
- **配置的权威是 Host 的 K8 账本。** Worker 里的配置是按 `(watchId, version)` 部署的副本，随时可以由 Host 重写（D5 的模板升级就靠这一点）。Worker 只拥有检查过程中的运行状态：上次值、连续命中计数、冷却截止时间、下次检查时间。
- **不进 K4。** K4 的 occurrence 来自 Host 算好的时刻。监察的检查日程在 Worker 里，如果 K4 也存一份日历，就有两处决定「何时检查」。所以 ADR-057 D8 和 `(routineId, version, t)` 模型不变，K4 不改。
- **线程。** 每个 Watch 有一个常驻线程，在创建它的确认卡成功结算时建立（D9）。本 ADR 给 ADR-057 D1 的 `origin` 加一个值 `watch`，给 `Turn.source` 加一个值 `watch`。移除 Watch 时关闭它的线程；暂停不关闭。
- **上限。** 每个 Bot 最多 `BOT_WATCH_MAX = 8` 个未移除的 Watch，和 routine 的 8 个分开计：routine 每次都花模型 token，Watch 花的是用户的 Cloudflare 额度，两者约束的资源不同。

**D2. v1 只有数值型 watch。**

- 配置里没有 `kind` 字段，也不为 `event` 预留值。数据源返回一个有限的 JSON 数字；不是数字就算一次检查错误，不算命中。
- 条件只有这几种：
  - `lt`、`lte`、`gt`、`gte`：`{ op, value }`，按边沿触发。进入条件时命中一次；之后条件连续 `sustain` 次不成立才重新布防。
  - `crosses`：`{ op, value, direction: 'up' | 'down' }`，要先观察到在另一侧，再越过才算。所以创建时已经在下方的价格不会触发「跌穿」。
  - `changes`：`{ op, minDelta }`，`minDelta > 0`，和上一次检查的值比。
  - `pctMove`：`{ op, pct, window: 'check' | 'day' }`，`pct > 0`。`check` 和上一次检查比；`day` 和本交易日第一次检查的值比，基准存在 Watch 的同一行里，不多写行。
- 没有 `matches`，没有任何文本条件。
- **为什么不做 `event`。**
  - 自由文本推送（邮件、帖子、网页正文）就是 AiphaBee 已关掉的那类风险。
  - Slack、GitHub 这类已连接系统的推送，Host 的 IM 适配器已经是唯一入口（`docs/host-im-adapter.md`）。
  - 数值型的供应商推送要在 Worker 上开入站端点，还要按供应商验签，这是另一份 ADR 的范围。
  - 后续 issue 是 [#2721](https://github.com/Ancienttwo/byok-sdk/issues/2721)，v1 不留字段。

**D3. 配置。**

```json
{
  "title": "騰訊控股 (0700.HK) 跌穿 380",
  "source": { "id": "hk-quote", "params": { "symbol": "00700" } },
  "condition": { "op": "crosses", "value": 380, "direction": "down" },
  "every": "5m",
  "window": "source",
  "sustain": 2,
  "cooldown": "2h"
}
```

- `title`：≤ 80 个码位，就是常驻线程的标题。
- `source.id` 取自数据源目录（D4）；`params` 按该源在目录里声明的封闭 schema 校验。
- `every`：`1m` 到 `1d` 之间，不得低于该源的 `cadence`。日频源只接受 `"release"`，表示每个交易日在发布时刻之后检查一次。
- `window`：`"source"` 表示用该源的交易日历和时段；也可以是 `{ "from": "HH:MM", "to": "HH:MM" }`，但必须落在该源的时段里。时区、交易日和假日只从目录取，配置里没有。
- `sustain`：1–10，连续这么多次检查满足条件才算命中。
- `cooldown`：`15m` 到 `7d`，命中之后多久内不再命中。
- **唯一的校验函数。** `@byok-sdk/protocol` 导出纯函数 `checkWatchConfig(config, catalog)`。三个地方调用同一个函数：Host 建确认卡时、Worker 接收配置写入时、Host 应用 outcome 时。确认卡的 draft schema 也由同一个模块从目录生成（D9）。

**D4. 频率跟着数据源走。**

- **数据源目录。** 每个源在目录里声明这些字段：
  - `id`、`label`、`unit`、`params`（封闭 schema）；
  - `cadence`：源的更新间隔，`every` 的下限；
  - `calendar`：时区、交易日、时段、假日表，假日表覆盖本年和下一年；
  - `release`：日频源的发布时刻；
  - `secrets`：需要的数据密钥名；
  - `maxBytes`：响应上限，默认 64 KiB。
- 目录的数据部分（类型和校验）在 `@byok-sdk/protocol`，取数代码在 Worker 包（D5）。
- **Worker 只在需要时检查。**
  - 时段外、非交易日、假日都不检查。
  - 日频源每个交易日只查一次，在 `release` 之后。
  - 不比源更新得更快。
- **不用 cron，用 DO alarm。** Durable Object 把 alarm 定在所有活动 Watch 里最早的下一次检查时刻，到点只跑到期的那些，再定下一个；没有到期的就什么都不跑。这比「cron 取最短监察间隔」更省：空闲时没有调用，也不占账号 5 个 Cron Trigger 的名额（账号已用满 5 个时也能部署）。见 §6 第 2 点。
- **假日表过期。** 目录的假日表过期（过了最后一个列出的年份）时，用该日历的 Watch 停止检查，Worker 状态报 `calendar_expired`，界面显示原因。模板升级（D5）带来新表后恢复。不猜假日。

**D5. Worker 模板。**

- **新包 `@byok-sdk/watch-worker`。** 它导出 `createWatchWorker({ sources })`，产出 Worker 入口和 `WatchHub` Durable Object 类（SQLite 后端）。SDK 自带一个参考源 `json-number`：HTTPS GET 一个 JSON，按 JSON Pointer 取一个数字，可以按名字带一个密钥头，`cadence` 由目录声明，不能由配置改。行情等真实数据源由下游在构建自己的模板时加入。新包的边界在实现 PR 里经 `repo-harness-architecture` 建立。
- **每个 Host 绑定一个 Worker，一个 `WatchHub` 实例。** 连接时部署，脚本名带绑定 id。Host 打包的模板字节有固定的 SHA-256 `templateDigest`，Worker 的 `/v1/status` 报告自己的 digest。
- **只有一个模板版本在用。** digest 不一致时，Host 的连接状态是 `upgrade_needed`：Watch 改动和试跑被拒，界面显示升级卡。这时 Host 只调用 `/v1/status`、`/v1/inbox` 和 `/v1/inbox/ack`。
- **收件箱协议是固定的线上合约 `watch-inbox.v1`。** 这三个接口，加上交接用的两个 admin 接口 `POST /v1/generation/seal` 和 `POST /v1/generation/resume`，请求和响应形状不随模板变；`/v1/status` 报告 `inboxProtocol: 1`，Host 按同一个 schema 校验。所以升级时，新 Host 和 custody 角色能封存并读空旧 Worker。要改这些接口，就是一个新的合约版本和新的 ADR，不在模板升级里顺带改。
- **升级不迁移 DO 状态，切代前先封存并读空旧代。** 升级是 ADR-058 的 `cloudflare_upgrade_template`。旧 DO 是唯一会写命中的地方，所以切代必须等它停产、在途检查写完、最后一页提交并 ack。按这个顺序做：
  1. **封存旧代。** custody 角色用 admin key 调 `POST /v1/generation/seal { generation }`。封存后旧 `WatchHub` 删掉 alarm，不再开始任何检查，也就不再写命中；Watch 行照常可写，但不定 alarm。已经在取数的那次 alarm 照常算完并写入命中，封存的响应等它结束才返回，所以响应里的 `latestSeq` 是旧代最终的序号。封存可以重复调用。
  2. **最后一次读空。** Host 按 `watch-inbox.v1` 读到空页，每页先在 K8 里提交、再 ack（D6）。在途检查写的那条命中就在这一步送达。
  3. **切代。** 角色再封存一次，响应是 `{ generation, sealed, latestSeq, pending }`。只有旧代 `sealed` 且 `pending` 为 0 时才部署新脚本；否则以 `generation_not_drained` 拒绝，Host 回到第 2 步。新 DO 实例按新的 `generation` 命名，`generation` 作为脚本的普通变量写入。部署回执到手后，Host 才在绑定记录里把 `generation` 改成新值。
  4. **恢复设定。** 角色从账本重写所有未移除 Watch 的当前版本，Host 为新代起一个读收件箱的读者，游标从 0 开始。
  - **旧代的清理。** 切代后 Worker 只把请求路由到新代，旧 `WatchHub` 只可能再被自己的 alarm 唤起。那时它不检查，删掉 alarm、关掉门铃；只有已封存且收件箱为空时，才删掉自己的 Watch 行。不满足这个条件（没按本流程切代）时什么都不删，未 ack 的命中留着，把这一代重新部署回来就能读到。
  - **部署失败与重试。** 第 3 步的上传失败时，Worker 仍是已封存、已读空的旧代，什么都没丢：要么重试第 3 步，要么由角色调 `POST /v1/generation/resume { generation }` 解封，旧代从各 Watch 保留的下次检查时间接着查，过期的立即补查。上传其实已生效、只是回执丢了时，Worker 已经在服务新代：解封旧代以 `generation_mismatch` 拒绝，重试第 3 步会再上传一次（不碰 DO 状态）并给出回执。两个 generation 接口都只在 Worker 正好服务请求里那一代时才改动，否则原样返回实际服务的那一代的状态。
  - 新 DO 的 `seq` 从 1 重新计，但命中的身份含 `generation`，不会和旧命中撞键。`/v1/inbox` 的每条命中都带 `generation`，不等于绑定记录当前值的整页拒绝。
  - 断开后重新连接也算一次新的 `generation`。
  - 丢掉的只有连续计数、冷却和日内基准这类运行状态；配置的权威在 Host，所以不需要 DO 迁移器。
- **存储：** DO 的 SQLite 有三张表：`watches`（每个 Watch 一行，含配置和运行状态）、`inbox`（未 ack 的命中）、`meta`（服务的 `generation`、是否已封存、当日计数、`seq` 的发号器）。不用 KV。
- **每次检查的开销：** 一个外部子请求和一次行写（Watch 那一行）；命中再多一次行写（收件箱）。每次 alarm 调用最多跑 `WATCH_CHECKS_PER_ALARM = 40` 个检查，留在 50 个外部子请求以内；剩下的把 alarm 定到下一刻立即接着跑。同一次调用里不重试，失败记在 Watch 行里，下一个周期再查。响应超过 `maxBytes` 就中止读取，记为错误。

**D6. 送达：每个 Host 都出站读 Worker 的收件箱，不设 webhook。**

- **接口（v1）。** 都在 Host 自己绑定的 Worker 上：
  - `GET /v1/inbox?after=<seq>`：一页最多 64 条命中，按 `seq` 升序。
  - `POST /v1/inbox/ack { through }`：删掉 `seq ≤ through` 的命中。
  - `GET /v1/status`：返回 `templateDigest`、每个 Watch 的运行状态、当日检查和写入计数。
  - `POST /v1/dry-run { config }`：按配置取一次数、算一次条件，不存任何东西（D9）。
  - `GET /v1/doorbell`：升级为 WebSocket。DO 用 hibernation API 接受连接，有新命中时只发 `{ latestSeq }`，不带命中内容。
- **只有一条数据路径。** WebSocket 只是门铃。命中只经 `/v1/inbox` 读取。Host 在连接建立时读一次，每次门铃响再读一次，直到读空。断线时以 1 秒到 5 分钟的指数退避重连。
- **先提交，再 ack。** Host 在一个 K8 写事务里插入 `WatchHit` 并安排 Turn（D7），提交之后才 ack。ack 丢了会重发，按主键 `(bindingId, generation, seq)` 去重，结果是 no-op。
- **离线补送。** 设备关机或睡眠时，Worker 照常检查，命中留在收件箱。每个 Watch 最多 `WATCH_INBOX_PER_WATCH = 16` 条未 ack 的命中。到了上限，这个 Watch 暂停检查，状态是 `inbox_full`，ack 之后自动恢复。所以命中不会被丢掉，也不会为看不到的命中继续花额度。
- **凭据。**
  - Host 持有的唯一凭据是每个绑定一把的 inbox key（256 位随机数）。它只能调用上面五个接口：读、ack、状态、试跑、门铃。改不了配置，也碰不到数据源密钥。
  - inbox key 是 Host 自己的凭据，由 Host 生成并保存。Host 只把它的 SHA-256 作为 `cloudflare_connect` 的输入交给 `byok-cloudflare-custody` 角色，角色把哈希写成 Worker secret。角色不向外交出任何密钥（ADR-058 D7），Host 本来就要用这把 key 读收件箱，所以这样不增加暴露。
  - 写配置和暂停、恢复、移除用 `PUT /v1/watches/:id` 等 admin 接口，封存和解封一代用 `POST /v1/generation/seal`、`/v1/generation/resume`（D5），鉴权都用 admin key。admin key、Cloudflare token 和数据密钥都只在 custody 角色进程里（ADR-058）。
  - 轮换：owner 在设置里轮换时，Host 生成新 key，把新哈希作为 ADR-058 的 `cloudflare_rotate_inbox_key` 的输入；角色写入后旧 key 立即失效，Host 用新 key 重连。`cloudflare_disconnect` 之后 Host 删除 inbox key，停止读取。
- **为什么不用 webhook。** 命中要变成一个 Turn，而 Turn 只在设备的 daemon 上执行。设备不在线时，没有任何云端组件能处理它，命中早到云端也没用。
  - 桌面 Host 在设备上，入站口不是认证（`docs/spec.md:36-58`）。
  - AiphaBee 的云端只有对话投影，没有 K8 Host，`byok-host` 没有云端端点。所以「云端 webhook 落在哪」的答案是：v1 没有云端收件方，AiphaBee 的 Local Agent 和桌面 Host 一样出站读收件箱。
  - webhook 还要验签、重放窗口、按租户、Bot 和触发器绑定、密钥轮换。这一整套只为一个没有消费者的路径。
- **Topology H。** v1 不支持。H 的 Host 连接 Cloudflare 时以 `watch_topology_unsupported` 拒绝。将来有下游在 H 上跑 K8 的监察时，用同一个收件箱接口在 H 自己的定时唤醒上读取；要改成推送，需要新的 ADR。见 §6 第 1 点。

**D7. 命中 Turn。**

- **合并。** 一次读到的同一个 Watch 的所有新命中合成一个 Turn。如果这个 Watch 的线程里已经有一个还没被 claim 的 `watch` Turn，就把新命中追加进去，不另起 Turn。所以每个 Watch 最多排着一个命中 Turn。这和 ADR-057 D4 每个（Bot, 线程）一个 open batch 是同一个道理。
- **Turn 的形状。**
  - `source: 'watch'`，新 root，`authority: 'bot'`，`threadId` 是这个 Watch 的线程。
  - `request` 由 Host 渲染，内容只来自 owner 确认过的配置（标题、条件）、目录（源名称、单位）和数字（命中值、上次值、`checkedAt`、`asOf`）。没有来自外部的文本。
  - 每条命中都带数据时间，「数據截至 …」由 Host 写进 request，不交给模型去记。
- **只能回复和提问。** `watch` Turn 的 outcome 片段只有 `ask_user`，加上基础回复和 ADR-057 的 `status_note`。没有 `delegate`、`confirmable_action`、routine 动作、`open_thread` 和 `forward_to_thread`。
  - 这是 schema 层面的限制，和 room 席位的做法一样（`rules/schema.ts:166`），不靠技能文字。
  - owner 要据此做事，就回答 ask_user 或在线程里直接输入。产生的 `answer` 或 `user` Turn 是 owner authority 的新 root，动作照常提供。
- **优先级。** `isAutonomous` 加上 `source === 'watch'`，命中 Turn 排在 owner 输入后面（ADR-057 D7）。
- **过期版本和已移除的 Watch。** 命中的 `version` 不是当前版本，或者 Watch 已移除时：照常记 `WatchHit` 并 ack，但不起 Turn；线程里显示为「已被新配置取代」或「监察已移除」。
- **状态。** 线程状态仍只由 `threadStatus` 算（ADR-057 D6）。命中 Turn 结束后自然是 `ready_for_review`；模型问了问题就是 `needs_you`。没有别的原因时是 `idle`，原因里写最后检查时间和下次检查时间。这两个时间来自 Host 最近一次读 `/v1/status` 的结果，作为 facts 传入，不存进账本。暂停的 Watch 原因写「已暂停」，`inbox_full` 和 `calendar_expired` 照原样显示。

**D8. 上限，以及为什么不加按小时的运行上限。**

- 每个 Bot 8 个 Watch（D1），冷却至少 15 分钟（D3），每个 Watch 最多排着一个命中 Turn（D7），收件箱每个 Watch 最多 16 条（D6）。
- 这几条已经给模型运行定了上界：一个 Bot 每小时最多 8 × 4 = 32 个命中 Turn，而且都排在 owner 输入后面。所以不新增 per-Bot runs/hour 限流，SDK 也就不需要一套新的计数机制。
- 超出的命中留在 Worker 收件箱，由 `inbox_full` 暂停检查，不丢弃。

**D9. Bot 怎么建监察：确认卡，不给 Bot 工具，不发技能包。**

- **ContextPack 加一节 `watches`。**
  - 连接状态：`none` | `connected` | `upgrade_needed` | `unsupported`。
  - 数据源目录摘要：id、单位、`cadence`、时段、参数，以及每个所需密钥的状态：`in_worker` | `in_custody` | `missing`。
  - 本 Bot 的 Watch：id、标题、版本、状态、条件摘要、最近一次状态读数。
- **改动走 `confirmable_action`。** Host 在 offer 里声明这几个分支：`watch_create`、`watch_update`、`watch_pause`、`watch_resume`、`watch_remove`。draft schema 由 protocol 从目录和本 Bot 的 Watch id 生成，`watch_update` 和后面三个的 `watchId` 是枚举。连接状态不是 `connected` 时，不提供这些分支。
- **建卡时试跑。** Host 收到 `watch_create` 或 `watch_update` 的 outcome 后：
  1. 先用 `checkWatchConfig` 校验，再检查 Bot 的 Watch 上限；
  2. 再用 inbox key 调 `/v1/dry-run`。
  - 试跑失败（未知代码、源出错、响应超限）就不建卡，记一条被拒动作 `watch_dry_run_failed:<code>`。按 ADR-057 D4，它出现在同一线程的下一个 Turn 里，模型能看到原因再改。
  - 试跑成功时，确认卡显示这些内容：
    - 用户语言的一句话摘要；
    - 当前值和数据时间；
    - 现在是否已满足条件；
    - 每天预计检查次数和行写入，与免费档的比例；
    - D10 的用量声明。
  - Worker 在连接时就部署好了，所以试跑不需要先部署。之前「先试跑、后部署」的矛盾不再存在。
- **数据密钥在试跑之前到位。** 试跑要用密钥取数，所以密钥不是 `in_worker` 时，Host 不试跑、不建卡，记被拒动作 `watch_secret_missing:<name>`。之后按密钥状态分两步：
  - `missing`：Bot 请 owner 在设置里把密钥交给 custody（custody 自己的表单）；
  - `in_custody`：Bot 提出 ADR-058 的 `cloudflare_put_secret { name }`，owner 批准后由角色写进 Worker。
  - 密钥写进 Worker 之后，Bot 再提出 `watch_create`。密钥不经过 Bot，也不经过 Host。
- **批准之后。** ADR-058 的 connector 由 `byok-cloudflare-custody` 用 admin key 写入配置。connector 按 ADR-058 D4 以 `settleCard` 回报成功后，Host 在同一个写事务里写入 `Watch` 的新版本；如果是新建，还要建 `watch` 线程。`watch` 线程的第一个 Turn 留给第一次命中，建线程本身不起 Turn。创建它的线程里，卡片的结果会链接到新线程。
- **owner 直接操作。** 设置 › 连接器 › Cloudflare 的「事件与监察」里可以暂停、恢复、移除（位置见 D14）。按钮走同一个 connector，owner 按下按钮本身就是确认。
- **不给 Bot 工具，也不发技能包。** 草稿里的 `routines_status`、`routines_sources`、`routines_dry_run`、`routines_request_cloudflare`、`routines_request_secret` 这几个工具全部不要：
  - 前两个变成 ContextPack 的事实；
  - 试跑由建卡完成；
  - 连接 Cloudflare 和填写密钥是 owner 的界面流程。
  - 怎么选监察还是定时、怎么定频率、`sustain` 和 `cooldown`、怎么说明用量，这些教法写进这几个 `confirmable_action` 分支的系统提示（`rules/schema.ts` 的 `systemPrompt`），只有这一处来源。这样它在每种 runtime 上都生效，不受 `requiredSkills` 只支持 Pi、桌面库不装 pack、工具名不能带点这些限制。技能草稿 `cloudflare-watch-routines` 随本 ADR 退役，见 §6 第 3 点。
- **没连 Cloudflare 时。** ContextPack 的连接状态是 `none`。Bot 用一句话说明连接的好处：电脑关着也能查，检查不花模型 token；并指向设置里的 Cloudflare 连接卡。用户不连，Bot 就提议普通定时 routine，并说清楚每次运行是一次模型调用，要花 token。Bot 不收、不转述任何 token；用户在聊天里贴了 token，Bot 拒绝使用并指向连接卡。

**D10. 用量声明。**

- **在哪里显示。** 连接卡、每张 `watch_create` 和 `watch_update` 确认卡、设置 › 连接器的 Cloudflare 标题下，都显示同一段声明。文字由 Host 按用户语言渲染，三语一致。内容：
  - 用量是按 Cloudflare 当前公布的免费档估算的，没有实测，Cloudflare 可能调整。
  - 真正的约束是每次调用的 CPU（10 ms）、每次 50 个外部子请求，以及 Durable Object 每天 10 万行写入和 10 万次请求，而不是每天的请求数。
  - 超出免费额度后，Cloudflare 停止服务，监察停到额度重置（每天 00:00 UTC，香港时间 08:00）。已经在收件箱里的命中不会丢。
  - 是否订阅 Cloudflare 付费版由用户自己决定；也可以降低频率、减少监察。
- **Bot 不提订阅。** Bot 不主动建议订阅。用户问起时，如实说明可选项。
- **估算方法。** 预计用量由纯函数 `projectWatchUsage(configs, catalog)` 从配置和日历算出，每天的检查次数和行写入是确定的。超过任一免费额度的 80% 时，确认卡给出警告。Worker 的 `/v1/status` 报告当天的实际计数，档案里显示今日用量占免费额度的比例。
- **不做压测**（Owner 2026-12-04）。单次检查的 CPU 取决于源的响应大小，所以由 `maxBytes` 和每次 40 个检查来限制，不另作承诺。

**D11. 没有本地轮询。** 监察只在用户的 Worker 里检查。SDK 里没有在设备上检查监察条件的代码路径，也没有「运行位置：本机」这个选项。方案文档里档案页的「运行位置（Cloudflare 或本机）」改为不显示运行位置。

**D12. 版本、spec 与发布。**

- **spec 先改。** `docs/spec.md` 第 990 行「No SDK runtime component interprets recurring schedules」改为：K4、daemon 和嵌入式服务器仍不解释周期日程；`@byok-sdk/watch-worker` 在用户的 Worker 里解释监察的检查日历，规则来自本 ADR。同时新增「K8 watches」一节。
- **同一个 train 发布。**
  - protocol：配置、条件、`checkWatchConfig`、目录类型、draft schema 生成、`projectWatchUsage`。
  - bot-collaboration：`Watch`、`WatchHit`、`origin` 和 `source` 的 `watch` 值、`watch` Turn 的片段、ContextPack 一节、Host API `recordWatchHits`。
  - 新包 watch-worker。
- **账本格式。** K8 账本格式在阶段 5 加一，沿用 ADR-057 D9 的规则：不写迁移器，旧格式拒绝打开。
- `check:api-surface`、`check:version-authority` 和升级清单检查都要通过。

**D13. 下游限制，以及下游怎么在限制内做同样的事。**

- **命中只经 `recordWatchHits` 进入 K8。** 它读的是 Host 自己绑定的收件箱。
  - 保护的不变量：一个绑定的命中只有一个账本、一个去重键，状态只有一个权威。
  - 下游要接入自己系统里已经算好的事件，就提一个新的 ADR，给出它的 `WatchHit` 形状和去重键，用同一个入口；不要绕过 K8 自己起 Turn。
- **Host 进程不持有 Cloudflare token、admin key 和数据密钥。**
  - 保护的不变量：Host 或模型被攻破时，拿不到能改用户 Cloudflare 账号或数据源的凭据。
  - 下游按 ADR-058 运行 custody 角色进程，Host 只拿不含密钥的回执；inbox key 由 Host 自己生成，只把哈希交给角色。
- **`watch` Turn 只能回复和提问。**
  - 保护的不变量：外部数据不能直接驱动效应动作。
  - 下游想要「命中后自动做某事」，就让 Bot 在命中 Turn 里用 ask_user 提出，由 owner 回答后的 Turn 去做。
- **AiphaBee。**
  - Local Agent 是 Host，按 D6 出站读收件箱。AiphaBee 的 spec 要先改：Bot 对话一节加上监察线程，Local Agent 一节写明它持有 inbox key。
  - 数据源和既有提醒的重叠留给 AiphaBee 决定，见 §6 第 4 点。

**D14. 连接在总设置，Bot 设置里只有开关。（[#2776](https://github.com/Ancienttwo/byok-sdk/issues/2776)；Owner 2026-12-05：「cloudflare 连接应该在总 setting，而不是在 bot profile；profile 应该是开启或关闭 connector 的选项」，随后改为「那不应该在 Profile 里设置，应该在 bot settings 里吧？放右侧，我觉得太密集」。）**

- **连接一次，全设备共用。** Cloudflare 连接、Editor token、数据密钥、用量和所有 Bot 的监察列表都在「设置 › 连接器 › Cloudflare」。每条监察标出它属于哪个 Bot。右侧面板的 Bot 资料不显示连接卡、监察列表，也不显示开关。
- **每个 Bot 一个开关。** Bot 设置（编辑 Bot › 工具 › 连接器）里，每个已连接的连接器是一个开关；没连接的只显示「未连接」和去设置的按钮。开关和工具集勾选一样是草稿，按保存时先存 Bot、再发 `bot.setConnector`，所以新建 Bot 也能在创建时打开。新 Bot 默认关闭。连接没建立时，Host 拒绝打开开关（`connector_not_connected`）；关闭总是允许。
- **唯一事实来源。** 开关只存在 Host store 的 `bot_connectors` 表里（store 格式加一，不写迁移器）。K8 不另存一份：`WatchFacts.bots` 每次同步时从 store 读出开着的 Bot。
- **关着的 Bot 看到的是一个没有监察的 Host。** 不在 `bots` 里的 Bot：没有监察指引，ContextPack 没有 `watches` 一节，没有 `watch_*` 分支，也没有 Host 在 `WatchOptions.hostBranches` 里声明的分支（桌面是 `cloudflare_put_secret`）。开关在 Turn 冻结后才关掉时，该 Turn 提出的 `watch_*` 记为被拒动作 `watch_not_enabled`。
- **已有监察不受开关影响。** 关掉开关不暂停、不移除这个 Bot 已有的监察，命中 Turn（D7）照常在它的常驻线程里运行，因为命中 Turn 本来就只能回复和提问。要停，就在设置里暂停或移除；Bot 设置的开关下会说明「已有 N 个监察仍会报告」。这样关开关不会悄悄改动用户 Worker 里的东西。

## 2a. 原则核对（唯一事实来源、禁止兼容、第一性原理）

**唯一事实来源。**

- 监察配置的权威是 K8 账本；Worker 里是可重写的副本（D1、D5）。
- 「何时检查」只在 Worker 里决定；K4 不存日历（D1）。
- 配置只有一个校验函数 `checkWatchConfig`，Host、Worker 和 outcome 应用共用；draft schema 从同一个模块生成（D3、D9）。
- 时区、交易日和假日只在数据源目录里（D3、D4）。
- 命中只经收件箱一条路进入，按 `(bindingId, generation, seq)` 去重（D6）。
- 线程状态仍只由 `threadStatus` 算，最后检查时间是传入的 facts，不存储（D7）。
- 怎么写监察只在 `confirmable_action` 分支的系统提示里写一处，不另有技能包（D9）。

**删掉的兼容路径和第二路径。**

| 原设计 | 为什么删 | 现在 |
|---|---|---|
| 没连 Cloudflare 时本地轮询（`runsOn: "host"`） | 第二个执行位置，两套检查逻辑 | 删除（Owner 已定）。改提普通定时 routine（D11） |
| 桌面拉取、云端 webhook 两种送达 | 两条送达路径；云端没有消费者 | 只有出站读收件箱，H 在 v1 不支持（D6） |
| 每分钟或最短间隔的 cron 调度 | 空闲也调用，占 cron 名额 | DO alarm 定到下一次到期（D4） |
| `event` 种类和 `matches` 文本条件 | 外部文本驱动 Bot；与 IM 适配器重复 | v1 不做，不留字段（D2） |
| Bot 工具 `routines_*` 加技能包 | 教法和合约两处来源；只在 Pi 生效 | 确认卡加 ContextPack，教法进系统提示（D9） |
| 按小时的运行上限 | 已有上限足够，再加是第二套计数 | 不加（D8） |
| DO 状态迁移 | 配置权威在 Host，DO 可以重建 | 升级时重写，不迁移（D5） |
| 走势图 | 每次检查都要多写历史行 | v1 只显示最新值和最后检查时间 |

**第一性原理。**

- 用户要的是：某个数字到了某个条件时告诉我，平时不花模型 token。
- 最小必要的部分只有四样：
  - 一个不需要设备在线的地方去取数、比较；
  - 一个设备在线后能可靠取回结果的收件箱；
  - 一个只读数据、不能动手的 Turn；
  - owner 对每次外部写入的确认。
- 其他都不是这个需求必需的：webhook、cron、Bot 工具、技能包、本地回退、按小时限流。

## 3. 不采用的方案

- **命中作为 K4 occurrence。** 给 K4 加「外部注入的 occurrence」，命中就能复用 routine 的执行路径。但 occurrence 的身份是时刻 `t`，K4 还要为它存一份日历定义，「何时检查」就有了两个权威。还要改 K4 和 server 包，范围更大。
- **云端 webhook 到下游服务（例如 AiphaBee worker），再由设备 claim。** AiphaBee 的 worker 要接受来自用户账号的入站请求，就成了一条外部输入进 Bot 对话的新通道。设备 claim 之后还是在设备上跑，延迟和出站读一样。还要做验签、重放、轮换。
- **Cloudflare Tunnel 到本机。** 绕过 loopback 的「不是认证」，稳定域名还要用户自有域名（council 四席都反对）。
- **只靠 WebSocket 推命中内容。** 送达和补送就成了两条路径；门铃加收件箱读取只有一条数据路径。
- **Bot 工具加 `cloudflare-watch-routines` 技能包。** 工具名、Pi-only 的 `requiredSkills`、桌面库不装 pack，三处都过不去；确认权也会落在模型的措辞上。
- **KV 存状态。** 免费档每天 1,000 次写，不够。

## 4. 后果与验收

- **好处。** 平时不花模型 token；设备关机时照常检查；Host 不碰账号级凭据；命中不能驱动效应动作；所有 runtime 都能用。
- **代价。**
  - 设备不在线时，命中不会出现在任何界面上，包括 AiphaBee Web；设备上线后补送。
  - 模板升级会重置连续计数和冷却。
  - v1 不支持 Topology H，也不支持事件推送。
- **阶段 5 的验收用例（替换 #2707 的 G5）：**
  - Host 进程和模型的输入里没有 Cloudflare token、admin key 和数据密钥；inbox key 调 admin 接口被拒。
  - `watch` Turn 的 outcome schema 只有 `ask_user`、回复和 `status_note`；其中含任何效应动作的 outcome 被拒。
  - ack 丢失后重读，账本里没有重复的 `WatchHit` 和 Turn。
  - 设备离线期间产生的命中在上线后全部送达。到 16 条时 Watch 显示 `inbox_full` 并停止检查，ack 后恢复。
  - 轮换 inbox key 后旧 key 立即被拒，Host 用新 key 重连。
  - digest 不一致时只调用 `/v1/status` 和 `watch-inbox.v1` 的两个接口，Watch 改动和试跑被拒。旧代封存、读空并 ack 之后才切代；升级后新命中的 `seq` 从 1 开始也不会被当成重复；所有未移除的 Watch 按账本版本恢复。
  - 交接：最后一次空读附近、由在途检查写入的命中只送达一次，切代在它 ack 之前被拒；部署中断（上传没生效，或生效但回执丢失）后解封或重试，每条命中都只送达一次；没封存或没读空的旧代不删任何命中。
  - 密钥缺失时不试跑，`watch_secret_missing` 出现在同一线程的下一个 Turn。
  - 交易日历：时段外、周末、假日不检查；假日表过期报 `calendar_expired`；日频源每天只查一次。
  - 条件向量：边沿触发、`crosses` 需先在另一侧、`sustain`、`cooldown`、`pctMove` 的 `day` 基准。规则附 fixture，和现有的 `*-vectors.test-support.ts` 一样。
  - 试跑失败不建卡，原因出现在同一线程的下一个 Turn；第 9 个 Watch 被拒。
  - H Host 连接时以 `watch_topology_unsupported` 拒绝。

## 5. 和改版方案、技能草稿的差异

| 方案或草稿里的写法 | 本 ADR |
|---|---|
| 「命中后用 webhook 唤醒 Bot」 | 出站读收件箱，没有 webhook（D6） |
| 「总 cron 取最短监察间隔」 | DO alarm，不用 cron（D4） |
| 档案显示「运行位置（Cloudflare 或本机）」、小走势图 | 不显示运行位置；v1 没有走势图（D11、§2a） |
| `event` 种类、`matches` 条件 | v1 没有（D2） |
| Host 工具 `routines.*` 和技能包 | 确认卡加 ContextPack（D9） |
| 「部署前在 Worker 试跑」 | 连接时就已部署，建卡时试跑（D9） |

## 6. Owner 裁定（2026-12-04）

1. **不设云端 webhook，v1 不支持 Topology H。（Owner 2026-12-04 已确认：「取消 webhook，只出站读」。）** 理由见 D6：Turn 只在设备上执行，云端没有消费者；AiphaBee 的 Local Agent 和桌面一样出站读收件箱。#2707 目标里「Cloud Hosts receive a signed webhook」随之删除，G5 改为 §4 的用例。
2. **用 DO alarm，不用 cron。（已确认，按建议。）** 符合「频率按源、不比需要的更频繁」的原意，而且空闲时零调用、不占 cron 名额。
3. **技能包退役。（已确认，按建议。）** 教法写进 `confirmable_action` 分支的系统提示，Bot 不需要任何工具。
4. **AiphaBee 的重叠由 AiphaBee 决定，在 [aiphabee#2463](https://github.com/Ancienttwo/aiphabee/issues/2463)（aiphabee#2461 的后续）里定。（已确认，按建议。）**
   - **数据源从哪来。** AiphaBee 的港股 hosted 数据只经设备鉴权的 `/local/*` 路由给宿主，runtime 拿不到账户 API Key，也不为此新增渠道（`aiphabee/docs/spec.md:140`）。用户账号里的 Worker 取 AiphaBee 数据，就是一个新的数据权利渠道。也可以像 9.12 的 v1 模板那样只用公开来源。
   - **和既有提醒的关系。** AiphaBee 已经有两套提醒：云端每日站内提醒（`technical_cross`、`risk_flag_new`，`packages/watchlist-runtime/src/index.ts:23-25`），以及 Local Agent 的本机提醒规则和「后台变化检测」（`aiphabee/docs/spec.md:129,134`）。Bot 监察不应重复计算同一个条件。要定的是：Bot 监察取代哪一套，或者只覆盖哪类条件。
