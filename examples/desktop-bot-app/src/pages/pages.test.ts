import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  applyPageEdits, buildPageShellHtml, escapeJsonForHtmlScript, extractPageHtmlFromShell,
  MCP_APPS_PROTOCOL_VERSION, noticeForLocale, PAGE_LIMITS, PAGE_SHELL_CSP, pageShellTokensCss,
  suggestedPageFileName, validateCreatePageInput, validateReadPageInput, validateUpdatePageInput,
} from './index.ts';

describe('src/pages schemas and limits', () => {
  it('validates create_page, update_page (edits XOR html), and read_page inputs and rejects unknown fields', () => {
    expect(validateCreatePageInput({ title: 'Calculator', html: '<p>Hi</p>' })).toEqual({
      ok: true,
      value: { title: 'Calculator', html: '<p>Hi</p>' },
    });
    expect(validateCreatePageInput({ title: '   ', html: '<p>Hi</p>' })).toMatchObject({
      ok: false, failure: { error: 'PAGE_INVALID' },
    });
    // Model channel must refuse unknown keys including _meta.ui.csp / permissions (ADR-0070 D2).
    expect(validateCreatePageInput({ title: 'X', html: '<p>1</p>', _meta: { ui: { csp: {} } } })).toMatchObject({
      ok: false, failure: { error: 'PAGE_INVALID' },
    });

    expect(validateUpdatePageInput({
      pageId: 1, baseVersion: 1, edits: [{ find: 'old', replace: 'new' }], note: 'tweak',
    })).toMatchObject({ ok: true });
    expect(validateUpdatePageInput({
      pageId: 1, baseVersion: 2, html: '<p>Full</p>',
    })).toMatchObject({ ok: true });
    // XOR: neither or both edits and html must fail closed.
    expect(validateUpdatePageInput({ pageId: 1, baseVersion: 1 })).toMatchObject({
      ok: false, failure: { error: 'PAGE_INVALID' },
    });
    expect(validateUpdatePageInput({
      pageId: 1, baseVersion: 1, edits: [{ find: 'a', replace: 'b' }], html: '<p>Full</p>',
    })).toMatchObject({ ok: false, failure: { error: 'PAGE_INVALID' } });

    expect(validateReadPageInput({})).toEqual({ ok: true, value: {} });
    expect(validateReadPageInput({ pageId: 3 })).toEqual({ ok: true, value: { pageId: 3 } });
    expect(validateReadPageInput({ pageId: 0 })).toMatchObject({ ok: false, failure: { error: 'PAGE_INVALID' } });
  });

  it('enforces the 512 KiB UTF-8 per-version HTML limit with PAGE_TOO_LARGE', () => {
    const exact = 'a'.repeat(PAGE_LIMITS.htmlMaxBytes);
    expect(validateCreatePageInput({ title: 'Exact', html: exact })).toMatchObject({ ok: true });

    // Multi-byte UTF-8 characters count by UTF-8 byte length, not JS code unit count.
    const overUtf8 = '中'.repeat(Math.floor(PAGE_LIMITS.htmlMaxBytes / 3) + 1);
    expect(validateCreatePageInput({ title: 'Over', html: overUtf8 })).toMatchObject({
      ok: false, failure: { error: 'PAGE_TOO_LARGE', reason: 'html-max-bytes' },
    });
    expect(validateUpdatePageInput({ pageId: 1, baseVersion: 1, html: `${exact}x` })).toMatchObject({
      ok: false, failure: { error: 'PAGE_TOO_LARGE', reason: 'html-max-bytes' },
    });

    // Adversarial HTML under 512 KiB UTF-8 whose JSON serialization exceeds the 1 MiB MCP frame budget is rejected.
    const overJson = '"'.repeat(PAGE_LIMITS.htmlMaxBytes);
    expect(validateCreatePageInput({ title: 'OverJson', html: overJson })).toMatchObject({
      ok: false, failure: { error: 'PAGE_TOO_LARGE', reason: 'html-max-json-bytes' },
    });
  });

  it('applies find/replace edits only when each find occurs exactly once, preserves literal $, and checks resulting size', () => {
    const base = '<h1>Price</h1><p>Cost: 10</p>';
    expect(applyPageEdits(base, [
      { find: 'Price', replace: '$& Cost: 10 Total' },
      { find: 'Cost: 10', replace: 'Cost: $20' },
    ])).toEqual({
      ok: true,
      value: '<h1>$& Cost: 10 Total</h1><p>Cost: $20</p>',
    });

    expect(applyPageEdits(base, [{ find: 'missing', replace: 'x' }])).toMatchObject({
      ok: false, failure: { error: 'PAGE_EDIT_NOT_FOUND' },
    });
    expect(applyPageEdits(base, [
      { find: 'Price', replace: 'Total' },
      { find: 'Total', replace: 'Sum' },
    ])).toMatchObject({ ok: false, failure: { error: 'PAGE_EDIT_NOT_FOUND' } });
    expect(applyPageEdits('<p>dup</p><p>dup</p>', [{ find: 'dup', replace: 'one' }])).toMatchObject({
      ok: false, failure: { error: 'PAGE_EDIT_AMBIGUOUS' },
    });
    // Overlapping occurrences also count as more than once.
    expect(applyPageEdits('aaa', [{ find: 'aa', replace: 'b' }])).toMatchObject({
      ok: false, failure: { error: 'PAGE_EDIT_AMBIGUOUS' },
    });
    expect(applyPageEdits(base, [
      { find: 'Cost: 10', replace: 'Total: 20' },
      { find: '10', replace: '30' },
    ])).toMatchObject({ ok: false, failure: { error: 'PAGE_EDIT_AMBIGUOUS', reason: 'edits-overlap' } });
    expect(applyPageEdits('x', [{ find: 'x', replace: 'y'.repeat(PAGE_LIMITS.htmlMaxBytes + 1) }])).toMatchObject({
      ok: false, failure: { error: 'PAGE_TOO_LARGE' },
    });
  });
});

