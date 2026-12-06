import type { RoleLocale } from "../../../../../src/host/conversation/catalog.ts";
import type { FinanceComponent, FinanceSnapshotMap } from "../../../../../src/widgets/spec.ts";

type ReportKind = FinanceSnapshotMap["metric_compare"]["reportKind"];
type PeriodType = FinanceSnapshotMap["metric_compare"]["current"]["periodType"];
type EventType = FinanceSnapshotMap["event_timeline"]["events"][number]["type"];

interface ColumnLabels {
  readonly date: string;
  readonly open: string;
  readonly high: string;
  readonly low: string;
  readonly close: string;
  readonly volume: string;
  readonly metric: string;
  readonly previous: string;
  readonly change: string;
  readonly periodEnd: string;
  readonly revenue: string;
  readonly parentNetIncome: string;
  readonly holder: string;
  readonly heldPercent: string;
  readonly heldShares: string;
  readonly company: string;
  readonly type: string;
  readonly event: string;
  readonly terms: string;
  readonly code: string;
  readonly name: string;
  readonly note: string;
  readonly item: string;
  readonly value: string;
  readonly versus: string;
}

/** The finance chrome. A metric label comes from the data tool and is never translated (ADR-053 Q9, Q16). */
interface FinanceLabels {
  /** The units of a large number, from small to large. */
  readonly scales: readonly (readonly [size: number, suffix: string])[];
  readonly days: string;
  readonly points: string;
  readonly components: Readonly<Record<FinanceComponent, string>>;
  readonly reports: Readonly<Record<ReportKind, string>>;
  readonly periods: Readonly<Record<PeriodType, string>>;
  readonly events: Readonly<Record<EventType, string>>;
  readonly columns: ColumnLabels;
  readonly benchmark: string;
  readonly subject: string;
  readonly totalHolders: string;
  readonly freeFloat: string;
  readonly summary: string;
  /** A label with a currency or a marker after it. */
  readonly qualified: (label: string, qualifier: string) => string;
  /** A value after its label ("Previous: 1.2B"); a blank value leaves the label alone ("Previous:", ADR-056 O7). */
  readonly labelled: (label: string, value: string) => string;
  /** What a KPI's change is measured against, under its value: "vs FY2024". */
  readonly comparedWith: (value: string) => string;
  readonly cellAsOf: (date: string) => string;
  readonly changeSince: (date: string) => string;
  readonly outOfRange: string;
  readonly more: (count: string) => string;
  /** A valuation_sensitivity cell's position: "WACC 8% · Terminal growth 2%". */
  readonly at: (row: string, column: string) => string;
  /** The highlighted cell of a sensitivity grid: the case the data tool marked as its base. */
  readonly baseCase: string;
  /** A grid cell against the reference: "+12.3% vs Last close". */
  readonly against: (change: string, reference: string) => string;
  /** The K-line indicator menu (ADR-061): its button's name, its two groups and each choice. */
  readonly indicators: {
    readonly menu: string;
    readonly main: string;
    readonly pane: string;
    readonly none: string;
    readonly ma: string;
    readonly ema: string;
    readonly boll: string;
    readonly macd: string;
    readonly rsi: string;
    readonly kdj: string;
  };
}

