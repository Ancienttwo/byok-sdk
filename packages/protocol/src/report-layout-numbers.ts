/**
 * Number allow-list for model-written report text (`dynamic_report.v1`, L1).
 *
 * Every number the model writes in a heading, `narrative` or `callout` must be
 * a value the model could see in the evidence of the blocks it cites, as
 * displayed: the evidence value, scaled to the token's unit, must round to the
 * token at the token's own number of decimal places. The host supplies the
 * evidence (AiphaBee cloud: the model-view projection of the block's source
 * tool result; device and BYOK Bots: the numbers the model saw for that
 * block). The model may not derive new numbers, such as the difference of two
 * growth rates.
 */

/** How an evidence value is expressed. A growth rate of 12.3% is `{ value: 12.3, unit: "percent" }` or `{ value: 0.123, unit: "ratio" }`. */
export type ReportEvidenceUnit = "plain" | "percent" | "ratio";

export interface ReportEvidenceNumber {
  readonly value: number;
  readonly unit: ReportEvidenceUnit;
}

export interface ReportNumberContext {
  /** Evidence of the blocks the text may rely on. */
  readonly evidence: readonly ReportEvidenceNumber[];
  /**
   * Whether the text cites blocks (`narrative`, `callout`). Text that cites none (report title and subtitle, section
   * headings and descriptions, tab labels) may state a count of periods, such as `60 sessions` or `近 60 个交易日`.
   */
  readonly cited: boolean;
  /** Security codes of the report's subjects, e.g. `00700`, `600519`; matched on digits without leading zeros. */
  readonly subjectCodes: readonly string[];
  /** Number of distinct subjects; an integer count of `只` / `家` up to this is exempt. */
  readonly subjectCount: number;
}

export interface ReportNumberToken {
  /** The token as written, e.g. `12.3%`, `1.2亿`, `-5`. */
  readonly text: string;
  readonly value: number;
  readonly decimals: number;
  readonly signed: boolean;
  readonly unit: ReportTokenUnit;
  /** For `scaled`: the multiplier of the written unit (亿 = 1e8, 百万 = 1e6, bn = 1e9, million = 1e6, …); 1 otherwise. */
  readonly scale: number;
}

export type ReportTokenUnit = "none" | "percent" | "multiple" | "scaled";

const SCALES: Readonly<Record<string, number>> = {
  万亿: 1e12,
  亿: 1e8,
  百万: 1e6,
  万: 1e4,
  billion: 1e9,
  million: 1e6,
  thousand: 1e3,
  bn: 1e9,
  mn: 1e6,
  b: 1e9,
  m: 1e6,
  k: 1e3,
};

// Chinese month 1–12, optionally followed by a day 1–31, a day range or a part of the month.
const ZH_MONTH = String.raw`(?:1[0-2]|0?[1-9])\s*月`;
const ZH_DAY_RANGE_SEPARATOR = String.raw`\s*日?\s*[-–—~～至到]\s*`;
const ZH_DAYS = String.raw`(?:3[01]|[12]\d|0?[1-9])(?:${ZH_DAY_RANGE_SEPARATOR}(?:3[01]|[12]\d|0?[1-9]))?\s*日`;
const ZH_MONTH_DETAIL = String.raw`(?:${ZH_DAYS}|(?:[上中下]旬|[初底末]))`;
// Preserve the whole numeric expression when a month-day form has an invalid day or range.
const ZH_BARE_MONTH_END = String.raw`(?!\s*\d+(?:${ZH_DAY_RANGE_SEPARATOR}\d+)?\s*日)`;

// English month names, full or abbreviated (`Oct`, `Oct.`, `October`, `Sept`).
const EN_MONTH = String.raw`(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?`;
// An English day 1–31, optionally a range (`18–19`, `18-19`, `18 to 19`), not followed by more digits.
const EN_DAYS = String.raw`(?:3[01]|[12]\d|0?[1-9])(?:\s*(?:[-–—~]|to)\s*(?:3[01]|[12]\d|0?[1-9]))?(?!\d)`;

