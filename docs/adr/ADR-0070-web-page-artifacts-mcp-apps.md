---
schemaVersion: archcontext.adr/v1
title: 网页 Artifact：MCP Apps 格式、Host 保存版本、在默认浏览器中打开
decidedAt: 2026-12-11
appliesTo:
  - capability.sdk.sdk-root
  - module.sdk.ui-runtime
---

# ADR-0070：网页 Artifact

> **来源与追踪**：Owner 2026-12-11 问「有没有开源的类似 Claude Artifacts 的方案可以参考加到 Byok 里」。调研结论见本 ADR §1 与 §7。
> **签核记录**：Owner 于 2026-12-11 裁定显示位置：**在默认浏览器中打开**，不在 NSH 内嵌 WebView，不放宽 [ADR-052](./ADR-0052-desktop-native-ui-nsh-mixed.md) D2。同日 Owner 同意网页 Artifact 与 dynamic widget（gen-ui，ADR-068）的 NSH 模块分开（D1）。§6 的 O1–O4 待 Owner 裁定；裁定前本 ADR 只是草案，不进实现。
> **承接**：[ADR-052](./ADR-0052-desktop-native-ui-nsh-mixed.md) D2（禁止 `webview`）、[ADR-056](./ADR-0056-desktop-dynamic-reports.md) D17/D18（`shell.saveFile`、`shell.print` 把自带样式的 HTML 交给浏览器）、[ADR-058](./ADR-0058-external-effect-tools.md)（截图在执行进程内重编码成规范 PNG）、[ADR-068](./ADR-0068-gen-ui-a2ui.md)（A2UI 生成式 UI；§5 把 A2UI 的 `McpApp` 组件留在本 ADR 外）。

## 1. 背景

Claude Artifacts 让模型写一个完整的网页或小应用（计算器、流程图、幻灯片、交互演示、小游戏），在沙箱里实时预览，保留每个版本，可以分享。

公版桌面应用今天有：
- A2UI 卡片与研报（ADR-068）：原生渲染，数字由 Host 核实，带 `rev` 与跨 Turn 修改。
- Library 与轮播（#2733）、CSV 导出（ADR-056 D17）、打印成 HTML 交给浏览器（ADR-056 D18）。
- fin-ui 金融组件。

缺的是**模型自由写的页面**，以及把它交给别人看。

调研（2026-12-11）的结论：
- 开源的同类产品都是网页聊天应用，在 iframe 里跑模型写的代码：LibreChat（MIT，Sandpack，需要打包服务器）、Vercel Chat SDK（Apache-2.0）、E2B Fragments（Apache-2.0，云端 microVM）、Open WebUI（自定义许可，有品牌条款）、LobeChat（LobeHub 社区许可）。NSH 进程内禁止 WebView，这些都不能直接搬。
- 值得采用的是协议：**MCP Apps**（SEP-1865，规范版本 2026-01-26，`@modelcontextprotocol/ext-apps` 2.0.4，MIT）。资源类型 `text/html;profile=mcp-app`，宿主与页面之间是 `ui/*` 的 postMessage JSON-RPC，宿主默认 CSP 禁止联网。Claude、ChatGPT、VS Code、Goose 等已支持。
- 浏览器本身就是最成熟的沙箱；ADR-056 D18 已经用「写一份自带样式的 HTML，交给默认浏览器」交付打印。

## 2. 决定

### D1. 两档，各管各的

| 档 | 用途 | 渲染 | 数字 |
|---|---|---|---|
| A2UI 卡片与研报（ADR-068） | 行情、财报、估值等已核实数据 | NSH 原生 | Host 绑定，可追溯 |
| 网页 Artifact（本 ADR） | 自由页面与小应用 | 用户的默认浏览器 | 模型写的，标明「AI 生成，数据未核实」 |

- 网页 Artifact 不进 A2UI 目录，不经 ADR-068 的 Host 绑定 profile，也不能引用（cite）研报块。
- 需要已核实数据的场景仍用 A2UI；模型工具说明里写明这一分工。
- 代码分开（Owner 2026-12-11）：网页 Artifact 的 Host 服务、外壳生成器与 nsh-app 功能目录各自独立，不放进 widget、研报或 gen-ui 的模块，也不复用它们的条目与存储类型。

