/**
 * Bot resources (#2713): the folders an owner links to a Bot and the files they upload to it. The Host store is the
 * authority; each Bot's resources become its file scope on the daemon (`Daemon.setAgentFileScope`, ADR-043), so the
 * Bot's file tools reach those paths and nothing else, and every other tool asks first. Only a model whose runtime
 * enforces a file scope (Pi) can take resources.
 */
import { createHash } from 'node:crypto';
import { constants, realpathSync, type Stats } from 'node:fs';
import { lstat, mkdir, open, rm } from 'node:fs/promises';
import path from 'node:path';
import type { Daemon, ToolFileScope } from '@byok-sdk/client';
import {
  BOT_FILE_MAX_BYTES, BOT_FILES_MAX, BOT_FOLDERS_MAX, type BotResourceRefusal, type BotResourcesView, type BotResourceView,
} from '../../bridge/domains/bot.ts';
import { BridgeError } from '../../bridge/protocol.ts';
import type { HostStore } from '../store/store.ts';
import type { BotResource } from '../store/types.ts';

/** The root id of a Bot's uploaded files in its file scope; a folder's root id is its resource id. */
export const FILES_ROOT_ID = 'files';

/** Where the Host keeps a Bot's uploaded files: beside its store, so a snapshot or a fresh start moves them together. */
export function botFilesDir(hostStorageRoot: string, botId: string): string {
  return path.join(hostStorageRoot, 'host', 'bot-files', createHash('sha256').update(botId).digest('hex').slice(0, 32));
}

/** A Bot's file scope: each linked folder at its access, and its files directory read-only. None without resources. */
export function botFileScope(resources: readonly BotResource[], filesDir: string): ToolFileScope | undefined {
  const folders = resources.filter(resource => resource.kind === 'folder');
  const roots = [
    ...folders.map(folder => ({ id: folder.id, path: folder.path, access: folder.access })),
    ...resources.some(resource => resource.kind === 'file') ? [{ id: FILES_ROOT_ID, path: filesDir, access: 'read' as const }] : [],
  ];
  return roots.length === 0 ? undefined : { mode: 'workspaces', roots };
}

const refuse = (code: BotResourceRefusal['code'], message: string): BotResourceRefusal => ({ ok: false, code, message });

