# 从 AiphaBee 到公版 App 的产品方向与重构指南

2026-12-11 · 产品方向 · [产品规格](spec.md) · [本轮重构 #3094](https://github.com/aimpact-inc/byok-sdk/issues/3094)

**给接手任务的 Agent**　先用 AiphaBee（AlphaB）把实际业务跑通。普通用户下载桌面软件，告诉 Bot 想做什么，点按授权，最后看结果、做判断。电脑在线时就是第一台服务器。让同一套能力以后可以用于其他 SaaS、公版桌面和手机、用户自己的服务器及社区扩展。

本页记录用户意图和取舍依据。**当前工作范围、顺序和验收沿用对应 Issue、已采纳的 ADR 与产品规格。** “以后”是产品方向，“建议”是可验证的提案，均不自动增加本轮交付、发版条件或公共 API。发生冲突时在原任务标明差异，由负责人裁定。只做拆分的任务保持行为不变。

[S1 路线与用户](#s1-路线与用户) · [S2 首个产品验证](#s2-首个产品验证) · [S3 重构取舍](#s3-重构取舍) · [S4 协作与注意力预算](#s4-协作与注意力预算) · [S5 授权与恢复](#s5-授权与恢复) · [S6 手机与部署](#s6-手机与部署) · [S7 社区扩展](#s7-社区扩展) · [S8 验收与证据](#s8-验收与证据) · [S9 执行索引](#s9-执行索引)

## S1 路线与用户

目标用户会用 AI，希望把工作交出去，很少愿意维护开发环境。优先服务已经有可用 Agent、运行时登录或模型 Key 的人。没有可用入口时，引导完成一种支持的登录或配置即可。首发不承诺在没有可用 Agent 或模型的情况下自动部署整套服务。

| 顺序 | 用户能做什么 | 本阶段验证什么 |
| --- | --- | --- |
| 现在，AiphaBee 优先 | 从 SaaS 和本地 App 发起真实金融研究，授权、收结果、追问 | 通用 SDK 服务真实下游。先重构基础，再按既有计划恢复手机工作 |
| AiphaBee 整套产品发布后 | 使用开源公版桌面和手机 App。桌面运行 Host，手机先连接自己的电脑 | 拿掉特定品牌与业务，通用流程仍成立。手机无需自己跑编码 Agent |
| 形成持续运行需求后 | 手机引导把 Agent 部署到已有 VPS，或选择云服务器购买入口。可自带模型或选购模型额度 | 电脑关机后，云端具备的任务可继续运行。本地文件、浏览器等依赖离线设备的工作要说明限制 |
| 逐步开放创作工具 | 普通用户用对话组合工作流，社区开发者提供新能力 | 官方金融样板能被其他行业替换，复用相同的协作、授权和交付流程 |

保留原有 SaaS 云端与本地设备组合。不同产品可选择不同的账号、服务和部署方式。购买选项属于产品层。普通的本地使用、已有模型和自备服务器路径都应有独立价值。

## S2 首个产品验证

**拿一件真实工作检验组合是否成立。** 例如用户说“每个交易日收盘后，看看我的自选股有哪些值得关注的变化。只有需要调整研究方向时再问我。”

1. 桌面 App 发现可用运行时。Main Bot 把意图整理成可确认的研究范围、数据来源、时间和交付方式。已有合适的 Bot 就复用，需要新建时按 [#3021](https://github.com/aimpact-inc/byok-sdk/issues/3021) 展示建议卡。
2. 用户点按必要授权。Host 核对真实能力与授权，执行已支持的操作。缺少连接时给出下一步，重试不重复建 Bot 或定时任务。
3. 负责 Bot 将研究拆进独立工作线程，按需要定向交给其他 Bot。执行器读取获准的数据、生成可核查的报告。金融样板标明数据时间、来源和缺口，不能把过期数据写成最新行情。
4. 用户回到原帖，看一份结论、依据和待决定项，必要时再展开过程。次日继续时能看到上次决定。研究授权不包含交易授权。
5. 后续接入手机时，同一事项在桌面处理后，手机刷新应呈现已处理。电脑离线时如实显示不可达。

这是跨阶段演示脚本。不同任务只验证自己涉及的步骤。把自选股换成客户名单、行情换成获准的数据源后，接收意图、委派、审批和交付仍应可复用。

## S3 重构取舍

先找现有入口。遇到产品或设备假设时，在已有组合处隔离差异。仅在第二种实际用法证明有共性后，才考虑新增包、公开接口或独立服务。

| 变化点 | 本轮触及时要保护的能力 | 留给实际需求出现时 |
| --- | --- | --- |
| 产品与账号 | 品牌、产品账号、金融业务、权益由下游组合。通用 Bot 不要求某个 SaaS 登录。产品自身仍可要求登录 | 第二个行业实现、不同计费方式 |
| Host 与外壳 | 窗口、电源、更新、进程监管归桌面外壳。任务、审批、Bot 状态由 Host 持有。拆分不改变现有退出语义 | 无图形界面启动、服务管理、跨机器迁移 |
| 接入与生命周期 | 一个 Host 可服务多个调用方。产品适配器脱离只结束自己的订阅和请求。Host 关闭才统一收尾 | 其他客户端与新的远端管理能力 |
| 业务动作与入口 | 按钮与授权后的 Bot 在适用处复用同一业务操作。入口权限可不同，结果以 Host 为准 | 新 UI 或插件通过批准的入口复用，禁止复制一套调度器 |
| Bot 与执行器 | Bot 保有职责和工作归属。线程承载上下文。按运行时实际能力选择工具与执行目标 | 替换模型、支持新执行设备，不承诺跨模型无损续接 |
| 协议与状态 | 分开处理本地随包发布的桥接、远程业务能力、设备协议和存储格式。共用任务事实与状态计算 | 手机、桌面、VPS 独立升级时再确定兼容窗口与迁移方案 |
| 可移植性 | 通用代码不依赖桌面窗口、特定产品密钥库或供应商。设备专属能力明确缺失或可用 | Linux 无人值守凭据、恢复与重启验证 |

**不要顺手扩大范围。** 本轮无需建设云控制台、完整无界面部署、多机调度、计费系统或插件市场。不要为了未来手机管理扩大今天的权限。产品内部方法继续留在应用侧，通用 SDK 只承载已确认的跨产品能力。历史路径按 [#3101](https://github.com/aimpact-inc/byok-sdk/issues/3101) 区分未发布格式与已经落在用户设备上的数据。

## S4 协作与注意力预算

用户的工作是表达意图、看证据和做判断。Bot 负责理解、拆解、指派和收口。用户无需调度多个 Coding Agent，也不必读一串执行日志。

- **信箱负责定向接收。** 按 [#3048](https://github.com/aimpact-inc/byok-sdk/issues/3048) 的 BBS 方案，未指定时交 Main Bot，指定时才把整帖投给相关 Bot。各 Bot 的 main 负责调度，具体工作在独立 thread。帖子按 root 关联结果，Host 从已有记录投影状态。避免广播给全体、轮流抢答和重复记录。
- **区分转发和委派。** BBS 的 Bot 间呼叫按该方案走受限转发，保留来源和权限，不把 Bot 的话当成人的授权。现有跨 Bot delegate 的去留见 [#3049](https://github.com/aimpact-inc/byok-sdk/issues/3049)，移除 Rooms 不等于移除信箱或委派。
- **建议一件事由一个负责 Bot 汇总。** 默认交付一条结论、可核查的证据、必要的分歧与下一步。过程可展开。跨天重开能看到已做决定、理由和当前阻塞。结果不足就标明待补充。
- **注意力预算是设计原则。** 与 Token、算力分开考虑。优先减少用户被迫切换上下文的次数。可自行处理的常规进度留在帖内，同一问题合并询问，有截止时间或阻塞多个任务的决定优先。预算不能代替授权，也不表示沉默即同意。

建议先用一组相同任务比较群聊与定向投递，记录每件被验收成果的追问次数、必要审批次数、重复提醒、Token 用量和一次验收率。回到旧帖时观察用户多久能决定下一步。减少提醒同时检查是否漏掉阻塞、超时和错误。不预设节省比例，不要求本轮建设遥测、推送或预算引擎。

## S5 授权与恢复

**下载 → 对话 → 点按授权 → 看结果。** 用户无需理解终端、MCP、端口或协议。Agent 可以解释和引导，确定性的 Host 操作负责检查、执行和回读，凭据由相应的受信任流程处理。

| 场景 | 用户应看到什么 | 需要避免什么 |
| --- | --- | --- |
| 首次配置或重试 | 已完成步骤、可用模型和一个明确动作 | 界面显示启用，实际仍被禁用 |
| 授权工具或连接服务 | 操作对象、作用范围、必要的后果，跳转受支持的授权流程 | 让用户把密钥、登录挑战或令牌贴进对话 |
| 批量确认 | 所见项目与实际提交一致 | 连屏幕外的建议也一起批准 |
| 中途关闭或断线 | 重开先查真实状态。结果未知时可核对 | 把未收到回执当作失败重做，或当作成功展示 |
| 费用、对外发送、删除等重要决定 | 目标、费用或影响、能否撤回，确认与拒绝 | 用图标隐藏影响，靠 Bot 自行扩大权限 |

界面用状态、视觉进度和一个清晰的主动作。让用户可以拒绝、稍后处理、查看依据。去掉实现细节时仍应保留作判断的必要信息。诊断面向需要排查的人。

## S6 手机与部署

**第一步是连回用户的电脑。** 按 [ADR-0079](adr/ADR-0079-mobile-remote-control.md) 和 [#3078 的更新决定](https://github.com/aimpact-inc/byok-sdk/issues/3078#issuecomment-7625063320) 执行。先完成基础重构。手机通过用户自己的连接访问 Host，配对信任独立于产品账号。通用直连路径不依赖厂商转发用户内容。其他 SaaS 的既有通道遵循各自契约。

- 桌面 Agent 引导连接，用户授权，Host 确认可达后再配对。手机首版仅使用获准的远程方法。不要暴露完整桌面桥接、登录材料或桌面管理能力。
- 手机优先看待判断事项和结果。回到前台先与 Host 对账，已在别端处理的卡不能再次生效。当前无后台推送承诺，手机关闭不表示任务取消。
- **第二步才是让手机引导云端部署。** 用户选择自己的 VPS 或可选购买入口，确认费用和位置，完成安装、模型授权与真实任务验证。只有执行环境、必要数据和定时任务已在服务器可用，才可称为全天运行。远程访问只解决连接问题。
- 后续方案再验证断线续做、重复请求不重复创建资源、升级失败恢复、换机接管、备份还原和停用清理。购买云服务器和模型额度分别可选。供应商、结算、权益和价格留在产品层。

## S7 社区扩展

AiphaBee 金融板块先做官方样板。通用协作、工具授权、定时任务、展示与产出可以供其他行业复用。金融数据源、行业判断、品牌和账号权益由产品选择。现有通用工具可继续按既有配置提供。

1. 先用现有品牌配置和 Host 扩展点，验证移除下游定制后通用应用仍能工作。无需在第一版支持热安装。
2. 以后开放构建工具。用户说出需求，Bot 优先组合已有角色、Skill、连接器、触发条件、交付物、界面与授权。确认前能看懂需要访问什么、何时运行、会产生什么结果，之后可停用。
3. 现有能力不足时由社区开发者提供 Extension。插件复用 Host 的权限、信箱、执行与记录。插件文本、外部网页和生成的界面均不能自行授予操作权限。打包格式、分发和市场规则另议。

## S8 验收与证据

以下是回看产品意图的建议场景。选与当前改动相关的行，沿用原任务的测试和发布要求。文档列出场景不代表测试已经通过。

| 场景 | 可观察的结果 |
| --- | --- |
| AiphaBee 与通用配置分别启动 | 有品牌时完成真实业务，无产品适配器时通用 Bot 不依赖金融账号 |
| 拆分前后运行同一任务 | 输入归属、委派、审批、结果与取消语义保持。纯拆分保留已有断言和公共契约 |
| 产品连接断开 | Host 与其他获准客户端继续服务，退出 Host 后统一结束 |
| 发帖只指定一个 Bot | 未被指派的 Bot 不因广播生成回合。工作回到原帖，用户能找到负责人和下一步 |
| 重试首次设置、回复丢失或手机重连 | 用户看到真实状态，已完成操作不重复，未授权动作不发生 |
| 未来用户选择全天运行 | 关掉电脑仍能收到云端任务结果，依赖离线设备的工作明确等待。仅在云端阶段验证 |

执行 Agent 在原 PR 中可以用三句话交接：这次保护了哪个用户动作？哪项变化仍由产品或设备决定？用什么证据验证、哪些尚未验证？发现后续需求时回到父 Issue，不把路线图变成隐性依赖。

## S9 执行索引

按工作内容查阅，含已落地的前置工作。实际进度看 GitHub，表格不改变任务状态或合并顺序。

| 工作 | 建议先读 | Issue 与 PR |
| --- | --- | --- |
| 基础重构与白标 | [S3 重构取舍](#s3-重构取舍) | [#3094](https://github.com/aimpact-inc/byok-sdk/issues/3094) · [#3083](https://github.com/aimpact-inc/byok-sdk/issues/3083) · [PR #3106](https://github.com/aimpact-inc/byok-sdk/pull/3106) · [#3102](https://github.com/aimpact-inc/byok-sdk/issues/3102) · [#3100](https://github.com/aimpact-inc/byok-sdk/issues/3100) · [#3099](https://github.com/aimpact-inc/byok-sdk/issues/3099) · [#3097](https://github.com/aimpact-inc/byok-sdk/issues/3097) · [#3101](https://github.com/aimpact-inc/byok-sdk/issues/3101) · [#3071](https://github.com/aimpact-inc/byok-sdk/issues/3071) · [PR #3076](https://github.com/aimpact-inc/byok-sdk/pull/3076) |
| 构建、兼容与可靠性 | [S3 重构取舍](#s3-重构取舍) | [#3084](https://github.com/aimpact-inc/byok-sdk/issues/3084) · [#3086](https://github.com/aimpact-inc/byok-sdk/issues/3086) · [#3104](https://github.com/aimpact-inc/byok-sdk/issues/3104) · [PR #3105](https://github.com/aimpact-inc/byok-sdk/pull/3105) |
| 信箱、帖子与协作 | [S4 协作与注意力预算](#s4-协作与注意力预算) | [#3048](https://github.com/aimpact-inc/byok-sdk/issues/3048) · [PR #3050](https://github.com/aimpact-inc/byok-sdk/pull/3050) · [#3049](https://github.com/aimpact-inc/byok-sdk/issues/3049) |
| 首用、建 Bot 与确认 | [S5 授权与恢复](#s5-授权与恢复) | [#3021](https://github.com/aimpact-inc/byok-sdk/issues/3021) · [#3053](https://github.com/aimpact-inc/byok-sdk/issues/3053) · [#3045](https://github.com/aimpact-inc/byok-sdk/issues/3045) · [PR #3112](https://github.com/aimpact-inc/byok-sdk/pull/3112) · [PR #3077](https://github.com/aimpact-inc/byok-sdk/pull/3077) · [#2874](https://github.com/aimpact-inc/byok-sdk/issues/2874) |
| 手机、引导和设备验证 | [S6 手机与部署](#s6-手机与部署) | [#3078](https://github.com/aimpact-inc/byok-sdk/issues/3078) · [#3090](https://github.com/aimpact-inc/byok-sdk/issues/3090) · [#3091](https://github.com/aimpact-inc/byok-sdk/issues/3091) · [#3092](https://github.com/aimpact-inc/byok-sdk/issues/3092) · [#3093](https://github.com/aimpact-inc/byok-sdk/issues/3093) · [#3089](https://github.com/aimpact-inc/byok-sdk/issues/3089) · [#3088](https://github.com/aimpact-inc/byok-sdk/issues/3088) · [#2849](https://github.com/aimpact-inc/byok-sdk/issues/2849) · [#2906](https://github.com/aimpact-inc/byok-sdk/issues/2906) |
| 可移植基础与验证 | [S6 手机与部署](#s6-手机与部署) | [#3081](https://github.com/aimpact-inc/byok-sdk/issues/3081) · [PR #3103](https://github.com/aimpact-inc/byok-sdk/pull/3103) · [#3082](https://github.com/aimpact-inc/byok-sdk/issues/3082) · [#3087](https://github.com/aimpact-inc/byok-sdk/issues/3087) |
| 工具与连接器 | [S7 社区扩展](#s7-社区扩展) | [#2978](https://github.com/aimpact-inc/byok-sdk/issues/2978) · [#3058](https://github.com/aimpact-inc/byok-sdk/issues/3058) · [#3062](https://github.com/aimpact-inc/byok-sdk/issues/3062) · [PR #3067](https://github.com/aimpact-inc/byok-sdk/pull/3067) · [PR #3069](https://github.com/aimpact-inc/byok-sdk/pull/3069) · [PR #3072](https://github.com/aimpact-inc/byok-sdk/pull/3072) · [PR #3080](https://github.com/aimpact-inc/byok-sdk/pull/3080) |
| 交付物与生成界面 | [S7 社区扩展](#s7-社区扩展) | [#2968](https://github.com/aimpact-inc/byok-sdk/issues/2968) · [#2974](https://github.com/aimpact-inc/byok-sdk/issues/2974) · [#2975](https://github.com/aimpact-inc/byok-sdk/issues/2975) · [#3039](https://github.com/aimpact-inc/byok-sdk/issues/3039) · [PR #3051](https://github.com/aimpact-inc/byok-sdk/pull/3051) · [#3054](https://github.com/aimpact-inc/byok-sdk/issues/3054) · [PR #3064](https://github.com/aimpact-inc/byok-sdk/pull/3064) |
| 桌面真机与可用性 | [S8 验收与证据](#s8-验收与证据) | [#3018](https://github.com/aimpact-inc/byok-sdk/issues/3018) · [#3020](https://github.com/aimpact-inc/byok-sdk/issues/3020) |

**阅读顺序**　产品取舍从本页开始。具体执行回到对应任务、[产品规格](spec.md) 和相关 ADR。无关的文档、测试或维护任务照原范围完成即可。
