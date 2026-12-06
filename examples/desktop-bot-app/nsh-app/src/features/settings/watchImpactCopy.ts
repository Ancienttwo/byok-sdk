import { addTranslations } from "nsh/i18n";
import type { RoleLocale } from "../../../../src/host/conversation/catalog.ts";

const en = {
  "watch.upgradeImpact.title": "Impact on standing watches",
  "watch.upgradeImpact.summary": "%{affected} of %{total} affected · %{details}",
  "watch.upgradeImpact.count.breaking": "%{count} breaking",
  "watch.upgradeImpact.count.action_required": "%{count} action needed",
  "watch.upgradeImpact.count.recovered": "%{count} recovers",
  "watch.upgradeImpact.none.one": "All %{count} watch is compatible with this update.",
  "watch.upgradeImpact.none.other": "All %{count} watches are compatible with this update.",
  "watch.upgradeImpact.severity.breaking": "Breaking",
  "watch.upgradeImpact.severity.action_required": "Action needed",
  "watch.upgradeImpact.severity.recovered": "Recovers",
  "watch.upgradeImpact.reason.source_removed": "Data source %{source} was removed in this update.",
  "watch.upgradeImpact.reason.params_incompatible": "Parameters are no longer accepted by the updated data source.",
  "watch.upgradeImpact.reason.cadence_incompatible": "Check interval is not compatible with the updated source cadence.",
  "watch.upgradeImpact.reason.window_incompatible": "Check window falls outside the updated source sessions.",
  "watch.upgradeImpact.reason.config_invalid": "Watch configuration is invalid under this update.",
  "watch.upgradeImpact.reason.secret_missing": "Missing data key: %{secrets}",
  "watch.upgradeImpact.reason.secret_not_in_worker": "Data key saved on this device, not yet written into the Worker: %{secrets}",
  "watch.upgradeImpact.reason.calendar_expired": "Holiday table is expired under this update.",
  "watch.upgradeImpact.reason.calendar_recovered": "Holiday table is renewed; checking will resume after updating.",
};

/** Feature-local watch upgrade impact translations for all app locales; types enforce identical key sets. */
export const watchImpactTranslations: Readonly<Record<RoleLocale, Record<keyof typeof en, string>>> = {
  en,
  "zh-Hans": {
    "watch.upgradeImpact.title": "对现有监察的影响",
    "watch.upgradeImpact.summary": "共 %{total} 项监察，%{affected} 项受影响 · %{details}",
    "watch.upgradeImpact.count.breaking": "%{count} 项不兼容",
    "watch.upgradeImpact.count.action_required": "%{count} 项需处理",
    "watch.upgradeImpact.count.recovered": "%{count} 项将恢复",
    "watch.upgradeImpact.none.one": "全部 %{count} 项监察均兼容此次更新。",
    "watch.upgradeImpact.none.other": "全部 %{count} 项监察均兼容此次更新。",
    "watch.upgradeImpact.severity.breaking": "不兼容",
    "watch.upgradeImpact.severity.action_required": "需要处理",
    "watch.upgradeImpact.severity.recovered": "可恢复",
    "watch.upgradeImpact.reason.source_removed": "此更新已移除数据源 %{source}。",
    "watch.upgradeImpact.reason.params_incompatible": "参数不再符合更新后的数据源要求。",
    "watch.upgradeImpact.reason.cadence_incompatible": "检查频率与更新后的数据源周期不兼容。",
    "watch.upgradeImpact.reason.window_incompatible": "检查时段超出更新后的数据源交易时段。",
    "watch.upgradeImpact.reason.config_invalid": "监察配置在此更新下无效。",
    "watch.upgradeImpact.reason.secret_missing": "缺少数据密钥：%{secrets}",
    "watch.upgradeImpact.reason.secret_not_in_worker": "数据密钥已存在本机，尚未写入 Worker：%{secrets}",
    "watch.upgradeImpact.reason.calendar_expired": "此更新中的假日表已过期。",
    "watch.upgradeImpact.reason.calendar_recovered": "假日表已更新，更新 Worker 后将恢复检查。",
  },
  "zh-Hant": {
    "watch.upgradeImpact.title": "對現有監察的影響",
    "watch.upgradeImpact.summary": "共 %{total} 項監察，%{affected} 項受影響 · %{details}",
    "watch.upgradeImpact.count.breaking": "%{count} 項不相容",
    "watch.upgradeImpact.count.action_required": "%{count} 項需處理",
    "watch.upgradeImpact.count.recovered": "%{count} 項將恢復",
    "watch.upgradeImpact.none.one": "全部 %{count} 項監察均相容此次更新。",
    "watch.upgradeImpact.none.other": "全部 %{count} 項監察均相容此次更新。",
    "watch.upgradeImpact.severity.breaking": "不相容",
    "watch.upgradeImpact.severity.action_required": "需要處理",
    "watch.upgradeImpact.severity.recovered": "可恢復",
    "watch.upgradeImpact.reason.source_removed": "此更新已移除資料來源 %{source}。",
    "watch.upgradeImpact.reason.params_incompatible": "參數不再符合更新後的資料來源要求。",
    "watch.upgradeImpact.reason.cadence_incompatible": "檢查頻率與更新後的資料來源週期不相容。",
    "watch.upgradeImpact.reason.window_incompatible": "檢查時段超出更新後的資料來源交易時段。",
    "watch.upgradeImpact.reason.config_invalid": "監察設定在此更新下無效。",
    "watch.upgradeImpact.reason.secret_missing": "缺少資料密鑰：%{secrets}",
    "watch.upgradeImpact.reason.secret_not_in_worker": "資料密鑰已存在本機，尚未寫入 Worker：%{secrets}",
    "watch.upgradeImpact.reason.calendar_expired": "此更新中的假日表已過期。",
    "watch.upgradeImpact.reason.calendar_recovered": "假日表已更新，更新 Worker 後將恢復檢查。",
  },
};

let loaded = false;

/** Registers watch upgrade impact copy with `nsh/i18n` once per process. */
export function loadWatchImpactTranslations(): void {
  if (loaded) return;
  loaded = true;
  addTranslations(watchImpactTranslations);
}

loadWatchImpactTranslations();
