import type { BrowserCdp, CdpEvent } from './cdp.ts';
import type { openViewerServer } from './viewer-server.ts';
import type { ViewerSocket } from './websocket.ts';

export function fakeBrowserViewer() {
  const origin = 'http://127.0.0.1:12345';
  let open: Parameters<typeof openViewerServer>[0];
  return {
    start: ((watch) => {
      open = watch;
      return Promise.resolve({ origin, tabUrl: id => `${origin}/view?tab=${id}`, close: async () => {} });
    }) satisfies typeof openViewerServer,
    watch(id: string) {
      const entry = open(id)!;
      const messages: Record<string, unknown>[] = [];
      const socket: ViewerSocket = { send: value => messages.push(value as Record<string, unknown>), close: () => {} };
      return { messages, send: entry.connect(socket), close: () => entry.disconnect(socket) };
    },
  };
}

export function fakeBrowserCdp() {
  const callbacks = new Map<string, CdpEvent>();
  const commands: { method: string; params: Record<string, unknown>; sessionId?: string }[] = [];
  const pages = new Map<string, { currentIndex: number; entries: { id: number; url: string; title: string }[] }>();
  let nextPage = 0;
  const emit = (method: string, params: Record<string, unknown>, sessionId?: string) => callbacks.get(method)?.(params, sessionId);
  const cdp: BrowserCdp = {
    close() {},
    on(method, callback) { callbacks.set(method, callback); },
    async send<T>(method: string, params: Record<string, unknown> = {}, sessionId?: string) {
      commands.push({ method, params, ...(sessionId === undefined ? {} : { sessionId }) });
      const id = (sessionId ?? '').replace('session-', '');
      const page = pages.get(id);
      let result: unknown;
      if (method === 'Target.createTarget') {
        const targetId = `target-${++nextPage}`;
        pages.set(targetId, { currentIndex: 0, entries: [{ id: 0, url: 'about:blank', title: '' }] });
        result = { targetId };
      } else if (method === 'Target.attachToTarget') {
        result = { sessionId: `session-${params.targetId}` };
      } else if (method === 'Target.closeTarget') {
        pages.delete(params.targetId as string);
        emit('Target.targetDestroyed', { targetId: params.targetId });
        result = { success: true };
      } else if (method === 'Page.getNavigationHistory') {
        result = structuredClone(page);
      } else if (method === 'Page.navigate') {
        page!.currentIndex += 1;
        page!.entries.splice(page!.currentIndex, Infinity, { id: page!.currentIndex, url: params.url as string, title: 'Example' });
        result = {};
      } else if (method === 'Page.navigateToHistoryEntry') {
        page!.currentIndex = params.entryId as number;
      }
      return result as T;
    },
  };
  return { ...cdp, commands, emit };
}
