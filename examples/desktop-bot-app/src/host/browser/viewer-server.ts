import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import { readViewerHtml } from './viewer-html.ts';
import { upgradeViewer, type ViewerSocket } from './websocket.ts';

/** The server listens on 127.0.0.1 only; the per-run token in the WebView `src` is what admits a request. */
function hasToken(token: Buffer, supplied: string | null): boolean {
  const given = Buffer.from(supplied ?? '');
  return given.length === token.length && timingSafeEqual(given, token);
}

export async function openViewerServer(
  watch: (tabId: string) => {
    connect: (socket: ViewerSocket) => (message: unknown) => void;
    disconnect: (socket: ViewerSocket) => void;
  } | undefined,
) {
  const html = await readViewerHtml();
  const secret = randomBytes(32).toString('hex');
  const token = Buffer.from(secret);
  const urlOf = (req: IncomingMessage) => new URL('http://127.0.0.1' + (req.url ?? '/'));
  const allowed = (url: URL) => hasToken(token, url.searchParams.get('t'));
  const server = createServer((req, res) => {
    const url = urlOf(req);
    if (!allowed(url)) { res.writeHead(403).end(); return; }
    if (req.method !== 'GET' || url.pathname !== '/view' || !watch(url.searchParams.get('tab') ?? '')) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src data: ws://127.0.0.1:${port}; frame-ancestors 'none'; base-uri 'none'`,
    }).end(html);
  });
  const upgraded = new Set<import('node:stream').Duplex>();
  server.on('upgrade', (req, stream, head) => {
    const url = urlOf(req);
    if (!allowed(url)) {
      stream.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    const tab = url.pathname === '/ws' ? watch(url.searchParams.get('tab') ?? '') : undefined;
    if (!tab) { stream.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n'); return; }
    upgraded.add(stream);
    stream.once('close', () => upgraded.delete(stream));
    upgradeViewer(req, stream, head, tab.connect, tab.disconnect);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const port = (server.address() as import('node:net').AddressInfo).port;
  const origin = `http://127.0.0.1:${port}`;
  return {
    origin,
    tabUrl: (id: string) => `${origin}/view?tab=${encodeURIComponent(id)}&t=${secret}`,
    async close() {
      for (const stream of upgraded) stream.destroy();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    },
  };
}
