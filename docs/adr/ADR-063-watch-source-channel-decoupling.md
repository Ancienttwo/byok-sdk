---
schemaVersion: archcontext.adr/v1
title: WatchSource 数值载荷契约与 Worker 推/拉入站通道正交解耦：统一 WatchHit 收件箱、保持 watch-inbox.v1 出站拉取与零兼容切代
status: proposed
appliesTo:
  - sdk-root
---

# ADR-063：`WatchSource` 数值载荷契约与 Worker 推/拉通道解耦

> **来源与追踪**：[#2721](https://github.com/Ancienttwo/byok-sdk/issues/2721)（`adr: event triggers — numeric pushes from connected systems`，由 ADR-059 D2 延后），承接 [#2710](https://github.com/Ancienttwo/byok-sdk/issues/2710)（[#2719](https://github.com/Ancienttwo/byok-sdk/pull/2719)）与总 issue [#2707](https://github.com/Ancienttwo/byok-sdk/issues/2707)。
> **承接**：[ADR-057](./ADR-057-bot-threads.md)（线程、`threadStatus`、D8 routine 时间点模型不变、D9 无迁移器原则）；[ADR-058](./ADR-058-external-effect-tools.md)（`byok-cloudflare-custody` 独立进程持有全部账号与源密钥、`confirmable_action` 两段确认、Host 不碰密钥）；[ADR-059](./ADR-059-watch-triggers.md)（数值型监察、用户 Cloudflare Worker + `WatchHub` SQLite DO、固定 `watch-inbox.v1` 出站拉取、命中 Turn 仅可回复与提问、外部自由文本禁令）。
> **状态说明**：`proposed`（待 Owner 书面签核 §6 的 O1–O7 后方可进入运行时实现、协议改版与 `docs/spec.md` 更新）。ADR-059 D2 刻意没有为 `event` 预留 `kind` 字段；本 ADR 是一次干净的单权威架构切代，**不保留任何稳态 v1 兼容字段、别名或双轨解析器**。文中全部现状引用均基于当前仓库 `main` 基线并标注 `file:line`。

## 1. 背景与当前耦合

ADR-059 落地了 v1 数值型监察（`do_alarm_pull` 单路径），其前提是所有数据源都由用户 Worker 按交易日历主动发起 HTTPS GET 拉取。[#2721](https://github.com/Ancienttwo/byok-sdk/issues/2721) 提出接入用户已连接供应商的**数值型主动推送**（例如行情供应商的价格/指标告警 webhook），并将其纳入与 ADR-059 相同的 `WatchHit` 收件箱与 K8 账本。

在当前代码中，**数据源的数值载荷语义**与**HTTP 定时拉取通道**紧耦合在同一组类型与构造器里，无法正交容纳供应商入站推送：

1. **协议目录与配置写死了拉取调度字段（`packages/protocol/src/watch.ts`）**：
   - `WatchSourceDescriptor`（`packages/protocol/src/watch.ts:151-166`）把数值源元数据（`id`、`label`、`unit`、封闭 `params`、`secrets`、`maxBytes`）与拉取调度字段（`cadence: WatchCadence` `:158`、`calendar: WatchSourceCalendar` `:159`、`release?: string` `:161`）平铺在同一接口中。
   - `checkWatchCatalog`（`packages/protocol/src/watch.ts:211-283`）通过 `onlyKeys`（`:217`）强制每个源声明 `cadence`（`:244-245`）、日频 `release`（`:246-247`）与 `calendar`（`:253-280`）。
   - `WatchConfig`（`packages/protocol/src/watch.ts:115-124`）强制携带拉取频率 `every: WatchEvery`（`:119`）与时段 `window: 'source' | WatchLocalWindow`（`:121`）；`checkWatchConfig`（`:333-400`，`onlyKeys` 见 `:337`，`every`/`window` 校验见 `:360-380`）、`watchConfigSchema`（`:603-634`）与 `projectWatchUsage`（`:543-570`）均假设每个 Watch 都按 `cadence`/`calendar` 周期轮询。
2. **Worker 源对象把目录描述符与拉取函数绑定为一体（`packages/watch-worker/src/` 与 `examples/desktop-bot-app/`）**：
   - `WatchSource`（`packages/watch-worker/src/worker/source.ts:29-32`）只暴露 `{ descriptor, read(params, io) }`；`WatchSourceIo`（`:11-21`）只提供出站 `fetch`、单源 `secret(name)`、`signal`、`now` 与 `maxBytes`；`readWatchSource`（`:59-99`）按 `WATCH_SOURCE_TIMEOUT_MS = 5_000`（`:45`）执行单次拉取并校验有限数值与 epoch ms `asOf`（`:88-90`）。
   - `jsonNumberSource`（`packages/watch-worker/src/worker/source.ts:187-247`）把 `WatchSourceDescriptor` 与拉取专用的 `JsonNumberSourceSpec`（`:105-121`：`url`、`pointer`、`asOfPointer`、`asOfUnit`、`secretHeader`）在一次调用中焊死。下游模板（`examples/desktop-bot-app/src/watch/sources.ts:25-43` 的 `fxRate`、`:46-52` 的 `WATCH_SOURCES` / `WATCH_CATALOG` / `WATCH_SOURCE_SECRETS`，以及 `examples/desktop-bot-app/src/watch/template.ts:5-10`）因此只能声明拉取源。
   - 相反，条件状态机 `stepCondition` / `predicate`（`packages/watch-worker/src/worker/condition.ts:59-108`）本身完全不依赖 HTTP 拉取，却仅放在 `watch-worker` 的内部模块中。
3. **Worker 路由、鉴权与 `WatchHub` 入站路径只覆盖拉取（`packages/watch-worker/src/worker/`）**：
   - 路由表 `routes.ts` 只有两类密钥 `WatchKeyClass = 'inbox' | 'admin'`（`packages/watch-worker/src/worker/routes.ts:14`）和 7 条固定路由 + `/v1/watches/:id`（`:20-42`），没有供应商入站推送路由。
   - Worker 入口 `createWatchRuntime`（`packages/watch-worker/src/worker/worker.ts:37-86`）对所有请求一律用 `bearerMatches` 验证 `inboxKeyHash` 或 `adminKeyHash`（`:77-78`，哈希定义见 `packages/watch-worker/src/env.ts:25-30`，恒时比对见 `packages/watch-worker/src/worker/http.ts:77-97`）；`POST /v1/dry-run`（`worker.ts:43-63`）无条件调用 `readWatchSource`（`:52`）做实时拉取。
   - `WatchHub`（`packages/watch-worker/src/worker/hub.ts`）的 DO SQLite 仅有 `watches`、`inbox`、`meta` 三张表（`:75-80`），没有入站事件去重表；`#runAlarm`（`:158-211`）是目前唯一调用 `stepCondition`（`:191`）、向 `inbox` 写入命中（`:198-199`）并触发门铃 `#ring`（`:210`）的入口；`#seal`（`:382-392`）与 `#resume`（`:400-409`）也只封存 DO alarm。
4. **必须原样保留的下游不变量**：
   - `watch-inbox.v1` 线协议（`WATCH_INBOX_PROTOCOL = 1`，`packages/protocol/src/watch.ts:30`；`WATCH_ROUTES` `:662-674`；`WatchInboxHit` `:686-696`；`parseWatchInboxPage` `:814-831`；`parseWatchStatus` `:868-880`）与 Host 出站拉取读者（`packages/watch-worker/src/inbox.ts:1-100`）已锁定桌面端零入站端口（`docs/spec.md:36-58` 写明 `listenLoopback` 不是认证）。
   - 命中唯一入口是 K8 `recordWatchHits`（`packages/bot-collaboration/src/rules/watches.ts:319-341`），按 `(bindingId, generation, seq)` 计算 `watchHitId`（`:104,332`）去重；`watchRequest`（`:292-305`）只拼入已确认配置、目录标签/单位与有限数字/时间戳；`outcomeSchema`（`packages/bot-collaboration/src/rules/schema.ts:313-314,335`）把 `turn.source === 'watch'` 锁定为只能回复、`ask_user` 与 `status_note`。
   - 凭据隔离由 `byok-cloudflare-custody` 保证：`putWatchSecret`（`packages/watch-worker/src/custody.ts:293-304`）直接把非 `BYOK_WATCH_` 前缀的源密钥写入 Worker（前缀校验由 `isWatchSecretName` 统一强制，`packages/protocol/src/watch.ts:54-59`），Host 内存与模型永不接触任何源密钥。

**第一性原理结论**：拉取（`do_alarm_pull`）与签名推送（`signed_vendor_push`）不是两种不同的「监察产品类型」（不是 `numeric` vs `event`），而是**同一种数值时间序列进入用户 Worker 的两种入站传输通道**。只要把「数值载荷与条件契约」和「Worker 入站通道」拆成正交两层，拉与推就能在 `WatchHub` 内部汇聚到完全相同的条件状态机、`inbox` 表和门铃，Host 与 K8 的出站拉取协议保持零改动。

## 2. 决定：正交双层架构

```
                  ┌──────────────────────────────────────────────────────────┐
                  │ Layer 1: WatchSource 数值载荷契约 (@byok-sdk/protocol)    │
                  │ id, label, unit, tz, params(closed), secrets, channel    │
                  │ finite value + asOf + 7-op condition + dedupe key rule   │
                  └───────────────────────────┬──────────────────────────────┘
                                              │
                ┌─────────────────────────────┴─────────────────────────────┐
                ▼                                                           ▼
┌────────────────────────────────────┐                       ┌────────────────────────────────────┐
│ Layer 2a: do_alarm_pull            │                       │ Layer 2b: signed_vendor_push       │
│ WatchHub DO alarm (cadence/cal)    │                       │ POST /v1/push/<sourceId> (Edge)    │
│ Outbound HTTPS GET + JSON Pointer  │                       │ WebCrypto sig + skew + maxBytes    │
│ Slot identity: (watch,ver,slot)    │                       │ push_dedupe (DO SQLite, bounded)   │
└─────────────────┬──────────────────┘                       └─────────────────┬──────────────────┘
                  └───────────────────────────┬────────────────────────────────┘
                                              ▼
                  ┌──────────────────────────────────────────────────────────┐
                  │ WatchHub DO: stepCondition() → inbox (seq) → #ring()     │
                  └───────────────────────────┬──────────────────────────────┘
                                              │ watch-inbox.v1 (unchanged outbound pull)
                                              ▼
                  ┌──────────────────────────────────────────────────────────┐
                  │ Host WatchInboxReader → K8 recordWatchHits() → watch Turn│
                  │ Identity: (bindingId, generation, seq); reply + ask_user │
                  └──────────────────────────────────────────────────────────┘
```

### D1. 第一层：`WatchSource` 数值载荷契约（`@byok-sdk/protocol/watch` 单一权威）

`@byok-sdk/protocol/watch`（保持无 Zod、无 Node 内置模块，供 Host 与 Cloudflare Worker 共同打包）成为数值载荷契约、条件语义与配置校验的**唯一权威**：

1. **目录描述符 `WatchSourceDescriptor`（替代 v1 耦合结构）**：
   - **通道无关的数值源身份**：
     - `id: string`（匹配 `/^[A-Za-z0-9_-]{1,64}$/`，`watch.ts:52`）
     - `label: string`（1–80 码位，无控制字符）
     - `unit: string`（0–16 码位）
     - `tz: string`（合法 IANA 时区，提升为顶层唯一时区来源，供 `watchTime` 与 `pctMove`/`day` 共用；`WatchSourceCalendar` 不再重复存 `tz`）
     - `params: Readonly<Record<string, WatchParamSpec>>`（封闭参数 schema：仅 `string` 限长/可选 `enum` 或安全整数 `minimum..maximum`，至多 8 个，全部必填、拒绝未知键）
     - `secrets: readonly string[]`（至多 4 个，均通过 `isWatchSecretName` 且禁止 `BYOK_WATCH_` 前缀；拉取源声明 API 密钥名，推送源声明验签密钥名）
     - `maxBytes?: number`（响应或入站正文上限，默认 `65_536`，硬顶 `262_144`）
   - **正交通道声明 `channel: WatchChannelDescriptor`**（封闭判别联合，**不留 `kind` 字段，不保留顶层 `cadence`/`calendar`/`release`**）：
     - **拉取通道**：
       ```ts
       {
         readonly mode: 'do_alarm_pull';
         readonly cadence: WatchCadence;       // WatchInterval | 'daily'
         readonly calendar: WatchSourceCalendar; // days, sessions, holidays? (tz 在顶层)
         readonly release?: string;            // 仅 cadence === 'daily' 时必填
       }
       ```
     - **签名推送通道**：
       ```ts
       {
         readonly mode: 'signed_vendor_push';
         readonly vendor: string;              // 1..32 ASCII 标识，用于 UI 与错误定位，不参与自由文本拼接
         readonly eventIdStrategy: 'vendor_event_id' | 'canonical_payload_hash';
         readonly replayWindowSec: number;     // 整数 [60, 3600]，默认建议 300
         readonly maxClockSkewSec: number;     // 整数 [5, 300]，默认建议 60
         readonly signingSecrets: {
           readonly current: string;           // 必须在 descriptor.secrets 中声明
           readonly previous?: string;         // 可选，密钥轮换双槽，若存在必须在 descriptor.secrets 中声明
         };
       }
       ```
2. **配置 `WatchConfig`（按通道精确建模，零死字段）**：
   - 共用字段：`title`（≤ 80 码位）、`source: { id, params }`、`condition: WatchCondition`、`sustain`（1–10）、`cooldown`（`15m`–`7d`）。
   - `do_alarm_pull` 源对应的配置必须包含 `every: WatchEvery` 与 `window: 'source' | WatchLocalWindow`（校验规则与 ADR-059 D3 完全一致）。
   - `signed_vendor_push` 源对应的配置**禁止携带 `every` 与 `window`**（由 `checkWatchConfig` 的严格键集合拒收，防止出现「推送 Watch 填了假轮询间隔」的兼容谎言；`watchConfigSchema` 为每个源生成精确的 draft schema 分支）。
3. **数值提取与有限数契约**：
   - 两条通道产出的规范读数统一为 `WatchSourceReading = { readonly value: number; readonly asOf: number }`。
   - `value` 必须满足 `typeof value === 'number' && Number.isFinite(value)`；拒绝字符串隐式强转、`NaN`、`Infinity`、`null` 或缺失字段（一律 `source_not_number`）。
   - **`asOf` 数据时间规则**：
     - `do_alarm_pull`：由源声明的 `asOfPointer`（`ms` / `s` / `iso`）提取并校验为正安全整数 epoch ms；未声明 `asOfPointer` 时取 Worker 检查时刻 `checkedAt`。
     - `signed_vendor_push`：必须取自**已验签**的供应商报文时间或已验签的时间戳头，校验为正安全整数 epoch ms，且必须落在 `[receivedAt - replayWindowSec * 1000, receivedAt + maxClockSkewSec * 1000]` 窗口内；缺失、格式非法或越界一律失败关闭，绝不用本地 `Date.now()` 伪造签名时间。
   - **文本丢弃边界**：载荷提取器只产出 `{ params, value, asOf, vendorEventId? }`，报文中任何其他字段（标题、摘要、公告、正文、URL、自定义消息）必须在解析步直接丢弃，不进入任何数据结构。
4. **条件求值（单一纯状态机）**：
   - 将 `packages/watch-worker/src/worker/condition.ts` 的纯状态机（`lt`、`lte`、`gt`、`gte`、`crosses`、`changes`、`pctMove`，含 `sustain`、`rearmStreak`、`cooldownUntil`、`dayBase`）纳入单一协议/共享纯逻辑权威，拉取与推送跑完全相同的 `stepCondition` 与黄金向量夹具（`condition-vectors.test-support.ts`）。
   - `pctMove` 的 `day` 基准统一使用顶层 `descriptor.tz` 计算 `watchLocalDate(descriptor, receivedAt)`。
5. **确定性去重键规则（严格区分「入站求值身份」与「账本送达身份」）**：
   - **拉取通道（`do_alarm_pull`）**：单次求值身份是 `(watchId, version, scheduledSlotAt)`。`WatchHub` 单线程 DO alarm 在同一 `transactionSync` 中推进 `next_check_at` 并写入 `inbox`，单次调用不重试，天然幂等，无需额外去重表。
   - **推送通道（`signed_vendor_push`）**：供应商 webhook 为至少一次送达（网络超时/5xx 必然重试）。重复事件**必须在进入 `stepCondition` 之前拦截**，否则重试会重复累加 `streak`（破坏 `sustain >= 2`）、覆写 `last`（破坏 `changes`/`pctMove`）或重复写入 `inbox`。
     - **确定性 Push Dedupe Key**：
       ```
       dedupeKey = sha256_hex("watch-push-v1\0" + sourceId + "\0" + eventToken)
       ```
       其中 `eventToken` 严格按源在目录中静态声明的 `eventIdStrategy` 二选一（**禁止运行时兜底回退**）：
       - `vendor_event_id`：`eventToken = "id:" + vendorEventId`，其中 `vendorEventId` 取自已验签的供应商事件/投递 ID（校验为 1–128 字节可见 ASCII `[\x21-\x7e]`；缺失直接 `400 bad_request` 拒收）。
       - `canonical_payload_hash`（仅用于不提供稳定事件 ID 的供应商契约）：`eventToken = "hash:" + sha256_hex(canonicalJson({ params, value, asOf }))`，基于已提取的规范数值元组（键按字典序、无空白抖动、不含未签名头）计算。
     - **DO SQLite 有界重放窗口表 `push_dedupe`**：
       ```sql
       CREATE TABLE IF NOT EXISTS push_dedupe (
         dedupe_key TEXT PRIMARY KEY,
         expires_at INTEGER NOT NULL
       ) WITHOUT ROWID
       ```
       - 纯拉取 Hub 不写此表（0 额外行写）。
       - 每次签名推送在进入 `stepCondition` 前，于同一 `transactionSync` 内检查 `SELECT expires_at FROM push_dedupe WHERE dedupe_key = ?`：若存在且 `expires_at > receivedAt`，直接返回 `200 OK { accepted: true, duplicate: true }`（让供应商停止重试），**不调用 `stepCondition`、不写 `watches`/`inbox`/`meta`（0 行写）**。
       - 新事件插入 `(dedupe_key, receivedAt + replayWindowSec * 1000)`，并与 `stepCondition`、`watches` 更新、`inbox` 插入同事务提交。
       - 每次新写入前做有界惰性清理（`DELETE FROM push_dedupe WHERE expires_at <= ? LIMIT 64`，单次调用行写有上界）；表上限为 `WATCH_PUSH_DEDUPE_MAX = 2048` 行，清理过期行后仍满则以 `503 push_dedupe_full` 失败关闭，**绝不驱逐未过期的防重放记录**。
   - **映射至收件箱与 K8 账本身份（零变更）**：通过去重并触发条件后，命中在 `WatchHub` 内获得单调递增的 `seq`（来自 `meta.last_seq`），写入标准 `inbox` 表。出站后其身份仍是 `(bindingId, generation, seq)` → `watchHitId(bindingId, generation, seq)`（`packages/bot-collaboration/src/rules/watches.ts:104,332`）。

### D2. 第二层：Worker 入站通道（`@byok-sdk/watch-worker`）

`@byok-sdk/watch-worker` 把 `WatchSource` 拆成**「Layer 1 描述符 + Layer 2 通道绑定」**的组合：

```ts
export type WatchSourceBinding =
  | {
      readonly descriptor: WatchSourceDescriptor & { readonly channel: { readonly mode: 'do_alarm_pull' } };
      readonly pull: WatchPullChannel;
    }
  | {
      readonly descriptor: WatchSourceDescriptor & { readonly channel: { readonly mode: 'signed_vendor_push' } };
      readonly push: WatchPushChannel;
    };
```

1. **`do_alarm_pull` 通道（重构既有拉取路径）**：
   - `jsonNumberPullChannel(spec)`（替代耦合的 `jsonNumberSource(descriptor, spec)`）只表达 HTTPS GET 拉取与 JSON Pointer 提取，在构造期校验 `spec.url` 占位符与 `descriptor.params` 一一对应、origin 无占位符、仅 `https:`、`redirect: 'manual'`、`secretHeader.secret` 属于 `descriptor.secrets`（保留 `packages/watch-worker/src/worker/source.ts:187-247` 全部安全检查）。
   - `WatchHub.#runAlarm` 仅调度 `channel.mode === 'do_alarm_pull'` 且 `next_check_at IS NOT NULL` 的活跃行；推送型 Watch 的 `next_check_at` 恒为 `NULL`，不触发 DO alarm。
2. **`signed_vendor_push` 通道（新增 Worker 入站端点与边缘验签管线）**：
   - **固定路由与第三类鉴权**：`WATCH_ROUTES.push = '/v1/push'`，精确匹配 `POST /v1/push/<sourceId>`（`<sourceId>` 须匹配 `ID`）。`routes.ts` 扩展为 `WatchKeyClass = 'inbox' | 'admin' | 'vendor_push'`：
     - `inbox` Bearer 仍只放行原有 5 条 Host 路由；
     - `admin` Bearer 仍只放行 `putWatch` / `deleteWatch` / `seal` / `resume`；
     - `vendor_push` **只放行 `POST /v1/push/<sourceId>`**，绝不接受 `inbox` 或 `admin` Bearer，绝不依赖 URL 保密性作为认证。
   - **Worker 边缘失败关闭验证管线（在进入 `WatchHub` DO 之前完成，保护 DO 免费额度）**：
     1. 检查部署完整性（`readDeployment(env)`）→ 缺失报 `503 not_configured`。
     2. 校验方法为 `POST`（否则 `405`），按 `<sourceId>` 查表并验证 `descriptor.channel.mode === 'signed_vendor_push'` → 未知源或对拉取源发推送一律 `404 not_found`。
     3. 读取 `signingSecrets.current`（及可选 `previous`）对应的 Worker secret（只读取 `descriptor.secrets` 声明的名称）→ `current` 未写入则直接 `503 secret_missing`（失败关闭，绝不跳过验签）。
     4. 流式有界读取原始字节（先检 `Content-Length`，再流式累加，复用 `boundedText` 的截断逻辑），超过 `descriptor.maxBytes ?? 65_536` 立即中止流并返 `413 payload_too_large`。
     5. **供应商密码学验签与时间偏斜检查**（WebCrypto `crypto.subtle` HMAC-SHA256 或 Ed25519，恒时比对 `constantTimeEqual`）：
        - 校验供应商签名头与签名时间戳头存在且格式合法 → 缺失/畸形返 `401 unauthorized`；
        - 校验签名时间戳位于 `[now - replayWindowSec * 1000, now + maxClockSkewSec * 1000]` → 越界返 `401 timestamp_out_of_window`；
        - 在原始请求字节上校验签名（先验 `current`，若配置了 `previous` 且未命中再恒时验 `previous`）→ 不匹配返 `401 invalid_signature`。
     6. JSON 解析与 Layer 1 数值提取（`push.extract(document, verifiedTimestamp, descriptor)`）：
        - 非 JSON → `400 source_not_json`；
        - `params` 未通过 `descriptor.params` 封闭校验 → `400 watch_params_invalid`；
        - `value` 非有限数字或 `asOf` 非法/越出重放窗口 → `400 source_not_number`；
        - `eventIdStrategy === 'vendor_event_id'` 且缺少合法 `vendorEventId` → `400 bad_request`；
        - 计算确定性 `dedupeKey`，**剥离全部原始报文与其他字段**，仅把已验证的最小内部结构 `{ sourceId, params, value, asOf, dedupeKey, receivedAt }` 转发给当前代的 `WatchHub` DO（携带仅限内部转发校验的标记，外部不可伪造）。
     - **DO 额度保护效果**：任意未授权扫描、伪造签名、超时重放、超大包、非 JSON 或非数值推送都在无状态 Worker isolate 内拒绝，消耗 **0 次 DO 请求、0 次 DO 行写**。
   - **`WatchHub` DO 入站处理（`#ingestPush`）与换代封存协同（ADR-059 D5）**：
     - 校验 `#current(deployment.generation)`；退休代返回 `404`。
     - **封存期严格拒收**：当 `meta.sealed === 1` 时，`#ingestPush` 立即返回 `503 generation_sealed`（附 `Retry-After: 5`），**不写 `push_dedupe`、不写 `inbox`**。这保证了 ADR-059 D5 的换代不变量：旧代封存后 `latestSeq` 绝对终结、不会在读空期间混入新的推送命中；供应商按标准 webhook 重试机制在切代完成后重投至新代。
     - 单次 `transactionSync`：
       1. 查 `push_dedupe`（未过期即返 `200 { accepted: true, duplicate: true }`，0 行写）；
       2. 扫描 `watches`（上限 `WATCH_HUB_ROWS_MAX = 256`，无二级索引）找出 `state = 'active'` 且 `config.source.id === sourceId` 且规范 `config.source.params` 完全相等的 Watch（见 O7 扇出上限 `WATCH_PUSH_FANOUT_MAX = 32`）；
       3. 若无任何可评估的活跃 Watch（含 0 匹配或全部处于 `inbox_full`）：不写 `inbox`、不写 `push_dedupe`（当 `inbox_full` 时维持健康状态），返回 `200 { accepted: true, matched: 0 }`（避免为未订阅标的消耗 DO 行写，同时防止供应商重试风暴）；
       4. 否则惰性清理至多 64 条过期 `push_dedupe` 行，检查容量上限 `WATCH_PUSH_DEDUPE_MAX = 2048`（满则中止事务返 `503 push_dedupe_full`），写入 `(dedupeKey, receivedAt + replayWindowSec * 1000)`；
       5. 对每个匹配活跃 Watch 运行 `stepCondition(config, before, value, receivedAt, localDate)`；命中则 `lastSeq += 1` 写入 `inbox`；更新 `watches.run`（若待确认命中达到 `WATCH_INBOX_PER_WATCH = 16` 则标记 `health = 'inbox_full'`）；单次更新 `meta` 计数器。
     - 事务提交后，若有新命中，调用现有 `this.#ring({ latestSeq })`（`packages/watch-worker/src/worker/hub.ts:303-308`）按响门铃。
3. **凭据隔离（`byok-cloudflare-custody` 唯一持有）**：
   - 供应商 webhook 验签密钥与拉取源 API 密钥走完全相同的 ADR-058 D7 / ADR-059 D9 路径：Owner 仅在设置页的 custody 表单中输入密钥；`byok-cloudflare-custody` 进程通过 `putWatchSecret`（`packages/watch-worker/src/custody.ts:293-304`）把密钥写入用户 Worker；密钥名须通过 `isWatchSecretName` 校验且禁止 `BYOK_WATCH_` 前缀。
   - 验签密钥**永不进入 Host 进程内存、Host SQLite、K8 账本、ContextPack 或模型提示词**。Host 仅知道每个密钥的状态（`in_worker` | `in_custody` | `missing`）以及公开的 Worker 推送 URL（`https://byok-watch-<bindingId>.<subdomain>.workers.dev/v1/push/<sourceId>`），用于在设置界面展示给 Owner 粘贴到供应商控制台。

### D3. 统一 `WatchHit` 收件箱与不变的 Host 出站拉取（`watch-inbox.v1`）

- **统一收件箱行**：拉取与推送命中写入完全相同的 `inbox (seq, watch_id, version, checked_at, as_of, value, previous)` 表（`packages/watch-worker/src/worker/hub.ts:77`），不新增通道专用列，不把供应商原始字段带入收件箱。推送命中的 `checked_at` 记录 Worker 接收并评估该推送的 epoch ms，`as_of` 记录已验签的数据时间。
- **`watch-inbox.v1` 线协议零改动**：`WATCH_INBOX_PROTOCOL = 1`（`packages/protocol/src/watch.ts:30`）、`GET /v1/inbox`、`POST /v1/inbox/ack`、`GET /v1/status`、`GET /v1/doorbell` 以及换代接口 `POST /v1/generation/seal`、`/v1/generation/resume` 的请求/响应形状与 `parseWatch*` 校验器（`watch.ts:814-880`）**逐字节不变**。推送评估计入 `status.usage.checks`，其 DO 行写计入 `status.usage.rowWrites`，`status.usage.alarms` 保持仅计 DO alarm（见 O5）。
- **Host 出站拉取零改动**：`WatchInboxReader`（`packages/watch-worker/src/inbox.ts:93-100`）继续纯出站读取 `/v1/inbox` 与 WebSocket 门铃，桌面 Host **不开任何入站端口、不启用 Tunnel**（守住 `docs/spec.md:36-58`）；K8 `recordWatchHits`（`packages/bot-collaboration/src/rules/watches.ts:319-341`）的先提交后 ack、按 `(bindingId, generation, seq)` 去重以及离线 `inbox_full = 16` 补送机制全部原样生效。

### D4. 安全边界、红线与零兼容切代

1. **外部自由文本硬红线（继承 ADR-059 D2 与 AiphaBee 2026-10-28 禁令）**：
   - 任何外部自由文本（webhook 告警消息、新闻标题、邮件/帖子正文、自定义备注、URL）**严禁**进入 `WatchHit`、`inbox`、`watchRequest`（`packages/bot-collaboration/src/rules/watches.ts:292-305`）或任何 Turn 提示词。
   - `watchRequest` 只渲染 Owner 确认过的 `watch.config`（`title`、`condition`、`params`）、模板目录静态元数据（`label`、`unit`、`tz`）与有限数值/时间戳（`value`、`previous`、`asOf`、`checkedAt`）。
   - Slack、GitHub、邮件等 IM / 协作平台推送继续永久排除在外，由 Host IM 适配器（`docs/host-im-adapter.md`）作为唯一入口。
2. **命中 Turn 能力锁定**：
   - `turn.source === 'watch'` 的 outcome schema 维持 `packages/bot-collaboration/src/rules/schema.ts:313-314,335` 约束：**只能回复、`ask_user` 与 `status_note`**，不含 `delegate`、`confirmable_action`、`create_routine`、`open_thread`、`forward_to_thread`。外部推送数值永不能直接驱动效应动作。
3. **失败关闭矩阵与 Cloudflare 免费档预算边界**：
   - 缺失密钥、验签失败、时间戳越界、未知 `sourceId`、对拉取源发推送、正文超 `maxBytes`、非 JSON、参数越界、非有限数字、缺失必填 `vendorEventId`、旧代已封存、或 `push_dedupe` 满额，全部**失败关闭**，不写状态、不产命中、不发门铃。
   - **免费档 10 ms CPU / 10 万行写约束**：
     - 边缘校验用流式 `maxBytes`（默认 64 KiB、顶 256 KiB）与一次 WebCrypto 运算，保证单次推送在 10 ms CPU 内完成；
     - 单次有效推送的 DO SQLite 行写上界为 `1 (push_dedupe) + ≤64 (过期清理) + k (匹配 watches) + k (命中 inbox) + 1 (meta)`（其中 `k ≤ WATCH_PUSH_FANOUT_MAX = 32`）；
     - **用量透明披露（修订 ADR-059 D10）**：入站推送（无论合法或非法）均计入 Cloudflare 每日 100,000 次 Worker 请求免费额度，且无法像拉取一样按 `every`/`calendar` 静态推算每日请求数。`projectWatchUsage` 必须把推送 Watch 单独标示为「由外部供应商推送频率决定（不可静态预测，计入每日 10 万 Worker 请求额度）」，同时保留 `BOT_WATCH_MAX = 8`、`cooldown >= 15m` 与 `WATCH_INBOX_PER_WATCH = 16` 对下游模型 Turn 速率的上界保证（每 Bot 每小时仍至多 32 个命中 Turn）。
4. **零稳态 v1 兼容垫片与干净切代**：
   - **不引入 `kind: 'numeric' | 'event'` 双轨字段**；所有 Watch 都是数值型。
   - **不保留 v1 顶层 `cadence`/`calendar`/`release` 或 `WatchConfig` 顶层可选 `every`/`window` 的兼容别名或双形状解析器**。
   - 签核后的实现 PR 一次性完成切代：更新 `@byok-sdk/protocol/watch`、`@byok-sdk/watch-worker`、`@byok-sdk/bot-collaboration`、`examples/desktop-bot-app` 与 `docs/spec.md`；Worker 模板因 `templateDigest` 变化走 ADR-059 D5 封存切代；K8 账本格式按 ADR-057 D9 升一版且不写迁移器。

### D5. 原则核对与实施切片（待签核后执行）

- **唯一事实来源**：数值载荷与参数校验仅在 `@byok-sdk/protocol/watch`；条件状态机仅有一份实现；时区仅存顶层 `descriptor.tz`；推送防重放仅在 `WatchHub` DO `push_dedupe`；命中送达去重仅在 K8 `recordWatchHits` 的 `(bindingId, generation, seq)`；验签密钥仅在 `byok-cloudflare-custody` → Worker secret。
- **签核后计划切片**：
  1. **切片 1（`@byok-sdk/protocol/watch`）**：拆分 `WatchSourceDescriptor.channel`、`WatchConfig`（pull/push 判别）、顶层 `tz`、上移纯 `stepCondition`、更新 `checkWatchCatalog`/`checkWatchConfig`/`watchConfigSchema`/`projectWatchUsage` 与 `api-surface`、`docs/spec.md`。
  2. **切片 2（`@byok-sdk/watch-worker`）**：拆分 `WatchSourceBinding`（`jsonNumberPullChannel` + `WatchPushChannel` + WebCrypto HMAC-SHA256 验证原语）、扩展 `routes.ts` 第三类 `vendor_push`、边缘验签管线、`WatchHub` `push_dedupe` 表与 `#ingestPush`（含 `sealed` 拒收与重放/扇出测试）。
  3. **切片 3（`@byok-sdk/bot-collaboration` 与 `examples/desktop-bot-app`）**：适配无 `every`/`window` 的推送 Watch 卡片预览与 `ContextPack`、更新 `sources.ts` 迁移至解耦构造器、在 Settings › Cloudflare 展示推送源 URL 与验签密钥状态、升级 K8 格式版本并补齐端到端测试。

## 3. 对下游的约束

| 约束 | 保护的不变量 | 下游怎么在约束内做同一件事 |
|---|---|---|
| 所有 `WatchSource` 必须声明封闭 `params` 与有限数值提取契约，禁止把任何外部自由文本写入 `WatchHit`、`inbox` 或 `watchRequest` | 外部不可信文本无法注入 Bot 提示词或驱动设备端工具执行（ADR-059 D2、2026-10-28 红线） | 下游需要把外部文本消息（IM、工单、邮件、评论）接入 Bot 时，走 Host IM 适配器（`docs/host-im-adapter.md`），而不是 Watch 推送通道 |
| 供应商推送必须先在用户 Worker 边缘完成密码学验签与时间戳窗口校验，再转发至 `WatchHub` DO；禁止跳过验签、禁止依赖 URL 保密性、禁止向桌面 Host 开放入站端口 | 未授权互联网流量消耗 0 次 DO 请求/行写；桌面端维持零入站端口与 loopback 非认证边界（`docs/spec.md:36-58`） | 下游接入自定义行情或指标供应商时，实现 `WatchPushChannel` 验签器并在模板构建时注册到 `createWatchWorker`，由 Owner 在供应商后台配置 Worker 的 `https://.../v1/push/<sourceId>` 回调地址 |
| 供应商验签密钥只能通过 `byok-cloudflare-custody` 的 `putWatchSecret` 写入 Worker，且命名不得以 `BYOK_WATCH_` 开头；严禁流入 Host 内存、账本或模型 | Host 或模型受损时无法窃取供应商验签密钥伪造推送，也无法触碰模板系统密钥（ADR-058 D7） | 下游在 `descriptor.secrets` 与 `channel.signingSecrets` 声明密钥名，由 Settings 页面的 custody 表单收集并下发；密钥轮换时利用可选 `previous` 槽位平滑切换 |
| 推送去重必须在 `WatchHub` DO 进入 `stepCondition` 前通过确定性 `dedupeKey` 与有界 `push_dedupe` 表完成，禁止修改 `watch-inbox.v1` 线协议或在 K8 层做推送去重 | 供应商 webhook 重试不会污染 `sustain`/`previous`/`cooldown` 状态机，且 `watch-inbox.v1` 与 Host `WatchInboxReader` 零破坏 | 下游在 `WatchPushChannel` 中为稳定事件 ID 供应商声明 `vendor_event_id` 并提取签过名的事件 ID；无稳定 ID 时声明 `canonical_payload_hash` 使用规范数值元组哈希 |
| `WatchHub` 在 `meta.sealed === 1` 时必须以 `503 generation_sealed` 拒收推送且不写 `push_dedupe`/`inbox` | 模板升级换代期间旧代 `latestSeq` 严格冻结，保证换代不丢命中、不产生双代并发写（ADR-059 D5） | 供应商按标准 webhook 5xx 重试策略在切代完成后重投至新代；下游测试需覆盖封存期推送拒收与切代后重试送达 |
| 推送 Watch 仍必须通过 `stepCondition`、`cooldown >= 15m` 与 `WATCH_INBOX_PER_WATCH = 16`，命中 Turn 仅限回复与 `ask_user` | 每 Bot 模型调用速率与 DO 收件箱存储始终有界，外部推送无法直接触发效应动作（ADR-059 D7、D8） | 需要单次推送即提醒的下游把 `sustain` 设为 `1` 并设定适当阈值与 `cooldown`；命中后若需执行外部操作，由 Bot 通过 `ask_user` 请 Owner 确认后在 owner Turn 中执行 |
| 不得为兼容 v1 而在 `WatchSourceDescriptor` 或 `WatchConfig` 保留顶层可选 `cadence`/`every`/`window` 或新增 `kind` 字段 | 单一配置权威，杜绝「推送 Watch 带无效轮询周期」或「拉取源缺日历」的非法混合状态 | 下游模板升级时一次性把 `jsonNumberSource(desc, spec)` 迁移为 `do_alarm_pull` 通道绑定，并随新 `templateDigest` 走标准封存切代 |

## 4. 否决的备选方案

| 备选方案 | 否决理由 |
|---|---|
| **在 `WatchConfig` 新增 `kind: 'numeric' | 'event'` 分支** | 把「载荷类型」与「传输方式」混为一谈；`event` 名称会诱导后续塞入非数值自由文本载荷，且引入双套配置与校验权威 |
| **保留 v1 顶层 `cadence`/`calendar`/`every`/`window` 为可选字段以兼容旧配置** | 形成双权威与非法中间态（推送 Watch 带 `every`，或拉取 Watch 漏 `calendar`），违反零稳态兼容垫片原则 |
| **把供应商验签放进 `WatchHub` DO 内执行** | 互联网任意扫描或伪造请求都会唤起 DO，直接烧光用户每日 100,000 次 DO 请求免费额度；放在 Worker 边缘可在 0 DO 成本下拒收 |
| **供应商 webhook 直连桌面 Host 或经云端中继再推给桌面** | 桌面 `listenLoopback` 不是认证（`docs/spec.md:36-58`）；离线时设备不可达；与 ADR-059 D6「仅出站读收件箱」直接冲突 |
| **把 `dedupeKey` 塞进 `WatchInboxHit` 留给 Host K8 去重** | 破坏 `watch-inbox.v1` 固定线协议；更致命的是供应商重试会先在 DO 里二次驱动 `stepCondition`，导致 `sustain` 提前命中、`previous` 变成当前值（`changes`/`pctMove` 失效） |
| **使用 Cloudflare KV 或 Cache API 做推送重放去重** | KV 免费档每天仅 1,000 次写入，远不足以支撑推送去重；Cache API 跨节点非强一致，无法阻止并发重试双写 |
| **允许推送携带供应商告警短文本写入 `WatchHit.note` 并展示给模型** | 直接重开 AiphaBee 于 2026-10-28 关闭的「外部正文驱动本机 Bot」提示词注入面 |

## 5. 不在本 ADR 内

- 外部自由文本触发（邮件、RSS、社媒帖子、网页正文、新闻摘要）或文本匹配条件 `matches`。
- Slack、GitHub、Linear 等协作平台事件（继续归属 `docs/host-im-adapter.md`）。
- Topology H 云端 Host 支持（ADR-059 D6 已推迟至单独 ADR）。
- 具体商业行情供应商的协议适配实现（例如某家券商/行情商的专有 webhook 头部格式，属于下游模板仓库而非公版 SDK）。
- `watch-inbox.v2` 线协议升级或 UI 侧历史走势图。

## 6. 待 Owner 裁定问题（O1–O7）

在 Owner 对以下 7 项书面签核前，不启动任何运行时代码、协议导出或 `docs/spec.md` 修改：

| # | 待裁定问题 | 建议 | 备选与影响 |
|---|---|---|---|
| O1 | `@byok-sdk/watch-worker` 公版 SDK 是否只内置通用的 WebCrypto HMAC-SHA256 验签原语 + 可插拔 `WatchPushChannel` 接口，而不硬编码具体商业供应商？ | **建议只提供通用 HMAC-SHA256 原语与可插拔接口**（如可配置签名头、时间戳头、签名模板与 hex/base64 编码，另支持自定义 Ed25519 等验签函数），具体商业供应商适配留在下游模板 | 与 ADR-059 D5「SDK 仅自带通用 `json-number` 参考源」一致；避免公版 SDK 绑定第三方私有格式。影响 D2 |
| O2 | 供应商 webhook 验签密钥轮换：采用单密钥槽（切换瞬间短时 401）还是 custody 管理的双密钥槽（`current` + 可选 `previous`）？ | **建议支持可选 `previous` 双密钥槽**：均由 `byok-cloudflare-custody` 经 `putWatchSecret` 写入，边缘验签恒时先验 `current` 再验 `previous`，切完后 Owner 在设置中清空 `previous` | 实现零停机密钥轮换，且不增加 Host 暴露面（Host 仍仅见密钥就绪态）。影响 D1、D2 |
| O3 | `signed_vendor_push` 源在 `watch_create`/`watch_update` 建确认卡时无法主动拉取，应如何处理 ADR-059 D9 的试跑（`/v1/dry-run`）？ | **建议跳过实时拉取**：Host 校验 `checkWatchConfig` 并确认 `signingSecrets.current` 为 `in_worker`（缺失则按既有机制报 `watch_secret_missing:<name>`），确认卡展示推送通道端点 URL、签名密钥就绪状态与推送用量声明，不构造假读数 | 备选是允许传合成样本值跑 `/v1/dry-run`，但合成值容易让 Owner 误以为是真实行情。影响 D1、D2、D5 |
| O4 | 推送 Watch 是否全部复用现有 7 种数值条件状态机（允许 `sustain: 1` + 必填 `cooldown >= 15m`），还是新增「每次推送必命中」的无条件操作符？ | **建议严格复用现有 7 种条件，不加新操作符**；允许 `sustain: 1` 且要求所有源声明顶层 `tz` 以便 `pctMove`/`day` 与 `watchTime` 单一求值 | 若供应商推送已预过滤阈值，Owner 设对应 `gt`/`lt`/`changes` 与 `sustain: 1` 即可，无需维护第二套触发语义。影响 D1 |
| O5 | `GET /v1/status` 的用量统计是否把已受理的推送评估计入现有 `usage.checks`（写入计入 `usage.rowWrites`）以保持 `watch-inbox.v1` 零改动，还是升版至 `watch-inbox.v2` 拆分推送计数？ | **建议保持 `watch-inbox.v1` 零改动**，将推送评估计入 `usage.checks`、`usage.alarms` 仅计 DO alarm；待真实消费者需要独立推送遥测时再另立 ADR 升 v2 | 换代期旧 Host 与新 Worker 线协议完全兼容，零联调成本。影响 D3 |
| O6 | 重放窗口与去重表边界：`replayWindowSec` 允许范围 `[60, 3600]`（默认 `300` s）、`maxClockSkewSec` 允许范围 `[5, 300]`（默认 `60` s）、单 Hub 上限 `WATCH_PUSH_DEDUPE_MAX = 2048` 行、单次惰性清理 `≤ 64` 行，是否满足目标供应商的重试跨度？ | **建议采纳上述有界默认值**，并由各推送源描述符在 `[60, 3600]` 内按供应商重试策略静态声明；满表时以 `503 push_dedupe_full` 失败关闭 | 既覆盖主流 webhook 5–60 分钟重试窗口，又锁死单次调用 SQLite 行写与 DO 内存/存储上限。影响 D1、D2、D4 |
| O7 | 单条签名推送匹配多个同 `(sourceId, params)` 活跃 Watch 时的扇出上限（例如多 Bot 监控同一标的的不同阈值）与 `inbox_full` 行为？ | **建议单次推送在一次 `transactionSync` 内最多评估 `WATCH_PUSH_FANOUT_MAX = 32` 个匹配活跃 Watch**（配置写入时超过同 `(sourceId, params)` 上限即拒收或按此保护 10 ms CPU）；当 0 个活跃 Watch 匹配或全部已 `inbox_full` 时不写 `inbox`、不写 `push_dedupe` 并返回 `200` | 防止单条推送在大扇出下击穿 10 ms CPU，也防止未订阅标的或满箱状态引发供应商重试风暴并浪费 DO 行写。影响 D2、D4 |
