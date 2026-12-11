import { z } from 'zod';
import type { BrowserMethods } from '../../bridge/domains/browser.ts';
import { BridgeError } from '../../bridge/protocol.ts';
import type { HostContext, HostDomain } from '../domains.ts';
import { COOKIE_SOURCES } from '../../effects/cookie-import.ts';
import { canonicalOrigin } from '../../effects/runner/permissions.ts';

const tabId = z.string().min(1);
const url = z.string().max(2048).refine(value => value === 'about:blank' || canonicalOrigin(value) !== undefined);
const open = z.strictObject({ url: url.optional() });
const navigate = z.strictObject({
  tabId, to: z.union([z.enum(['back', 'forward', 'reload']), z.strictObject({ url })]),
});
const control = z.strictObject({ tabId, control: z.enum(['bot', 'user']) });
const tab = z.strictObject({ tabId });
const source = z.enum(COOKIE_SOURCES);
const importSites = z.strictObject({ source });
const importParams = z.strictObject({ source, domains: z.array(z.string().min(1).max(253)).min(1).max(5_000) });

function params<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new BridgeError('invalid_params', 'Invalid browser arguments');
  return parsed.data;
}

type BrowserDomainEffects = Pick<HostContext['effects'],
  'browser' | 'browserView' | 'startBrowser' | 'browserImportSources' | 'browserImportSites' | 'importBrowserSignIns'
  | 'dismissBrowserImport' | 'clearBrowserData'>;

export async function createBrowserDomain(context: { effects: BrowserDomainEffects }): Promise<HostDomain<BrowserMethods>> {
  const { effects } = context;
  return {
    handlers: {
      'browser.view': value => { params(z.nullish(z.never()), value); return effects.browserView(); },
      'browser.open': async value => {
        const args = params(open, value);
        await effects.startBrowser();
        return effects.browser.open(args.url ?? 'about:blank', { kind: 'user' });
      },
      'browser.navigate': async value => {
        const { tabId, to } = params(navigate, value);
        effects.browser.setControl(tabId, 'user');
        await effects.browser.navigate(tabId, to);
        return null;
      },
      'browser.close': async value => {
        await effects.browser.close(params(tab, value).tabId);
        return null;
      },
      'browser.setControl': value => {
        const args = params(control, value);
        effects.browser.setControl(args.tabId, args.control);
        return null;
      },
      'browser.importSources': value => {
        params(z.nullish(z.never()), value);
        return { sources: effects.browserImportSources() };
      },
      'browser.importSites': value => ({ sites: effects.browserImportSites(params(importSites, value).source) }),
      'browser.import': async value => effects.importBrowserSignIns(params(importParams, value)),
      'browser.dismissImport': async value => {
        params(z.nullish(z.never()), value);
        await effects.dismissBrowserImport();
        return null;
      },
      'browser.clearData': async value => {
        params(z.nullish(z.never()), value);
        await effects.clearBrowserData();
        return null;
      },
    },
  };
}
