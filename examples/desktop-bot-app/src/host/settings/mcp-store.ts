import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import type { McpToolsetConfig } from '@byok-sdk/client';
import { collidingMcpToolsetServerName } from '@byok-sdk/protocol/constants';
import type { McpToolsetsFile } from './types.ts';

export const mcpToolsetsFile = (hostStorageRoot: string): string => path.join(hostStorageRoot, 'host', 'mcp-toolsets.json');

export class McpToolsetsDamagedError extends Error {
  constructor(file: string, detail: string, cause?: unknown) {
    super(`MCP toolsets file ${file} is damaged: ${detail}`, { cause });
    this.name = 'McpToolsetsDamagedError';
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parse(file: string, text: string): McpToolsetsFile {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new McpToolsetsDamagedError(file, 'not JSON', error);
  }
  if (!isRecord(value) || value.schemaVersion !== 1 || !isRecord(value.toolsets) || Object.keys(value).length !== 2) {
    throw new McpToolsetsDamagedError(file, 'expected { schemaVersion: 1, toolsets: object }');
  }
  for (const [id, entry] of Object.entries(value.toolsets)) {
    if (!isRecord(entry) || !Object.hasOwn(entry, 'config') || typeof entry.botAdmitted !== 'boolean' || Object.keys(entry).length !== 2) {
      throw new McpToolsetsDamagedError(file, `toolset ${JSON.stringify(id)} must have config and boolean botAdmitted`);
    }
  }
  // SAFETY: The envelope was checked above. The SDK validates each config before the Host uses it.
  return value as unknown as McpToolsetsFile;
}

/** The Host's own toolsets by id. They are never in the file, and the user neither sees nor edits them. */
export type ReservedToolsets = Readonly<Record<string, McpToolsetConfig>>;

/** Every toolset that the daemon runs with: the user's and the Host's own. */
export function daemonToolsets({ toolsets }: McpToolsetsFile, reserved: ReservedToolsets): Record<string, McpToolsetConfig> {
  return { ...Object.fromEntries(Object.entries(toolsets).map(([id, { config }]) => [id, config])), ...reserved };
}

/** The server names of a stored config that the SDK may not have validated yet. */
export function serverNames(config: unknown): string[] {
  return isRecord(config) && isRecord(config.mcpServers) ? Object.keys(config.mcpServers) : [];
}

/**
 * The first user toolset that uses a reserved id or server name. It compares one toolset at a time, because two user
 * toolsets may share a server name while no Bot selects both.
 */
export function reservedToolsetConflict({ toolsets }: McpToolsetsFile, reserved: readonly string[]): string | undefined {
  return Object.entries(toolsets).find(([id, { config }]) =>
    reserved.includes(id) || collidingMcpToolsetServerName([reserved, serverNames(config)]) !== undefined)?.[0];
}

export function mcpToolsetsStore(file: string) {
  return {
    file,
    async read(): Promise<McpToolsetsFile> {
      let text: string;
      try {
        text = await readFile(file, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { schemaVersion: 1, toolsets: {} };
        throw error;
      }
      return parse(file, text);
    },
    async write(next: McpToolsetsFile): Promise<void> {
      await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      // A crashed writer may leave a temp file. Each write claims its own path without following links.
      const temp = `${file}.${randomUUID()}.tmp`;
      const handle = await open(temp, 'wx', 0o600);
      try {
        try {
          await handle.writeFile(JSON.stringify(next));
        } finally {
          await handle.close();
        }
        await rename(temp, file);
      } catch (error) {
        await unlink(temp).catch(() => {});
        throw error;
      }
    },
  };
}
