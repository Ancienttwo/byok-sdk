import { request, type IncomingMessage } from 'node:http';
import { Duplex } from 'node:stream';
import { afterEach, expect, it, vi } from 'vitest';
import { BrowserPages } from './service.ts';
import { createBrowserDomain } from './domain.ts';
import { fakeBrowserCdp, fakeBrowserViewer } from './fake-cdp.test-support.ts';
import { openViewerServer } from './viewer-server.ts';
import { upgradeViewer } from './websocket.ts';

const shutdown: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of shutdown.splice(0).reverse()) await close();
});

it('rejects HTTP and WebSocket requests that lack the viewer token', async () => {
  const server = await openViewerServer(id => id === 'allowed' ? { connect: () => () => {}, disconnect() {} } : undefined);
  shutdown.push(server.close);
  const url = server.tabUrl('allowed');
  expect((await fetch(url)).status).toBe(200);
  expect((await fetch(`${server.origin}/view?tab=allowed`)).status).toBe(403);
  const wrongToken = new URL(url.replace('/view?', '/ws?'));
  wrongToken.searchParams.set('t', 'wrong');
  expect(await upgradeStatus(wrongToken, server.origin)).toBe(403);
});

function upgradeStatus(url: URL, origin: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(url, { headers: {
      Connection: 'Upgrade', Upgrade: 'websocket', Origin: origin,
      'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
    } }, response => { response.resume(); resolve(response.statusCode!); });
    req.on('upgrade', (response, socket) => { socket.destroy(); resolve(response.statusCode!); });
    req.on('error', reject);
    req.end();
  });
}

it('serves browser bridge operations', async () => {
  const browser = new BrowserPages(() => {}, fakeBrowserViewer().start);
  const cdp = fakeBrowserCdp();
  shutdown.push(() => browser.shutdown());
  const startBrowser = vi.fn(() => browser.connect(cdp));
  const dismissBrowserImport = vi.fn(async () => {});
  const clearBrowserData = vi.fn(async () => {});
  const importBrowserSignIns = vi.fn(async () => ({ imported: 1, refused: null }));
  const { handlers } = await createBrowserDomain({
    effects: {
      browser, browserView: () => browser.view(true, false), startBrowser, dismissBrowserImport, clearBrowserData,
      importBrowserSignIns, browserImportSources: () => [], browserImportSites: () => [],
    },
  });
  const open = handlers['browser.open'];
  await expect(open({ url: 'file:///private/file' })).rejects.toMatchObject({ code: 'invalid_params' });
  expect(startBrowser).not.toHaveBeenCalled();
  const page = await open({});
  expect(page).toMatchObject({ url: '', opener: { kind: 'user' } });
  await handlers['browser.navigate']({ tabId: page.id, to: { url: 'https://example.test' } });
  expect((await handlers['browser.view'](undefined)).tabs[0]).toMatchObject({ url: 'https://example.test', control: 'user' });
  await handlers['browser.close']({ tabId: page.id });
  expect((await handlers['browser.view'](undefined)).tabs).toEqual([]);
  await expect(handlers['browser.import']({ source: 'safari', domains: ['example.test'] })).rejects.toMatchObject({ code: 'invalid_params' });
  expect(await handlers['browser.import']({ source: 'chrome', domains: ['example.test'] })).toEqual({ imported: 1, refused: null });
  await handlers['browser.dismissImport'](undefined);
  await handlers['browser.clearData'](undefined);
  expect(dismissBrowserImport).toHaveBeenCalledTimes(1);
  expect(clearBrowserData).toHaveBeenCalledTimes(1);
});

it('opens and navigates a person’s tab, reuses the thread’s own target, and clears needsYou on hand-back', async () => {
  const pages = new BrowserPages(() => {}, fakeBrowserViewer().start);
  shutdown.push(() => pages.shutdown());
  expect(await pages.view(false, false)).toMatchObject({ state: 'off', tabs: [], viewerOrigin: null });
  expect(await pages.view(true, false)).toMatchObject({ state: 'starting' });
  const cdp = fakeBrowserCdp();
  await pages.connect(cdp);
  const person = await pages.open('https://example.test', { kind: 'user' });
  expect(person).toMatchObject({ opener: { kind: 'user' }, url: 'https://example.test', canGoBack: true });
  await pages.navigate(person.id, 'back');
  const id = await pages.threadTarget('bot-A', 'thread-A', 'Research');
  const other = await pages.threadTarget('bot-B', 'thread-A', 'Review');
  expect(await pages.threadTarget('bot-A', 'thread-A', 'Research')).toBe(id);
  pages.needsPerson(id, 'Sign in on this page');
  expect(pages.dispatch(id)).toBe('person_in_control');
  expect(pages.dispatch(other)).toBeUndefined();
  const view = await pages.view(true, false);
  expect(view).toMatchObject({ state: 'ready', tabs: [
    { id: person.id, url: '', canGoForward: true },
    { id, control: 'user', needsYou: 'Sign in on this page', opener: { botId: 'bot-A', threadId: 'thread-A', threadTitle: 'Research' } },
    { id: other, control: 'bot' },
  ] });
  pages.setControl(id, 'bot');
  expect((await pages.view(true, false)).tabs.find(tab => tab.id === id)).toMatchObject({ control: 'bot', needsYou: null });
  await pages.close(person.id);
  expect((await pages.view(true, false)).tabs.map(tab => tab.id)).toEqual([id, other]);
});

