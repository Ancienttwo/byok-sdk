import type { McpAuthorizationEvent } from '@byok-sdk/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OsCredentialEntry } from '../../../../../packages/client/src/daemon/device-credential-store.ts';
import { McpRemoteOAuth } from '../../../../../packages/client/src/daemon/remote-mcp-oauth.ts';
import { startFakeRemoteMcp, type FakeMcpRequest } from '../../../../../packages/client/src/__tests__/fixtures/fake-remote-mcp.ts';
import { HostStore } from '../store/store.ts';
import { createNotionDomain } from './domain.ts';
import { NotionService } from './service.ts';

function seedReport(store: HostStore) {
  const schemaVersion = 'dynamic_report.v1';
  store.saveBot({ id: 'b1', name: 'Research Bot', role: 'Research', persona: 'Short.', model: 'pi' }, () => {});
  expect(store.writeReport({
    activeTurn: () => ({ id: 't1', botId: 'b1', threadId: 'thread', source: 'user' }),
    inputRoot: () => undefined,
  }, reportId => ({
    ok: true,
    value: {
      subjects: [],
      payload: {
        reportId, schemaVersion,
        spec: {
          schemaVersion, root: 'root',
          elements: [
            { id: 'root', type: 'report_root', props: { title: 'Status', layout: 'report' }, children: ['section'] },
            { id: 'section', type: 'section', props: { heading: 'Summary' }, children: ['text', 'table'] },
            { id: 'text', type: 'narrative', props: { markdown: 'Quarterly numbers.', citations: ['b_table'] } },
            { id: 'table', type: 'data_block', props: { emphasis: 'primary', blockId: 'b_table' } },
          ],
          blocks: [{ blockId: 'b_table', kind: 'table', binding: {} }],
        },
        blocks: [{
          blockId: 'b_table',
          attempts: [{ attemptId: 'a1', status: 'ready', ref: 'w1', asOf: '2026-12-11', snapshot: { ref: 'pin', digest: 'a'.repeat(64) } }],
        }],
      },
      items: [{ ref: 'pin', item: {
        component: 'table', props: { columns: [{ key: 'value', label: 'Value', type: 'percent' }], rows: [{ value: 8 }] },
      } }],
    },
  }))).toEqual({ ok: true, value: { id: 'r1', rev: 1 } });
}

const text = (data: unknown) => ({ content: [{ type: 'text', text: JSON.stringify(data) }] });

