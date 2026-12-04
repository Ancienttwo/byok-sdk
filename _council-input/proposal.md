{"verdict":"allow","rev":20,"data":{"rev":20,"xml":"

# byok-sdk 桌面端 UI/UX 改版方案（参照 Duet）

 · 

## 结论

建议把桌面端从「和单个 Bot 私聊」改成 Duet 式的「频道 + 任务」：每个 Bot 就是一个频道，Bot 在频道里充当协调者，把工作拆成带实时状态的任务；右栏按 Projects 的样子做成 线程 / 档案 / 预览 三个页签，每个 Bot 有自己的工作区（资源、产物、记忆），原 Profile 页保留为「档案」，每条任务写明它在等什么。SDK 里委派（delegation）、提问（ask_user）、审批、定时（routine）、群聊（room）都已经有了，第一阶段只改桌面端的 Host 投影和 UI，不动 SDK API；第二阶段才给 bot-collaboration 加「任务线程」。

需要你拍板的三件事：

任务是谁在做。 按你提的 Board → 频道 → 线程三层：任务是归属于某个 Bot 的一条线程（会话），由这个 Bot 委派给自己创建（SDK 已允许 to 指向自己），也可以委派给别的 Bot。不推荐每个任务临时建一个 Bot（团队上限 24 个，且要等人设投影）。

是否接受 bot-collaboration 的 API 改动：任务线程需要独立上下文、标题、用户能直接在线程里发言，这是第二阶段的 SDK 改动，要写 ADR 并改 docs/spec.md，Aiphabee 的 byok-host 也要跟着升级。

协调者开销：每条消息都先过协调者，BYOK 用户的 token 花费会增加。推荐保留直接 @任务 发言，不经过协调者。

## 整合方案：Duet + Projects

主流程沿用 Duet：Bot 在自己的频道里当协调者，把工作拆成线程。右栏改成 Projects 的样子，有三个页签：线程、档案（保留原来的 Profile 页）、预览。每个 Bot 有自己的工作区，资源和产物都挂在 Bot 下面。

 | 
区域
 | 
取自 Duet
 | 
取自 Projects
 | 
整合后

 | 
左栏
 | 
频道树、「全部」
 | 
置顶、最近
 | 
顶部「全部」；常用 Bot 用头像网格，其余 Bot 按最近活跃排列；下面是群组（Room）

 | 
中间
 | 
协调者对话、内联任务卡片、活动提示
 | 
线程卡片带 PR 和产物缩略图
 | 
内联任务卡片显示状态，任务有产物时附缩略图

 | 
右栏 › 线程
 | 
今天 / 全部 / 定时
 | 
顶部产物轮播、按状态分组、搜索
 | 
顶部是本 Bot 的产物轮播；线程按「需要你 / 进行中 / 待查看 / 等待中 / 空闲」分组，「已解决」折叠在最后；带搜索；「今天」改为筛选项

 | 
右栏 › 档案
 | 
无
 | 
无
 | 
原 Profile 页不变：活动（定时、建议、电脑、语音）和资料库（页面、媒体、文件），另加「工作区」一块

 | 
右栏 › 预览
 | 
无
 | 
Context 页签
 | 
文档预览和浏览器，见下文「右栏：文档预览与浏览器」

 | 
定时任务
 | 
定时页签
 | 
无
 | 
放在 档案 › 活动 › 定时，和现有 Profile 一致，不再单独占页签

### 每个 Bot 的工作区

Bot 现在已有自己的 Agent home（AGENTS.md、MEMORY.md、技能、工具集），把它正式定为这个 Bot 的工作区，分三块：

资源：Bot 工作时用的输入，包括关联的文件夹或仓库、上传的文件、MCP 工具集、技能、团队笔记。对应 Projects 的 Context 页签，在 档案 › 工作区 里管理。

产物：线程产出的研报、widget、文件、截图，每件都记着来自哪个线程。显示在 线程 页签顶部的轮播和 档案 › 资料库 里。

记忆：MEMORY.md，沿用现有的记忆面板。

同一个 Bot 的线程共用工作区的资源和产物，但对话上下文各自独立，符合 Board → Bot → 线程 的层级。

### 线程状态分组

在后面「统一任务状态模型」的基础上，加一个 Projects 的「待查看」：线程已经产出结果（回复、PR、文件），等你看过再关闭。分组顺序是 需要你 → 进行中 → 待查看 → 等待中 → 空闲 → 已解决。

### 为此新增的接口

 | 
方法
 | 
作用

 | 
bot.workspace({ botId })
 | 
工作区概览：资源列表、各类产物数量、记忆摘要

 | 
bot.addResource / bot.removeResource
 | 
关联文件夹（走原生选择器）、上传文件；工具集和技能沿用现有 settings 方法

 | 
artifacts.list({ botId, threadId?, kind?, cursor })
 | 
产物列表，kind 为 pages / media / files

 | 
bot.routines({ botId }) / bot.setRoutine({ id, enabled })
 | 
档案 › 活动 里的定时任务

 | 
threads.list 改动
 | 
去掉 scheduled 页签，改为按状态分组返回，加 query 和 today 筛选

文件内容仍只经 Host 读取，界面层不拿 fs 能力。

## 现状

当前桌面端（examples/desktop-bot-app，界面在 nsh-app，main 上 b9e52d8 的 P0–P8 改版之后）是「Bot 私聊」结构：左栏是 Bot 列表，中间是和选中 Bot 的对话，右侧检查器默认关闭，含 Activity / Profile / Memory 三个页签。

 | 
方面
 | 
现在的做法
 | 
和 Duet 的差距

 | 
左栏
 | 
扁平 Bot 列表，行上有状态符号和待审批数
 | 
没有分组，没有「全部」聚合视图

 | 
对话
 | 
输入、回复、工作卡、内联审批、问题、widget
 | 
看不到 Bot 派出去的工作，委派结果只回流成一段回复

 | 
任务
 | 
检查器 Activity 页签里的「Turn n」，只列选中 Bot 的
 | 
没有标题，没有跨 Bot 汇总，状态只有 working/done/failed 等执行态

 | 
等待原因
 | 
Bot 级的 reason 只覆盖不可运行的情况
 | 
看不到「在等谁、等什么」

 | 
协调者
 | 
所有 Bot 都是 mainBot: false，outcome 只开放 delegate 和 ask_user
 | 
委派能力在 SDK 里，但界面没有把它当成主流程

 | 
定时
 | 
只有 dreaming 用到 routine
 | 
没有「定时任务」视图

 | 
群组
 | 
SDK 有 room（roomInput、提及模式），桌面端没接
 | 
没有群组频道

数据流方面：Host 每次变化推一个空的 state 提示，渲染层再拉 k8.view 和 activity.cards（最多 50 张、仅本次启动以来）。任务状态在渲染层 tasks.ts 里从卡片和对话项拼出来，不是 Host 的单一来源。

## Duet 体验拆解

Duet 好用的核心是：用户只和一个协调者说话，协调者把事情拆成任务，每个任务的状态和「在等什么」一眼可见。从截图里能拆出这些模式：

三栏：左侧频道树（「Everything」聚合 + 各频道 + 新建频道），中间是频道对话，右侧是本频道任务面板，可关闭。

协调者对话：用户在频道里下指令（「批准」「发 core 0.4.0」），协调者回复时把相关任务写成可点的链接（如「两个 repo 的地基方案」）。

任务以内联卡片出现：协调者派出任务时，对话里插一行「任务名 · Working」，状态实时变；任务后续的进展也以带任务链接的消息回到频道。

任务面板：今天 / 全部 / 定时 三个页签；每行 = 状态图标 + 标题 + 相对时间，第二行 = 状态词 + 原因，例如「Waiting on someone · 等八字线在本分支刷新架构投影」「Needs input · 确认 PR #492 是谁合的」。

四种状态：Working（转圈）、Needs input（醒目色，要用户动手）、Waiting on someone（等别的任务或外部事件）、Idle（没在跑也没结束）。

顶部活动提示：头像下方浮出「Running a command」，说明协调者此刻在做什么。

随手加任务：任务面板底部「Add a task…」，不必经过对话。

不可撤回操作先确认：协调者在发 npm 之前回头跟用户核对，用户一句话批准。

## 概念映射

按你说的，Bot 对应 Duet 的频道，Room 对应群组，其余基本一一对应；大部分能力 SDK 已有，缺的是「任务」这一层的身份和投影。

 | 
Duet
 | 
byok-sdk 对应物
 | 
已有
 | 
缺口

 | 
频道
 | 
Bot（一个 Bot 一个频道）
 | 
Bot 档案、对话、状态
 | 
频道图标/颜色、按组排序

 | 
群组
 | 
Room（多 Bot 群聊，提及模式）
 | 
createRoom、roomInput、updateRoom
 | 
桌面端未接入；room 席位只能发言、不能委派

 | 
Everything
 | 
跨所有 Bot 的聚合视图
 | 
无
 | 
新的 Host 投影

 | 
协调者
 | 
频道里的这个 Bot 本身
 | 
delegate 已开放，to 可指向自己
 | 
提示词和 outcome 要把「拆任务」当默认行为

 | 
任务
 | 
一次委派（Delegation）及其 bot_request 链
 | 
状态机：queued / waiting_device / running / reply_pending / reply_held / uncertain / resolved
 | 
标题、独立上下文、用户可直接在任务里发言、关闭

 | 
任务内联卡片
 | 
协调者 Turn 产生的委派
 | 
委派记录里有 fromTurnId
 | 
对话项新增 task 类型

 | 
Needs input
 | 
待答的 ask_user 问题、待批的审批、reply_held
 | 
都有
 | 
汇总成任务状态

 | 
Waiting on someone
 | 
等设备、等子任务回复、排队、等外部事件
 | 
结构状态有
 | 
人话原因（「等 xx」）没有

 | 
Idle
 | 
委派已回复但线程未关闭
 | 
无
 | 
需要「关闭任务」这个动作

 | 
定时
 | 
Routine
 | 
routine 账本、dreaming
 | 
桌面端没开放 routine 动作，也没投影

 | 
活动提示
 | 
ActivityCard.summary.activeTool
 | 
有
 | 
放到频道顶部

 | 
不可撤回操作先确认
 | 
confirmable_action + 审批卡
 | 
有
 | 
桌面端模板没有连接器，暂不涉及

## 新的界面结构

三栏布局：左栏是频道（Bot）和群组（Room），中间是频道对话，右栏是本频道的任务面板，默认打开，窄窗口下收起。

左栏：顶部「全部」看所有频道的任务；下面是频道（Bot）和群组（Room）两段，行尾只在需要你时出现 !。Bot 的设置、记忆和技能仍在右栏的「档案」页签里（原 Profile 页）。

中间：频道对话。协调者派出的任务以一行卡片插在对话里，状态实时变，点开进入任务线程（同一栏内切换，带返回）。顶部药丸显示协调者此刻在做什么（来自 activeTool）。输入框支持 @任务 直接对某个任务说话。

右栏：线程 / 档案 / 预览 三个页签（见「整合方案」）。线程页签里每行一个任务，第二行是「状态 · 原因」。底部「添加任务…」直接建任务。现在检查器里的 Activity（工具时间线、审批）变成任务线程里的展开区，不再单独占一个页签。

全部视图：选中「全部」时，中间显示跨频道的「需要你」队列（待答问题、待批审批），右栏显示所有频道的任务。

## 统一任务状态模型

任务状态由 Host 算一次，渲染层只显示，不再在 tasks.ts 里自己拼。状态取结构事实，原因文字优先用结构事实生成，模型给的说明只做补充。

 | 
状态
 | 
判定（按顺序，先命中先用）
 | 
第二行原因示例

 | 
需要你（Needs input）
 | 
有待答 ask_user、待批审批、委派 reply_held 或 uncertain
 | 
「需要你回答 · 选三家竞品」「需要批准 · 写入 2 个文件」

 | 
进行中（Working）
 | 
当前 Turn 为 processing，或委派 running
 | 
「进行中 · 正在运行 Bash」

 | 
等待中（Waiting）
 | 
排队、waiting_device、held: device_not_bound、在等子任务回复、reply_pending
 | 
「等待中 · 等『文案改写』完成」「等待中 · 等设备上线」

 | 
空闲（Idle）
 | 
没有未结束的 Turn，线程未关闭
 | 
「空闲 · 已回复」

 | 
已定时（Scheduled）
 | 
来自 routine，下次运行时间在未来
 | 
「每天 09:00 · 下次明天」

 | 
已结束
 | 
用户关闭，或失败/取消后关闭
 | 
只在「全部」里显示

「等待中」的原因里，如果在等别的任务，要带上那个任务的链接；模型可在 outcome 里给一句 status_note（≤120 字），只在没有结构原因时显示，避免模型说错状态。

## API 与 workflow 改动

采用你提的三层结构：Board → 频道（Bot / Room）→ 线程（任务）。线程本质是一个归属于某个 Bot 的会话，和 Claude Projects 的 threads 一样：有自己的上下文、标题和状态，用户可以点进去直接说话。

### 数据层级

Board：一个 Host 租户一个，就是左栏顶部的「全部」。汇总所有频道的线程和「需要你」队列。

频道：一个 Bot，或一个 Room。每个 Bot 频道有一条主线程（就是现在的对话），Bot 在主线程里做协调者。

线程 / 任务：由协调者委派创建（委派给自己就是本频道的任务，委派给别的 Bot 就落在对方频道、在本频道显示为外链），或用户「添加任务」创建，或 routine 创建。

### SDK（@byok-sdk/bot-collaboration）

这部分是第二阶段的改动，需要 ADR 和 docs/spec.md 修订。

新增 Thread 记录：id、botId、title、origin（coordinator / owner / routine）、delegationId?、closedAt?。主线程的 id 由 botId 导出，不单独存。

Turn 加 threadId；ContextPack 的历史按线程取，主线程只看到子线程的标题、状态和最后回复，不带全文。

delegate 的 outcome 项加必填 title（≤ 60 字）；受理时创建线程，其 bot_request Turn 属于该线程。hop 上限 4、回复 8 KB 上限不变。

新的 owner API：openThread(key, botId, { title, text })、input(key, text, botId, { threadId })、closeThread(threadId)、reopenThread(threadId)。

outcome 加可选 status_note。

状态归约放在 ./rules（纯函数 threadStatus(state, threadId)），桌面端和 Aiphabee 的托管 Host 共用同一份规则。

### 桌面端 bridge

按 CLAUDE.md 「不留兼容路径」，新方法上线时同时删掉被取代的旧方法。

 | 
新方法
 | 
作用
 | 
取代

 | 
board.view()
 | 
左栏：频道和群组、每个的「需要你」计数、Host 状态
 | 
k8.view 的 rail 部分

 | 
channel.view({ channelId })
 | 
主线程对话，含新的 task 对话项和顶部活动提示
 | 
k8.view 的对话部分

 | 
threads.list({ channelId | null, tab, cursor })
 | 
右栏任务；tab = today / all / scheduled，分页
 | 
activity.cards（只有本次启动、最多 50 张）

 | 
thread.view({ threadId })
 | 
任务线程的对话 + 工具时间线 + 审批
 | 
检查器 Activity 页签、activity.card

 | 
thread.open({ actionId, channelId, title, text })
 | 
「添加任务」
 | 
无

 | 
thread.send({ actionId, threadId, text })
 | 
在线程里发言；主线程也走这个
 | 
k8.send

 | 
thread.close / thread.reopen / thread.cancel
 | 
关闭、重开、停止
 | 
k8.cancel

activity.approve / activity.reject、Bot 设置相关的 k8.saveBot / k8.memory 等保留。Host 的变更提示增加变化范围（如 board、thread:<id>），线程多了以后不必每次全量重拉。

### 主流程

用户在频道主线程发消息，Bot 以协调者身份跑一个 Turn。

协调者直接回复，或委派出 1–2 个带标题的任务；对话里出现内联任务卡片，右栏出现新行。

任务线程在自己的上下文里跑；提问或审批会把它变成「需要你」，同时出现在「全部」的队列里。

任务回复后，主线程收到 bot_reply Turn，协调者用一句话带任务链接汇报；任务变为「空闲」，用户确认后关闭。

用户可以用 @任务 或点进线程直接说话，不经过协调者。

## 右栏：文档预览与浏览器

建议右栏做成「任务 / 预览 / 浏览器」三种内容可切换的面板，但不在应用里嵌入网页视图。文档预览用 NSH 原生组件渲染；浏览器由 agent 在独立进程里操作 Chrome，右栏只显示它的截图和步骤，用户要接手时用系统浏览器打开同一网址。

### 为什么不嵌 WebView

桌面端已不是 Electron/Tauri：ADR-052 选了 NSH Mixed（QuickJS 跑 TSX + Rust byok-shell），Owner 当时明确否定了 Electron 和 Tauri 的 WebView 路线。

ADR-052 D2 和 ADR-055 把 webview、network、fs、process 列为永久禁止的能力，原因是 UI 和持有 Host、custody 启动权限的 Shell 在同一个 OS 进程里，没有独立的渲染进程沙箱。

在这个进程里加载任意网页，等于把不可信网页内容放到能拉起 Host 和动钥匙的进程里，比现在的 Markdown 解析攻击面大得多。要改就得新写 ADR 推翻 D2，不建议。

### 三种做法对比

 | 
做法
 | 
依赖
 | 
隔离
 | 
agent 能操作
 | 
结论

 | 
应用内嵌 WebView
 | 
NSH webview 能力 / wry
 | 
与 Shell 同进程，无沙箱
 | 
需另接 CDP
 | 
不建议，违反 ADR-052 D2

 | 
agent 驱动独立 Chrome，右栏看截图与步骤
 | 
agent-browser（Apache-2.0）+ Chrome for Testing
 | 
Chrome 是独立进程，经 MCP 工具集走 Host
 | 
能
 | 
推荐

 | 
同上，换成 Playwright MCP
 | 
playwright-mcp（Apache-2.0）+ Node
 | 
同上
 | 
能
 | 
备选；需要 Node，且 repo 内没有实测证据

推荐 agent-browser 的原因：repo 里已经有它的接入文档和实测（docs/host-browser-desktop-toolsets.md，macOS 上 Codex 与 Pi 都跑通过，Windows 能启动并列出工具），走的就是 SDK 现成的 host MCP 工具集通道，不需要新的依赖类别。它自带截图、录制和 stream 视口推流命令，可以喂给右栏；推流在 NSH 里怎么显示需要实测。

### 预览面板能显示什么

Markdown、代码、纯文本：用现有 MarkdownView / TextView。

研报和 widget：沿用 ADR-056 和现有 widget 详情面板。

图片（含浏览器截图）：需确认 NSH 的图片组件可用。

PDF、Office、任意 HTML：不在应用内渲染，提供「用系统应用打开」。

文件内容只经 Host 读取，且只限该 Bot 的工作目录；界面层仍不拿 fs 能力。

### 需要补的接口

thread.artifacts({ threadId })：列出线程产生的文件、截图和研报。

preview.read({ artifactId })：Host 读文件并返回可渲染内容，带大小上限。

browser.view({ threadId })：最新截图、当前网址、最近几步动作。

「在浏览器中打开」继续走 links.ts 的 https 白名单。

要注意的是：agent-browser 的浏览器状态按 session 共享，不同任务之间不隔离；Pi 会忽略工具白名单，暴露整个工具集。上线前要给每个频道配独立的 session 配置，并在设置里说清楚。这部分放在第 3 阶段之后做。

### 桌面控制：agent-desktop 还是 Cua Driver

建议默认用 agent-desktop，把 Cua Driver 作为第二选择一起实测。两者都是独立进程，都能用 mcp 子命令以 stdio MCP 服务启动，能直接放进 SDK 现有的 mcpToolsets，不需要 NSH 界面层增加任何能力，符合 ADR-052 D2。

 | 
项目
 | 
agent-desktop（Vercel Labs）
 | 
Cua Driver（trycua/cua）

 | 
许可
 | 
Apache-2.0
 | 
Driver 本体 MIT；可选的 cua-perception 扩展含 AGPL-3.0 模型；Cua Spaces 是 FSL-1.1-MIT

 | 
平台
 | 
macOS、Windows、Linux（x64 / ARM64）
 | 
macOS、Windows、Linux

 | 
工作方式
 | 
读取系统无障碍树（AX / UI Automation / AT-SPI），按 ref 操作；默认不动鼠标、不抢焦点
 | 
后台操作原生应用和浏览器，平台支持时不动鼠标、不抢焦点

 | 
权限控制
 | 
由调用方限制；只有 Codex 会按 approveTools 白名单过滤工具
 | 
自带权限模式（--grant、CUA_DRIVER_PERMISSION_MODE）和本地操作历史

 | 
在本 repo 的证据
 | 
已写进 docs/host-browser-desktop-toolsets.md；macOS 和 Windows 上都能启动并列出工具，交互调用未测
 | 
无

 | 
安装
 | 
npm、Homebrew 或 GitHub Releases 的原生包
 | 
官方安装脚本（curl | bash、irm | iex），与 Cua 平台其他组件一起提供

推荐 agent-desktop 的理由：它和 agent-browser 出自同一家，接入方式和文档都一样，repo 里已有配置和部分实测。它优先用无障碍树而不是截图，文本模型也能用，对 BYOK 用户更省 token。Cua Driver 的权限模式很有吸引力，值得一起测。关于「Google 推荐」，我只找到 Cua 自己写的 Gemini computer use 接入指南，没找到 Google 官方的推荐。

上线前要实测的点：

打包后的 macOS 应用里，辅助功能和屏幕录制权限记在哪个应用名下（现在只测过终端启动）。

Windows 上的交互调用，两个都测。

Pi 会忽略工具白名单：桌面控制的危险动作（写入、发送、删除）需要 Host 侧审批，不能只靠 runtime。

不安装、不打包 cua-perception（AGPL）。

右栏上，桌面控制和浏览器共用同一个「动作 + 截图」视图：agent-desktop 的快照是 JSON，可以渲染成元素列表，不一定需要截图。

## Routines：事件驱动的触发与监察

参考 Grok Bot 1.4.0 的做法，routine 从「定时去看」改成「事件到了才跑」：没命中的事件不启动任何一次模型运行，省掉空跑的 token。盯数据的检查放在用户自己的 Cloudflare 账号里跑，命中后用 webhook 唤醒 Bot。

### 触发模型

 | 
触发类型
 | 
来源
 | 
谁来判断

 | 
schedule
 | 
定时（沿用现有 routine）
 | 
Host

 | 
event
 | 
Slack、GitHub、邮件、行情或公告推送等 webhook
 | 
Worker 的过滤条件，不经模型

 | 
watch
 | 
没有推送的数据源或网页，定时取数后比较条件
 | 
Worker 的阈值与冷却，不经模型

每个 event / watch 触发都对应 Bot 下的一条常驻线程。平时在「等待中」，命中时写入一条记录、转到「需要你」并唤醒 Bot 解读。触发设置只是配置（数据源、条件、频率、冷却、持续次数），Worker 用 SDK 固定模板部署，不让模型写代码。

### 在用户的 Cloudflare 上执行

引导用户连接 Cloudflare，只要求部署 Worker 和读写 Durable Object 所需的最小权限；数据 API 密钥存成用户账号里的 Worker secret。

免费版每个账号只有 5 个 Cron Trigger，所以只设一个每分钟触发的总调度，从 Durable Object 里挑出到期的监察，批量取数（每次调用最多 50 个子请求）。

免费版 KV 每日只有 1,000 次写入，状态（上次的值、冷却计时、命中记录）放在 Durable Object 的 SQLite（每日 10 万行写入），且只在状态变化时写。

粗算：20 个监察每分钟检查一次，一天约 2.9 万次，远低于免费的每日 10 万次请求。连接卡上显示今日用量占免费额度的比例。

没连 Cloudflare 的用户退回到 Host 本地轮询，只在电脑开着时生效，界面上标明运行位置。

### Webhook 唤醒

命中后 Worker POST 到 Bot 的 webhook：云端直接打 byok-host 端点；桌面经 Cloudflare Tunnel 打到本机 Host。

每个 Bot 一个 HMAC 密钥签名；事件带幂等 ID；失败按退避重试，超过次数进收件箱，Host 上线后补送。

载荷：Bot ID、线程 ID、触发器 ID、命中数据和时间戳。Host 写入线程后再唤醒 Bot。

SDK 侧设上限（每 Bot 每小时运行次数、每 routine 触发器数）加冷却，防止行情剧烈波动时刷爆 token。

### 界面

档案 › 动态分成「定时任务」和「事件与监察」两组。后者顶部是「连接 Cloudflare」引导卡；每条显示运行位置（Cloudflare 或本机）、最新值与小走势图、最后检查时间、命中次数，可暂停。

### Bot 技能：cloudflare-watch-routines

给 Bot 配一个技能包，教它把「帮我盯住…」这类需求变成触发配置并部署。分工按 spec 的凭据隔离边界：技能包只能是内容，不能带命令或凭据，所以 Bot 不写 Worker 代码、也碰不到 Cloudflare token，部署由 Host 工具执行。

Bot 的步骤：选触发类型（能推送就用 event，否则 watch）→ 查前置条件 → 写配置（数据源、条件、频率、sustain、cooldown、交易时段）→ 试跑并给用户一句话确认 → 部署 → 命中时在常驻线程里解读。

需要 Host 提供的工具：routines.status、routines.sources、routines.requestCloudflare、routines.requestSecret、routines.dryRun、routines.deploy、routines.update、routines.pause、routines.remove。

Worker 模板随 SDK 发布并经过审查，一个账号只部署一份，所有监察共用一个每分钟的 cron。

草稿：/mnt/project-files/byok-routines/skills/cloudflare-watch-routines/SKILL.md。

参考：Grok Bot 1.4.0、Workers 价格、Workers 限制。

## 分阶段计划

先用现有 SDK 能力把界面换成三栏，验证体验后再改 SDK。每阶段一个 PR，都从 main 开分支；第 1 阶段等 #2705 合并后再动 nsh-app 的壳层代码。

 | 
阶段
 | 
内容
 | 
是否改 SDK
 | 
完成标志

 | 
0 设计定稿
 | 
本文定稿，开父 issue；写 ADR 草稿（线程模型）；在 Gallery 里做三栏静态稿
 | 
否
 | 
你确认映射和层级

 | 
1 三栏壳
 | 
左栏加「全部」；右栏任务面板常驻；任务暂时 = 委派 + Turn；Host 算统一状态和原因；对话里加内联任务卡片；顶部活动提示
 | 
否，只改桌面端 Host 和 nsh-app
 | 
对话里能看到委派出去的工作及其状态

 | 
2 线程模型
 | 
bot-collaboration 加 Thread、threadId、按线程取历史、委派标题、owner 线程 API、status_note、threadStatus 规则；桌面端换成 board / channel / thread 方法并删除旧方法
 | 
是，ADR + spec + 账本迁移
 | 
点开任务能在它自己的上下文里对话，能关闭

 | 
3 群组与定时
 | 
桌面端接入 Room 作为群组频道；开放 routine 动作并投影到「定时」页签
 | 
小改
 | 
群组和定时任务可用

 | 
4 打磨
 | 
@任务 补全、快捷键、动效清单（DESIGN.md 新章节）、Windows 验收、Aiphabee 的 byok-host 升级
 | 
否
 | 
两端都能用

整合 Projects 之后的安排：右栏三页签和档案页里的「工作区」放进第 1 阶段，资源先展示已有的工具集、技能和记忆；产物轮播、artifacts.list 和按线程归属产物放进第 2 阶段，因为它们依赖线程模型；关联文件夹和上传文件放进第 3 阶段。

## 风险与未决问题

 | 
风险
 | 
影响
 | 
应对

 | 
一次 outcome 最多 2 个跨 Bot 委派项
 | 
协调者一轮只能派 2 个任务
 | 
第 2 阶段评估是否放宽；不放宽时协调者分多轮派

 | 
每条消息先过协调者
 | 
BYOK 用户的 token 花费上升
 | 
@任务 直达；简单问题协调者直接答，不派任务

 | 
第 1 阶段任务没有独立上下文
 | 
自委派的任务会看到整个频道历史，上下文互相干扰
 | 
第 1 阶段只作界面验证，线程隔离在第 2 阶段做

 | 
账本加 threadId
 | 
已有账本要迁移，按规则不留兼容路径
 | 
一次性迁移：已有 Turn 全部归入主线程；已有委派各生成一个线程

 | 
Aiphabee 依赖 bot-collaboration
 | 
packages/byok-host 和 local-agent 要跟着改
 | 
第 2 阶段的 ADR 里写清升级步骤，第 4 阶段做

 | 
模型给的 status_note 不准
 | 
状态描述和实际不符
 | 
结构原因优先，模型说明只在没有结构原因时显示

 | 
与进行中的 #2705 / #2704 冲突
 | 
同改 nsh-app 的壳层和 DESIGN.md
 | 
第 1 阶段等 #2705 合并后从 main 开始

未决问题：

Room 里的 Bot 能否派任务？现在 room 席位只能发言，不能委派。

委派给别的 Bot 的任务，归属发起方频道还是执行方频道？本文假定归执行方，发起方显示外链。

任务完成后自动关闭，还是保持「空闲」等用户确认？本文假定等用户确认。

","complete":true},"frame":{"slug":"b0819fef-b8f2-4e6a-beb4-39c5a557a5d1","url":"https://claude.ai/artifact/No9vaadDX7QRsdJNrAPGBJ","artifactUrl":"https://claude.ai/artifact/No9vaadDX7QRsdJNrAPGBJ"}}

This doc takes suggestions. Rewording what is already here ("tighten", "improve", "review", "clean up", "this is clunky") → lay the changes in the doc as suggestions: guide( items = ["topic.index", "topic.suggestions"] ) first. Small fixes met on the way (a typo) go in as suggestions with them. The same when asked to suggest, propose or mark up, when the person wants to look before it goes in, and for a question that invites changes ("Any suggestions?", "What would you change?"): suggestions in the doc on this reply, not a list in chat and not comments. An ask for only an exact fix (a typo, a stated fact), new content, a delete or a move → save the edit as usual; the same in a doc you made in this chat, for a rewrite of the whole doc, when told to edit directly, and on an unattended run. While the person is in Suggesting mode, lay it as a suggestion. The person tells you in chat to go ahead with suggestions you laid on an earlier reply ("go ahead", "do the second one") → accept the ones they mean (topic.suggestions), rather than write the change again. Any other question about the doc → answer in chat.