### D2. 格式：MCP Apps 资源

- 一个页面版本是一份自包含的 HTML，按 MCP Apps 的 UI 资源处理：`mimeType` 为 `text/html;profile=mcp-app`。
- 第一期内容类型：HTML（含内联 SVG、内联脚本与样式）。Markdown 与 Mermaid 不单列，模型直接写 HTML。React 见 §5。
- 上限：单个版本至多 2 MiB（UTF-8 字节）；每个页面至多 50 个版本；每个 Bot 的页面总量与配额在实现切片里定值，记入 `docs/spec.md`。
- 页面不能声明外部来源：模型写的页面一律用 MCP Apps 的默认 CSP（`default-src 'none'`，脚本与样式只允许 `'self' 'unsafe-inline'`，图片与媒体只允许 `'self' data:`，`connect-src 'none'`）。`_meta.ui.csp` 与 `_meta.ui.permissions` 在模型通道上不收。

### D3. 模型面：两个工具

- `create_page({ title, html })`：新建页面，返回 `{ pageId, version: 1 }`。
- `update_page({ pageId, edits | html, note? })`：`edits` 是按原文查找替换的数组（每项 `{ find, replace }`，`find` 在当前版本中必须恰好出现一次），或整份 `html`。成功后版本加一，返回 `{ pageId, version }`。
- 两个工具与 `render_widget` 一样，是桌面 Host 登记的 task-scoped host MCP toolset（ADR-053 D5 的声明方式），只写 Host 自己的存储，声明为只读。
- 校验失败 fail closed，错误码说明哪一条规则（字节上限、`find` 次数、版本上限）。

### D4. 存储与版本

- Host store 每个页面一行（`pageId`、`botId`、`threadId`、标题、当前版本），每个版本一行（版本号、HTML、`note`、时间）。旧版本全部保留，到上限后拒绝新版本，由模型新建页面。
- transcript 中新增条目 kind `page`，key `p<pageId>`，显示标题、版本号、「在浏览器中打开」按钮与「AI 生成，数据未核实」提示，固定高度（ADR-053 D2 的规则）。
- Library 新增「页面」分类，列出页面与版本；打开任一版本都走 D5。

### D5. 在默认浏览器中打开（Owner 2026-12-11 裁定）

- 新增 bridge `shell.openPage({ botId, pageId, version? })`：Host 生成一份**外壳文件**，壳层把它写进应用数据目录下的 `pages/`，再用打开 `shell.print` 文档的同一原生调用交给默认浏览器。渲染层不能指定路径，也不能传 HTML。
- 外壳文件是一个最小的 MCP Apps 宿主：
  - 外壳自身的 CSP 为 `default-src 'none'`，只放行按哈希的宿主脚本与内联样式。
  - 页面 HTML 以 JSON 内嵌在外壳里，宿主脚本把它装进 `<iframe sandbox="allow-scripts" srcdoc=…>`：不带 `allow-same-origin`，页面是不透明源，读不到外壳与文件系统；不带 `allow-top-navigation`、`allow-popups`、`allow-forms`。
  - 宿主脚本实现 MCP Apps 的 `ui/initialize` 与 `ui/notifications/size-changed`，按 MCP Apps 的方式把 `HostContext`（`platform: "desktop"`、主题、语言）交给页面。第一期不实现需要回到 Host 的方法（`ui/message`、`tools/call`、`ui/update-model-context`）：外壳是静态文件，没有通往 Host 的通道。
  - 外壳上方是一条固定说明：页面标题、版本、「AI 生成，数据未核实」。
- 同一份外壳文件就是导出物（D7）。
- 不改 ADR-052 D2：NSH 进程不渲染 HTML，不新增能力；模型写的代码只在用户浏览器的沙箱里运行。

### D6. 缩略图

- 外部操作的浏览器开着时（ADR-058，agent-browser），Host 在新版本写入后让执行进程用无头浏览器打开外壳文件截图，按 ADR-058 的规则重编码成规范 PNG，交给 Library 与 transcript 卡片。
- 浏览器关着时显示通用页面图标，不提示用户去开。

### D7. 分享

- 导出：「存为文件…」经现有 `shell.saveFile` 存下 D5 的外壳文件，单个 `.html`，任何浏览器都能打开，不依赖网络。
- 发布到网址见 O4。