it('streams and acknowledges one watched target while another tab receives browser work', async () => {
  const viewer = fakeBrowserViewer();
  const pages = new BrowserPages(() => {}, viewer.start);
  const cdp = fakeBrowserCdp();
  await pages.connect(cdp);
  shutdown.push(() => pages.shutdown());
  const a = await pages.open('about:blank', { kind: 'user' });
  const b = await pages.open('https://example.test', { kind: 'user' });
  const watch = viewer.watch(a.id);
  const { messages: received } = watch;
  watch.send({ type: 'watch', width: 640, height: 480 });
  await vi.waitFor(() => expect(cdp.commands).toContainEqual({
    method: 'Page.startScreencast', params: { quality: 70, format: 'jpeg', maxWidth: 640, maxHeight: 480, everyNthFrame: 1 },
    sessionId: `session-${a.id}`,
  }));

  const metadata = { deviceWidth: 800, deviceHeight: 600 };
  cdp.emit('Page.screencastFrame', { data: 'a1', metadata, sessionId: 1 }, `session-${a.id}`);
  cdp.emit('Page.screencastFrame', { data: 'b1', metadata, sessionId: 2 }, `session-${b.id}`);
  cdp.emit('Page.screencastFrame', { data: 'a2', metadata, sessionId: 3 }, `session-${a.id}`);
  await vi.waitFor(() => expect(received.filter(item => item.type === 'frame').map(item => item.data)).toEqual(['a1']));
  watch.send({ type: 'ack' });
  await vi.waitFor(() => expect(received.filter(item => item.type === 'frame').map(item => item.data)).toEqual(['a1', 'a2']));
  expect(cdp.commands).toContainEqual({
    method: 'Page.screencastFrameAck', params: { sessionId: 3 }, sessionId: `session-${a.id}`,
  });
  watch.send({ type: 'insert', text: '中文' });
  await vi.waitFor(() => expect(cdp.commands).toContainEqual({
    method: 'Input.insertText', params: { text: '中文' }, sessionId: `session-${a.id}`,
  }));
  expect((await pages.view(true, false)).tabs[0]!.control).toBe('user');
  watch.close();
  await vi.waitFor(() => expect(cdp.commands).toContainEqual({
    method: 'Page.stopScreencast', params: {}, sessionId: `session-${a.id}`,
  }));
});


it('coalesces browser state hints and emits a hint when a live page changes its title or URL', async () => {
  const changed = vi.fn();
  const pages = new BrowserPages(changed, fakeBrowserViewer().start);
  const cdp = fakeBrowserCdp();
  shutdown.push(() => pages.shutdown());
  await pages.connect(cdp);
  expect(changed).toHaveBeenCalledTimes(1);
  const tab = await pages.open('https://example.test', { kind: 'user' });
  changed.mockClear();
  const update = { targetInfo: { targetId: tab.id, title: 'Updated title', url: 'https://example.test/next' } };
  cdp.emit('Target.targetInfoChanged', update);
  pages.setControl(tab.id, 'user');
  pages.needsPerson(tab.id, 'Check the page');
  await Promise.resolve();
  expect(changed).toHaveBeenCalledTimes(1);
  expect((await pages.view(true, false)).tabs[0]).toMatchObject({
    title: 'Updated title', url: 'https://example.test/next', control: 'user', needsYou: 'Check the page',
  });
  cdp.emit('Target.targetInfoChanged', update);
  await Promise.resolve();
  expect(changed).toHaveBeenCalledTimes(1);
  await pages.close(tab.id);
  expect(changed).toHaveBeenCalledTimes(2);
});


it('reads fragmented masked viewer text without a real socket', () => {
  const sent: Buffer[] = [];
  const stream = new Duplex({
    read() {},
    write(chunk: Buffer, _encoding, done) { sent.push(chunk); done(); },
  });
  const connect = vi.fn();
  upgradeViewer({
    method: 'GET', headers: { upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==' },
  } as IncomingMessage, stream, Buffer.alloc(0), () => connect, () => {});
  const masked = (flags: number, value: string) => {
    const mask = [1, 2, 3, 4];
    return Buffer.from([flags, 128 + value.length, ...mask, ...[...value].map((char, i) => char.charCodeAt(0) ^ mask[i % 4]!)]);
  };
  const first = masked(0x01, '{"type":');
  stream.emit('data', first.subarray(0, 1));
  stream.emit('data', first.subarray(1));
  stream.emit('data', masked(0x80, '"ack"}'));
  expect(connect).toHaveBeenCalledWith({ type: 'ack' });
  expect(sent[0]?.toString()).toContain('101 Switching Protocols');
  stream.destroy();
});
