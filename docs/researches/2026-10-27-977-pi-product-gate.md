# #977 Pi `submit_result` 产品门禁：证据清单

状态：证据清单和复跑步骤。门禁结论待测量（pending measurement）。门禁的固定 revision 是 0.34.0（owner 批准 0.34.0 作为一个合批 MINOR，coordinator 2026-11-01 转达；此前定为 0.33.0，更早是 0.32.0），AiphaBee 从 0.30.2 直接升到 0.34.0，跳过 0.31.x 到 0.33.x。下文的证据和复跑步骤仍以 `v0.30.2` 为基线，0.34.0 上的测量还没有做。

日期：2026-10-27。基线 tag `v0.30.2`（`b1469e5a`），`@byok-sdk/*` 九包 0.30.2。
依据：[#977](https://github.com/Ancienttwo/byok-sdk/issues/977)、[#610](https://github.com/Ancienttwo/byok-sdk/issues/610)、[测量方法](../submit-result-measurement.md)、[K8 validation 记录](../../examples/bot-collaboration/VALIDATION.md#open-acceptance-rows)。

本文不记录新的测量数据。下面的数字都注明来源；数据集没有入仓的，标 `[unverified: dataset not attached]`。

## 1. 验收项对照

| #977 验收项 | 状态 | 证据 |
| --- | --- | --- |
| #610 方法已合入，VALIDATION 行能点到方法 | 满足 | 方法 `39545751`、`1ed9d8ca`（#670）；runner `ad3c7d94`（#795）、`e0197f91`（#799）、`b64851bc`（#802）。VALIDATION 已按 cell 拆行 |
| Pi @ 0.30.2 至少一组 N 次实测 | 有报告值，数据集未入仓 | `submit-result-v1` 120 个计数 trial，见 §2 第 1 行 |
| AiphaBee macOS + Windows 同一条结构化 outcome 路径 | macOS 只有代理 cell；Windows 没跑 | §2 第 2–4 行 |
| 维护者/PM 写门禁结论 | 待测量 | §5 |

## 2. Cell 清单

cell 按方法文档冻结：runtime、provider/模型、平台、语料、是否带 `messageEgress` 任何一项不同就是另一个 cell，不合并。

| # | Cell | 语料 | 状态 | 结果 | 来源 |
| --- | --- | --- | --- | --- | --- |
| 1 | `pi.zai_glm-5.3-flash.darwin-arm64`，Pi 1.4.0，无 `messageEgress` | `submit-result-v1` | 已跑，数据集未入仓 | valid 76/120（95% CI 54.4–71.4%），exact 65/120；C01–C03 各 20/20；C04-union 1/20（18 次 `terminal_failure`）；C05-unicode valid 15/20、exact 4/20；C06-large 20/20 在 600 s 超时 `[unverified: dataset not attached]` | [#977 评论](https://github.com/Ancienttwo/byok-sdk/issues/977#issuecomment-6433620715)，run `m977-pi140-glm53flash-v0302-20261027-r2` |
| 2 | `pi-1.4.0/proxy/zai/glm-5.3-flash/darwin-arm64/reply`，`messageEgress` `aiphabee.bot-chat.reply.v1` maxBytes 65536 | `aiphabee-bot-chat-ask-user.v1`（扩展语料） | 已跑，导出在 AiphaBee 本机 | valid 40/40（Wilson 91.2–100%），first-call-valid 40/40，A02 exact 20/20；其余分类 0；回复 sent 40；A01 耗时中位数 38.9 s / p95 58.4 s，A02 29.3 s / 41.7 s | AiphaBee 导出 `m977-count-proxy-zai_glm-5.3-flash-20261026T210918Z` 的 `summary.md`（本 worker 上读过）；**不代表产品条件**，见下方更正 |
| 3 | `pi-1.4.0/zai/glm-5.3-flash/darwin-arm64/reply`（原生 provider） | 同上 | 只有校准（不计数） | 1 个校准 turn：`Complete`，标签 `submit_result`，回复 accepted，交了单选题；耗时 73.5 s | AiphaBee 导出 `m977-calibration-zai-glm-5.3-flash-20261027T035319Z`；计数 `[blocked: paid Pi runs / owner auth]`；**不代表产品条件**，见下方更正 |
| 4 | 同 2 或 3，`win32-x64` | 同上 | NOT RUN | — | `[blocked: no Windows seat on this worker]` |
| 5 | Claude / Codex / Grok 各 cell | `submit-result-v1` | NOT RUN | — | PRD Q8 定 v1 只用 Pi，不挡本门禁 |

**更正（2026-10-28）：第 2、3 行没有产品条件。** AiphaBee 的测量 runner 当时把 bot 的 Agent home 放在 AiphaBee 仓库目录里。Pi 从 cwd 往上读 context 文件，每次请求都带上了仓库根目录的 `AGENTS.md` 和 `CLAUDE.md`（给编码 agent 的指令）。产品里 bot 的 Agent home 不在任何仓库里，没有这段指令。受影响的 run：第 2 行的 40/40 计数 `m977-count-proxy-zai_glm-5.3-flash-20261026T210918Z`（[#977 评论 6428287503](https://github.com/Ancienttwo/byok-sdk/issues/977#issuecomment-6428287503)）、第 3 行的校准 `m977-calibration-zai-glm-5.3-flash-20261027T035319Z`，以及未入本文的 8 个模型代理校准和一次已作废的计数。第 1 行是本仓库自己的 `submit-result-v1` run，不受影响。runner 已改为在仓库外的临时目录里跑，更正见 [#977 评论](https://github.com/Ancienttwo/byok-sdk/issues/977#issuecomment-6450158833)。第 2、3 行需要在新 runner 上重新测量，两行的数字在那之前不能当作产品门禁证据。

第 1 行和 0.30.2 发布前 `ebcb8d96` 那次（valid 73/120，exact 63/120，[评论](https://github.com/Ancienttwo/byok-sdk/issues/977#issuecomment-6414261055)）在误差范围内一致。两次都不合并计数。

第 2 行经过本机 OpenAI 兼容代理，代理可能改写请求，数字不能当 zai 原生 API 的结果。

第 4 行在 0.30.2 上另有一个和 `submit_result` 无关的问题：daemon 的 store 路径如果是别名（比如 8.3 短名），重启时会碰到 [#1030](https://github.com/Ancienttwo/byok-sdk/issues/1030)（`retention_root_identity_invalid`），daemon 起不来。

## 3. 已知缺陷与差异

- **C04-union**：两次运行都几乎全是 `terminal_failure`，原因还没定位。#1003 / #1005（`a3af443f`，在 main，不在 `v0.30.2` tag 里）修的是 prepared lane 编译根部 `oneOf` schema 的缺陷；#1005 写明它不能解释 #977 普通车道的结果。下一步先读第 1 行 C04 trial 的原始 reason，再决定修 SDK 还是归为模型行为。
- **C06-large**：20 次都跑满 600 s 截止。方法文档的 C06 规则把它单独列一行，不当作模型不交结果。
- **C05-unicode**：valid 和 exact 差得多（15/20 对 4/20），模型交的文档通过 schema，但内容和目标不一致。
- **C04 和 ask_user 的差别**：同一个模型，C04 根部 `oneOf` 在 0.30.2 上几乎全失败，ask_user 的 `oneOf` 在 `ask_user` 字段里，经代理 40/40。可能和 `oneOf` 的位置有关，也可能是代理改写了请求；第 3 行的原生计数能排除代理这一项。

## 4. 复跑步骤

### 4.1 byok-sdk 基线 cell（第 1 行）

在 `v0.30.2` 的干净 checkout 上：

```bash
bun install --frozen-lockfile
bun run build
# 不花钱：只打印计划
bun examples/bot-collaboration/src/submit-result-measurement/cli.ts --runtime pi --model zai/glm-5.3-flash
```

2026-10-27 在本 worker（darwin-arm64）上跑的 dry run 输出：

```text
DRY RUN: no daemon, no runtime and no provider call.
Cell: pi.zai_glm-5.3-flash.darwin-arm64
Runtime: pi; model zai/glm-5.3-flash (from the Pi configuration; recorded as a label)
Corpus: submit-result-v1; preflight ok
Plan: 1 uncounted calibration trial + 20 rounds x 6 cases = 120 counted trials
Runtime tasks: 121 (max-trials 120). Each task makes at least two model requests; token counts are unknown until measured.
Instruction bytes: 65850 per round, 1317000 in all counted rounds.
```

付费运行要 owner 批准。Pi 用它自己配置里的模型，runner 只把 `--model` 记成标签：

```bash
bun examples/bot-collaboration/src/submit-result-measurement/cli.ts --runtime pi --model zai/glm-5.3-flash \
  --execute --authorization <approval-ref> --deadline-ms 600000 --max-spend <label> --out <dir>
```

### 4.2 AiphaBee ask_user 路径（第 2–4 行）

runner 是 AiphaBee 的 `apps/local-agent/src/bot-chat-outcome-live.test.ts`，随 AiphaBee 的 PR 379 合入 AiphaBee main（squash `95b9c6c9`），AiphaBee 钉 `@byok-sdk/*` 0.30.2。环境变量和命令以该文件头部注释为准。

- `AIPHABEE_LIVE_BOT_CHAT_OUTCOME_PROVIDER=loopback`：不花钱的 dry run，检查管线，manifest 标 synthetic。
- `=zai`：原生 provider，需要 `AIPHABEE_LIVE_BYOK_DATA_DIRECTORY`、`AIPHABEE_LIVE_BYOK_PROFILE_REF` 和授权引用。第 3 行的计数用 `AIPHABEE_LIVE_BOT_CHAT_OUTCOME=count`、`_ROUNDS=20`。
- `=proxy`：经本机代理，cell 记成 `proxy/<model>`，不能当原生结果。
- Windows：在 win32-x64 真机上用同一个 AiphaBee 提交和同一组变量再跑一次第 3 行，得到第 4 行。

### 4.3 报回

按方法文档「Updating acceptance」：提 PR 改 K8 validation 对应的 cell 行，附脱敏后的 `manifest.json`、`trials.jsonl`、`not-started.jsonl`、`summary.md`，PR 写 `Refs #610`。issue 评论只指向 PR。AiphaBee 是私有仓，导出要先脱敏、经 owner 同意再进公开仓。

## 5. 门禁结论草案

**待测量（pending measurement）。** 现在不能写「通过」或「不通过」：

1. 第 1 行的数据集没有入仓，C04 的 `terminal_failure` 原因没定位。
2. AiphaBee 路径在 macOS 上只有代理 cell 的计数（40/40）；原生 provider 只有 1 个校准 turn。这些 run 的 Pi 上下文带着 AiphaBee 仓库的编码 agent 指令，不代表产品条件，需要在新 runner 上重测。
3. Windows 没跑。

要下结论，至少还要：第 2 行代理计数在新 runner 上重测；第 3 行原生计数（40 个 trial，`[blocked: paid Pi runs / owner auth]`）；第 4 行 Windows 计数（`[blocked: no Windows seat on this worker]`）；第 1、2 行的脱敏数据集入仓。通过的阈值由 owner 定，方法文档不给阈值。

## 6. Pi 1.8.0

[#2748](https://github.com/Ancienttwo/byok-sdk/issues/2748) 升级 Pi 1.8.0 时延后的付费 K8 Turn（`submit-result-v1`）复测已于 2026-12-06 在本机 macOS arm64 完成。本节所有新数字均直接取自 `/Volumes/D/byok-accept/k8-remeasure/m2748-pi180-20261206/` 下的 `manifest.json`、`calibration.json`、`summary.json`、`summary.md`、`trials.jsonl`、`not-started.jsonl` 与 `events/*.json`；与历史 cell 使用的 SDK/Pi/模型不同，**不合并计数**。

### 6.1 冻结 Cell 与运行条件

- **Run / Cell**：`runId` `m2748-pi180-20261206`，`cellId` `pi.magpie_group_deepseek-v4.1-flash.darwin-arm64`，`mode: execute`，`synthetic: false`，`completion: complete`（`startedTrials: 120`，`notStartedTrials: 0`）。
- **授权与预算**：`authorization`: `owner, byok-sdk project thread, 2026-12-06: agy neon quota reset, dispatch #2748 re-measurement`；`deadlineMs: 600000`；`maxSpend: "USD 5"`；预声明容量原因前缀 `context_overflow`。
- **时间窗与本机产物**：UTC `2026-12-06T05:16:10.436Z` – `2026-12-06T05:45:20.183Z`（29m10s）；写入 127 个文件到 `/Volumes/D/byok-accept/k8-remeasure/m2748-pi180-20261206/`（脱敏检查：0 个文件含本机 home 路径或用户名；原始数据集留在本地未入仓）。
- **SDK 与 Runtime**：`main` `9e2cf4cb44f50df88e1948ec83045aeead60b437`（`dirty: false`），`@byok-sdk/{client,server,protocol,core,cloud}` 均为 `0.48.0`；`observedRuntimes[0]` 为 `pi` `1.8.0`（`authPresent: true`，`versionPolicy: { state: "allow", minimumVersion: "1.8.0" }`）；平台 `darwin` `25.5.0` `arm64`，`bun 1.4.5`（Node 兼容层 `26.3.0`）。
- **模型选择**：runner（`packages/bot-collaboration/src/submit-result-measurement/cli.ts`）对 Pi 发送 `target: { lane: "harness", harnessId: "pi", selection: { mode: "device-default" } }`，不改写 `~/.pi/agent/settings.json`。本机 Pi 1.8.0 当前默认配置为 `defaultProvider: "magpie"`、`defaultModel: "group/deepseek-v4.1-flash"`、`defaultThinkingLevel: "high"`（经本机 OpenAI 兼容网关 `magpie`，属于代理 cell，非原生 provider；`pi --list-models` 标注上限 `1M` context / `393.2K` max-out；沿用用户已安装的 Pi packages 与 `+codemode` / `+todo` 默认工具，未隔离用户配置）。早先 §2 第 1 行使用的 `zai/glm-5.3-flash` 及 #977 后续 `v0.39.0`/`v0.41.0` 使用的 `cursor/deepseek-v41-flash-1017`、`opencode-go/deepseek-v4.1-flash` 并非当前 `device-default` 配置，本次直接按 Pi 默认模型测量并单独列行。
- **隔离与传输**：仅使用临时 `workRoot`（`/tmp/byok-m610-*`，结束后清理）和 `InMemoryDeviceCredentialBackend`（不触碰 OS login keychain、不触碰 `~/.byok` 或 `~/Library/Application Support/BYOK Bots`）；`transport: "long-poll"`，`concurrency: 1`，`agentMemory: "none"`，`messageEgress: null`，`replyDelivery: "not_configured"`，`eventSource: "adapter-boundary"`，`activityMaxBytes: 65536`，`maxInlineEventBytes: 65536`，`maxTaskOutputBytes: 67108864`。
- **语料与校准**：`submit-result-v1`（preflight `ok: true`），20 轮 × 6 用例（C01–C06 顺序）= 120 计数 trial + 1 个不计数校准 `calibration-1`（`C01-small`）。`calibration-1` 为 `valid`（`exactTarget: true`，`firstCallValid: true`，`elapsedMs: 4494`，`admission.totalMs: 158`，`resultHelperPreflightMs: 27`），确认谓词 `{ tool: "submit_result", mcp: { server: "byokagentresult", tool: "submit_result" } }`。

### 6.2 与历史 Pi `submit-result-v1` Cell 对照（同 §2 结构）

| # | Cell | 语料 | 状态 | 结果 | 来源 |
| --- | --- | --- | --- | --- | --- |
| 1（`v0.30.2` r2） | `pi.zai_glm-5.3-flash.darwin-arm64`，Pi 1.4.0，无 `messageEgress` | `submit-result-v1` | 已跑，数据集未入仓 | valid 76/120（63.3%，95% CI 54.4–71.4%），exact 65/120；C01–C03 各 20/20；C04-union 1/20（18 次 `terminal_failure`）；C05-unicode valid 15/20、exact 4/20；C06-large 20/20 在 600 s 超时 `[unverified: dataset not attached]` | [#977 评论](https://github.com/Ancienttwo/byok-sdk/issues/977#issuecomment-6433620715)，run `m977-pi140-glm53flash-v0302-20261027-r2` |
| 1b（`v0.34.0`） | `pi.zai_glm-5.3-flash.darwin-arm64`，Pi 1.4.0，代理 `magpie`，`thinking=high`，无 `messageEgress` | `submit-result-v1` | 已跑，数据集未入仓 | valid 77/120（64.2%），exact 64/120，first-call-valid 77/120；secondary completed-observable 77/97（79.4%，95% CI 70.3–86.2%，排除 timeout 23）；C01–C03 各 20/20；C04-union 0/20（19 次 `terminal_failure`）；C05-unicode valid 17/20、exact 4/20；C06-large 0/20（19 次超时） `[unverified: dataset not attached]` | [#977 评论 6575289028](https://github.com/Ancienttwo/byok-sdk/issues/977#issuecomment-6575289028) / [6575308333](https://github.com/Ancienttwo/byok-sdk/issues/977#issuecomment-6575308333)，run `20261102t050046` |
| 1c（`v0.39.0`） | `pi` 1.5.0，代理 `magpie` `cursor/deepseek-v41-flash-1017`，`darwin-arm64`，无 `messageEgress` | `submit-result-v1` | 已跑，数据集未入仓 | valid 117/120（97.5%），invalid 0，missing 3（全为 C05-unicode），exact 92/120（76.7%），first-call-valid 116/120（96.7%）；C06-large valid 20/20、exact 0/20 `[unverified: dataset not attached]` | [#977 评论 6708982324](https://github.com/Ancienttwo/byok-sdk/issues/977#issuecomment-6708982324)、[VALIDATION.md](../../packages/bot-collaboration/VALIDATION.md#open-acceptance-rows) |
| 1d（`v0.41.0`） | `pi` 1.5.0，代理 `magpie` `opencode-go/deepseek-v4.1-flash`，`darwin-arm64`，无 `messageEgress` | `submit-result-v1` | 已跑，数据集未入仓 | valid 119/120（99.2%，95% CI 95.4–99.9%），invalid 0，missing 0，timeout 1（C06），terminal_failure 0，exact 90/120；C05-unicode exact 10/20；C06-large exact 0/20 `[unverified: dataset not attached]` | [#977 评论 6762285112](https://github.com/Ancienttwo/byok-sdk/issues/977#issuecomment-6762285112) |
| 6（`0.48.0` / `9e2cf4cb4`） | `pi.magpie_group_deepseek-v4.1-flash.darwin-arm64`，Pi 1.8.0，代理 `magpie` `group/deepseek-v4.1-flash`，`thinking=high`，无 `messageEgress` | `submit-result-v1` | 已跑，本机脱敏导出未入仓 | valid 120/120（100.0%，95% CI 96.9–100.0%），exact 91/120（75.8%，95% CI 67.4–82.6%），first-call-valid 118/120（98.3%，95% CI 94.1–99.5%），其余分类全为 0；C01–C04 均 20/20 exact；C05-unicode valid 20/20、exact 11/20；C06-large valid 20/20、exact 0/20、first-call-valid 18/20；耗时中位数 4896 ms / p95 26716 ms | 本机 `/Volumes/D/byok-accept/k8-remeasure/m2748-pi180-20261206/`（run `m2748-pi180-20261206`，[#2748](https://github.com/Ancienttwo/byok-sdk/issues/2748)） |

### 6.3 本次完整分用例统计（同 runner `summary.md` 结构）

Denominator: all started trials. Latency is for trials with a terminal. Timeouts are censored and are not completions.

| Group | Planned | Started | Not started | infrastructure_abort | timeout | unobservable | valid | invalid | missing | terminal_failure | valid | exact target | first call valid | Reruns | Median ms | p95 ms | Censored timeouts |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| cell | 120 | 120 | 0 | 0 | 0 | 0 | 120 | 0 | 0 | 0 | 120/120 (100.0%, 95% CI 96.9–100.0%) | 91/120 (75.8%, 95% CI 67.4–82.6%) | 118/120 (98.3%, 95% CI 94.1–99.5%) | 0 | 4896 | 26716 | 0 |
| C01-small | 20 | 20 | 0 | 0 | 0 | 0 | 20 | 0 | 0 | 0 | 20/20 (100.0%, 95% CI 83.9–100.0%) | 20/20 (100.0%, 95% CI 83.9–100.0%) | 20/20 (100.0%, 95% CI 83.9–100.0%) | 0 | 4431 | 5842 | 0 |
| C02-scalars | 20 | 20 | 0 | 0 | 0 | 0 | 20 | 0 | 0 | 0 | 20/20 (100.0%, 95% CI 83.9–100.0%) | 20/20 (100.0%, 95% CI 83.9–100.0%) | 20/20 (100.0%, 95% CI 83.9–100.0%) | 0 | 4399 | 5159 | 0 |
| C03-array | 20 | 20 | 0 | 0 | 0 | 0 | 20 | 0 | 0 | 0 | 20/20 (100.0%, 95% CI 83.9–100.0%) | 20/20 (100.0%, 95% CI 83.9–100.0%) | 20/20 (100.0%, 95% CI 83.9–100.0%) | 0 | 4795 | 6096 | 0 |
| C04-union | 20 | 20 | 0 | 0 | 0 | 0 | 20 | 0 | 0 | 0 | 20/20 (100.0%, 95% CI 83.9–100.0%) | 20/20 (100.0%, 95% CI 83.9–100.0%) | 20/20 (100.0%, 95% CI 83.9–100.0%) | 0 | 4089 | 5148 | 0 |
| C05-unicode | 20 | 20 | 0 | 0 | 0 | 0 | 20 | 0 | 0 | 0 | 20/20 (100.0%, 95% CI 83.9–100.0%) | 11/20 (55.0%, 95% CI 34.2–74.2%) | 20/20 (100.0%, 95% CI 83.9–100.0%) | 0 | 10532 | 22194 | 0 |
| C06-large | 20 | 20 | 0 | 0 | 0 | 0 | 20 | 0 | 0 | 0 | 20/20 (100.0%, 95% CI 83.9–100.0%) | 0/20 (0.0%, 95% CI 0.0–16.1%) | 18/20 (90.0%, 95% CI 69.9–97.2%) | 0 | 12273 | 69959 | 0 |

- Secondary completed-observable valid rate (not the headline): `120/120` (`100.0%`, 95% CI `96.9–100.0%`); excluded `infrastructure_abort 0`, `timeout 0`, `unobservable 0`.
- First-call-valid unknown (valid trials with an unseen first call): `0`.

### 6.4 分用例对照（历史基线 vs Pi 1.8.0）

`—` 表示对应历史评论未公布该细分项；不同模型与代理路由不可直接归因为单一变量。

| Case | `v0.30.2` r2（Pi 1.4.0 / `zai/glm-5.3-flash`） | `v0.34.0`（Pi 1.4.0 / 代理 `zai/glm-5.3-flash`） | `v0.39.0`（Pi 1.5.0 / 代理 `cursor/deepseek-v41-flash-1017`） | `v0.41.0`（Pi 1.5.0 / 代理 `opencode-go/deepseek-v4.1-flash`） | `0.48.0`（Pi 1.8.0 / 代理 `magpie/group/deepseek-v4.1-flash`） |
| --- | --- | --- | --- | --- | --- |
| Overall | valid 76/120 (63.3%), exact 65/120 | valid 77/120 (64.2%), exact 64/120, 1st-call 77/120 | valid 117/120 (97.5%), exact 92/120 (76.7%), 1st-call 116/120 | valid 119/120 (99.2%), exact 90/120 | valid 120/120 (100.0%), exact 91/120 (75.8%), 1st-call 118/120 (98.3%) |
| C01–C03 | 各 20/20 valid | 各 20/20 valid & exact | — | 各 20/20 valid & exact | 各 20/20 valid, exact, 1st-call |
| C04-union | valid 1/20（18 `terminal_failure`） | valid 0/20（19 `terminal_failure`） | — | valid 20/20, exact 20/20 | valid 20/20, exact 20/20, 1st-call 20/20 |
| C05-unicode | valid 15/20, exact 4/20 | valid 17/20, exact 4/20 | valid 17/20（3 `missing`） | valid 20/20, exact 10/20 | valid 20/20, exact 11/20, 1st-call 20/20 |
| C06-large | valid 0/20（20 超时） | valid 0/20（19 超时） | valid 20/20, exact 0/20 | valid 19/20（1 超时）, exact 0/20 | valid 20/20, exact 0/20, 1st-call 18/20（0 超时） |

### 6.5 轨迹与用量观测

- **工具谓词投影**：Pi 1.8.0 + SDK 0.48.0 下，`submit_result` 的 `tool_use` 稳定携带 `tool: "submit_result"` 与 `mcp: { server: "byokagentresult", tool: "submit_result" }`。120 个计数 trial 共观测到 122 次 `submit_result` 调用；除 `r14-C06-large` 调用了 8 次 `bash` 外，其余 119 个 trial 仅调用 `submit_result`。
- **`C05-unicode` 非精确提交（9/20）**：全部通过 schema 校验且首次即暂存。其中 7 例为目标片段重复次数差 1（31 次重复 4 例：`r06`、`r09`、`r18`、`r20`，`byteCount: 755`；33 次重复 3 例：`r02`、`r04`、`r19`，`byteCount: 803`；目标为 32 次 / `779` 字节），其余 2 例为 `r08`（`893` 字节）和 `r05`（`1003` 字节）。
- **`C06-large` 长度截断与两次自纠（20/20 valid，0/20 exact，18/20 first-call-valid）**：全部 20 次暂存字节数均低于目标 `64011`（范围 `2019`–`61939`，最近秩中位数 `10708`）。2 次非首次有效为 `r14-C06-large` 与 `r17-C06-large`：首次调用分别传入 `98636` 和 `78791` 字节，均被 Pi 工具参数校验拒绝（`Validation failed for tool "submit_result": - text: expected at most 64000 characters`），第 2 次调用改为 `12075` 和 `36325` 字节并成功暂存。
- **用量与准入耗时**：`C06-large` 共记录 50 条请求级 `usage` 事件，`inputTokens` 为 `23718`–`59123`（最近秩中位数 `24852`），`outputTokens` 为 `4`–`14715`（最近秩中位数 `292`），20 条 `contextTokens` 为 `24084`–`59408`（最近秩中位数 `25281`），均远低于模型 `1M` context / `393.2K` max-out 限额；`usage` 事件未上报 `model` 字段。120 个计数 trial 的 `admission.totalMs` 为 `122`–`256 ms`（最近秩中位数 `139 ms`，p95 `210 ms`），`resultHelperPreflightMs` 为 `19`–`73 ms`（最近秩中位数 `21 ms`，p95 `28 ms`）。