export const LABELS: Readonly<Record<RoleLocale, FinanceLabels>> = {
  en: {
    scales: [[1e3, "K"], [1e6, "M"], [1e9, "B"], [1e12, "T"]],
    days: " d",
    points: " pp",
    components: {
      metric_compare: "Metric comparison",
      statement_chart: "Financial statement",
      price_chart: "Price",
      price_trend: "Price trend",
      relative_trend: "Relative performance",
      financial_trend: "Financial trend",
      shareholding: "Shareholding",
      peer_comparison: "Peer comparison",
      metric_table: "Metric table",
      event_timeline: "Corporate actions",
      change_list: "Watchlist changes",
      kpi_strip: "Key figures",
      valuation_sensitivity: "Valuation sensitivity",
    },
    reports: {
      income_statement: "Income statement",
      balance_sheet: "Balance sheet",
      cash_flow: "Cash flow statement",
      ratios: "Financial ratios",
    },
    periods: { FY: "FY", H1: "H1" },
    events: {
      dividend: "Dividend",
      buyback: "Buyback",
      split: "Split",
      consolidation: "Consolidation",
      bonus: "Bonus issue",
      rights: "Rights issue",
      placing: "Placing",
      announcement: "Announcement",
      other: "Other",
    },
    columns: {
      date: "Date",
      open: "Open",
      high: "High",
      low: "Low",
      close: "Close",
      volume: "Volume",
      metric: "Metric",
      previous: "Previous",
      change: "Change",
      periodEnd: "Period end",
      revenue: "Revenue",
      parentNetIncome: "Net income to parent",
      holder: "Holder",
      heldPercent: "Held",
      heldShares: "Shares",
      company: "Company",
      type: "Type",
      event: "Event",
      terms: "Terms",
      code: "Code",
      name: "Name",
      note: "Note",
      item: "Item",
      value: "Value",
      versus: "Compared with",
    },
    benchmark: "Benchmark",
    subject: "Subject",
    totalHolders: "Total holders",
    freeFloat: "Free float",
    summary: "Summary",
    qualified: (label, qualifier) => `${label} (${qualifier})`,
    labelled: (label, value) => `${label}: ${value}`.trimEnd(),
    comparedWith: (value) => `vs ${value}`,
    cellAsOf: (date) => `as of ${date}`,
    changeSince: (date) => `Change since ${date}`,
    outOfRange: "Out of range",
    more: (count) => `+${count} more`,
    at: (row, column) => `${row} · ${column}`,
    baseCase: "Base case",
    against: (change, reference) => `${change} vs ${reference}`,
    indicators: {
      menu: "Indicators",
      main: "Main chart",
      pane: "Lower pane",
      none: "None",
      ma: "MA moving average",
      ema: "EMA exponential average",
      boll: "BOLL Bollinger bands",
      macd: "MACD",
      rsi: "RSI relative strength",
      kdj: "KDJ stochastic",
    },
  },
  "zh-Hans": {
    scales: [[1e4, "万"], [1e8, "亿"]],
    days: " 天",
    points: " 个百分点",
    components: {
      metric_compare: "指标对比",
      statement_chart: "财务报表",
      price_chart: "股价",
      price_trend: "股价走势",
      relative_trend: "相对表现",
      financial_trend: "财务趋势",
      shareholding: "股东持股",
      peer_comparison: "同业对比",
      metric_table: "指标表",
      event_timeline: "公司行动",
      change_list: "自选股变动",
      kpi_strip: "关键指标",
      valuation_sensitivity: "估值敏感性",
    },
    reports: {
      income_statement: "利润表",
      balance_sheet: "资产负债表",
      cash_flow: "现金流量表",
      ratios: "财务比率",
    },
    periods: { FY: "财年", H1: "上半年" },
    events: {
      dividend: "派息",
      buyback: "回购",
      split: "拆股",
      consolidation: "合股",
      bonus: "送股",
      rights: "供股",
      placing: "配售",
      announcement: "公告",
      other: "其他",
    },
    columns: {
      date: "日期",
      open: "开盘",
      high: "最高",
      low: "最低",
      close: "收盘",
      volume: "成交量",
      metric: "指标",
      previous: "上期",
      change: "变动",
      periodEnd: "期末",
      revenue: "营业收入",
      parentNetIncome: "归母净利润",
      holder: "股东",
      heldPercent: "持股比例",
      heldShares: "持股数",
      company: "公司",
      type: "类型",
      event: "事件",
      terms: "条款",
      code: "代码",
      name: "名称",
      note: "备注",
      item: "项目",
      value: "数值",
      versus: "对比",
    },
    benchmark: "基准",
    subject: "主体",
    totalHolders: "股东总数",
    freeFloat: "自由流通",
    summary: "摘要",
    qualified: (label, qualifier) => `${label}（${qualifier}）`,
    labelled: (label, value) => `${label}：${value}`,
    comparedWith: (value) => `较${value}`,
    cellAsOf: (date) => `截至 ${date}`,
    changeSince: (date) => `自 ${date} 起变动`,
    outOfRange: "超出范围",
    more: (count) => `另有 ${count} 条`,
    at: (row, column) => `${row} · ${column}`,
    baseCase: "基准情形",
    against: (change, reference) => `较${reference} ${change}`,
    indicators: {
      menu: "指标",
      main: "主图",
      pane: "副图",
      none: "无",
      ma: "MA 均线",
      ema: "EMA 指数均线",
      boll: "BOLL 布林带",
      macd: "MACD 指数平滑异同",
      rsi: "RSI 相对强弱",
      kdj: "KDJ 随机指标",
    },
  },
  "zh-Hant": {
    scales: [[1e4, "萬"], [1e8, "億"]],
    days: " 天",
    points: " 個百分點",
    components: {
      metric_compare: "指標對比",
      statement_chart: "財務報表",
      price_chart: "股價",
      price_trend: "股價走勢",
      relative_trend: "相對表現",
      financial_trend: "財務趨勢",
      shareholding: "股東持股",
      peer_comparison: "同業對比",
      metric_table: "指標表",
      event_timeline: "公司行動",
      change_list: "自選股變動",
      kpi_strip: "關鍵指標",
      valuation_sensitivity: "估值敏感度",
    },
    reports: {
      income_statement: "損益表",
      balance_sheet: "資產負債表",
      cash_flow: "現金流量表",
      ratios: "財務比率",
    },
    periods: { FY: "財年", H1: "上半年" },
    events: {
      dividend: "派息",
      buyback: "回購",
      split: "拆股",
      consolidation: "合股",
      bonus: "送股",
      rights: "供股",
      placing: "配售",
      announcement: "公告",
      other: "其他",
    },
    columns: {
      date: "日期",
      open: "開盤",
      high: "最高",
      low: "最低",
      close: "收盤",
      volume: "成交量",
      metric: "指標",
      previous: "上期",
      change: "變動",
      periodEnd: "期末",
      revenue: "營業收入",
      parentNetIncome: "歸母淨利潤",
      holder: "股東",
      heldPercent: "持股比例",
      heldShares: "持股數",
      company: "公司",
      type: "類型",
      event: "事件",
      terms: "條款",
      code: "代碼",
      name: "名稱",
      note: "備註",
      item: "項目",
      value: "數值",
      versus: "對比",
    },
    benchmark: "基準",
    subject: "主體",
    totalHolders: "股東總數",
    freeFloat: "自由流通",
    summary: "摘要",
    qualified: (label, qualifier) => `${label}（${qualifier}）`,
    labelled: (label, value) => `${label}：${value}`,
    comparedWith: (value) => `較${value}`,
    cellAsOf: (date) => `截至 ${date}`,
    changeSince: (date) => `自 ${date} 起變動`,
    outOfRange: "超出範圍",
    more: (count) => `另有 ${count} 條`,
    at: (row, column) => `${row} · ${column}`,
    baseCase: "基準情境",
    against: (change, reference) => `較${reference} ${change}`,
    indicators: {
      menu: "指標",
      main: "主圖",
      pane: "副圖",
      none: "無",
      ma: "MA 均線",
      ema: "EMA 指數均線",
      boll: "BOLL 布林通道",
      macd: "MACD 指數平滑異同",
      rsi: "RSI 相對強弱",
      kdj: "KDJ 隨機指標",
    },
  },
};
