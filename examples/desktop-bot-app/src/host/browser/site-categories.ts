/**
 * Sites the import card lists first and leaves unchecked (ADR-0073 D6): mail, banks and sign-in providers, keyed by
 * registrable domain, with the name shown for them. Other sites show their domain.
 */
import type { BrowserSiteCategory } from './types.ts';

const SITES: Readonly<Record<BrowserSiteCategory, Readonly<Record<string, string>>>> = {
  mail: {
    'gmail.com': 'Gmail', 'outlook.com': 'Outlook', 'live.com': 'Outlook', 'hotmail.com': 'Hotmail', 'yahoo.com': 'Yahoo',
    'icloud.com': 'iCloud', 'proton.me': 'Proton Mail', 'protonmail.com': 'Proton Mail', 'qq.com': 'QQ', '163.com': '网易邮箱',
    '126.com': '网易邮箱', 'sina.com': '新浪邮箱', 'aliyun.com': '阿里邮箱', 'fastmail.com': 'Fastmail', 'zoho.com': 'Zoho Mail',
  },
  bank: {
    'paypal.com': 'PayPal', 'alipay.com': '支付宝', 'wise.com': 'Wise', 'stripe.com': 'Stripe',
    'icbc.com.cn': '工商银行', 'ccb.com': '建设银行', 'boc.cn': '中国银行', 'abchina.com': '农业银行', 'bankcomm.com': '交通银行',
    'cmbchina.com': '招商银行', 'spdb.com.cn': '浦发银行', 'cib.com.cn': '兴业银行', 'citicbank.com': '中信银行', 'psbc.com': '邮储银行',
    'hsbc.com.hk': 'HSBC', 'hsbc.com': 'HSBC', 'hangseng.com': '恒生银行', 'bochk.com': '中银香港', 'sc.com': 'Standard Chartered',
    'citibank.com': 'Citibank', 'citi.com': 'Citi', 'chase.com': 'Chase', 'bankofamerica.com': 'Bank of America',
    'wellsfargo.com': 'Wells Fargo', 'capitalone.com': 'Capital One', 'americanexpress.com': 'American Express',
    'schwab.com': 'Charles Schwab', 'fidelity.com': 'Fidelity', 'interactivebrokers.com': 'Interactive Brokers', 'futunn.com': '富途',
    'tigerbrokers.com': '老虎证券',
  },
  signin: {
    'google.com': 'Google', 'microsoftonline.com': 'Microsoft', 'microsoft.com': 'Microsoft', 'apple.com': 'Apple',
    'github.com': 'GitHub', 'okta.com': 'Okta', 'auth0.com': 'Auth0', 'onelogin.com': 'OneLogin', 'duosecurity.com': 'Duo',
    '1password.com': '1Password', 'bitwarden.com': 'Bitwarden', 'lastpass.com': 'LastPass', 'facebook.com': 'Facebook',
  },
};

export function siteCategory(domain: string): { readonly category: BrowserSiteCategory | null; readonly name: string } {
  for (const category of Object.keys(SITES) as BrowserSiteCategory[]) {
    const name = SITES[category][domain];
    if (name !== undefined) return { category, name };
  }
  return { category: null, name: domain };
}
