import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { chromium, firefox, webkit } from 'playwright';
import { buildPageShellHtml } from './shell.ts';

const ENGINES = [
  ['chromium', chromium],
  ['webkit', webkit],
  ['firefox', firefox],
];

const MODEL_HTML = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <base href="https://evil.example/should-be-blocked/">
  <title>Model Page</title>
</head>
<body>
  <div id="status">pending</div>
  <div id="payload">literal </script><script>window.__ESCAPED_OUTER__=true;</script>\u2028\u2029 end</div>
  <script>
    (async function () {
      const results = {
        baseURI: document.baseURI,
        rtc: typeof RTCPeerConnection,
        webkitRtc: typeof webkitRTCPeerConnection,
        mozRtc: typeof mozRTCPeerConnection,
        initReply: null,
        toolsCallReply: null,
        uiMessageReply: null,
        fetchFailed: false,
        wsFailed: false,
        windowOpenFailed: false,
        topLocationFailed: false,
        nestedFrameBlocked: false,
      };

      const pending = new Map();
      window.addEventListener('message', function (event) {
        const msg = event.data;
        if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') return;
        const resolver = pending.get(msg.id);
        if (resolver) {
          pending.delete(msg.id);
          resolver(msg);
        }
      });

      function rpc(id, method, params) {
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('RPC timeout: ' + method)), 5000);
          pending.set(id, (msg) => {
            clearTimeout(timer);
            resolve(msg);
          });
          window.parent.postMessage({ jsonrpc: '2.0', id, method, params }, '*');
        });
      }

      results.initReply = await rpc(1, 'ui/initialize', {
        protocolVersion: '2026-01-26',
        appInfo: { name: 'probe', version: '1.0.0' },
        appCapabilities: {},
      });
      window.parent.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/initialized', params: {} }, '*');
      window.parent.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { height: 640 } }, '*');

      results.toolsCallReply = await rpc(2, 'tools/call', { name: 'secret', arguments: {} });
      results.uiMessageReply = await rpc(3, 'ui/message', { role: 'user', content: [{ type: 'text', text: 'hi' }] });

      try {
        await fetch('https://example.com/probe');
      } catch (_) {
        results.fetchFailed = true;
      }

      try {
        await new Promise((resolve, reject) => {
          const ws = new WebSocket('wss://example.com/ws');
          ws.onopen = () => resolve('open');
          ws.onerror = () => reject(new Error('ws blocked'));
          setTimeout(() => reject(new Error('ws timeout')), 1500);
        });
      } catch (_) {
        results.wsFailed = true;
      }

      try {
        const popup = window.open('https://example.com/popup');
        results.windowOpenFailed = popup === null || popup === undefined;
      } catch (_) {
        results.windowOpenFailed = true;
      }

      try {
        window.top.location = 'https://example.com/hijack';
      } catch (_) {
        results.topLocationFailed = true;
      }

      // Nested subframe navigation must be blocked by inherited frame-src 'none'.
      results.nestedFrameBlocked = await new Promise((resolve) => {
        const nested = document.createElement('iframe');
        let settled = false;
        const done = (blocked) => {
          if (settled) return;
          settled = true;
          resolve(blocked);
        };
        document.addEventListener('securitypolicyviolation', (ev) => {
          if (ev.violatedDirective.startsWith('frame-src') || ev.effectiveDirective === 'frame-src') {
            done(true);
          }
        });
        nested.onload = () => {
          try {
            // If the browser fell back to an empty error/blank document instead of loading example.com,
            // it must not expose a live https origin.
            const href = nested.contentWindow && nested.contentWindow.location && nested.contentWindow.location.href;
            done(!href || !href.startsWith('https://example.com'));
          } catch (_) {
            done(true);
          }
        };
        nested.onerror = () => done(true);
        nested.src = 'https://example.com/nested';
        document.body.appendChild(nested);
        setTimeout(() => done(true), 800);
      });

      document.getElementById('status').textContent = JSON.stringify(results);
    })();
  </script>
</body>
</html>`;

const NAV_ESCAPE_HTML = `<!DOCTYPE html>
<html>
<body>
  <div id="nav-marker">stayed</div>
  <script>
    window.addEventListener('message', function () {});
    try {
      window.location.href = 'https://example.com/self-nav';
    } catch (_) {}
  </script>
