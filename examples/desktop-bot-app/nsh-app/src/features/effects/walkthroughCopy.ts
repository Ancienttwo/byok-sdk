import { addTranslations } from "nsh/i18n";
import type { RoleLocale } from "../../../../src/host/conversation/catalog.ts";

const en = {
  "effects.walkthrough.badge": "%{domain} · %{action}",
  "effects.walkthrough.domain.browser": "Browser",
  "effects.walkthrough.domain.desktop": "Desktop",
  "effects.walkthrough.next": "Next",
  "effects.walkthrough.nextStep": "Next step",
  "effects.walkthrough.op.back": "Back",
  "effects.walkthrough.op.click": "Click",
  "effects.walkthrough.op.fill": "Fill",
  "effects.walkthrough.op.focus": "Focus",
  "effects.walkthrough.op.observe": "Observe",
  "effects.walkthrough.op.open": "Open",
  "effects.walkthrough.op.press": "Press",
  "effects.walkthrough.op.scroll": "Scroll",
  "effects.walkthrough.op.select": "Select",
  "effects.walkthrough.op.type": "Type",
  "effects.walkthrough.op.wait": "Wait",
  "effects.walkthrough.prev": "Previous",
  "effects.walkthrough.prevStep": "Previous step",
  "effects.walkthrough.status.done": "Done",
  "effects.walkthrough.status.failed": "Stopped here",
  "effects.walkthrough.status.unrun": "Not run",
  "effects.walkthrough.stepOf": "Step %{current} of %{total}",
  "effects.walkthrough.stepTabLabel": "Step %{step}: %{status}, %{text}",
  "effects.walkthrough.trailLabel": "Run steps",
  "effects.walkthrough.unrunNotice": "This step did not run.",
};

/** Feature-local walkthrough translations for all app locales; types enforce identical key sets. */
export const walkthroughTranslations: Readonly<Record<RoleLocale, Record<keyof typeof en, string>>> = {
  en,
  "zh-Hans": {
    "effects.walkthrough.badge": "%{domain} · %{action}",
    "effects.walkthrough.domain.browser": "浏览器",
    "effects.walkthrough.domain.desktop": "桌面",
    "effects.walkthrough.next": "下一步",
    "effects.walkthrough.nextStep": "下一步",
    "effects.walkthrough.op.back": "返回",
    "effects.walkthrough.op.click": "点击",
    "effects.walkthrough.op.fill": "填写",
    "effects.walkthrough.op.focus": "聚焦",
    "effects.walkthrough.op.observe": "查看",
    "effects.walkthrough.op.open": "打开",
    "effects.walkthrough.op.press": "按键",
    "effects.walkthrough.op.scroll": "滚动",
    "effects.walkthrough.op.select": "选择",
    "effects.walkthrough.op.type": "输入",
    "effects.walkthrough.op.wait": "等待",
    "effects.walkthrough.prev": "上一步",
    "effects.walkthrough.prevStep": "上一步",
    "effects.walkthrough.status.done": "已完成",
    "effects.walkthrough.status.failed": "停在此处",
    "effects.walkthrough.status.unrun": "未运行",
    "effects.walkthrough.stepOf": "第 %{current} / %{total} 步",
    "effects.walkthrough.stepTabLabel": "第 %{step} 步：%{status}，%{text}",
    "effects.walkthrough.trailLabel": "运行步骤",
    "effects.walkthrough.unrunNotice": "此步骤未运行。",
  },
  "zh-Hant": {
    "effects.walkthrough.badge": "%{domain} · %{action}",
    "effects.walkthrough.domain.browser": "瀏覽器",
    "effects.walkthrough.domain.desktop": "桌面",
    "effects.walkthrough.next": "下一步",
    "effects.walkthrough.nextStep": "下一步",
    "effects.walkthrough.op.back": "返回",
    "effects.walkthrough.op.click": "點擊",
    "effects.walkthrough.op.fill": "填寫",
    "effects.walkthrough.op.focus": "聚焦",
    "effects.walkthrough.op.observe": "查看",
    "effects.walkthrough.op.open": "開啟",
    "effects.walkthrough.op.press": "按鍵",
    "effects.walkthrough.op.scroll": "捲動",
    "effects.walkthrough.op.select": "選擇",
    "effects.walkthrough.op.type": "輸入",
    "effects.walkthrough.op.wait": "等待",
    "effects.walkthrough.prev": "上一步",
    "effects.walkthrough.prevStep": "上一步",
    "effects.walkthrough.status.done": "已完成",
    "effects.walkthrough.status.failed": "停在此處",
    "effects.walkthrough.status.unrun": "未執行",
    "effects.walkthrough.stepOf": "第 %{current} / %{total} 步",
    "effects.walkthrough.stepTabLabel": "第 %{step} 步：%{status}，%{text}",
    "effects.walkthrough.trailLabel": "執行步驟",
    "effects.walkthrough.unrunNotice": "此步驟未執行。",
  },
};

let loaded = false;

/** Registers walkthrough copy with `nsh/i18n` once per process. */
export function loadWalkthroughTranslations(): void {
  if (loaded) return;
  loaded = true;
  addTranslations(walkthroughTranslations);
}

loadWalkthroughTranslations();