// Removed before scanning: full dates, year-month, slash month/day (`9/7`), Chinese months and dates,
// English month-name dates (`Oct 12`, `Nov 18–19`, `12 Oct`, `18–19 November`) and `<0.01%` display floors.
const DATE_PATTERNS: readonly RegExp[] = [
  /\d{4}-\d{1,2}-\d{1,2}/g,
  /\d{4}\/\d{1,2}(?:\/\d{1,2})?/g,
  /(?<![\d/.,])(?:1[0-2]|0?[1-9])\/(?:3[01]|[12]\d|0?[1-9])(?![\d/.,%])/g,
  new RegExp(String.raw`\d{4}\s*年(?:\s*${ZH_MONTH}(?:\s*${ZH_MONTH_DETAIL})?)?`, "g"),
  new RegExp(String.raw`(?<!\d\.?)${ZH_MONTH}(?:\s*${ZH_MONTH_DETAIL}|${ZH_BARE_MONTH_END})`, "g"),
  new RegExp(String.raw`\b${EN_MONTH}\s+${EN_DAYS}`, "g"),
  new RegExp(String.raw`(?<![\d.,])${EN_DAYS}\s+${EN_MONTH}(?![A-Za-z])`, "g"),
  /<0\.0*1%/g,
];

// sign, digits with optional thousands separators and decimals, optional unit.
// The space before a unit belongs to the unit, so a bare number never swallows the space before the next word.
// A unit word is whole: `millions` and `millionaire` are not `million`.
const TOKEN = /([+\-−]?)(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?(?:\s*(万亿|亿|百万|万|(?:billion|million|thousand)(?![A-Za-z])|bn|mn|%|倍|x|X|b|m|k))?/g;

const ORDINAL_BEFORE = /(?:第|前|Top\s?|TOP\s?|No\.\s?|#)$/;
const COUNT_AFTER = /^\s*(?:只|家)/;
// A count of periods: `60 sessions`, `60-session`, `30 trading days`, `近 60 个交易日`, `12 个月`.
const PERIOD_AFTER = /^(?:\s*|-)(?:(?:sessions?|trading[\s-](?:days?|sessions?)|days?|weeks?|months?|quarters?|years?)(?![A-Za-z])|个交易日|交易日|个季度|季度|个月|日|天|周|月|年)/;
const LIST_MARKER_LINE = /^\s*$/;
// Between two numbers of one list or chain: `13,900、14,870`, `13,900, 14,870`, `14.87 → 15.42`, `18–19`, `13.9 to 17.5`,
// `980 增至 1520`, and a direction verb after one trend adverb from a closed list: `13,900 逐年增至 17,480`,
// `大幅降至`, `进一步升至`, `一路抬到`. Any other text between the numbers, such as a new subject (`而利润增至`), ends the chain.
const TREND_ADVERBS = ["逐年", "逐步", "逐季", "逐月", "大幅", "小幅", "稳步", "持续", "进一步", "一路", "再", "续", "回"] as const;
const RUN_SEPARATOR = new RegExp(`^\\s*(?:[、,，→~～–—]|to|(?:(?:${TREND_ADVERBS.join("|")})?[增降升减涨跌抬])?[至到])\\s*$`, "u");
// Markdown emphasis around a number (`**13,900**`, `*5%*`, `__7__`) is not part of it.
const EMPHASIS = /\*{1,3}|_{2,3}/g;

/** Extract the numbers that need evidence, after exemptions. */
export function extractReportNumbers(text: string, context: Pick<ReportNumberContext, "subjectCodes" | "subjectCount" | "cited">): ReportNumberToken[] {
  let scrubbed = text;
  scrubbed = scrubbed.replace(EMPHASIS, (match) => " ".repeat(match.length));
  for (const pattern of DATE_PATTERNS) scrubbed = scrubbed.replace(pattern, (match) => " ".repeat(match.length));
  const codes = new Set(context.subjectCodes.map(codeDigits).filter((code) => code.length > 0));
  const found: { token: ReportNumberToken; start: number; end: number }[] = [];
  for (const match of scrubbed.matchAll(TOKEN)) {
    const start = match.index;
    const [, sign = "", whole = "", fraction] = match;
    let rawUnit = match[4];
    let end = start + match[0].length;
    // A letter unit that runs into a word is the word's first letter: `5 months`, `3 kinds`. The number stands alone.
    if (rawUnit !== undefined && /^(?:[bmkx]|mn)$/i.test(rawUnit) && /^[A-Za-z_]/.test(scrubbed.slice(end))) {
      const spaced = /\s$/.test(match[0].slice(0, -rawUnit.length));
      end = start + match[0].length - rawUnit.length;
      rawUnit = undefined;
      while (spaced && /\s/.test(scrubbed[end - 1] ?? "")) end -= 1;
      // Written against the word (`5months`, `3kinds`): still part of an identifier.
      if (!spaced) continue;
    }
    const before = scrubbed.slice(0, start);
    const after = scrubbed.slice(end);
    // Part of an identifier: FY25, H1, 1H25, Q3, b_xxx, 0700.HK, v2.
    if (/[A-Za-z_]$/.test(before) && sign === "") continue;
    if (rawUnit === undefined && /^[A-Za-z_]/.test(after)) continue;
    if (/^\.[A-Za-z]/.test(after)) continue;
    const digits = whole.replace(/,/g, "");
    const decimals = fraction?.length ?? 0;
    const value = Number(`${digits}${fraction === undefined ? "" : `.${fraction}`}`);
    const unit = tokenUnit(rawUnit);
    const integer = decimals === 0 && unit === "none";
    // Years written alone.
    if (integer && sign === "" && /^(19|20)\d{2}$/.test(digits)) continue;
    // Subject codes.
    if (integer && sign === "" && codes.has(codeDigits(digits))) continue;
    // Ordinals and list numbering.
    if (integer && ORDINAL_BEFORE.test(before)) continue;
    const lineStart = before.slice(before.lastIndexOf("\n") + 1);
    if (integer && LIST_MARKER_LINE.test(lineStart) && /^[.)、]/.test(after)) continue;
    // Subject counts.
    if (integer && COUNT_AFTER.test(after) && value <= context.subjectCount) continue;
    // Period counts, in text that cites no block.
    if (integer && sign === "" && !context.cited && PERIOD_AFTER.test(after)) continue;
    const token: ReportNumberToken = {
      text: text.slice(start, end).trim(),
      value: sign === "-" || sign === "−" ? -value : value,
      decimals,
      signed: sign !== "",
      unit,
      scale: rawUnit === undefined ? 1 : (SCALES[rawUnit] ?? 1),
    };
    found.push({ token, start, end });
  }
  // A scale word written once after a list or chain applies to every bare number in it:
  // `13,900、14,870、17,480 百万` and `14.87 → 15.42 → 16.21bn` are all scaled.
  for (let i = found.length - 2; i >= 0; i -= 1) {
    const current = found[i]!;
    const next = found[i + 1]!;
    if (current.token.unit !== "none" || next.token.unit !== "scaled") continue;
    if (!RUN_SEPARATOR.test(scrubbed.slice(current.end, next.start))) continue;
    current.token = { ...current.token, unit: "scaled", scale: next.token.scale };
  }
  return found.map(({ token }) => token);
}

function tokenUnit(raw: string | undefined): ReportTokenUnit {
  if (raw === undefined) return "none";
  if (raw === "%") return "percent";
  if (raw === "倍" || raw === "x" || raw === "X") return "multiple";
  return "scaled";
}

function codeDigits(code: string): string {
  const digits = code.match(/\d+/)?.[0] ?? "";
  return digits.replace(/^0+/, "");
}

/** Whether one evidence value, as displayed in the token's unit and precision, equals the token. */
export function reportNumberMatches(token: ReportNumberToken, evidence: ReportEvidenceNumber): boolean {
  const candidates = displayedValues(token, evidence);
  const tolerance = 0.5 * 10 ** -token.decimals;
  return candidates.some((candidate) => {
    const compared = token.signed ? candidate : Math.abs(candidate);
    const target = token.signed ? token.value : Math.abs(token.value);
    return Math.abs(compared - target) <= tolerance + 1e-9 * Math.max(1, Math.abs(target));
  });
}

function displayedValues(token: ReportNumberToken, evidence: ReportEvidenceNumber): number[] {
  const { value, unit } = evidence;
  switch (token.unit) {
    case "percent":
      return unit === "percent" ? [value] : unit === "ratio" ? [value * 100] : [];
    case "multiple":
      return unit === "plain" ? [value] : [];
    case "scaled":
      return unit === "plain" ? [value / token.scale] : [];
    case "none":
      return unit === "plain" ? [value] : unit === "percent" ? [value] : [];
  }
}

/** The first number in `text` that no evidence supports, or null. */
export function findUnsupportedReportNumber(text: string, context: ReportNumberContext): ReportNumberToken | null {
  for (const token of extractReportNumbers(text, context)) {
    if (!context.evidence.some((evidence) => reportNumberMatches(token, evidence))) return token;
  }
  return null;
}