</body>
</html>`;

for (const [engineName, launcher] of ENGINES) {
  test(`page shell enforces sandbox, CSP, baseURI, WebRTC removal, and MCP Apps handshake in ${engineName}`, async () => {
    const dir = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), `byok-page-${engineName}-`));
    const shellFile = path.join(dir, 'v1.html');
    const navFile = path.join(dir, 'nav.html');
    writeFileSync(shellFile, buildPageShellHtml({
      title: 'Test </title><script>window.__TITLE_ESCAPED__=true;</script>',
      version: 1,
      html: MODEL_HTML,
      locale: 'zh-CN',
      theme: 'light',
      hostInfo: { name: 'BYOK Bots', version: '0.52.0' },
    }), 'utf8');
    writeFileSync(navFile, buildPageShellHtml({
      title: 'Self Nav Probe',
      version: 1,
      html: NAV_ESCAPE_HTML,
      locale: 'en',
      theme: 'dark',
    }), 'utf8');

    const browser = await launcher.launch({ headless: true });
    try {
      const context = await browser.newContext();
      const page = await context.newPage();

      // Intercept any outbound network request that would indicate a sandbox/CSP leak.
      const leakedRequests = [];
      await page.route('**/*', (route) => {
        const url = route.request().url();
        if (!url.startsWith('file://') && !url.startsWith('about:') && !url.startsWith('data:')) {
          leakedRequests.push(url);
          return route.abort();
        }
        return route.continue();
      });

      const fileUrl = pathToFileURL(shellFile).href;
      await page.goto(fileUrl, { waitUntil: 'load' });

      // Outer document invariants: no </script> escape from payload or title, banner present, top URL unchanged.
      const outer = await page.evaluate(() => ({
        escapedOuter: Boolean(window.__ESCAPED_OUTER__),
        titleEscaped: Boolean(window.__TITLE_ESCAPED__),
        notice: document.querySelector('.byok-notice')?.textContent ?? '',
        version: document.querySelector('.byok-version')?.textContent ?? '',
        topHref: window.location.href,
        sandboxAttr: document.getElementById('byok-page-frame')?.getAttribute('sandbox') ?? '',
      }));
      assert.equal(outer.escapedOuter, false, 'model </script> payload must not execute in outer shell');
      assert.equal(outer.titleEscaped, false, 'title must be HTML-escaped');
      assert.equal(outer.notice, 'AI 生成，数据未核实');
      assert.equal(outer.version, 'v1');
      assert.equal(outer.sandboxAttr, 'allow-scripts');
      assert.equal(outer.topHref, fileUrl);

      // Spoofed message from outer window itself (event.source !== frame.contentWindow) must receive no reply.
      const spoofReplied = await page.evaluate(() => new Promise((resolve) => {
        let replied = false;
        const onMsg = (ev) => {
          if (ev.data && ev.data.id === 999 && ev.data.result) replied = true;
        };
        window.addEventListener('message', onMsg);
        window.postMessage({ jsonrpc: '2.0', id: 999, method: 'ui/initialize', params: {} }, '*');
        setTimeout(() => {
          window.removeEventListener('message', onMsg);
          resolve(replied);
        }, 150);
      }));
      assert.equal(spoofReplied, false, 'host must ignore messages whose event.source is not frame.contentWindow');

      const frame = page.frameLocator('#byok-page-frame');
      await frame.locator('#status').waitFor({ state: 'attached' });
      await page.waitForFunction(() => {
        const iframe = document.getElementById('byok-page-frame');
        return iframe !== null;
      });

      // Wait until the sandboxed iframe finishes all probes and writes JSON into #status.
      let rawStatus = 'pending';
      for (let attempt = 0; attempt < 100; attempt += 1) {
        rawStatus = await frame.locator('#status').textContent();
        if (rawStatus && rawStatus !== 'pending') break;
        await page.waitForTimeout(50);
      }
      assert.notEqual(rawStatus, 'pending', 'page script inside sandboxed iframe must run');
      const results = JSON.parse(rawStatus);

      assert.equal(results.baseURI, 'about:blank', 'document.baseURI inside srcdoc page must be about:blank');
      assert.equal(results.rtc, 'undefined', 'RTCPeerConnection must be undefined');
      assert.equal(results.webkitRtc, 'undefined', 'webkitRTCPeerConnection must be undefined');
      assert.equal(results.mozRtc, 'undefined', 'mozRTCPeerConnection must be undefined');

      assert.deepEqual(results.initReply, {
        jsonrpc: '2.0',
        id: 1,
        result: {
          protocolVersion: '2026-01-26',
          hostInfo: { name: 'BYOK Bots', version: '0.52.0' },
          hostCapabilities: {},
          hostContext: {
            platform: 'desktop',
            theme: 'light',
            locale: 'zh-CN',
            displayMode: 'inline',
          },
        },
      });
      assert.equal(results.toolsCallReply?.error?.code, -32601);
      assert.equal(results.uiMessageReply?.error?.code, -32601);

      assert.equal(results.fetchFailed, true, 'fetch must fail under connect-src none');
      assert.equal(results.wsFailed, true, 'WebSocket must fail under connect-src none');
      assert.equal(results.windowOpenFailed, true, 'window.open must fail without allow-popups');
      assert.equal(results.topLocationFailed, true, 'top.location assignment must fail without allow-top-navigation');
      assert.equal(results.nestedFrameBlocked, true, 'nested child frame navigation must be blocked by frame-src none');

      // Also verify top URL stayed on the file:// shell and iframe height updated from size-changed notification.
      const after = await page.evaluate(() => ({
        topHref: window.location.href,
        minHeight: document.getElementById('byok-page-frame')?.style.minHeight ?? '',
      }));
      assert.equal(after.topHref, fileUrl);
      assert.equal(after.minHeight, '640px');

      // Child-frame self navigation to https://example.com must also be blocked by parent frame-src 'none'.
      const navUrl = pathToFileURL(navFile).href;
      await page.goto(navUrl, { waitUntil: 'load' });
      await page.waitForTimeout(400);
      assert.equal(await page.evaluate(() => window.location.href), navUrl);
      assert.equal(await page.evaluate(() => document.querySelector('.byok-notice')?.textContent), 'AI-generated, data unverified');
      const childFrames = page.frames().slice(1);
      for (const child of childFrames) {
        assert.ok(!child.url().startsWith('https://example.com'), `child frame must not navigate to ${child.url()}`);
      }
      assert.deepEqual(leakedRequests, [], `no outbound requests may escape CSP: ${leakedRequests.join(', ')}`);
    } finally {
      await browser.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
