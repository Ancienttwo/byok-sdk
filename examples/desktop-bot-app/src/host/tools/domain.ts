import { homedir } from 'node:os';
import { buildRuntimeEnvironment } from '@byok-sdk/client';
import { z } from 'zod';
import type { ToolsMethods } from '../../bridge/domains/tools.ts';
import { BridgeError } from '../../bridge/protocol.ts';
import type { HostContext, HostDomain } from '../domains.ts';
import { scanAgentTools, type SavedTools, type ScanPlaces } from './scan.ts';
import type { FoundTool, ImportOutcome, ToolsImportResult } from './types.ts';

const importParams = z.strictObject({ keys: z.array(z.string().min(1).max(300)).min(1).max(128) });

type ToolsContext = Pick<HostContext, 'mcpToolsets' | 'skills' | 'changed'>;

async function savedTools(context: ToolsContext): Promise<SavedTools> {
  const [library, registry] = await Promise.all([context.skills.list(), context.mcpToolsets.toolsets()]);
  const skillPaths = new Set<string>();
  for (const skill of library.skills) {
    if ('source' in skill && skill.source !== undefined && 'path' in skill.source) skillPaths.add(skill.source.path);
  }
  const toolsets = new Map<string, { command: string; args: readonly string[] }>();
  for (const toolset of registry.toolsets) {
    const [server] = toolset.servers;
    if (toolset.servers.length === 1 && server !== undefined) toolsets.set(toolset.id, { command: server.command, args: server.args });
  }
  return { skillPaths, toolsets };
}

/** The saved id for a found tool: its own, or `<id>-<source>` when another skill or toolset already has that id. */
function freeId(tool: FoundTool, taken: ReadonlySet<string>): string | undefined {
  if (tool.id === undefined) return undefined;
  for (const candidate of [tool.id, `${tool.id}-${tool.source}`]) if (!taken.has(candidate)) return candidate;
  return undefined;
}

async function importOne(context: ToolsContext, tool: FoundTool): Promise<ImportOutcome> {
  const [library, registry] = await Promise.all([context.skills.list(), context.mcpToolsets.toolsets()]);
  const taken = new Set(tool.kind === 'skill' ? library.skills.map(skill => skill.id) : registry.toolsets.map(toolset => toolset.id));
  const id = freeId(tool, taken);
  if (id === undefined) return { key: tool.key, ok: false, code: 'tool_id_taken', message: `${tool.name} already has a namesake here.` };
  if (tool.kind === 'skill' && tool.path !== undefined) {
    const result = await context.skills.add({ id, path: tool.path, expectedRevision: library.revision });
    return result.ok ? { key: tool.key, ok: true, id } : { key: tool.key, ok: false, code: result.code, message: result.message };
  }
  if (tool.kind === 'mcp' && tool.server !== undefined) {
    const result = await context.mcpToolsets.saveToolset({
      id,
      expectedRevision: registry.revision,
      config: { mcpServers: { [id]: { command: tool.server.command, args: [...tool.server.args] } } },
    });
    return result.ok ? { key: tool.key, ok: true, id } : { key: tool.key, ok: false, code: result.code, message: result.message };
  }
  return { key: tool.key, ok: false, code: 'tool_not_importable', message: `${tool.name} cannot be imported.` };
}

/**
 * The `tools` domain (#2896): find the skills and MCP servers the person already set up in Claude and Codex, and
 * import them with one button. Each import goes through the same Settings skill and toolset controllers as a manual
 * add, so the SDK still verifies every folder and server definition.
 */
export function toolsDomain(
  context: ToolsContext,
  overrides: { places?: () => Promise<ScanPlaces> } = {},
): HostDomain<ToolsMethods> {
  const places = overrides.places
    ?? (async () => ({ home: homedir(), env: (await buildRuntimeEnvironment({ base: 'login-shell' })).env }));
  const scan = async () => scanAgentTools(await places(), await savedTools(context));
  let importing = false;
  return {
    handlers: {
      'tools.scan': async () => ({ found: await scan() }),
      'tools.import': async (raw): Promise<ToolsImportResult> => {
        const parsed = importParams.safeParse(raw);
        if (!parsed.success) throw new BridgeError('invalid_params', 'Invalid import parameters');
        if (importing) throw new BridgeError('method_failed', 'An import is already running');
        importing = true;
        try {
          const found = await scan();
          const results: ImportOutcome[] = [];
          for (const key of new Set(parsed.data.keys)) {
            const tool = found.find(entry => entry.key === key);
            if (tool === undefined || tool.status !== 'importable') {
              results.push({ key, ok: false, code: 'tool_not_importable', message: 'This tool cannot be imported now.' });
              continue;
            }
            results.push(await importOne(context, tool));
          }
          context.changed();
          return { results, found: await scan() };
        } finally {
          importing = false;
        }
      },
    },
  };
}

export async function createToolsDomain(context: HostContext): Promise<HostDomain<ToolsMethods>> {
  return toolsDomain(context);
}
