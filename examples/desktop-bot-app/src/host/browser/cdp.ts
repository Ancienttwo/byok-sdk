export type CdpEvent = (params: Record<string, unknown>, sessionId: string | undefined) => void;

export interface BrowserCdp {
  send<T = unknown>(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<T>;
  on(method: string, callback: CdpEvent): void;
  close(): void;
}

export async function connectBrowserCdp(endpoint: string, onClose: () => void): Promise<BrowserCdp> {
  const url = new URL(endpoint);
  if (url.protocol !== 'ws:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    || url.username || url.password || !url.pathname.startsWith('/devtools/browser/')) {
    throw new Error('Chrome returned an invalid local debugging endpoint');
  }

  const ws = new WebSocket(url);
  let nextId = 0;
  const pending = new Map<number, { done(result: unknown, error?: Error): void }>();
  const handlers = new Map<string, CdpEvent>();
  ws.addEventListener('message', event => {
    const { id, error, result, method, params, sessionId } = JSON.parse(event.data);
    if (id !== undefined) {
      pending.get(id)?.done(result, error && new Error(`Chrome rejected the browser command (${error.code})`));
    } else {
      handlers.get(method)?.(params, sessionId);
    }
  });
  ws.addEventListener('close', () => {
    for (const entry of pending.values()) entry.done(undefined, new Error('Chrome disconnected'));
    onClose();
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('Chrome did not accept the connection'));
      ws.close();
    }, 10_000);
    ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    ws.addEventListener('close', () => { clearTimeout(timer); reject(new Error('Chrome disconnected')); }, { once: true });
  });
  return {
    send<T>(method: string, params = {}, sessionId?: string): Promise<T> {
      if (ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error('Chrome is disconnected'));
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => pending.get(id)?.done(undefined, new Error(`Chrome did not answer ${method}`)), 15_000);
        pending.set(id, {
          done(result, error) {
            clearTimeout(timer);
            pending.delete(id);
            if (error) reject(error);
            else resolve(result as T);
          },
        });
        ws.send(JSON.stringify({ id, method, params, sessionId }));
      });
    },
    on(method, callback) { handlers.set(method, callback); },
    close() { ws.close(); },
  };
}
