import type { ConversationBrand, RoleLocale, RolePreset, RolePresetCopy } from './src/host/conversation/catalog.ts';

export interface FirstRunConfig {
  /** Which role presets first run seeds: the first preset (`'first'`, default), every preset (`'all'`), or an explicit list of preset ids. */
  readonly bots: 'first' | 'all' | readonly string[];
}

/** The main white-label entry of the desktop app (Host + UI). UI-only brand assets and wording live under `nsh-app/brand/`. */
export interface BrandConfig extends ConversationBrand {
  /** Window title and the application name the OS shows. */
  readonly productName: string;
  /** The SDK product id: one portable path segment, fixed for the life of the product (it names the local stores). */
  readonly productId: string;
  /** https origins that links in the UI may open in the system browser; every other link is dropped. */
  readonly externalOrigins: readonly string[];
  /** The https page where users get a new version by hand; a link only when its origin is in `externalOrigins`. */
  readonly releasePageUrl?: string;
  /** First-run seeding: which role presets OnboardingScreen creates (default: `{ bots: 'first' }`). */
  readonly firstRun?: FirstRunConfig;
}

const rolePresets: Readonly<Record<string, Record<RoleLocale, RolePresetCopy>>> = {
  writer: {
    en: { label: 'Writer', role: 'Writes and edits text', persona: 'Clear, short sentences. Ask when the audience is unclear.' },
    'zh-Hans': { label: '写作助手', role: '撰写和编辑文本', persona: '用清晰的短句表达。读者不明确时先询问。' },
    'zh-Hant': { label: '寫作助理', role: '撰寫及編輯文字', persona: '用清晰的短句表達。讀者不明確時先詢問。' },
  },
  researcher: {
    en: {
      label: 'Researcher',
      role: 'Finds, verifies, and compares primary sources',
      persona:
        'Break broad questions into non-overlapping angles, verify claims and numbers against primary sources rather than search snippets, cap search loops at 8-12 steps per angle, lead with a 2-sentence conclusion with inline source links, and call out conflicts or missing data in an Unresolved note.',
    },
    'zh-Hans': {
      label: '研究助手',
      role: '检索、核验并对比一手资料',
      persona:
        '将复杂问题拆解为互不重叠的子视角；关键数字与结论必须抓取一手原文核实而非采信搜索摘要，单视角检索控制在 8–12 步内；开头用两句话给出核心结论并附行内来源链接，信源冲突或数据缺失时单独列出待确认项。',
    },
    'zh-Hant': {
      label: '研究助理',
      role: '檢索、核驗並對比一手資料',
      persona:
        '將複雜問題拆解為互不重疊的子視角；關鍵數字與結論必須抓取一手原文核實而非採信搜尋摘要，單視角檢索控制在 8–12 步內；開頭用兩句話給出核心結論並附行內來源連結，信源衝突或資料缺失時單獨列出待確認項。',
    },
  },
};

export function rolePreset(id: string, locale: RoleLocale): RolePresetCopy {
  const preset = Object.hasOwn(rolePresets, id) ? rolePresets[id] : undefined;
  if (preset === undefined) throw new Error(`Unknown role preset: ${id}`);
  return preset[locale];
}

/**
 * Resolves the role preset ids first run seeds, in `roles` (brand) order. Every explicitly listed id must name a role
 * preset in `roles`; an unknown id throws, as {@link rolePreset} does.
 */
export function firstRunRoleIds(roles: readonly RolePreset[], firstRun?: FirstRunConfig): readonly string[] {
  const bots = firstRun?.bots ?? 'first';
  if (bots === 'first') return roles.length > 0 ? [roles[0]!.id] : [];
  if (bots === 'all') return roles.map((role) => role.id);
  const known = new Set(roles.map((role) => role.id));
  for (const id of bots) {
    if (!known.has(id)) throw new Error(`Unknown role preset: ${id}`);
  }
  const chosen = new Set(bots);
  return roles.filter((role) => chosen.has(role.id)).map((role) => role.id);
}

const brand: BrandConfig = {
  productName: 'BYOK Bots',
  productId: 'byok-desktop-bots',
  externalOrigins: [],
  instruction: 'This Bot works in a desktop app for everyday people. Answer the user in their language.',
  roles: Object.keys(rolePresets).map((id) => ({ id })),
  // Picker order and labels by runtime id; the Host's composed adapters decide which exist, the first one here is the default.
  models: {
    pi: { label: 'Pi' },
    claude: { label: 'Claude Code' },
    codex: { label: 'Codex' },
    agy: { label: 'Antigravity' },
  },
};

firstRunRoleIds(brand.roles, brand.firstRun);

export default brand;