describe('src/pages shell HTML generation and escaping', () => {
  it('escapes </script><script>, &, U+2028, and U+2029 and round-trips exact model HTML', () => {
    const hostile = '<!DOCTYPE html><p>a & b</p></script><script>alert(1)</script>\u2028\u2029';
    const encoded = escapeJsonForHtmlScript(hostile);
    expect(encoded).not.toMatch(/[<>&\u2028\u2029]/);
    expect(encoded).toContain('\\u003c/script\\u003e\\u003cscript\\u003e');
    expect(encoded).toContain('\\u2028');
    expect(encoded).toContain('\\u2029');

    const shell = buildPageShellHtml({
      title: 'Title </title><script>x</script>',
      version: 3,
      html: hostile,
      locale: 'zh-CN',
      theme: 'light',
    });

    // <base href="about:blank"> must precede the CSP meta so base-uri 'none' does not block it.
    const baseIdx = shell.indexOf('<base href="about:blank">');
    const cspIdx = shell.indexOf(`content="${PAGE_SHELL_CSP}"`);
    expect(baseIdx).toBeGreaterThan(-1);
    expect(cspIdx).toBeGreaterThan(baseIdx);
    expect(shell).toContain('sandbox="allow-scripts"');
    expect(shell).toContain(MCP_APPS_PROTOCOL_VERSION);
    expect(shell).toContain('AI 生成，数据未核实');
    expect(shell).not.toContain('</title><script>x</script>');
    expect(shell).not.toContain('</script><script>alert(1)</script>');
    expect(shell).not.toContain('\u2028');
    expect(shell).not.toContain('\u2029');

    expect(extractPageHtmlFromShell(shell)).toBe(hostile);
  });

  it('uses locale-appropriate unverified notice and nsh.json theme tokens without color literals in shell source', () => {
    expect(noticeForLocale('zh-CN')).toBe('AI 生成，数据未核实');
    expect(noticeForLocale('zh-Hant')).toBe('AI 生成，資料未核實');
    expect(noticeForLocale('en-US')).toBe('AI-generated, data unverified');

    const tokens = pageShellTokensCss('light');
    expect(tokens).toContain('--background:');
    expect(tokens).toContain('--warning:');

    const shellSource = readFileSync(new URL('./shell.ts', import.meta.url), 'utf8');
    expect(shellSource).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(shellSource).not.toMatch(/\b(?:rgba?|hsla?|oklch)\(/);
  });

  it('produces portable bounded .html filenames for savePage', () => {
    expect(suggestedPageFileName('Compound Calculator', 4, 2)).toBe('Compound Calculator-v2.html');
    expect(suggestedPageFileName('../bad:name*?.html', 4, 1)).toBe('bad name .html-v1.html');
    expect(suggestedPageFileName('...', 7, 3)).toBe('page-7-v3.html');
    expect(suggestedPageFileName('a'.repeat(200), 1, 12).length).toBeLessThanOrEqual(120);
  });
});
