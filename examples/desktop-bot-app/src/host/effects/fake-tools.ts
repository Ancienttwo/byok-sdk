/** Test support: an installed set of browser and computer programs, without the network. */
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { InstalledTools } from './tools.ts';

/**
 * Leaves a complete install of both kinds under `<root>/tools`, as the Host's own install does: each program with
 * `installed.json` written last. `agentBrowser` copies a fake CLI in as the browser program.
 */
export async function installTools(root: string, agentBrowser?: string): Promise<InstalledTools> {
  const layout = {
    browser: { agentBrowser: 'agent-browser', chrome: path.join('home', '.agent-browser', 'browsers', 'chrome-linux64', 'chrome') },
    desktop: { cuaDriver: process.platform === 'win32' ? 'cua-driver.exe' : 'cua-driver' },
  };
  const installed: Record<string, Record<string, string>> = {};
  for (const [kind, files] of Object.entries(layout)) {
    const dir = path.join(root, 'tools', kind);
    installed[kind] = {};
    for (const [name, relative] of Object.entries(files)) {
      const file = path.join(dir, relative);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, name === 'agentBrowser' && agentBrowser ? await readFile(agentBrowser) : '#!/bin/sh\n');
      await chmod(file, 0o755);
      installed[kind]![name] = file;
    }
    if (kind === 'desktop' && process.platform === 'win32') await writeFile(path.join(dir, 'cua-driver-uia.exe'), 'helper');
    await writeFile(path.join(dir, 'installed.json'), JSON.stringify({ schemaVersion: 1, version: '1.0.0', files }));
  }
  return installed as unknown as InstalledTools;
}


/** A `fetch` that never reaches the network: a Host under test that starts an install sees it fail. */
export const offlineFetch: typeof fetch = async () => { throw new Error('The tests do not reach the network'); };