/** Whether `child` is `parent` or lies inside it. Both are canonical absolute paths. */
function within(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function record(params: unknown, method: string): Record<string, unknown> {
  if (typeof params !== 'object' || params === null || Array.isArray(params)) throw new BridgeError('invalid_params', `${method} needs an object`);
  return params as Record<string, unknown>;
}

function text(value: unknown, method: string, field: string): string {
  if (typeof value !== 'string' || value === '') throw new BridgeError('invalid_params', `${method} needs a nonempty ${field}`);
  return value;
}

function access(value: unknown, method: string): BotResource['access'] {
  if (value !== 'read' && value !== 'write') throw new BridgeError('invalid_params', `${method} needs access "read" or "write"`);
  return value;
}

/** A picked path: absolute, one line, no NUL. Anything else never came from a native picker. */
function pickedPath(value: unknown, method: string): string {
  const picked = text(value, method, 'path');
  if (!path.isAbsolute(picked) || /[\0\r\n]/u.test(picked)) throw new BridgeError('invalid_params', `${method} needs an absolute path`);
  return picked;
}

/** The canonical path of `file`, or its resolved path while it does not exist yet. */
function canonical(file: string): string {
  try {
    return realpathSync.native(file);
  } catch {
    return path.resolve(file);
  }
}

async function stat(file: string): Promise<Stats | undefined> {
  try {
    return await lstat(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || (error as NodeJS.ErrnoException).code === 'ENOTDIR') return undefined;
    throw error;
  }
}

/**
 * Sets every unarchived Bot's file scope from the Host store. The daemon holds scopes in memory, so the Host runs this
 * at each start before the daemon starts: a Turn admitted or resumed before its Bot's scope would run unscoped.
 */
export function restoreBotFileScopes(store: HostStore, daemon: Pick<Daemon, 'setAgentFileScope'>, hostStorageRoot: string): void {
  for (const [botId, resources] of store.allResources()) {
    daemon.setAgentFileScope(botId, botFileScope(resources, botFilesDir(hostStorageRoot, botId)));
  }
}

export interface BotResourcesOptions {
  readonly store: HostStore;
  readonly daemon: Pick<Daemon, 'setAgentFileScope'>;
  readonly hostStorageRoot: string;
  /** Whether the Bot's current model can take resources (`ModelChoice.resources`). */
  readonly supports: (botId: string) => boolean;
}

export class BotResources {
  readonly #store: HostStore;
  readonly #daemon: Pick<Daemon, 'setAgentFileScope'>;
  readonly #hostStorageRoot: string;
  readonly #supports: (botId: string) => boolean;
  /** Mutations run one at a time: each candidate scope is computed from the store as the previous one left it. */
  #tail: Promise<unknown> = Promise.resolve();

  constructor(options: BotResourcesOptions) {
    this.#store = options.store;
    this.#daemon = options.daemon;
    this.#hostStorageRoot = options.hostStorageRoot;
    this.#supports = options.supports;
  }

  /** An archived Bot runs no more Turns; its scope is cleared and its files stay with its store. */
  clear(botId: string): void {
    this.#daemon.setAgentFileScope(botId, undefined);
  }

  #exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#tail.then(work, work);
    this.#tail = run.catch(() => undefined);
    return run;
  }

  /** Whether the Bot has any resource: a Bot with resources keeps a model that can take them. */
  has(botId: string): boolean {
    return this.#store.allResources().has(botId);
  }

  async view(params: unknown): Promise<BotResourcesView> {
    const botId = text(record(params, 'bot.resources').botId, 'bot.resources', 'botId');
    const resources = this.#store.resources(botId);
    return { supported: this.#supports(botId), resources: await Promise.all(resources.map(resource => this.#viewOf(resource))) };
  }

  linkFolder(params: unknown): Promise<null | BotResourceRefusal> {
    return this.#exclusive(() => this.#linkFolder(params));
  }

  addFile(params: unknown): Promise<null | BotResourceRefusal> {
    return this.#exclusive(() => this.#addFile(params));
  }

  remove(params: unknown): Promise<null> {
    return this.#exclusive(() => this.#remove(params));
  }

  setFolderAccess(params: unknown): Promise<null> {
    return this.#exclusive(async () => this.#setFolderAccess(params));
  }

  async #linkFolder(params: unknown): Promise<null | BotResourceRefusal> {
    const method = 'bot.linkFolder';
    const value = record(params, method);
    const botId = text(value.botId, method, 'botId');
    const id = text(value.resourceId, method, 'resourceId');
    const picked = pickedPath(value.path, method);
    const folderAccess = access(value.access, method);
    const resources = this.#store.resources(botId);
    if (resources.some(resource => resource.id === id)) return null;
    if (!this.#supports(botId)) return refuse('resource_model_unsupported', 'This Bot\'s model cannot use linked folders. Pick a Pi model first.');
    if (resources.filter(resource => resource.kind === 'folder').length >= BOT_FOLDERS_MAX) {
      return refuse('resource_limit', `A Bot can have at most ${BOT_FOLDERS_MAX} linked folders`);
    }
    const entry = await stat(picked);
    if (entry === undefined) return refuse('resource_path_refused', `${picked} does not exist`);
    if (entry.isSymbolicLink()) return refuse('resource_path_refused', `${picked} is a link. Link the folder it points to instead.`);
    if (!entry.isDirectory()) return refuse('resource_path_refused', `${picked} is not a folder`);
    // The scope roots are canonical (ADR-043 §3): a link in a parent resolves here, never later in the Bot's session.
    const folder = realpathSync.native(picked);
    const own = canonical(this.#hostStorageRoot);
    if (within(own, folder) || within(folder, own)) {
      return refuse('resource_path_refused', 'This folder holds or lies in this app\'s own data, which a Bot cannot reach');
    }
    return this.#add(botId, resources, { id, kind: 'folder', name: path.basename(folder) || folder, path: folder, access: folderAccess });
  }

  async #addFile(params: unknown): Promise<null | BotResourceRefusal> {
    const method = 'bot.addFile';
    const value = record(params, method);
    const botId = text(value.botId, method, 'botId');
    const id = text(value.resourceId, method, 'resourceId');
    const picked = pickedPath(value.path, method);
    const resources = this.#store.resources(botId);
    if (resources.some(resource => resource.id === id)) return null;
    if (!this.#supports(botId)) return refuse('resource_model_unsupported', 'This Bot\'s model cannot use files. Pick a Pi model first.');
    if (resources.filter(resource => resource.kind === 'file').length >= BOT_FILES_MAX) {
      return refuse('resource_limit', `A Bot can have at most ${BOT_FILES_MAX} files`);
    }
    const entry = await stat(picked);
    if (entry === undefined) return refuse('resource_path_refused', `${picked} does not exist`);
    if (entry.isSymbolicLink()) return refuse('resource_path_refused', `${picked} is a link. Add the file it points to instead.`);
    if (!entry.isFile()) return refuse('resource_path_refused', `${picked} is not a file`);
    if (entry.size > BOT_FILE_MAX_BYTES) return refuse('resource_limit', `A file can be at most ${BOT_FILE_MAX_BYTES / (1024 * 1024)} MB`);
    const name = path.basename(picked);
    // `.byok` is the SDK's own namespace in every scope root; the Bot's file tools never read it.
    if (name.toLowerCase() === '.byok') return refuse('resource_path_refused', `A file named ${name} cannot be added`);
    const filesDir = await this.#filesDir(botId);
    const copy = path.join(filesDir, name);
    if (resources.some(resource => resource.path === copy) || await stat(copy) !== undefined) {
      return refuse('resource_exists', `This Bot already has a file named ${name}`);
    }
    await copyFile(picked, entry, copy);
    try {
      const result = await this.#add(botId, resources, { id, kind: 'file', name, path: copy, access: 'read' });
      if (result !== null) await rm(copy, { force: true });
      return result;
    } catch (error) {
      await rm(copy, { force: true });
      throw error;
    }
  }

  async #remove(params: unknown): Promise<null> {
    const method = 'bot.removeResource';
    const value = record(params, method);
    const botId = text(value.botId, method, 'botId');
    const id = text(value.resourceId, method, 'resourceId');
    // A file's copy goes before its row: if deleting it fails, the row stays listed and the owner can remove it again.
    const target = this.#store.resources(botId).find(resource => resource.id === id);
    if (target?.kind === 'file') await rm(target.path, { force: true });
    this.#apply(botId, this.#store.removeResource(botId, id).resources);
    return null;
  }

  #setFolderAccess(params: unknown): null {
    const method = 'bot.setFolderAccess';
    const value = record(params, method);
    const botId = text(value.botId, method, 'botId');
    const id = text(value.resourceId, method, 'resourceId');
    const next = access(value.access, method);
    const resources = this.#store.resources(botId);
    const candidate = resources.map(resource => resource.id === id && resource.kind === 'folder' ? { ...resource, access: next } : resource);
    // The candidate scope is admitted before the store changes; a refusal leaves both as they were.
    this.#apply(botId, candidate);
    try {
      this.#apply(botId, this.#store.setResourceAccess(botId, id, next));
    } catch (error) {
      this.#apply(botId, resources);
      throw error;
    }
    return null;
  }

  async #add(botId: string, resources: readonly BotResource[], resource: Omit<BotResource, 'added'>): Promise<null | BotResourceRefusal> {
    if (resources.some(entry => entry.path === resource.path)) {
      return refuse('resource_exists', `This Bot already has ${resource.kind === 'folder' ? 'this folder' : `a file named ${resource.name}`}`);
    }
    // The daemon validates the candidate scope first (ADR-043 syntax: an absolute, canonical, per-platform path), so a
    // path it cannot carry is refused before the store records it.
    try {
      this.#apply(botId, [...resources, { ...resource, added: 0 }]);
    } catch (error) {
      this.#apply(botId, resources);
      if (error instanceof TypeError) return refuse('resource_path_refused', error.message);
      throw error;
    }
    try {
      this.#apply(botId, this.#store.addResource(botId, resource));
    } catch (error) {
      this.#apply(botId, resources);
      throw error;
    }
    return null;
  }

  #apply(botId: string, resources: readonly BotResource[]): void {
    this.#daemon.setAgentFileScope(botId, botFileScope(resources, botFilesDir(this.#hostStorageRoot, botId)));
  }

  /** The Bot's files directory, created on first use; it must be a real directory, never a link. */
  async #filesDir(botId: string): Promise<string> {
    const dir = botFilesDir(this.#hostStorageRoot, botId);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const entry = await lstat(dir);
    if (entry.isSymbolicLink() || !entry.isDirectory()) throw new Error(`${dir} is not a directory`);
    return dir;
  }

  async #viewOf(resource: BotResource): Promise<BotResourceView> {
    const entry = await stat(resource.path);
    const available = entry !== undefined && !entry.isSymbolicLink() && (resource.kind === 'folder' ? entry.isDirectory() : entry.isFile());
    return { ...resource, available };
  }
}

/**
 * Copies a picked file without following a link: the source opens with `O_NOFOLLOW` where the platform has it and must
 * be the file `lstat` saw; the copy is created exclusively, owner-only. A failure removes the partial copy.
 */
async function copyFile(source: string, seen: Stats, target: string): Promise<void> {
  const input = await open(source, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await input.stat();
    if (!opened.isFile() || opened.dev !== seen.dev || opened.ino !== seen.ino) throw new Error(`${source} changed while it was being added`);
    const output = await open(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
    try {
      const buffer = Buffer.allocUnsafe(64 * 1024);
      let written = 0;
      for (;;) {
        const { bytesRead } = await input.read(buffer, 0, buffer.length, written);
        if (bytesRead === 0) break;
        written += bytesRead;
        if (written > opened.size) throw new Error(`${source} changed while it was being added`);
        for (let offset = 0; offset < bytesRead;) {
          const { bytesWritten } = await output.write(buffer, offset, bytesRead - offset, written - bytesRead + offset);
          offset += bytesWritten;
        }
      }
      if (written !== opened.size) throw new Error(`${source} changed while it was being added`);
    } catch (error) {
      await output.close();
      await rm(target, { force: true });
      throw error;
    }
    await output.close();
  } finally {
    await input.close();
  }
}
