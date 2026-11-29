import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import type { McpToolsetConfig } from '@byok-sdk/client';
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

export function daemonToolsets({ toolsets }: McpToolsetsFile): Record<string, McpToolsetConfig> {
  return Object.fromEntries(Object.entries(toolsets).map(([id, { config }]) => [id, config]));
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
