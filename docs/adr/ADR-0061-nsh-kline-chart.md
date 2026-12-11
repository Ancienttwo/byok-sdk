---
schemaVersion: archcontext.adr/v1
title: "自研 K 线图 nsh-kline，作为公开 NSH 插件（nshm）发布"
decidedAt: 2026-12-05
appliesTo:
  - capability.sdk.sdk-root
  - capability.desktop.desktop-bot-app
---
# ADR-061：自研 K 线图 `nsh-kline`，作为公开 NSH 插件（nshm）发布

> **与 [ADR-068](./ADR-0068-gen-ui-a2ui.md) 的关系**：D5 收窄后的 K 线快照保留在 fin-ui 目录的快照校验器里；D1–D4 不变。

> K 线图 crate 已在 [#2927](https://github.com/Ancienttwo/byok-sdk/issues/2927) 迁至 [github.com/aimpact-inc/fin-ui](https://github.com/aimpact-inc/fin-ui)（`charts::kline`）。

> **来源**：issue [#2788](https://github.com/Ancienttwo/byok-sdk/issues/2788)；owner 决定于 2026-12-05。

## 1. 背景

pi Bot 在 widget 详情里用 markdown 代码块画了一张 ASCII 点阵走势图。桌面端的 `price_trend` widget 基于 `nsh/base/plot`，可以用 `Bar` 的逐行 `base` 加上 `Rule` 拼出蜡烛，但它没有缩放、平移，多个指标副图也无法共用一条十字线，而这几项是 K 线图的基本要求。ADR-052 D2 不允许 app 内嵌 WebView，因此 KLineChart、Lightweight Charts、ECharts、uPlot 这类依赖 DOM 的库都无法运行。把 SVG 转成图片的方案会丢掉 hover、主题切换和读屏支持。

NSH 0.8.1 不需要任何改动就能支撑一个自研组件：Rust nshm 可以把组件导出给 TSX；`nsh_core` 的 `canvas()` 加 `Painter` 是 Canvas 2D 的子集，在各平台原生重放；`WheelEvent`、`PinchEvent`、`TouchEvent`、`MouseEvent` 和长按事件都已齐全。已有先例 `nsh-graph`，同样是在 canvas 上绘制、用 Rust 计算的 nshm。

## 2. 决定

### D1：自研 `nsh-kline`，以公开 nshm 的形式发布

- crate 名为 `nsh-kline`，采用 MIT 许可，不依赖 byok-sdk 的任何代码，按可以直接 `cargo publish` 的标准编写（keywords 包含 `nshm`）。
- v1 在本仓库内开发。迁移后，`examples/desktop-bot-app/nsh-app/nsh.json` 固定 fin-ui 的 Git revision，K 线实现和 Rust 测试由 fin-ui 仓库维护。
- 发布到 crates.io 属于对外操作，每次发布都要先经 owner 确认。
- `nsh-core` 依赖写成版本下限（`"0.8"`），不锁死具体版本。

### D2：两层结构，每帧不运行 JS

- `core`：纯 Rust，不依赖 NSH 类型，包括 bar、视口、刻度、指标、命中测试、手势识别和几何计算，全部用 `cargo test` 覆盖。
- `view`：Rust `#[component] KLine`，在 `canvas()` 上绘制 `core` 算出的几何图形，并把输入事件转成对 `core` 的调用。每帧的工作都在 Rust 里完成：原生平台上的 JS 跑在 QuickJS，每帧调用 JS 会掉帧。
- 颜色由 app 通过类名传入（`upClass`、`downClass` 等，canvas 从所在 view 读取 `fill-*`、`stroke-*`）。暗色模式和 CJK 字体跟随 app。涨跌配色（红涨或绿涨）通过 prop 指定。

### D3：桌面与移动端都在 v1 范围内

桌面端：hover 十字线、滚轮或触控板缩放、拖动平移、键盘逐根移动。移动端（iOS、Android）：单指平移带惯性、双指缩放、长按出十字线、点按切换浮窗。在纵向滚动的列表里，图表只接管横向拖动，纵向滚动仍归列表。小屏幕上减少刻度、紧凑显示图例、浮窗固定在顶部，触控目标不小于 44 pt。

### D4：指标算法只有一份

指标的算法和默认参数在 fin-ui 的 `core::kline` 里定义，并附带 golden 数据（输入 bar 序列与期望输出）。AiphaBee web 继续使用 KLineChart，在下游 issue 里用同一份 golden 数据核对结果。

### D5：widget spec 随之收窄（#2788 第 4 步）

`price_trend` 快照只保留 OHLCV。指标改为 props 里的展示选项，由组件根据 OHLCV 计算，`movingAverages` 从快照中移除。由于产品尚未上线，不保留兼容路径。Bot 规则改为：禁止在文本里画图，没有可引用的快照时用表格展示。

## 3. 后果

- 桌面端和移动端由同一个原生组件提供完整的 K 线交互，不需要 WebView。
- 我们需要自己维护一个图表组件。画线工具、分时图、对数坐标、多标的叠加放到 v2。
- 每次 NSH 升级，都要在 macOS、Windows、Linux 以及 iOS、Android 上核对 canvas 的表现（Windows 由 NSH 自行绘制元素）。
