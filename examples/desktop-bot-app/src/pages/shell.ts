import { MCP_APPS_PROTOCOL_VERSION, PAGE_SHELL_CSP } from './limits.ts';
import { pageShellFontFamily, pageShellTokensCss, type PageShellTheme } from './theme.ts';

export interface PageShellHostInfo {
  readonly name: string;
  readonly version: string;
}

export interface PageShellOptions {
  readonly title: string;
  readonly version: number;
  readonly html: string;
  /** Locale for the banner notice and MCP Apps `hostContext.locale` (e.g. `'zh-CN'`, `'en'`). */
  readonly locale?: string;
  /** Shell color theme (`'system'` follows `prefers-color-scheme`). */
  readonly theme?: PageShellTheme;
  readonly hostInfo?: PageShellHostInfo;
}

const DEFAULT_HOST_INFO: PageShellHostInfo = { name: 'BYOK Bots', version: '1' };

/**
 * Serializes a value as JSON safe for embedding inside an HTML `<script>` element: `<`, `>`, `&`, U+2028 and U+2029
 * are escaped as `\uXXXX` so model data can never terminate the enclosing script tag or break JS parsing.
 */
export function escapeJsonForHtmlScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function noticeForLocale(locale: string): string {
  const normalized = locale.trim().toLowerCase();
  if (/^zh(?:[-_](?:hant|tw|hk|mo))(?=$|[-_])/.test(normalized) || /^zh[-_][a-z]+[-_](?:hant|tw|hk|mo)(?=$|[-_])/.test(normalized)) {
    return 'AI 生成，資料未核實';
  }
  if (/^zh(?=$|[-_])/.test(normalized)) {
    return 'AI 生成，数据未核实';
  }
  return 'AI-generated, data unverified';
}

function resolvedLocale(locale: string | undefined): string {
  if (locale !== undefined && locale.trim() !== '') return locale.trim();
  try {
    const detected = Intl.DateTimeFormat().resolvedOptions().locale;
    if (detected) return detected;
  } catch {
    // Fallback to English when Intl cannot resolve a locale.
  }
  return 'en';
}

const DATA_SCRIPT_PREFIX = '<script id="byok-page-html" type="application/json">';
const DATA_SCRIPT_SUFFIX = '</script>';

/**
 * Removes WebRTC peer-connection constructors before any model script runs. Executed as the very first script inside
 * the sandboxed `srcdoc` document (which cannot spawn subframes under `frame-src 'none'`).
 */
const RTC_GUARD_SCRIPT = [
  '(function(){',
  'var keys=["RTCPeerConnection","webkitRTCPeerConnection","mozRTCPeerConnection","RTCDataChannel","RTCSessionDescription","RTCIceCandidate"];',
  'for(var i=0;i<keys.length;i++){',
  'var k=keys[i];',
  'try{delete globalThis[k];}catch(_){}',
  'if(k in globalThis){',
  'try{Object.defineProperty(globalThis,k,{value:undefined,writable:false,configurable:false,enumerable:false});}catch(_){}',
  '}',
  '}',
  '})();',
].join('');

function hostScript(config: {
  readonly protocolVersion: string;
  readonly hostInfo: PageShellHostInfo;
  readonly locale: string;
  readonly theme: PageShellTheme;
}): string {
  const encodedConfig = escapeJsonForHtmlScript(config);
  const encodedGuard = escapeJsonForHtmlScript(RTC_GUARD_SCRIPT);
  // Construct the closing script tag dynamically so no raw `</script>` appears inside the host script body.
  return [
    '(function(){',
    `var cfg=${encodedConfig};`,
    `var rtcGuard=${encodedGuard};`,
    'var frame=document.getElementById("byok-page-frame");',
    'var dataEl=document.getElementById("byok-page-html");',
    'if(!frame||!dataEl)return;',
    'var rawHtml=JSON.parse(dataEl.textContent||"\\"\\"");',
    'function resolveTheme(){',
    'if(cfg.theme==="light"||cfg.theme==="dark")return cfg.theme;',
    'return window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";',
    '}',
    'function injectGuard(html){',
    'var tag="\\u003cscript>"+rtcGuard+"\\u003c/script>";',
    'var prefix=/^\\uFEFF?(?:\\s|\\u003c!--[\\s\\S]*?--\\u003e)*(?:\\u003c!doctype\\b(?:[^>"\']|"[^"]*"|\'[^\']*\')*>\\s*(?:\\u003c!--[\\s\\S]*?--\\u003e\\s*)*)?(?:\\u003chtml\\b(?:[^>"\']|"[^"]*"|\'[^\']*\')*>\\s*(?:\\u003c!--[\\s\\S]*?--\\u003e\\s*)*)?(?:\\u003chead\\b(?:[^>"\']|"[^"]*"|\'[^\']*\')*>)?/i;',
    'var match=prefix.exec(html);',
    'var at=match?match[0].length:0;',
    'return html.slice(0,at)+tag+html.slice(at);',
    '}',
    'window.addEventListener("message",function(event){',
    'if(event.source!==frame.contentWindow)return;',
    'var msg=event.data;',
    'if(!msg||typeof msg!=="object"||msg.jsonrpc!=="2.0"||typeof msg.method!=="string")return;',
    'var hasId=Object.prototype.hasOwnProperty.call(msg,"id")&&msg.id!==undefined;',
    'if(msg.method==="ui/initialize"){',
    'if(!hasId)return;',
    'frame.contentWindow.postMessage({jsonrpc:"2.0",id:msg.id,result:{protocolVersion:cfg.protocolVersion,hostInfo:cfg.hostInfo,hostCapabilities:{},hostContext:{platform:"desktop",theme:resolveTheme(),locale:cfg.locale,displayMode:"inline"}}},"*");',
    'return;',
    '}',
    'if(msg.method==="ui/notifications/initialized"){return;}',
    'if(msg.method==="ui/notifications/size-changed"){',
    'var h=msg.params&&typeof msg.params==="object"?msg.params.height:undefined;',
    'if(typeof h==="number"&&Number.isFinite(h)&&h>0){frame.style.minHeight=Math.min(Math.max(Math.ceil(h),100),20000)+"px";}',
    'return;',
    '}',
    'if(hasId){',
    'frame.contentWindow.postMessage({jsonrpc:"2.0",id:msg.id,error:{code:-32601,message:"Method not found: "+msg.method}},"*");',
    '}',
    '});',
    'frame.srcdoc=injectGuard(rawHtml);',
    '})();',
  ].join('');
}