## 3. 对现有决定的处置

- ADR-052 D2：不变。
- ADR-056 D18：不变；`shell.openPage` 复用它打开文件的原生调用与数据目录规则。
- ADR-068 §5：「A2UI MCP 目录的 `McpApp` 组件」仍不在 A2UI 内渲染；MCP Apps 内容改由本 ADR 的网页 Artifact 承接（O3）。ADR-068 §5 加回链。

## 4. 对下游的约束

| 约束 | 保护的不变量 | 下游怎么在约束内做同一件事 |
|---|---|---|
| 模型写的 HTML 不进 NSH 进程，只在浏览器的不透明源 iframe 里运行 | NSH 进程的能力边界（ADR-052 D2）与 Host 的凭据不暴露给模型代码 | 要在 App 里显示，用 A2UI 组件；要交互页面，用网页 Artifact |
| 模型通道上的页面没有外部来源与额外权限 | 页面不能把用户数据发到网络，也不能拉远程脚本 | 需要的库与数据直接内联进 HTML；需要实时数据时用 A2UI 或等 O1 (b) 的通道 |
| 网页 Artifact 带「AI 生成，数据未核实」提示，不能引用研报块 | 用户能分清已核实数据与模型写的数字 | 已核实数据走 A2UI 与 Host 绑定 |

## 5. 不在本 ADR 内

- React 与 JSX：第二期，用 sucrase（MIT）在 Host 编译，React 等库随应用打包，不走 CDN。另开 ADR 修订 D2。
- 在 NSH 内嵌预览（Owner 2026-12-11 未选）。
- AiphaBee Web 端的页面显示。

## 6. Owner 问题

| # | 问题 | 选项 | 建议 |
|---|---|---|---|
| O1 | 第一期页面能否回传 | (a) 静态外壳文件，页面不能给 Bot 发消息或调工具；(b) Host 在 loopback 上另起一个只服务页面的监听，用一次性令牌打开，实现 `ui/message` 与 `tools/call` | (a)：零新增监听、零新增攻击面，导出物与打开的文件是同一份。(b) 留作后续切片，做时再定令牌与工具允许清单 |
| O2 | 模型面 | (a) D3 的两个工具；(b) 只有一个工具，每次传整份 HTML | (a)：小改动不必重传整页，和 Claude Artifacts 的 update 一致 |
| O3 | 已连接的第三方 MCP server 带 `_meta.ui.resourceUri` 的工具结果怎么显示 | (a) 第一期就按 D5 打开（工具输入与结果内嵌进外壳，经 `ui/notifications/tool-input` 与 `tool-result` 交给页面）；(b) 后续切片 | (b)：第三方页面通常要 `tools/call` 回连，静态外壳里多半不能用，等 O1 (b) 一起做 |
| O4 | 发布到网址 | (a) 不做，只导出文件；(b) 发布到用户自己的 Cloudflare 账号（Settings › Connectors 已连接时），我们零云成本 | (b) 作为后续切片：用户已有 Cloudflare 连接，`cf` CLI 已预装（Owner 2026-12-07） |

## 7. 实施切片（裁定后）

| 切片 | 内容 | 执行 |
|---|---|---|
| S1 | Host：两个工具、校验、存储、`page` 条目投影；外壳生成器与 `shell.openPage`（bridge 升一版）；导出 | agy |
| S2 | nsh-app：transcript 卡片、Library「页面」分类与版本列表（浅色与深色截图） | Claude |
| S3 | 缩略图（D6） | agy |
| S4 | O1 (b) 回传通道与第三方 MCP Apps（O3） | 另行裁定 |
| S5 | 发布到 Cloudflare（O4 b） | 另行裁定 |

## 8. 参考

- [MCP Apps 概览](https://modelcontextprotocol.io/extensions/apps/overview) 与 [规范 2026-01-26](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx)
- [LibreChat Artifacts](https://www.librechat.ai/docs/features/artifacts)
- [Vercel Chat SDK Artifacts](https://chat-sdk.dev/docs/customization/artifacts)
- [E2B 开源说明](https://e2b.dev/open-source)
- [Open WebUI 许可](https://docs.openwebui.com/license/)
