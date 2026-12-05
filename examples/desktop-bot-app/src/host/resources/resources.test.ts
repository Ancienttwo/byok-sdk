import { mkdtempSync, realpathSync } from 'node:fs';
import { lstat, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDaemonWithAdapters, type ToolFileScope } from '@byok-sdk/client';
import { BOT_FOLDERS_MAX } from '../../bridge/domains/bot.ts';
import { HostStore } from '../store/store.ts';
import { BotResources, botFilesDir, FILES_ROOT_ID, restoreBotFileScopes } from './service.ts';

const dirs: string[] = [];
const tmp = (prefix: string): string => {
  const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
};

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** A daemon double that keeps each Agent's scope; `validate` runs the real SDK admission of a scope. */
function scopes(validate?: (agentId: string, scope: ToolFileScope | undefined) => void) {
  const set = new Map<string, ToolFileScope>();
  return {
    set,
    daemon: {
      setAgentFileScope(agentId: string, scope: ToolFileScope | undefined) {
        validate?.(agentId, scope);
        if (scope === undefined) set.delete(agentId);
        else set.set(agentId, scope);
      },
    },
  };
}

function fixture(options: { supports?: (botId: string) => boolean } = {}) {
  const hostStorageRoot = tmp('byok-resources-host-');
  const store = HostStore.open(':memory:');
  store.saveBot({ id: 'pi-bot', name: 'Pi', role: 'Reads', persona: 'Short.', model: 'pi' }, () => {});
  store.saveBot({ id: 'codex-bot', name: 'Codex', role: 'Codes', persona: 'Short.', model: 'codex' }, () => {});
  // The real SDK admission: every scope the Host sets must parse exactly as a daemon parses it.
  const real = createDaemonWithAdapters({
    productId: 'acme', productName: 'Acme', serverUrl: 'http://127.0.0.1:1', storeDir: tmp('byok-resources-store-'),
    agentHome: { hostStorageRoot }, localAgentRelease: { version: '0.0.0-test' }, agentMemoryMcp: 'off',
  }, []);
  const daemon = scopes((agentId, scope) => real.setAgentFileScope(agentId, scope));
  const supports = options.supports ?? ((botId: string) => botId === 'pi-bot');
  const resources = new BotResources({ store, daemon: daemon.daemon, hostStorageRoot, supports });
  return { hostStorageRoot, store, scopes: daemon.set, daemon: daemon.daemon, resources, supports };
}