describe('Notion connector', () => {
  afterEach(() => vi.restoreAllMocks());

  it('authorizes, creates private per-Bot pages, replaces a report, attaches HTML and clears mappings on disconnect', async () => {
    let credential: string | undefined;
    vi.spyOn(OsCredentialEntry.prototype, 'read').mockImplementation(async () => credential);
    vi.spyOn(OsCredentialEntry.prototype, 'replace').mockImplementation(async value => { credential = value; });
    vi.spyOn(OsCredentialEntry.prototype, 'delete').mockImplementation(async () => { credential = undefined; });
    const store = HostStore.open(':memory:');
    seedReport(store);
    const calls: FakeMcpRequest[] = [];
    const uploads: string[] = [];
    let serverUrl = '';
    let pageCount = 0;
    let gonePage: unknown;
    const server = await startFakeRemoteMcp({
      tools: ['notion-create-pages', 'notion-update-page', 'notion-create-file-upload'],
      callTool(request) {
        calls.push(request);
        switch (request.name) {
          case 'notion-create-pages': {
            const id = `notion-${++pageCount}`;
            return text({ pages: [{ id, url: `https://www.notion.so/${id}` }] });
          }
          case 'notion-create-file-upload':
            return text({ upload_url: new URL('/upload', serverUrl).href, upload_headers: { 'x-upload-ticket': 'local' } });
          case 'notion-update-page':
            return request.arguments.page_id === gonePage
              ? { isError: true, content: [{ type: 'text', text: JSON.stringify({ code: 'object_not_found' }) }] }
              : text({ page_id: request.arguments.page_id });
        }
      },
      upload(body, headers) {
        if (headers['x-upload-ticket'] !== 'local') return { status: 'failed' };
        uploads.push(body);
        return { status: 'uploaded', suggested_markdown: `<file source="file-upload://${uploads.length}" />` };
      },
    });
    serverUrl = server.url;
    const attempts: McpAuthorizationEvent[] = [];
    let finishSignIn!: (event: McpAuthorizationEvent) => void;
    const signedIn = new Promise<McpAuthorizationEvent>(resolve => { finishSignIn = resolve; });
    const service = new NotionService({
      oauth: new McpRemoteOAuth({ productId: 'test-notion', storeDir: '/unused' }),
      store, serverUrl, productName: 'BYOK',
      readPage: async (botId, key) => botId === 'b1' && key === 'gone'
        ? { title: 'Page artifact', html: '<h1>Saved page</h1>' } : undefined,
      openUrl: async url => { await (await fetch(url)).text(); },
      onAuth: event => {
        attempts.push(event);
        if (event.state !== 'starting' && event.state !== 'challenge') finishSignIn(event);
      },
      changed: () => {},
    });
    const { handlers } = createNotionDomain(service);
    try {
      expect(await handlers['notion.view'](undefined)).toEqual({ state: 'none' });
      expect(await handlers['notion.connect'](undefined)).toEqual({ state: 'signing_in' });
      expect(await signedIn).toEqual({ state: 'succeeded' });
      expect(attempts.map(attempt => attempt.state)).toEqual(['starting', 'challenge', 'succeeded']);
      expect(await handlers['notion.view'](undefined)).toEqual({ state: 'connected' });
      const report = { botId: 'b1', artifactKey: 'r1', kind: 'report', locale: 'zh' };
      const first = await handlers['notion.save'](report);
      expect(first.pageId).toBe('notion-3');
      expect(calls.slice(0, 3)).toEqual([
        { name: 'notion-create-pages', arguments: {
          allow_async: false, pages: [{ properties: { title: 'BYOK 作品' } }],
        } },
        { name: 'notion-create-pages', arguments: {
          allow_async: false, parent: { page_id: 'notion-1' }, pages: [{ properties: { title: 'Research Bot' } }],
        } },
        { name: 'notion-create-pages', arguments: {
          allow_async: false, parent: { page_id: 'notion-2' }, pages: [{
            properties: { title: 'Status' }, content: '## Summary\n\nQuarterly numbers.\n\n| Value |\n| --- |\n| 8% |',
          }],
        } },
      ]);
      expect((await handlers['notion.save'](report)).pageId).toBe(first.pageId);
      expect(calls.at(-1)).toMatchObject({
        name: 'notion-update-page', arguments: { command: 'replace_content', page_id: first.pageId },
      });
      gonePage = first.pageId;
      const recreated = await handlers['notion.save'](report);
      expect(recreated.pageId).toBe('notion-4');
      expect(calls.at(-1)).toMatchObject({ name: 'notion-create-pages', arguments: { parent: { page_id: 'notion-2' } } });

      const page = { botId: 'b1', artifactKey: 'gone', kind: 'page' };
      const savedPage = await handlers['notion.save'](page);
      expect(uploads[0]).toContain('<h1>Saved page</h1>');
      expect(calls.at(-1)).toMatchObject({
        name: 'notion-create-pages', arguments: { pages: [{ content: '<file source="file-upload://1" />' }] },
      });
      expect((await handlers['notion.save'](page)).pageId).toBe(savedPage.pageId);
      expect(calls.at(-1)).toMatchObject({
        name: 'notion-update-page', arguments: { new_str: '<file source="file-upload://2" />', page_id: savedPage.pageId },
      });
      expect((await handlers['notion.saved']({ botId: 'b1' })).map(row => row.pageId).sort()).toEqual(['notion-4', 'notion-5']);
      store.setBotConnector('b1', 'notion', true);
      expect(await handlers['notion.disconnect'](undefined)).toEqual({ state: 'none' });
      expect(server.revoked).toEqual(['refresh-1']);
      expect(await handlers['notion.saved']({ botId: 'b1' })).toEqual([]);
      expect(store.botConnectors('b1')).toEqual([]);
    } finally {
      await service.close();
      server.close();
      store.close();
    }
  });
});
