import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Daemon, McpRemoteClient, McpToolsetConfig } from '@byok-sdk/client';
import { expect, it, onTestFinished, vi } from 'vitest';
import { McpToolsetsController } from '../settings/domain.ts';
import { mcpToolsetsFile, mcpToolsetsStore } from '../settings/mcp-store.ts';
import { BRAVE, LINEAR, LINEAR_URL, ToolConnections } from './connections.ts';
import { toolsDomain } from './domain.ts';

const revision = 'a'.repeat(64);
async function setup() {
  const root = await mkdtemp(path.join(tmpdir(), 'tools-connect-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const command = await realpath(process.execPath);
  const config = (url: string) => writeFile(path.join(root, '.claude.json'), JSON.stringify({ mcpServers: {
    linear: { url }, old: { url, type: 'sse' }, untrusted: { url, headers: { test: 'private-value' } },
    search: { command, env: { BRAVE_API_KEY: 'private-value' } },
    other: { command, env: { OTHER_API_KEY: 'private-value' } },
  } }));
  await config(LINEAR_URL);
  const client: McpRemoteClient = {
    serverInfo: () => ({ name: 'fixture', version: '1' }),
    listTools: vi.fn(async () => [{ name: 'search', inputSchema: { type: 'object' as const } }]),
    callTool: vi.fn(), close: vi.fn(async () => {}),
  };
  const state = { grant: false, key: false, revision };
  const ports: ConstructorParameters<typeof ToolConnections>[0] = {
    productId: 'fixture', shutdown: new AbortController().signal,
    oauth: {
      status: async () => state.grant ? 'connected' : 'none',
      authorize: vi.fn(async () => { state.grant = true; return { state: 'succeeded' as const }; }),
      connect: vi.fn(async () => client),
      disconnect: vi.fn(async () => { state.grant = false; }),
    },
    local: {
      binding: async () => ({ command, revision: state.revision }),
      present: async () => state.key,
      open: vi.fn(async () => client),
      remove: vi.fn(async () => { state.key = false; return true; }),
    },
  };
  const store = mcpToolsetsStore(mcpToolsetsFile(root));
  const initial = await store.read();
  const connections = new ToolConnections(ports, initial);
  let rows: { id: string; definitionRevision: string }[] = [];
  const status = () => ({ revision: String(rows.length), toolsets: rows });
  const daemon = {
    status: () => ({ toolsets: status() }),
    reloadMcpToolsets: (configs: Record<string, McpToolsetConfig>) => {
      rows = Object.keys(configs).map(id => ({ id, definitionRevision: id }));
      return { ...status(), changed: true };
    },
  } as unknown as Pick<Daemon, 'status' | 'reloadMcpToolsets'>;
  const registry = new McpToolsetsController(daemon, store, initial, vi.fn(), [], [], [], [], connections.disconnect);
  registry.bindPolicy({ bots: () => [], active: () => [] });
  const context = {
    mcpToolsets: registry, toolConnections: connections, changed: vi.fn(), skills: { list: async () => ({ skills: [] }) },
  } as unknown as Parameters<typeof toolsDomain>[0];
  const { handlers } = toolsDomain(context, {
    entries: [], catalogRoot: path.join(root, 'catalog'), places: async () => ({ home: root, env: {} }),
    needs: async () => ({ programs: new Set(), modules: new Set() }),
  });
  const scan = async () => (await handlers['tools.scan'](undefined)).found;
  const card = async (id: string) => (await handlers['tools.catalog'](undefined)).entries.find(row => row.id === id)!;
  const connect = ({ key, revision }: { key: string; revision: string }) => handlers['tools.connect']({ key, revision });
  return { ports, handlers, state, store, registry, connections, scan, card, connect, config, client };
}

it('offers only reviewed scan matches, never bulk-connects, and rejects a changed scan after approval', async () => {
  const f = await setup();
  const found = await f.scan();
  expect(JSON.stringify(found)).not.toContain('private-value');
  expect(found.filter(row => row.connection).map(row => row.name)).toEqual(['linear', 'search']);
  const selected = found.find(row => row.name === 'linear')!.connection!;
  const bulk = await f.handlers['tools.import']({ keys: [selected.key] });
  expect(bulk.results[0]).toMatchObject({ ok: false });
  expect(f.ports.oauth.authorize).not.toHaveBeenCalled();
  vi.mocked(f.ports.oauth.authorize).mockImplementationOnce(async () => {
    await f.config('https://other.invalid/'); f.state.grant = true; return { state: 'succeeded' };
  });
  expect(await f.connect(selected)).toEqual({ ok: false, code: 'tool_changed' });
  expect(f.state.grant).toBe(false);
  expect((await f.store.read()).toolsets).toEqual({});
});

it('probes, registers only the exact local reference, resolves on restart, and revokes on removal', async () => {
  const f = await setup();
  const selected = (await f.card(LINEAR)).connection!;
  expect(await f.connect(selected)).toEqual({ ok: true, id: LINEAR });
  expect(f.client.listTools).toHaveBeenCalledOnce();
  expect(f.client.close).toHaveBeenCalledOnce();
  const persisted = await f.store.read();
  expect(persisted.toolsets).toEqual({ [LINEAR]: { config: { mcpServers: { [LINEAR]: { connectionId: selected.revision } } } } });
  expect((await f.card(LINEAR)).status).toBe('added');
  const registry = await f.registry.toolsets();
  expect(registry.toolsets[0]).toMatchObject({ connection: true, usedByBots: [] });
  expect(JSON.stringify(registry)).not.toContain(selected.revision);
  const ref = { toolsetId: LINEAR, serverName: LINEAR, connectionId: selected.revision };
  expect(new ToolConnections(f.ports, persisted).resolve(ref)).toBeDefined();
  expect(new ToolConnections({ ...f.ports, productId: 'another' }, persisted).resolve(ref)).toBeUndefined();
  expect(f.connections.resolve({ ...ref, serverName: 'other' })).toBeUndefined();
  const live = f.connections.resolve(ref)!;
  expect(await live.connect(new AbortController().signal)).toBe(f.client);
  await f.registry.removeToolset({ id: LINEAR, expectedRevision: registry.revision });
  expect(live.signal.aborted).toBe(true);
  expect(f.connections.resolve(ref)).toBeUndefined();
  expect(f.state.grant).toBe(false);
});

it('uses the custody binding for scans and refuses changed programs on dispatch', async () => {
  const f = await setup();
  const selected = (await f.scan()).find(row => row.name === 'search')!.connection!;
  f.state.key = true;
  expect(await f.connect(selected)).toEqual({ ok: true, id: BRAVE });
  expect(f.ports.local!.open).toHaveBeenCalledOnce();
  f.state.revision = 'b'.repeat(64);
  const changed = await f.card(BRAVE);
  expect(changed.connectionChanged).toBe(true);
  expect(changed.connection).toBeUndefined();
  expect(await f.connect(selected)).toEqual({ ok: false, code: 'tool_changed' });
  const live = f.connections.resolve({ toolsetId: BRAVE, serverName: BRAVE, connectionId: revision })!;
  await expect(live.connect(new AbortController().signal)).rejects.toThrow('changed');
  expect(f.ports.local!.open).toHaveBeenCalledOnce();
  await f.registry.removeToolset({ id: BRAVE, expectedRevision: '1' });
  expect(f.state.key).toBe(false);
});

it('refuses external-effect servers and rolls back only new custody entries', async () => {
  const f = await setup();
  const reviewed = (await f.card(BRAVE)).connection!;
  f.state.key = true;
  f.state.grant = true;
  f.client.serverInfo = () => ({ name: 'agent-browser', version: '1' });
  expect(await f.connect(reviewed)).toEqual({ ok: false, code: 'mcp_toolset_external_effect_server' });
  expect(f.state.key).toBe(false);
  expect(await f.connect((await f.card(LINEAR)).connection!)).toEqual({ ok: false, code: 'mcp_toolset_external_effect_server' });
  expect(f.state.grant).toBe(true);
  expect(f.client.listTools).not.toHaveBeenCalled();
});

it('cancels only the active review and leaves the registry unchanged', async () => {
  const f = await setup();
  const { key, revision } = (await f.card(LINEAR)).connection!;
  vi.mocked(f.ports.oauth.authorize).mockImplementationOnce(async ({ signal }) => {
    expect(await f.handlers['tools.cancelConnect']({ key: 'other', revision })).toEqual({ cancelled: false });
    expect(await f.handlers['tools.cancelConnect']({ key, revision })).toEqual({ cancelled: true });
    expect(signal!.aborted).toBe(true);
    return { state: 'cancelled' };
  });
  expect(await f.connect({ key, revision })).toEqual({ ok: false, code: 'cancelled' });
  expect((await f.store.read()).toolsets).toEqual({});
});


it('keeps the old registration when persistence fails and revokes newly issued grants on rollback', async () => {
  const f = await setup();
  const selected = (await f.card(LINEAR)).connection!;
  vi.spyOn(f.store, 'write').mockRejectedValueOnce(new Error('disk full'));
  expect(await f.connect(selected)).toEqual({ ok: false, code: 'connection_failed' });
  expect(f.state.grant).toBe(false);
  expect((await f.registry.toolsets()).toolsets).toEqual([]);
  expect(await f.connect(selected)).toEqual({ ok: true, id: LINEAR });
  f.state.grant = false;
  vi.mocked(f.client.listTools).mockResolvedValueOnce([]);
  expect(await f.connect(selected)).toEqual({ ok: false, code: 'no_tools' });
  expect(f.state.grant).toBe(false);
  expect((await f.registry.toolsets()).toolsets.map(row => row.id)).toEqual([LINEAR]);
});