const SHELL_CSS = [
  '*{box-sizing:border-box}',
  `html,body{margin:0;padding:0;height:100%;background:var(--background);color:var(--foreground);font:13px/1.4 ${pageShellFontFamily()}}`,
  '.byok-banner{position:fixed;top:0;left:0;right:0;z-index:10;height:40px;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:0 16px;background:var(--card);border-bottom:1px solid var(--border);color:var(--card-foreground)}',
  '.byok-meta{display:flex;align-items:center;gap:8px;min-width:0}',
  '.byok-title{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
  '.byok-version{flex:0 0 auto;font-size:11px;font-weight:500;padding:1px 6px;border-radius:999px;background:var(--muted);color:var(--muted-foreground)}',
  '.byok-notice{flex:0 0 auto;font-size:12px;font-weight:500;color:var(--warning);white-space:nowrap}',
  '.byok-main{padding-top:40px;min-height:100vh;display:flex;flex-direction:column}',
  '.byok-frame{flex:1 1 auto;width:100%;min-height:calc(100vh - 40px);border:0;display:block;background:var(--background)}',
].join('');

/**
 * Builds the self-contained static MCP Apps shell file (ADR-0070 D5). The same HTML file is both opened in the
 * user's default browser and exported via `shell.savePage`.
 */
export function buildPageShellHtml(options: PageShellOptions): string {
  const locale = resolvedLocale(options.locale);
  const theme = options.theme ?? 'system';
  const hostInfo = options.hostInfo ?? DEFAULT_HOST_INFO;
  const escapedTitle = escapeHtml(options.title);
  const escapedLocale = escapeHtml(locale);
  const escapedNotice = escapeHtml(noticeForLocale(locale));
  const versionLabel = `v${options.version}`;

  // `<base href="about:blank">` precedes the CSP meta so the shell adopts `about:blank` as its base URL before
  // `base-uri 'none'` takes effect and locks both the shell and its inherited `srcdoc` document against `<base>` overrides.
  return [
    '<!DOCTYPE html>',
    `<html lang="${escapedLocale}">`,
    '<head>',
    '<meta charset="utf-8">',
    '<base href="about:blank">',
    `<meta http-equiv="Content-Security-Policy" content="${PAGE_SHELL_CSP}">`,
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapedTitle} (${versionLabel})</title>`,
    `<style>${pageShellTokensCss(theme)}${SHELL_CSS}</style>`,
    '</head>',
    '<body>',
    '<header class="byok-banner" role="banner">',
    `<div class="byok-meta"><span class="byok-title">${escapedTitle}</span><span class="byok-version">${versionLabel}</span></div>`,
    `<span class="byok-notice">${escapedNotice}</span>`,
    '</header>',
    '<main class="byok-main">',
    `<iframe id="byok-page-frame" class="byok-frame" sandbox="allow-scripts" title="${escapedTitle}"></iframe>`,
    '</main>',
    `${DATA_SCRIPT_PREFIX}${escapeJsonForHtmlScript(options.html)}${DATA_SCRIPT_SUFFIX}`,
    `<script>${hostScript({ protocolVersion: MCP_APPS_PROTOCOL_VERSION, hostInfo, locale, theme })}</script>`,
    '</body>',
    '</html>',
  ].join('\n');
}

/**
 * Recovers the exact raw model HTML embedded inside a shell file generated by {@link buildPageShellHtml}.
 * Fails closed when the data element is missing or does not contain a JSON string.
 */
export function extractPageHtmlFromShell(shellHtml: string): string {
  const start = shellHtml.indexOf(DATA_SCRIPT_PREFIX);
  if (start === -1) throw new Error('Page shell file is missing embedded page data');
  const payloadStart = start + DATA_SCRIPT_PREFIX.length;
  const end = shellHtml.indexOf(DATA_SCRIPT_SUFFIX, payloadStart);
  if (end === -1) throw new Error('Page shell file has an unterminated embedded page data tag');
  const parsed: unknown = JSON.parse(shellHtml.slice(payloadStart, end));
  if (typeof parsed !== 'string') throw new Error('Page shell file embedded page data is not a string');
  return parsed;
}

/**
 * Portable plain `.html` filename (1..=120 chars, no path separators or leading dot) suggested for `shell.savePage`.
 */
export function suggestedPageFileName(title: string, pageId: number, version: number): string {
  const suffix = `-v${version}.html`;
  const cleaned = title
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '');
  const maxBase = 120 - suffix.length;
  const base = cleaned.slice(0, maxBase).replace(/[.\s]+$/g, '');
  return `${base === '' ? `page-${pageId}` : base}${suffix}`;
}
