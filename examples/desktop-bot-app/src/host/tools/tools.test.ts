import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { toolsDomain } from './domain.ts';
import { logicalId, scanAgentTools } from './scan.ts';

function skill(root: string, name: string, description = 'Does a thing'): string {
  const folder = path.join(root, name);
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, 'SKILL.md'), `---\nname: ${name}\ndescription: "${description}"\n---\n# ${name}\n`);
  return folder;
}

function home(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'tools-scan-'));
  skill(path.join(dir, '.claude', 'skills'), 'Make Slides', 'Builds a deck');
  mkdirSync(path.join(dir, '.claude', 'skills', 'no-skill-md'), { recursive: true });
  writeFileSync(path.join(dir, '.claude.json'), JSON.stringify({
    mcpServers: {
      fetch: { command: 'uvx', args: ['mcp-server-fetch'] },
      notion: { type: 'http', url: 'https://mcp.notion.com/mcp' },
      github: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'], env: { GITHUB_TOKEN: 'secret' } },
    },
    projects: { '/x': { mcpServers: { local: { command: 'node', args: ['x.js'] } } } },
  }));
  skill(path.join(dir, '.codex', 'skills'), 'pdf');
  writeFileSync(path.join(dir, '.codex', 'config.toml'), [
    'model = "gpt-5"',
    '[mcp_servers.time]',
    'command = "uvx"',
    'args = ["mcp-server-time"]',
    '[mcp_servers.off]',
    'command = "x"',
    'enabled = false',
  ].join('\n'));
  return dir;
}

const none = { skillPaths: new Set<string>(), toolsets: new Map() };

describe('Settings › Tools: import from my AIs (#2896)', () => {
  it('makes a logical id from a name, or none', () => {
    expect(logicalId('Make Slides')).toBe('make-slides');
    expect(logicalId('  PDF__tools ')).toBe('pdf-tools');
    expect(logicalId('数据')).toBeUndefined();
  });

  it("lists user-wide Claude and Codex skills and servers, and says why one can't come in", async () => {
    const dir = home();
    const found = await scanAgentTools({ home: dir, env: {} }, none);
    const brief = found.map(({ key, status, id, description }) => ({ key, status, id, description }));
    expect(brief).toEqual([
      { key: 'claude:skill:Make Slides', status: 'importable', id: 'make-slides', description: 'Builds a deck' },
      { key: 'claude:mcp:fetch', status: 'importable', id: 'fetch', description: undefined },
      { key: 'claude:mcp:github', status: 'needs_key', id: 'github', description: undefined },
      { key: 'claude:mcp:notion', status: 'remote', id: 'notion', description: undefined },
      { key: 'codex:skill:pdf', status: 'importable', id: 'pdf', description: 'Does a thing' },
      { key: 'codex:mcp:off', status: 'unsupported', id: 'off', description: undefined },
      { key: 'codex:mcp:time', status: 'importable', id: 'time', description: undefined },
    ]);
    expect(JSON.stringify(found)).not.toContain('secret');
  });

  it('follows CLAUDE_CONFIG_DIR and CODEX_HOME, and finds nothing where nothing is set up', async () => {
    const dir = home();
    const moved = mkdtempSync(path.join(tmpdir(), 'tools-moved-'));
    skill(path.join(moved, 'skills'), 'notes');
    const found = await scanAgentTools({ home: dir, env: { CLAUDE_CONFIG_DIR: moved, CODEX_HOME: path.join(moved, 'nope') } }, none);
    expect(found.map(tool => tool.key)).toEqual(['claude:skill:notes']);
    expect(await scanAgentTools({ home: mkdtempSync(path.join(tmpdir(), 'tools-empty-')), env: {} }, none)).toEqual([]);
  });

  it('imports through the Settings controllers, takes a free id, and marks what is already added', async () => {
    const dir = home();
    const skills: { id: string; source: { path: string } }[] = [{ id: 'pdf', source: { path: '/elsewhere/pdf' } }];
    const toolsets: { id: string; servers: { command: string; args: string[] }[] }[] = [{ id: 'fetch', servers: [{ command: 'node', args: ['other-fetch.js'] }] }];
    let changed = 0;
    const context = {
      changed: () => { changed += 1; },
      skills: {
        list: async () => ({ revision: `s${skills.length}`, skills }),
        add: async ({ id, path: folder, expectedRevision }: { id: string; path: string; expectedRevision: string }) => {
          expect(expectedRevision).toBe(`s${skills.length}`);
          skills.push({ id, source: { path: folder } });
          return { ok: true as const, library: { revision: `s${skills.length}`, skills } };
        },
      },
      mcpToolsets: {
        toolsets: async () => ({ revision: `t${toolsets.length}`, toolsets }),
        saveToolset: async ({ id, config }: { id: string; config: { mcpServers: Record<string, { command: string; args: string[] }> } }) => {
          const server = config.mcpServers[id]!;
          toolsets.push({ id, servers: [{ command: server.command, args: server.args }] });
          return { ok: true as const, registry: { revision: `t${toolsets.length}`, toolsets } };
        },
      },
    } as unknown as Parameters<typeof toolsDomain>[0];
    const domain = toolsDomain(context, { places: async () => ({ home: dir, env: {} }) });

    const result = await domain.handlers['tools.import']({
      keys: ['claude:skill:Make Slides', 'codex:skill:pdf', 'claude:mcp:fetch', 'claude:mcp:notion', 'nope'],
    });
    expect(result.results).toEqual([
      { key: 'claude:skill:Make Slides', ok: true, id: 'make-slides' },
      { key: 'codex:skill:pdf', ok: true, id: 'pdf-codex' },
      { key: 'claude:mcp:fetch', ok: true, id: 'fetch-claude' },
      { key: 'claude:mcp:notion', ok: false, code: 'tool_not_importable', message: 'This tool cannot be imported now.' },
      { key: 'nope', ok: false, code: 'tool_not_importable', message: 'This tool cannot be imported now.' },
    ]);
    expect(toolsets[1]).toEqual({ id: 'fetch-claude', servers: [{ command: 'uvx', args: ['mcp-server-fetch'] }] });
    expect(changed).toBe(1);
    const status = Object.fromEntries(result.found.map(tool => [tool.key, tool.status]));
    expect(status).toMatchObject({ 'claude:skill:Make Slides': 'added', 'codex:skill:pdf': 'added', 'claude:mcp:fetch': 'added', 'codex:mcp:time': 'importable' });
    // The Claude fetch went in under its fallback id, so a fresh scan counts it as added, not importable.
    const rescan = await domain.handlers['tools.scan'](undefined);
    expect(rescan.found.find(tool => tool.key === 'claude:mcp:fetch')?.status).toBe('added');
    await expect(domain.handlers['tools.import']({ keys: [] })).rejects.toThrow('Invalid import parameters');
  });
});
