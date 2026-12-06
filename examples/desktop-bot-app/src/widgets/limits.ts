/**
 * The size limits of widget spec v1 (ADR-053 D6, D7). A number may change here with its fixture; changing `argsBytes`
 * or `itemBytes` needs an ADR revision. The Host store enforces the quotas `widgetsPerTurn` and `revsPerWidget`, and
 * `reportsPerTurn` (ADR-056 O9). The report layout limits are L1's `REPORT_LIMITS`; `REPORT_LIMITS.maxBlocks` must stay at or
 * below `widgetsPerTurn`, because each report block cites one widget of its Turn (ADR-056 D6).
 */
export const WIDGET_LIMITS = {
  argsBytes: 32 * 1024,
  itemBytes: 64 * 1024,
  widgetsPerTurn: 8,
  revsPerWidget: 100,
  reportsPerTurn: 1,
  reportPatchesPerTurn: 4,
  revsPerReport: 100,
  issues: 20,

  /** Containers on one path of the arguments; the arguments object itself is 1. */
  jsonDepth: 8,
  blocks: 16,
  tabs: 6,
  tableRows: 50,
  tableColumns: 8,
  listItems: 50,
  keyValueRows: 30,
  options: 12,
  formFields: 12,
  badges: 12,
  links: 12,
  tiles: { min: 2, max: 4 },

  seriesPoints: 250,
  seriesPerChart: 5,
  relativeTrendSeries: 6,
  compareMetrics: { min: 2, max: 3 },
  statementMetrics: 30,
  statementPeriods: 2,
  peerMetrics: 3,
  snapshotRows: 50,
  kpis: { min: 2, max: 6 },
  sensitivityAxis: { min: 2, max: 9 },

  labelChars: 120,
  cellChars: 200,
  financeDetailChars: 240,
  markdownChars: 4000,
  actionLabelChars: 40,
  identifierChars: 64,
  urlChars: 2048,
} as const;
