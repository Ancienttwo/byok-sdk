---
schemaVersion: archcontext.adr/v1
title: nsh-app 外观分三层：平台默认值、语义 token、组件；组件只读语义 token，平台选值暂留在 src/ui
status: proposed
decidedAt: 2026-12-03
appliesTo:
  - sdk-root
---

# ADR-054：nsh-app 的平台默认值与语义 token

> **来源与追踪**：总 issue [#2694](https://github.com/Ancienttwo/byok-sdk/issues/2694)（nsh-app UI 改版），本 ADR 由子 issue [#2695](https://github.com/Ancienttwo/byok-sdk/issues/2695)（P0：token 与 ui 层）产出，约束 [#2703](https://github.com/Ancienttwo/byok-sdk/issues/2703)（P8：Windows 对齐）以及之后所有改 `nsh-app/src/ui` 外观的工作。承接 [ADR-052](./ADR-052-desktop-native-ui-nsh-mixed.md) D6（功能页只组合 `ui` 层、不写颜色圆角字号字面值、主题色以语义 token 定义在 `nsh.json` `"theme"`）。
> **依据**：Owner 在 #2694 的裁定（[决议记录](https://github.com/Ancienttwo/byok-sdk/issues/2694#issuecomment-7384919642)）D8（圆角与质感）、D9（写本 ADR）、D10（`bubble-user`，不加 `attention`）；设计画布 Tokens 画板（三层结构、圆角档位与质感）；NSH pin `2964346` 的源码（下文以 `nsh:` 前缀引用该 rev 的路径）。
> **状态说明**：`proposed`。D8–D10 已由 Owner 裁定；本 ADR 记录 D9 的约束与过渡做法。迁移条件（NSH theme 支持按平台分值）满足并完成迁移后，删除 §2 D3 的过渡代码，本 ADR 晋升 `accepted`。

## 1. 背景

改版后 nsh-app 在 macOS 与 Windows 上的外观不同：macOS 用 iOS 系统色与圆角 14 / 10 / 8（消息输入框和气泡 20），Windows 用 Fluent 圆角 8 / 4（消息输入框 12）。下游 brand 要能只改 token 就换成自己的风格，结构、交互、状态语义都不变。

问题在于 NSH `2964346` 的 theme 只能按外观分值，不能按平台分值：

- `nsh.json` 的 `"theme"` 是 shadcn registry 的 `cssVars`，只有 `theme`（两种外观共用）、`light`、`dark` 三段（`nsh:docs/dev/components.md:785-794`）；解析时只读这三段，light 之上叠 dark（`nsh:crates/nsh-base/src/theme.rs:482-486`）。没有 macOS、Windows 之类的平台段。
- theme 里「token 没有的值类型」（阴影、字距）会被丢弃（`nsh:docs/dev/components.md:790`）。阴影只能放在 `nsh.json` `"tailwind"` 的 `"shadow"`（`nsh:crates/nsh-core/src/tailwind/theme.rs:611-622`），而那一份不分外观，也不分平台。
- class 的平台变体只有 `ios:`、`android:`、`web:`（以及 `terminal:`），没有 `macos:`、`windows:`（`nsh:crates/nsh-core/src/tailwind/mod.rs:1298-1309`，`nsh:docs/dev/styles.md:42-43`）。
- 运行时可以 `setTheme(theme)` 整份替换（`nsh:docs/dev/components.md:807-810`），但它要求整份 theme 文件，nsh-app 要在 JS 里再存一份 Windows 版完整 theme，等于两个 token 来源。

## 2. 决定

### D1. 三层结构

1. **平台默认值**：macOS 一套、Windows（Fluent）一套；Linux 用语义 token 的默认值（即 macOS 一套）。公版自带，下游一般不动。
2. **语义 token**：`nsh.json` `"theme"`（颜色分 light / dark，圆角在 `theme` 段两种外观共用），加上 `"tailwind"` `"shadow"` 里的 `shadow-raised`。这是组件唯一读取的一层，也是下游唯一覆盖的一层。值的说明以 `nsh-app/DESIGN.md` §2–3 为准。
3. **组件**：`nsh-app/src/ui/*`。只用语义 token 的 class（`bg-card`、`border-border-subtle`、`rounded-(--radius-control)`），不出现 hex、圆角、字号字面值，不读 `platform`。功能页只组合 `src/ui`（ADR-052 D6）。

状态符号（`✓ ▲ ! ◐ ■ ⊘ ✕ ?`）和文案不属于 token，下游改不了，保证换色之后状态仍然看得懂。

### D2. 本次新增的语义 token（Owner D8、D10）

- 圆角按角色分四档，由外向内递减：`radius`（卡片 14）、`radius-control`（按钮与输入 10）、`radius-inner`（内层 8）、`radius-composer`（消息输入框与气泡 20）。
- `border-subtle`：卡片与输入框的 1px 细描边，light 黑 8%，dark 白 8%。
- `shadow-raised`：浅色模式输入框的很轻阴影；放在 `"tailwind"` `"shadow"`，暗色由 `src/ui` 用 `dark:shadow-none` 关掉（见 §1 第二点）。
- 暗色表面改为三层系统灰：`background` `#1c1c1e`、`card` `#2c2c2e`、`popover` `#3a3a3c`，不用纯黑。
- `bubble-user` / `bubble-user-foreground`：默认 `var(--primary)` / `var(--primary-foreground)`，让 brand 能把用户气泡和主按钮做成不同颜色。
- 不加 `attention`：它与 `warning` 同值同义，需要的地方用 `warning`；等下游真要分开再加。不加 `ai-surface`（#2694 D13）。

### D3. 过渡：NSH theme 支持按平台分值之前，平台选值只在 `src/ui/tokens.ts`

- Windows 的平台默认值以 `windows-radius`、`windows-radius-control`、`windows-radius-inner`、`windows-radius-composer` 四个 token 写在同一份 `nsh.json` `"theme"` 的 `theme` 段（8 / 4 / 4 / 12）。它们属于第 1 层，只是暂时借住在语义文件里；组件不直接引用。
- `src/ui/tokens.ts` 是全应用唯一按 `platform.os` 分支选外观的地方：`radiusClass(role)` 按平台返回 `rounded-(--radius…)` 或 `rounded-(--windows-radius…)`；组件只说要哪个角色（`card`、`control`、`inner`、`composer`），不知道平台。Windows CJK 字体（ADR-052 D4）的 `platformTextFont()` 也放在这里。
- 开发构建的 Gallery 可以用 `setPlatformLookPreview` 在本机预览另一个平台的圆角，以便在一个窗口里核对两个平台；它只换 `radiusClass` 的结果，不换跟随真实 OS 的 CJK 字体。
- Windows 的颜色（Mica 底、Fluent 强调色、暗色 `#202020` 等）不在本 ADR 落地，由 #2703 按同一做法扩展这张平台表：需要按平台分值的颜色同样以 `windows-*` token 写进 `nsh.json`，由 `tokens.ts` 选择。
- 否决方案：在组件里写 `platform.os === "windows" ? … : …`（违反 D1 第 3 层，平台判断散到每个组件）；在 `src/ui` 里写 Windows 圆角字面值（`rounded-[8px]`，token 来源一分为二，下游改不到）；启动时用 `setTheme` 换一整份 Windows theme（JS 里多一份完整 theme，且会盖掉下游在 `nsh.json` 里的覆盖）。

### D4. 迁移与删除

迁移条件：钉版 NSH 的 theme 能按平台给同一个 token 不同的值（例如 `cssVars` 增加平台段，或 class 支持 `macos:` / `windows:` 变体并能作用于 token）。确认方式：在新 pin 的源码里找到对应解析代码与测试，并记录引用位置。

满足后在同一个 PR 里：

1. 把 `windows-radius*`（以及 #2703 加入的 `windows-*` 颜色）移到 NSH 的平台层，用语义名（`radius`、`radius-control`……）承载 Windows 的值；
2. 删除 `nsh.json` 里的 `windows-*` token、`tokens.ts` 的平台表与 `platformLook` / `setPlatformLookPreview`，`radiusClass` 退化为固定的语义 class（或直接写回各组件）；
3. 改写 `src/ui/theme.test.tsx` 中断言平台表的用例，改为断言 `platform: "windows"` 下语义 token 解析出的值；
4. 更新 `nsh-app/DESIGN.md` §2–3，并把本 ADR 晋升为 `accepted`。

两套做法不并存。

## 3. 对下游的约束

| 约束 | 保护的不变量 | 下游怎么在约束内做同一件事 |
|---|---|---|
| 组件（`src/ui/*`）与功能页只读语义 token，不写 hex / `rgb()` / 色板 class、圆角与字号字面值，不按 `platform` 分支选外观 | 换肤只动一个文件；同一个组件在每个平台、每种外观下由同一份 token 决定，下游覆盖不会漏掉某个平台或某个组件 | 换风格时只覆盖 `nsh.json` `"theme"`（及 `"tailwind"` `"shadow"`）里的语义 token；缺某种外观就在 `src/ui` 加 variant 或新语义 token（同时写进 `DESIGN.md` §3，light 与 dark 都给值） |
| 过渡期内平台选值只在 `src/ui/tokens.ts`；Windows 的平台默认值只以 `windows-*` token 写在 `nsh.json` | 平台差异只有一个入口，迁移时能整体删除；token 仍只有一个来源 | 要改 Windows 外观，改同一份 `nsh.json` 里的 `windows-*` token；需要新的平台差异时扩展 `tokens.ts` 的平台表，不在组件里判断平台 |
| 状态符号与文案不是 token | 换色后状态仍可读，颜色从不单独表意 | brand 只改颜色；状态仍由符号 + 已翻译的短标签表达 |
| 对比度由 `src/ui/theme.test.tsx` 守门：正文对 4.5:1，状态胶囊 3:1，`DESIGN.md` §3 列出的 iOS 取舍项不低于 3:1 | 覆盖后的 token 不会让正文读不清 | 覆盖 token 后跑 nsh 测试；不过线就调整色值，或在 `DESIGN.md` §3 记录新的取舍并经 Owner 同意 |

## 4. 不在本 ADR 内

- Windows 的颜色、Mica 底、标题栏与窗口按钮（#2703）。
- Linux 跟随 GTK 主题取值（目前 Linux 用语义默认值）。
- `ai-surface`（#2694 D13）与 `attention`（D10 决定不加）。
- 推动 NSH 上游支持按平台分值的 theme；本 ADR 只规定支持之后怎么迁。

## 修订（2026-12-03，[#2703](https://github.com/Ancienttwo/byok-sdk/issues/2703) Windows 平台表）

依据：#2703（P8）与 Win-Main、Win-Settings、Win-HostState 画板；NSH `2964346` 的 `crates/nsh-core/src/desktop/window.rs`（`Backdrop`）、`crates/nsh-platform-windows/src/shell.rs`（`set_material`：`"window"` → `DWMSBT_MAINWINDOW`，Windows 11 22H2 之前静默无效）、`crates/nsh-core/src/access.rs`（`deny_window_attributes` 只管 `level` 与 `pointerEvents`）、`crates/nsh-platform-windows/src/chrome.rs`（应用菜单在系统标题栏下作为 Win32 菜单栏，快捷键照常匹配）。

- D3 的平台表按同一做法扩展（细节见 `nsh-app/DESIGN.md` §20）：
  - 颜色：`windows-primary` / `windows-primary-foreground`（Fluent 强调色）与 `windows-bubble-user` / `windows-bubble-user-foreground`（默认等于 Windows 强调色），light / dark 都给值，写在 `nsh.json`；`tokens.ts` 的 `accentClass(role)` 按平台选择。表面色（`background`、`card`、`popover`、`sidebar`）不分平台：Fluent 的值与语义值只差几个单位，而页面表面由 `App.tsx` 与功能页直接命名，不应为此引入平台判断。
  - 结构差异（同一组件在两个平台上的形状不同，不是同一 token 的不同值）：`focusRingClass()`（Fluent 焦点框为前景色描边）、`switchLook()`（Fluent 开关与 On / Off 文字）、`noticeLook(tone)`（Windows 为 InfoBar）、`settingsLook()`（Windows 每行一张卡片、带图标）。组件仍只问角色，不读 `platform`；Gallery 预览一并切换。
  - `windowBackdrop()`：主窗口在打开前设置 `backdrop`，Windows 为 `"window"`（Mica），其余为 `"none"`；跟随真实 OS，不随 Gallery 预览。不新增 `capabilities`。
- D4 迁移补充：颜色 token 按原步骤并入 NSH 平台层；结构差异只有在 NSH 支持 `windows:` / `macos:` class 变体后才能迁出——届时每个表项改写为组件里的平台 class 变体，删除对应的 `*Look()` 函数，同一个 PR 完成，两套做法不并存。若 NSH 只支持按平台分 token 值而不支持 class 变体，结构表继续留在 `tokens.ts`，本 ADR 记录该剩余项后再晋升 `accepted`。
- §4 第一条中「Windows 的颜色、Mica 底」由本修订覆盖；标题栏内的 `…` 菜单与搜索框需要隐藏系统标题栏、由应用自绘标题行（`titleBar: { style: "hidden" }`），属于外壳布局改动，仍不在本 ADR 内（#2694 D16 interim：搜索留在侧栏顶部）。
