/**
 * Permission classification and summary formatting inside the effects runner (ADR-058 D1, D4, D8):
 * - Canonical origin extraction for browser sites (http/https only, never credentials or file/javascript URLs).
 * - Per-Bot grant matching for browser origins and desktop apps.
 * - Irreversible / high-risk action detection (payment, submit, publish, delete, terminate) that asks every time.
 * - Confirmation summaries naming the site or app (and "will act as you in <app>" for desktop).
 */

/**
 * Matches irreversible or financially/publicly committing action labels (payment, submit, publish, delete, quit).
 * Checked against resolved element labels, menu paths, and selectors.
 */
const HIGH_RISK_PATTERNS: readonly { readonly category: string; readonly pattern: RegExp }[] = [
  {
    category: 'payment',
    pattern: /\b(?:pay(?:ment|ing)?|checkout|check out|purchase|buy\s+now|place\s+order|complete\s+order|confirm\s+order|subscribe|charge|transfer|wire|withdraw|donate|tip)\b|支付|付款|下单|购买|结算|转账|充值|订阅/iu,
  },
  {
    category: 'submit',
    pattern: /\b(?:submit|send|confirm|approve|sign\s+and\s+send|commit)\b|提交|发送|确认提交|审批/iu,
  },
  {
    category: 'publish',
    pattern: /\b(?:publish|post|tweet|deploy|release|merge|share\s+publicly)\b|发布|发表|推送|部署/iu,
  },
  {
    category: 'delete',
    pattern: /\b(?:delete|remove|destroy|erase|purge|revoke|terminate|deactivate|close\s+account|cancel\s+subscription|uninstall|format|empty\s+trash|move\s+to\s+trash|force\s+quit|quit)\b|删除|移除|销毁|注销|清空|撤销|退出/iu,
  },
];

/** Canonical `http://host[:port]` or `https://host[:port]` origin; refuses credentials and non-web schemes. */
export function canonicalOrigin(url: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined;
  if (parsed.username !== '' || parsed.password !== '') return undefined;
  return parsed.origin === 'null' ? undefined : parsed.origin;
}

/** True when `value` is already a canonical `http:` or `https:` origin string. */
export function isCanonicalWebOrigin(value: string): boolean {
  const origin = canonicalOrigin(value);
  return origin !== undefined && origin === value;
}

/** Normalized grant key for a desktop app name or bundle id. */
export function canonicalAppKey(app: string): string {
  return app.trim().toLowerCase();
}

/** Returns true if `grants` already authorizes `target` for this Bot. */
export function hasGrant(grants: readonly string[], target: string, scope: 'site' | 'app'): boolean {
  if (scope === 'site') {
    const normalized = canonicalOrigin(target);
    return normalized !== undefined && grants.includes(normalized);
  }
  const normalized = canonicalAppKey(target);
  return normalized !== '' && grants.some(grant => canonicalAppKey(grant) === normalized);
}

/** Returns the irreversible risk category if `text` describes a payment, submit, publish, delete, or quit action. */
export function detectIrreversibleAction(text: string): string | undefined {
  if (text.trim() === '') return undefined;
  for (const { category, pattern } of HIGH_RISK_PATTERNS) {
    if (pattern.test(text)) return category;
  }
  return undefined;
}

/** Destructive or committing desktop keyboard shortcuts that always ask. */
export function isHighRiskDesktopHotkey(keys: readonly string[]): string | undefined {
  const normalized = keys.map(key => key.trim().toLowerCase());
  const hasCmdOrCtrl = normalized.includes('cmd') || normalized.includes('command') || normalized.includes('ctrl') || normalized.includes('control');
  const hasAlt = normalized.includes('alt') || normalized.includes('option');
  const hasShift = normalized.includes('shift');
  const last = normalized.at(-1);
  if (hasCmdOrCtrl && last === 'q') return 'quit';
  if (hasAlt && last === 'f4') return 'quit';
  if ((hasCmdOrCtrl || hasShift) && (last === 'delete' || last === 'backspace')) return 'delete';
  if (hasCmdOrCtrl && (last === 'return' || last === 'enter')) return 'submit';
  return undefined;
}

/** Single-line sanitized target text for confirmation summaries. */
function cleanLabel(text: string, max = 120): string {
  const collapsed = text.replace(/[\u0000-\u001f\u007f]+/gu, ' ').trim();
  return collapsed.length > max ? `${collapsed.slice(0, max - 1)}…` : collapsed;
}

export function formatSiteGrantSummary(origin: string, tool: string): string {
  return `Allow browser access to ${cleanLabel(origin)} (${tool})?`;
}

export function formatSiteHighRiskSummary(origin: string, tool: string, category: string, detail?: string): string {
  const extra = detail ? `: ${cleanLabel(detail)}` : '';
  return `Confirm ${category} browser action on ${cleanLabel(origin)} (${tool}${extra})?`;
}

export function formatAppGrantSummary(app: string, tool: string): string {
  return `Allow desktop control (${tool}) — will act as you in ${cleanLabel(app)}?`;
}

export function formatAppHighRiskSummary(app: string, tool: string, category: string, detail?: string): string {
  const extra = detail ? `: ${cleanLabel(detail)}` : '';
  return `Confirm ${category} desktop action (${tool}${extra}) — will act as you in ${cleanLabel(app)}?`;
}