describe('Bot resources (#2713)', () => {
  it('links a folder at its canonical path and makes it the Bot\'s file scope, read-only or editable', async () => {
    const fx = fixture();
    const folder = tmp('byok-resources-folder-');
    expect(await fx.resources.linkFolder({ botId: 'pi-bot', resourceId: 'r1', path: folder, access: 'read' })).toBeNull();
    expect(fx.scopes.get('pi-bot')).toEqual({ mode: 'workspaces', roots: [{ id: 'r1', path: folder, access: 'read' }] });
    expect(await fx.resources.view({ botId: 'pi-bot' })).toEqual({
      supported: true,
      resources: [expect.objectContaining({ id: 'r1', kind: 'folder', name: path.basename(folder), path: folder, access: 'read', available: true })],
    });
    // A retry under the same id changes nothing; the same folder under a new id is refused.
    expect(await fx.resources.linkFolder({ botId: 'pi-bot', resourceId: 'r1', path: folder, access: 'read' })).toBeNull();
    expect(await fx.resources.linkFolder({ botId: 'pi-bot', resourceId: 'r2', path: folder, access: 'write' }))
      .toMatchObject({ ok: false, code: 'resource_exists' });
    await fx.resources.setFolderAccess({ botId: 'pi-bot', resourceId: 'r1', access: 'write' });
    expect(fx.scopes.get('pi-bot')).toEqual({ mode: 'workspaces', roots: [{ id: 'r1', path: folder, access: 'write' }] });
    expect(fx.store.resources('pi-bot')).toEqual([expect.objectContaining({ access: 'write' })]);
    // Another Bot's scope is untouched.
    expect(fx.scopes.has('codex-bot')).toBe(false);
  });

  it('refuses a link, a file, a missing path and this app\'s own data as a folder', async () => {
    const fx = fixture();
    const target = tmp('byok-resources-target-');
    const parent = tmp('byok-resources-parent-');
    const link = path.join(parent, 'link');
    await symlink(target, link, 'dir');
    const file = path.join(parent, 'notes.md');
    await writeFile(file, 'notes');
    const link_ = (resourceId: string, picked: string) => fx.resources.linkFolder({ botId: 'pi-bot', resourceId, path: picked, access: 'read' });
    expect(await link_('a', link)).toMatchObject({ ok: false, code: 'resource_path_refused', message: expect.stringMatching(/is a link/) });
    expect(await link_('b', file)).toMatchObject({ ok: false, code: 'resource_path_refused', message: expect.stringMatching(/not a folder/) });
    expect(await link_('c', path.join(parent, 'gone'))).toMatchObject({ ok: false, code: 'resource_path_refused' });
    expect(await link_('d', fx.hostStorageRoot)).toMatchObject({ ok: false, code: 'resource_path_refused', message: expect.stringMatching(/own data/) });
    await mkdir(path.join(fx.hostStorageRoot, 'host'), { recursive: true });
    expect(await link_('e', path.join(fx.hostStorageRoot, 'host'))).toMatchObject({ ok: false, code: 'resource_path_refused' });
    expect(await link_('f', path.dirname(fx.hostStorageRoot))).toMatchObject({ ok: false, code: 'resource_path_refused' });
    await expect(link_('g', 'relative/folder')).rejects.toMatchObject({ code: 'invalid_params' });
    expect(fx.store.resources('pi-bot')).toEqual([]);
    expect(fx.scopes.has('pi-bot')).toBe(false);
  });

  it('links a folder reached through a linked parent at its canonical path', async () => {
    const fx = fixture();
    const real = tmp('byok-resources-real-');
    await mkdir(path.join(real, 'project'));
    const parent = tmp('byok-resources-alias-');
    await symlink(real, path.join(parent, 'alias'), 'dir');
    expect(await fx.resources.linkFolder({ botId: 'pi-bot', resourceId: 'r1', path: path.join(parent, 'alias', 'project'), access: 'read' })).toBeNull();
    expect(fx.store.resources('pi-bot')[0]!.path).toBe(path.join(real, 'project'));
  });

  it('copies an uploaded file read-only into the Bot\'s files, which become one read-only root', async () => {
    const fx = fixture();
    const source = path.join(tmp('byok-resources-upload-'), 'brief.md');
    await writeFile(source, 'the brief');
    expect(await fx.resources.addFile({ botId: 'pi-bot', resourceId: 'f1', path: source })).toBeNull();
    const filesDir = botFilesDir(fx.hostStorageRoot, 'pi-bot');
    const copy = path.join(filesDir, 'brief.md');
    expect(await readFile(copy, 'utf8')).toBe('the brief');
    if (process.platform !== 'win32') expect((await stat(copy)).mode & 0o777).toBe(0o600);
    expect(fx.scopes.get('pi-bot')).toEqual({ mode: 'workspaces', roots: [{ id: FILES_ROOT_ID, path: filesDir, access: 'read' }] });
    expect(fx.store.resources('pi-bot')).toEqual([expect.objectContaining({ id: 'f1', kind: 'file', name: 'brief.md', path: copy, access: 'read' })]);
    // The copy is the Bot's: changing the original later does not reach it.
    await writeFile(source, 'changed');
    expect(await readFile(copy, 'utf8')).toBe('the brief');
    expect(await fx.resources.addFile({ botId: 'pi-bot', resourceId: 'f2', path: source })).toMatchObject({ ok: false, code: 'resource_exists' });
    await expect(fx.resources.setFolderAccess({ botId: 'pi-bot', resourceId: 'f1', access: 'write' })).rejects.toThrow(/always read-only/);
    expect(fx.scopes.get('pi-bot')!.roots![0]!.access).toBe('read');
    await fx.resources.remove({ botId: 'pi-bot', resourceId: 'f1' });
    await expect(lstat(copy)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(fx.scopes.has('pi-bot')).toBe(false);
  });

  it('keeps a file listed when deleting its copy fails, so removing it again finishes the job', async () => {
    const fx = fixture();
    const source = path.join(tmp('byok-resources-upload-'), 'brief.md');
    await writeFile(source, 'Brief.');
    expect(await fx.resources.addFile({ botId: 'pi-bot', resourceId: 'f1', path: source })).toBeNull();
    const copy = path.join(botFilesDir(fx.hostStorageRoot, 'pi-bot'), 'brief.md');
    // A non-empty directory in the copy's place makes the deletion fail, also for a privileged user.
    await rm(copy);
    await mkdir(copy);
    await writeFile(path.join(copy, 'held.md'), 'Held.');
    await expect(fx.resources.remove({ botId: 'pi-bot', resourceId: 'f1' })).rejects.toThrow();
    expect(fx.store.resources('pi-bot')).toEqual([expect.objectContaining({ id: 'f1', kind: 'file' })]);
    expect(fx.scopes.get('pi-bot')!.roots).toEqual([expect.objectContaining({ id: FILES_ROOT_ID })]);
    await rm(copy, { recursive: true });
    await writeFile(copy, 'Brief.');
    expect(await fx.resources.remove({ botId: 'pi-bot', resourceId: 'f1' })).toBeNull();
    expect(fx.store.resources('pi-bot')).toEqual([]);
    expect(fx.scopes.has('pi-bot')).toBe(false);
    expect(await lstat(copy).catch(() => undefined)).toBeUndefined();
  });

  it('refuses an uploaded link, a folder as a file, and the SDK namespace name', async () => {
    const fx = fixture();
    const dir = tmp('byok-resources-upload-');
    await writeFile(path.join(dir, 'real.md'), 'real');
    await symlink(path.join(dir, 'real.md'), path.join(dir, 'link.md'));
    await writeFile(path.join(dir, '.byok'), 'internal');
    const add = (resourceId: string, picked: string) => fx.resources.addFile({ botId: 'pi-bot', resourceId, path: picked });
    expect(await add('a', path.join(dir, 'link.md'))).toMatchObject({ ok: false, code: 'resource_path_refused', message: expect.stringMatching(/is a link/) });
    expect(await add('b', dir)).toMatchObject({ ok: false, code: 'resource_path_refused', message: expect.stringMatching(/not a file/) });
    expect(await add('c', path.join(dir, '.byok'))).toMatchObject({ ok: false, code: 'resource_path_refused' });
    expect(fx.store.resources('pi-bot')).toEqual([]);
  });

  it('refuses resources for a Bot whose model cannot enforce a file scope, and beyond the folder limit', async () => {
    const fx = fixture();
    const folder = tmp('byok-resources-folder-');
    expect(await fx.resources.linkFolder({ botId: 'codex-bot', resourceId: 'r1', path: folder, access: 'read' }))
      .toMatchObject({ ok: false, code: 'resource_model_unsupported' });
    expect((await fx.resources.view({ botId: 'codex-bot' })).supported).toBe(false);
    const parent = tmp('byok-resources-many-');
    for (let index = 0; index < BOT_FOLDERS_MAX; index++) {
      await mkdir(path.join(parent, `f${index}`));
      expect(await fx.resources.linkFolder({ botId: 'pi-bot', resourceId: `r${index}`, path: path.join(parent, `f${index}`), access: 'read' })).toBeNull();
    }
    await mkdir(path.join(parent, 'one-more'));
    expect(await fx.resources.linkFolder({ botId: 'pi-bot', resourceId: 'extra', path: path.join(parent, 'one-more'), access: 'read' }))
      .toMatchObject({ ok: false, code: 'resource_limit' });
    expect(fx.scopes.get('pi-bot')!.roots).toHaveLength(BOT_FOLDERS_MAX);
  });

  it('applies every Bot\'s scope again at Host start, and shows a folder that went away as unavailable', async () => {
    const fx = fixture();
    const folder = tmp('byok-resources-folder-');
    await fx.resources.linkFolder({ botId: 'pi-bot', resourceId: 'r1', path: folder, access: 'write' });
    const restarted = scopes();
    restoreBotFileScopes(fx.store, restarted.daemon, fx.hostStorageRoot);
    expect(restarted.set.get('pi-bot')).toEqual(fx.scopes.get('pi-bot'));
    await rm(folder, { recursive: true });
    expect((await fx.resources.view({ botId: 'pi-bot' })).resources[0]).toMatchObject({ id: 'r1', available: false });
    // Archive clears the scope; the store keeps the rows with the archived Bot.
    fx.store.archiveBot('pi-bot');
    fx.resources.clear('pi-bot');
    expect(fx.scopes.has('pi-bot')).toBe(false);
    restarted.set.clear();
    restoreBotFileScopes(fx.store, restarted.daemon, fx.hostStorageRoot);
    expect(restarted.set.size).toBe(0);
  });
});
