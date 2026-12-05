import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import { assignOwnedProcessToJob, Win32JobObjectFailure, type JobObjectBindings } from '@byok-sdk/client';
import { outcomeOffer, type CardConnector, type CardStart } from '@byok-sdk/bot-collaboration/host-kit';
import { BROWSER_RUN, DESKTOP_RUN, EFFECT_RUN_DEADLINE_MS } from '../../effects/protocol.ts';
import { browserRuntimePaths, browserSessionName } from '../../effects/private-dir.ts';
import { EFFECT_SHOTS_PER_BOT, HostStore } from '../store/store.ts';
import { cleanupLeftoverBrowserSessions } from './browser-cleanup.ts';
import type { CardPort } from './connector.ts';
import type { HostContext } from '../domains.ts';
import { createEffectsDomain } from './domain.ts';
import { UNTRUSTED_NOTICE } from './report.ts';
import { runnerEnvironment } from './runner-process.ts';
import { EffectsService, effectsLayout, type EffectsServiceOptions } from './service.ts';
import { EffectSessions } from './sessions.ts';
import { checkExecutable, effectsSettingsFile, effectsSettingsStore, EffectsSettingsDamagedError, type ExecutableProbe } from './settings.ts';
import type { EffectsSettings } from './types.ts';

const FAKE_RUNNER = fileURLToPath(new URL('./fake-runner.mjs', import.meta.url));
const SETTINGS: EffectsSettings = {
  browser: { agentBrowser: '/opt/agent-browser/bin/agent-browser', chrome: '/opt/chrome/chrome' },
  desktop: { agentDesktop: '/opt/agent-desktop/bin/agent-desktop' },
};
/** Every registered path is an executable file. */
const okProbe: ExecutableProbe = { platform: 'linux', stat: async () => ({ isFile: () => true }), executable: async () => {} };

interface Fixture {
  root: string; runtimeRoot: string | undefined; log: string; store: HostStore; service: EffectsService; connector: CardConnector;
  settles: { cardId: string; outcome: { result: unknown } | { error: string } }[];
  owners: Map<string, { botId: string; turnId: string }>; offerChanges: number;
  skipClose?: boolean;
}
let fixtures: Fixture[] = [];
const extraPids: number[] = [];
const extraDirs: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const pid of extraPids.splice(0)) {
    try { process.kill(-pid, 'SIGKILL'); } catch {}
    try { process.kill(pid, 'SIGKILL'); } catch {}
  }
  for (const f of fixtures) {
    if (!f.skipClose) await f.service.close();
    f.store.close();
    if (f.runtimeRoot) await rm(f.runtimeRoot, { recursive: true, force: true });
    await rm(f.root, { recursive: true, force: true });
  }
  fixtures = [];
  for (const dir of extraDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function open(modes: string[] = [], options: Partial<EffectsServiceOptions> = {}): Promise<Fixture> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'effects-'));
  const log = path.join(root, 'runner.log');
  await writeFile(log, '');
  const store = HostStore.open(':memory:');
  const settles: Fixture['settles'] = [];
  const owners = new Map<string, { botId: string; turnId: string }>();
  const runtimeBase = options.runtimeBase ?? root;
  const layout = effectsLayout(root, runtimeBase, options.sessions?.platform);
  const fixture = { root, runtimeRoot: layout.runtimeRoot, log, store, settles, owners, offerChanges: 0 } as Fixture;
  const service = new EffectsService({
    hostStorageRoot: root, runner: { command: process.execPath, args: [FAKE_RUNNER, log, ...modes] },
    store: effectsSettingsStore(effectsSettingsFile(root)), settings: SETTINGS, changed: () => {}, probe: okProbe,
    runtimeBase,
    ...options,
    sessions: { idleMs: 60_000, abortGraceMs: 200, closeGraceMs: 1_000, cleanupGraceMs: 250, ...options.sessions },
  });
  const port: CardPort = {
    owner: cardId => owners.get(cardId),
    settle: async (cardId, outcome) => { settles.push({ cardId, outcome }); return { outcome: 'settled' }; },
  };
  const connect = await service.bind({ store, offerChanged: async () => { fixture.offerChanges++; } }, []);
  Object.assign(fixture, { service, connector: connect(port) });
  fixtures.push(fixture);
  return fixture;
}

const browserDraft = (basedOn = 'fresh', steps: unknown[] = [{ op: 'open', url: 'https://example.com/' }]) =>
  ({ basedOn, origins: ['https://example.com'], steps });
const desktopDraft = (basedOn = 'fresh') => ({ basedOn, app: 'com.apple.TextEdit', steps: [{ op: 'observe' }] });

/** Starts one confirmed card of a Bot, as K8 would after the claim. */
async function start(f: Fixture, cardId: string, botId: string, action: string, draft: unknown, signal = new AbortController().signal) {
  f.owners.set(cardId, { botId, turnId: `turn-${cardId}` });
  const card: CardStart = { id: cardId, action, draft: draft as CardStart['draft'], deadlineAt: Date.now() + EFFECT_RUN_DEADLINE_MS };
  await f.connector.start(card, signal);
}
const settled = (f: Fixture, cardId: string) => vi.waitFor(() => {
  const found = f.settles.find(row => row.cardId === cardId);
  if (!found) throw new Error(`Card ${cardId} has not settled`);
  return found.outcome;
}, { timeout: 10_000 });
async function events(f: Fixture): Promise<Array<Record<string, unknown> & { pid: number; event: string; at: number }>> {
  return (await readFile(f.log, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line));
}
/** A killed process that nobody reaped yet is a zombie: dead for this purpose. */
const alive = (pid: number) => {
  try { process.kill(pid, 0); } catch { return false; }
  if (process.platform !== 'linux') return true;
  try { return !/^\d+ \(.*\) Z/.test(readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return false; }
};
const resultOf = (outcome: { result: unknown } | { error: string }) => {
  if (!('result' in outcome)) throw new Error(`Expected a result, got the error ${outcome.error}`);
  return outcome.result as Record<string, unknown> & { steps: Record<string, unknown>[]; nextBasedOn: string[] };
};

it('settles a run with its report once when its screenshots cannot be stored, naming no screenshot', async () => {
  const f = await open();
  const recordShots = vi.spyOn(f.store, 'recordShots').mockImplementation(() => { throw new Error('database or disk is full'); });
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  await start(f, 'c1', 'writer', BROWSER_RUN, browserDraft('fresh', [{ op: 'open', url: 'https://example.com/' }, { op: 'observe' }]));
  const result = resultOf(await settled(f, 'c1'));
  expect(recordShots).toHaveBeenCalledTimes(1);
  expect(result).toMatchObject({
    action: BROWSER_RUN, outcome: 'completed', previewUnavailable: true, latestObservation: 'obs-0000000000000002',
    nextBasedOn: ['obs-0000000000000002', 'fresh'], observations: { untrusted: true, items: [{ step: 0 }, { step: 1 }] },
  });
  expect(result.steps.map(step => step.shot)).toEqual([undefined, undefined]);
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(f.settles.filter(row => row.cardId === 'c1')).toHaveLength(1);
  expect(logged).toHaveBeenCalledWith(expect.stringContaining('could not be stored'), expect.any(Error));
});

it('checks registered paths: absolute, existing, a regular executable file, and a native .exe on Windows', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'effects-paths-'));
  try {
    const exe = path.join(root, 'agent-browser'), plain = path.join(root, 'notes.txt');
    await writeFile(exe, '#!/bin/sh\n'); await chmod(exe, 0o755);
    await writeFile(plain, 'text'); await chmod(plain, 0o644);
    expect(await checkExecutable('browser.agentBrowser', exe)).toBeUndefined();
    expect(await checkExecutable('browser.agentBrowser', 'bin/agent-browser')).toMatchObject({ code: 'effects_path_not_absolute', field: 'browser.agentBrowser' });
    expect(await checkExecutable('browser.chrome', path.join(root, 'missing'))).toMatchObject({ code: 'effects_path_missing', field: 'browser.chrome' });
    expect(await checkExecutable('browser.chrome', root)).toMatchObject({ code: 'effects_path_not_file' });
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      expect(await checkExecutable('desktop.agentDesktop', plain)).toMatchObject({ code: 'effects_path_not_executable' });
    }
    const windows: ExecutableProbe = { ...okProbe, platform: 'win32' };
    expect(await checkExecutable('browser.agentBrowser', 'C:\\Users\\me\\AppData\\Roaming\\npm\\agent-browser.cmd', windows))
      .toMatchObject({ code: 'effects_path_not_exe' });
    expect(await checkExecutable('browser.agentBrowser', '\\Tools\\agent-browser.exe', windows)).toMatchObject({ code: 'effects_path_not_absolute' });
    expect(await checkExecutable('browser.agentBrowser', '\\\\server\\share\\agent-browser.exe', windows)).toBeUndefined();
    expect(await checkExecutable('browser.agentBrowser', 'C:\\Tools\\agent-browser.EXE', windows)).toBeUndefined();
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('saves settings atomically, refuses a bad path naming its field, and stops on a damaged file', async () => {
  const f = await open([], { settings: {} });
  const missing: ExecutableProbe = { ...okProbe, stat: async file => { if (file.endsWith('chrome')) throw new Error('ENOENT'); return { isFile: () => true }; } };
  const refusing = new EffectsService({ hostStorageRoot: f.root, runtimeBase: f.root, runner: { command: process.execPath, args: [] }, settings: {},
    store: effectsSettingsStore(effectsSettingsFile(f.root)), changed: () => {}, probe: missing });
  expect(await refusing.saveSettings(SETTINGS)).toMatchObject({ ok: false, code: 'effects_path_missing', field: 'browser.chrome' });
  await expect(readFile(effectsSettingsFile(f.root))).rejects.toThrow(/ENOENT/);

  expect(await f.service.saveSettings(SETTINGS)).toMatchObject({ ok: true, view: { settings: SETTINGS, browserSessions: {}, desktopSession: null } });
  expect(JSON.parse(await readFile(effectsSettingsFile(f.root), 'utf8'))).toEqual({ schemaVersion: 1, ...SETTINGS });
  expect(await effectsSettingsStore(effectsSettingsFile(f.root)).read()).toEqual(SETTINGS);
  expect(f.offerChanges).toBe(1);

  await writeFile(effectsSettingsFile(f.root), JSON.stringify({ schemaVersion: 1, browser: { agentBrowser: '/x' } }));
  await expect(effectsSettingsStore(effectsSettingsFile(f.root)).read()).rejects.toBeInstanceOf(EffectsSettingsDamagedError);
});

it('offers browser_run and desktop_run only for registered backends', async () => {
  const f = await open([], { settings: {} });
  expect(f.service.offer.confirmable()).toEqual([]);
  expect(f.service.offer.choices('writer')).toEqual({});

  await f.service.saveSettings({ browser: SETTINGS.browser! });
  expect(f.service.offer.confirmable().map(spec => [spec.action, spec.runDeadlineMs])).toEqual([[BROWSER_RUN, EFFECT_RUN_DEADLINE_MS]]);
  expect(f.service.offer.choices('writer')).toEqual({ [BROWSER_RUN]: { basedOn: ['fresh'] } });

  await f.service.saveSettings(SETTINGS);
  const confirmable = f.service.offer.confirmable();
  expect(confirmable.map(spec => spec.action)).toEqual([BROWSER_RUN, DESKTOP_RUN]);
  // K8 takes it: each draft within the protocol's limits.
  expect(() => outcomeOffer({ actions: { turn: ['confirmable_action'] }, confirmable })).not.toThrow();
  expect(f.offerChanges).toBe(2);
  // Changing a path keeps the offer.
  await f.service.saveSettings({ ...SETTINGS, desktop: { agentDesktop: '/opt/other/agent-desktop' } });
  expect(f.offerChanges).toBe(2);
});

it('runs a card from fresh, settles a model result with untrusted observations, and carries its observation into the next choices', async () => {
  const f = await open();
  await start(f, 'c1', 'writer', BROWSER_RUN, browserDraft('fresh', [{ op: 'open', url: 'https://example.com/' }, { op: 'observe' }]));
  const result = resultOf(await settled(f, 'c1'));
  expect(result).toMatchObject({
    action: BROWSER_RUN, outcome: 'completed', latestObservation: 'obs-0000000000000002',
    nextBasedOn: ['obs-0000000000000002', 'fresh'],
    observations: { untrusted: true, notice: UNTRUSTED_NOTICE, items: [{ step: 0, truncated: false }, { step: 1, truncated: false }] },
  });
  expect(result).not.toHaveProperty('failedStep');
  expect(JSON.stringify(result)).not.toMatch(/iVBOR/);
  const shotId = result.steps[1]!.shot as string;
  expect(f.service.shot(shotId)).toMatchObject({ width: 2, height: 1, png: expect.stringMatching(/^iVBORw0KGgo/) });
  expect(f.store.shot(shotId)).toMatchObject({ botId: 'writer', turnId: 'turn-c1', cardId: 'c1', step: 1 });

  expect(f.service.offer.choices('writer')[BROWSER_RUN]).toEqual({ basedOn: ['obs-0000000000000002', 'fresh'] });
  expect(f.service.offer.choices('critic')[BROWSER_RUN]).toEqual({ basedOn: ['fresh'] });
  expect(f.service.offer.choices('writer')[DESKTOP_RUN]).toEqual({ basedOn: ['fresh'] });
  // The session was opened with a configuration derived only from the Bot id and the Host layout.
  const layout = effectsLayout(f.root, f.root);
  expect((await events(f)).find(event => event.event === 'open')!.config).toEqual({
    backend: 'agent-browser', executable: SETTINGS.browser!.agentBrowser, chromeExecutable: SETTINGS.browser!.chrome,
    session: browserSessionName('writer'), profileDir: layout.profileDir('writer'), stateDir: layout.browserStateDir('writer'),
    runtimeDir: layout.browserRuntimeDir('writer'),
  });
  expect(browserSessionName('writer')).toMatch(/^b[0-9a-f]{16}$/);
  expect((await stat(layout.profileDir('writer'))).isDirectory()).toBe(true);

  // The second card continues on the same session from the first card's observation.
  await start(f, 'c2', 'writer', BROWSER_RUN, browserDraft('obs-0000000000000002', [{ op: 'click', ref: 'e1' }]));
  expect(resultOf(await settled(f, 'c2'))).toMatchObject({ outcome: 'completed', latestObservation: 'obs-0000000000000003' });
  expect(new Set((await events(f)).filter(event => event.event === 'run').map(event => event.pid)).size).toBe(1);

  // An observation that is no longer the latest fails the whole card before any step.
  await start(f, 'c3', 'writer', BROWSER_RUN, browserDraft('obs-0000000000000002', [{ op: 'click', ref: 'e1' }]));
  expect(await settled(f, 'c3')).toEqual({ error: expect.stringMatching(/^Nothing ran: stale_observation\. basedOn may now be one of "obs-0000000000000003", "fresh"/) });
});

it('settles a run that stopped on a failing step as a result with the failing step and the log', async () => {
  const f = await open();
  await start(f, 'c1', 'writer', BROWSER_RUN, browserDraft('fresh', [{ op: 'open', url: 'https://example.com/' }, { op: 'click', ref: 'missing' }]));
  expect(resultOf(await settled(f, 'c1'))).toMatchObject({
    outcome: 'ref_unknown', failedStep: { index: 1, op: 'click', code: 'ref_unknown' },
    steps: [{ index: 0, op: 'open', ok: true }, { index: 1, op: 'click', ok: false, code: 'ref_unknown' }],
  });
});

it('runs one card at a time per Bot session, Bots in parallel, and desktop cards one at a time for the whole Host', async () => {
  const f = await open(['delay=300']);
  await start(f, 'a1', 'writer', BROWSER_RUN, browserDraft());
  await start(f, 'a2', 'writer', BROWSER_RUN, browserDraft());
  await start(f, 'b1', 'critic', BROWSER_RUN, browserDraft());
  await start(f, 'd1', 'writer', DESKTOP_RUN, desktopDraft());
  await start(f, 'd2', 'critic', DESKTOP_RUN, desktopDraft());
  for (const id of ['a1', 'a2', 'b1', 'd1', 'd2']) await settled(f, id);
  const log = await events(f);
  const span = (runId: string) => {
    const begin = log.find(event => event.event === 'run-start' && event.runId === runId)!;
    const end = log.find(event => event.event === 'run-end' && event.runId === runId)!;
    return { pid: begin.pid, from: begin.at, to: end.at };
  };
  const [a1, a2, b1, d1, d2] = ['a1', 'a2', 'b1', 'd1', 'd2'].map(span) as [ReturnType<typeof span>, ...ReturnType<typeof span>[]];
  expect(a2!.pid).toBe(a1.pid);
  expect(a2!.from).toBeGreaterThanOrEqual(a1.to);
  expect(b1!.pid).not.toBe(a1.pid);
  expect(b1!.from).toBeLessThan(a1.to);
  expect(d2!.pid).toBe(d1!.pid);
  expect(d2!.from).toBeGreaterThanOrEqual(d1!.to);
  expect(Object.keys(f.service.view().browserSessions).sort()).toEqual(['critic', 'writer']);
  expect(f.service.view().desktopSession).toMatchObject({ state: 'ready', running: null, queued: [] });
});

it('ends an idle session, so the choices go back to fresh and the next card opens a new runner', async () => {
  const f = await open([], { sessions: { idleMs: 150, closeGraceMs: 1_000 } });
  await start(f, 'c1', 'writer', BROWSER_RUN, browserDraft());
  await settled(f, 'c1');
  expect(f.service.offer.choices('writer')[BROWSER_RUN]!.basedOn).toHaveLength(2);
  await vi.waitFor(() => expect(f.service.offer.choices('writer')[BROWSER_RUN]).toEqual({ basedOn: ['fresh'] }), { timeout: 5_000 });
  const first = (await events(f)).find(event => event.event === 'open')!.pid;
  await vi.waitFor(() => expect(alive(first)).toBe(false));
  expect((await events(f)).some(event => event.event === 'close' && event.pid === first)).toBe(true);
  await start(f, 'c2', 'writer', BROWSER_RUN, browserDraft());
  await settled(f, 'c2');
  const opens = (await events(f)).filter(event => event.event === 'open').map(event => event.pid);
  expect(opens).toHaveLength(2);
  expect(opens[1]).not.toBe(first);
});

it('owner close and Bot archive end the session; archive deletes the Bot browser directory and screenshots', async () => {
  const f = await open();
  await start(f, 'c1', 'writer', BROWSER_RUN, browserDraft());
  const shot = resultOf(await settled(f, 'c1')).steps[0]!.shot as string;
  await start(f, 'd1', 'critic', DESKTOP_RUN, desktopDraft());
  await settled(f, 'd1');
  expect(f.service.offer.choices('critic')[DESKTOP_RUN]!.basedOn).toHaveLength(2);
  await f.service.closeSession({ desktop: true });
  expect(f.service.offer.choices('critic')[DESKTOP_RUN]).toEqual({ basedOn: ['fresh'] });
  expect(f.service.view().desktopSession).toBeNull();

  const botDir = effectsLayout(f.root).botDir('writer');
  expect((await stat(botDir)).isDirectory()).toBe(true);
  await f.service.botArchived('writer');
  expect(f.service.offer.choices('writer')[BROWSER_RUN]).toEqual({ basedOn: ['fresh'] });
  await expect(stat(botDir)).rejects.toThrow(/ENOENT/);
  expect(f.service.shot(shot)).toBeNull();
  for (const pid of new Set((await events(f)).map(event => event.pid))) expect(alive(pid)).toBe(false);
});

it.skipIf(process.platform === 'win32')('kills the whole process group when a session ends, a backend daemon included', async () => {
  const f = await open(['daemon']);
  await start(f, 'c1', 'writer', BROWSER_RUN, browserDraft());
  await settled(f, 'c1');
  const daemon = (await events(f)).find(event => event.event === 'daemon')!.daemonPid as number;
  expect(alive(daemon)).toBe(true);
  await f.service.closeSession({ botId: 'writer' });
  await vi.waitFor(() => expect(alive(daemon)).toBe(false));
});

it('settles a run whose runner crashed as an error that says steps may have taken effect', async () => {
  const f = await open(['crash']);
  await start(f, 'c1', 'writer', BROWSER_RUN, browserDraft());
  expect(await settled(f, 'c1')).toEqual({ error: expect.stringMatching(/^The run stopped without a report \(The runner exited with code 3\)\. Some steps may have taken effect/) });
  expect(f.service.view().browserSessions).toEqual({});
});

it('settles a refused session as nothing ran', async () => {
  const f = await open(['refuse']);
  await start(f, 'c1', 'writer', BROWSER_RUN, browserDraft());
  expect(await settled(f, 'c1')).toEqual({ error: 'Nothing ran: The runner refused the session (tools_mismatch): agent-browser lacks the snapshot tool' });
});

it.each([
  ['a line that is not JSON', ['garbage'], 'not JSON'],
  ['a line over the byte limit', ['oversized'], 'over the byte limit'],
  ['a report of another run', ['wrong-run'], 'unexpected report'],
  ['a screenshot that is not a PNG', ['bad-shot'], 'not a canonical PNG'],
  ['an observation over its bound', ['big-text'], 'over 4096 bytes'],
])('ends the session on %s and settles the run as lost', async (_label, modes, reason) => {
  const f = await open(modes, { sessions: { lineMaxBytes: 16 * 1024, closeGraceMs: 1_000 } });
  await start(f, 'c1', 'writer', BROWSER_RUN, browserDraft());
  const outcome = await settled(f, 'c1');
  expect('error' in outcome && outcome.error).toContain(reason);
  const pid = (await events(f)).find(event => event.event === 'open')!.pid;
  await vi.waitFor(() => expect(alive(pid)).toBe(false));
  expect(f.service.offer.choices('writer')[BROWSER_RUN]).toEqual({ basedOn: ['fresh'] });
});

it('aborts a running card on its signal, drops a waiting one, and ends a session whose runner ignores the abort', async () => {
  const f = await open(['delay=5000']);
  const running = new AbortController(), waiting = new AbortController();
  await start(f, 'c1', 'writer', BROWSER_RUN, browserDraft(), running.signal);
  await start(f, 'c2', 'writer', BROWSER_RUN, browserDraft(), waiting.signal);
  await vi.waitFor(async () => expect((await events(f)).some(event => event.event === 'run-start')).toBe(true));
  waiting.abort();
  expect(await settled(f, 'c2')).toEqual({ error: 'Nothing ran: The card was cancelled before it ran' });
  running.abort();
  expect(await settled(f, 'c1')).toEqual({ error: 'Nothing ran: aborted. basedOn may now be one of "fresh".' });
  expect((await events(f)).filter(event => event.event === 'abort').map(event => event.runId)).toEqual(['c1']);
  expect((await events(f)).filter(event => event.event === 'run-start').map(event => event.runId)).toEqual(['c1']);

  const hung = await open(['hang']);
  const signal = new AbortController();
  await start(hung, 'h1', 'writer', BROWSER_RUN, browserDraft(), signal.signal);
  await vi.waitFor(async () => expect((await events(hung)).some(event => event.event === 'run-start')).toBe(true));
  signal.abort();
  expect(await settled(hung, 'h1')).toEqual({ error: expect.stringContaining('The run did not stop after it was cancelled') });
});

it('keeps the session when the owner cancels its only card while the runner opens', async () => {
  const f = await open(['ready-delay=300']);
  const signal = new AbortController();
  await start(f, 'c1', 'writer', BROWSER_RUN, browserDraft(), signal.signal);
  await vi.waitFor(async () => expect((await events(f)).some(event => event.event === 'open')).toBe(true));
  signal.abort();
  expect(await settled(f, 'c1')).toEqual({ error: 'Nothing ran: The card was cancelled before it ran' });
  await vi.waitFor(() => expect(f.service.view().browserSessions.writer?.state).toBe('ready'));
  await start(f, 'c2', 'writer', BROWSER_RUN, browserDraft());
  expect(resultOf(await settled(f, 'c2')).outcome).toBe('completed');
  expect((await events(f)).filter(event => event.event === 'run-start').map(event => event.runId)).toEqual(['c2']);
});

it('refuses at start a card it cannot run: another action, an unknown card, a backend that is not set up', async () => {
  const f = await open([], { settings: { browser: SETTINGS.browser! } });
  await expect(start(f, 's1', 'writer', 'send_message', { text: 'hi' })).rejects.toThrow('no connector for send_message');
  await expect(start(f, 'x1', 'writer', DESKTOP_RUN, desktopDraft())).rejects.toThrow('Desktop operations are not set up');
  await expect(f.connector.start({ id: 'ghost', action: BROWSER_RUN, draft: browserDraft() as CardStart['draft'], deadlineAt: 0 }, new AbortController().signal))
    .rejects.toThrow('belongs to no active Bot');
  expect(f.settles).toEqual([]);
});

it('settles nothing after the Host closes, and every runner has exited by then', async () => {
  const f = await open(['delay=5000']);
  await start(f, 'c1', 'writer', BROWSER_RUN, browserDraft());
  await vi.waitFor(async () => expect((await events(f)).some(event => event.event === 'run-start')).toBe(true));
  await f.service.close();
  for (const pid of new Set((await events(f)).map(event => event.pid))) expect(alive(pid)).toBe(false);
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(f.settles).toEqual([]);
});

it('gives a runner only allowlisted environment variables', () => {
  const env = runnerEnvironment({ PATH: '/bin', HOME: '/home/me', ANTHROPIC_API_KEY: 'sk-secret', NODE_OPTIONS: '--inspect', BYOK_PI_BIN: '/x' }, 'darwin');
  expect(env).toEqual({ PATH: '/bin', HOME: '/home/me' });
  expect(runnerEnvironment({ Path: 'C:\\Windows', SYSTEMROOT: 'C:\\Windows', OPENAI_API_KEY: 'k' }, 'win32')).toEqual({ Path: 'C:\\Windows', SYSTEMROOT: 'C:\\Windows' });
});

it('keeps each Bot\'s newest screenshots in a schema 10 store', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'effects-store-'));
  try {
    const file = path.join(root, 'store.sqlite');
    const store = HostStore.open(file);
    try {
      const png = new Uint8Array([1, 2, 3]);
      const owner = { botId: 'writer', turnId: 't', cardId: 'c' };
      const first = store.recordShots(owner, [{ step: 0, png, width: 1, height: 1 }])[0]!;
      const rest = store.recordShots(owner, Array.from({ length: EFFECT_SHOTS_PER_BOT }, (_, step) => ({ step: step % 12, png, width: 1, height: 1 })));
      const other = store.recordShots({ ...owner, botId: 'critic' }, [{ step: 0, png, width: 1, height: 1 }])[0]!;
      expect(store.shot(first)).toBeUndefined();
      expect(store.shot(rest[0]!)).toMatchObject({ botId: 'writer', png: new Uint8Array([1, 2, 3]) });
      store.deleteShots('writer');
      expect(store.shot(rest.at(-1)!)).toBeUndefined();
      expect(store.shot(other)).toMatchObject({ botId: 'critic' });
    } finally { store.close(); }
    const db = new DatabaseSync(file, { readOnly: true });
    expect(db.prepare(`SELECT value FROM meta WHERE key = 'schema'`).get()).toEqual({ value: 10 });
    db.close();
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('derives every session directory under the Host storage root', () => {
  const layout = effectsLayout('/data/host-root');
  expect([layout.botDir('writer'), layout.profileDir('writer'), layout.browserStateDir('writer'), layout.desktopStateDir]).toEqual([
    path.join('/data/host-root', 'host', 'effects', 'browser', 'bot-writer'),
    path.join('/data/host-root', 'host', 'effects', 'browser', 'bot-writer', 'profile'),
    path.join('/data/host-root', 'host', 'effects', 'browser', 'bot-writer', 'run'),
    path.join('/data/host-root', 'host', 'effects', 'desktop', 'run'),
  ]);
  // The browser's sockets sit in a short private directory, so the daemon socket path fits macOS's 104-byte limit.
  const runtime = layout.browserRuntimeDir('writer');
  if (process.platform !== 'win32') {
    expect(runtime).toMatch(/^\/tmp\/byok-\d+-[0-9a-f]{8}\/b[0-9a-f]{16}$/);
    const session = browserSessionName('writer');
    expect(Buffer.byteLength(path.join(runtime, 's', 'namespaces', session, 'run', `${session}.sock`))).toBeLessThanOrEqual(103);
  }
});

it('serves the effects bridge methods and refuses malformed params', async () => {
  const f = await open([], { settings: {} });
  const { handlers } = await createEffectsDomain({ effects: f.service } as unknown as HostContext);
  const call = (method: keyof typeof handlers, params: unknown) => Promise.resolve().then(() => handlers[method](params));
  expect(await call('effects.settings', undefined)).toEqual({ settings: {}, browserSessions: {}, desktopSession: null });
  await expect(call('effects.saveSettings', { browser: { agentBrowser: '/x' } })).rejects.toMatchObject({ code: 'invalid_params' });
  await expect(call('effects.saveSettings', { cua: {} })).rejects.toThrow('Unknown external operations backend "cua"');
  expect(await call('effects.saveSettings', { desktop: SETTINGS.desktop })).toMatchObject({ ok: true, view: { settings: { desktop: SETTINGS.desktop } } });
  await expect(call('effects.closeSession', { botId: 'writer', desktop: true })).rejects.toMatchObject({ code: 'invalid_params' });
  expect(await call('effects.closeSession', { desktop: true })).toBeNull();
  await expect(call('effects.shot', {})).rejects.toMatchObject({ code: 'invalid_params' });
  expect(await call('effects.shot', { id: 'shot-unknown' })).toBeNull();
});

it('on Windows, assigns the runner to a kill-on-close Job Object via @byok-sdk/client before sending open and releases it on session end', async () => {
  const calls: Array<{ name: string; args: readonly unknown[] }> = [];
  const assignedPids = new Map<bigint, number>();
  let nextJob = 0x1000n;
  const bindings: JobObjectBindings = {
    createJobObjectW(attributes, name) {
      calls.push({ name: 'CreateJobObjectW', args: [attributes, name] });
      return nextJob++;
    },
    setInformationJobObject(job, infoClass, info, infoLength) {
      calls.push({ name: 'SetInformationJobObject', args: [job, infoClass, Buffer.from(info), infoLength] });
      return 1;
    },
    openProcess(desiredAccess, inheritHandle, pid) {
      calls.push({ name: 'OpenProcess', args: [desiredAccess, inheritHandle, pid] });
      return BigInt(pid);
    },
    assignProcessToJobObject(job, processHandle) {
      calls.push({ name: 'AssignProcessToJobObject', args: [job, processHandle] });
      assignedPids.set(job as bigint, Number(processHandle as bigint));
      return 1;
    },
    closeHandle(handle) {
      calls.push({ name: 'CloseHandle', args: [handle] });
      const pid = assignedPids.get(handle as bigint);
      if (pid !== undefined) {
        assignedPids.delete(handle as bigint);
        try { process.kill(pid, 'SIGKILL'); } catch {}
      }
      return 1;
    },
    getLastError: () => 0,
  };
  let releaseGate!: () => void;
  const gate = new Promise<void>(resolve => { releaseGate = resolve; });
  const assigned: number[] = [];
  const f = await open([], {
    sessions: {
      platform: 'win32',
      jobObject: {
        async assign(pid) {
          assigned.push(pid);
          await gate;
          return assignOwnedProcessToJob(pid, { bindings });
        },
      },
    },
  });
  await start(f, 'c1', 'writer', BROWSER_RUN, browserDraft());
  await vi.waitFor(() => expect(assigned).toHaveLength(1));
  // Runner must not receive `open` until the Job Object owns it.
  await new Promise(resolve => setTimeout(resolve, 60));
  expect((await events(f)).filter(event => event.event === 'open')).toEqual([]);
  releaseGate();
  expect(resultOf(await settled(f, 'c1')).outcome).toBe('completed');

  const runnerPid = assigned[0]!;
  expect(calls.map(call => call.name)).toEqual([
    'CreateJobObjectW', 'SetInformationJobObject', 'OpenProcess', 'AssignProcessToJobObject', 'CloseHandle',
  ]);
  const setInfo = calls[1]!.args;
  expect(setInfo[1]).toBe(9);
  expect((setInfo[2] as Buffer).readUInt32LE(16)).toBe(0x00002000);
  expect(calls[2]!.args).toEqual([0x0101, 0, runnerPid]);
  // Process handle was closed after assignment; the job handle (0x1000n) stays open while the session lives.
  expect(calls[4]!.args).toEqual([BigInt(runnerPid)]);

  await f.service.closeSession({ botId: 'writer' });
  expect(calls.slice(5)).toEqual([{ name: 'CloseHandle', args: [0x1000n] }]);
  await vi.waitFor(() => expect(alive(runnerPid)).toBe(false));
});

it('on Windows, releases the Job Object even after the runner already crashed, and fails closed when assignment fails', async () => {
  const released: number[] = [];
  const crashed = await open(['crash'], {
    sessions: {
      platform: 'win32',
      jobObject: {
        async assign(pid) {
          return { release() { released.push(pid); try { process.kill(pid, 'SIGKILL'); } catch {} } };
        },
      },
    },
  });
  await start(crashed, 'c1', 'writer', BROWSER_RUN, browserDraft());
  expect(await settled(crashed, 'c1')).toEqual({ error: expect.stringContaining('exited with code 3') });
  await vi.waitFor(() => expect(released).toHaveLength(1));

  // Assignment failure: fail closed before `open` is ever sent and kill the runner.
  const failedPids: number[] = [];
  const failing = await open([], {
    sessions: {
      platform: 'win32',
      jobObject: {
        async assign(pid) {
          failedPids.push(pid);
          throw new Win32JobObjectFailure({ step: 'AssignProcessToJobObject', reason: 'job assignment denied', win32Code: 5 });
        },
      },
    },
  });
  await start(failing, 'f1', 'writer', BROWSER_RUN, browserDraft());
  expect(await settled(failing, 'f1')).toEqual({ error: 'Nothing ran: job assignment denied' });
  expect(failedPids).toHaveLength(1);
  await vi.waitFor(() => expect(alive(failedPids[0]!)).toBe(false));
  expect((await events(failing)).filter(event => event.event === 'open')).toEqual([]);

  // Session closes while assignment is still pending: once assignment resolves, its job is released immediately.
  let finishAssign!: () => void;
  const assignPending = new Promise<void>(resolve => { finishAssign = resolve; });
  const inFlightPids: number[] = [];
  const inFlightReleased: number[] = [];
  const closingEarly = await open([], {
    sessions: {
      platform: 'win32',
      jobObject: {
        async assign(pid) {
          inFlightPids.push(pid);
          await assignPending;
          return { release() { inFlightReleased.push(pid); try { process.kill(pid, 'SIGKILL'); } catch {} } };
        },
      },
    },
  });
  await start(closingEarly, 'r1', 'writer', BROWSER_RUN, browserDraft());
  await vi.waitFor(() => expect(inFlightPids).toHaveLength(1));
  const closing = closingEarly.service.close();
  finishAssign();
  await closing;
  expect(inFlightReleased).toEqual(inFlightPids);
  await vi.waitFor(() => expect(alive(inFlightPids[0]!)).toBe(false));
  expect((await events(closingEarly)).filter(event => event.event === 'open')).toEqual([]);
});

it('on Windows, passes nativeAssetRoot into assignOwnedProcessToJob and fails closed when assets are missing; never touches jobObject on POSIX', async () => {
  const missingAssets = await open([], {
    nativeAssetRoot: path.join(os.tmpdir(), 'byok-nonexistent-native-assets'),
    sessions: { platform: 'win32' },
  });
  await start(missingAssets, 'm1', 'writer', BROWSER_RUN, browserDraft());
  expect(await settled(missingAssets, 'm1')).toEqual({
    error: expect.stringContaining('Nothing ran: win32 runtime process ownership requires valid SDK native assets'),
  });
  expect((await events(missingAssets)).filter(event => event.event === 'open')).toEqual([]);

  if (process.platform !== 'win32') {
    const posix = await open([], {
      sessions: {
        jobObject: { assign: async () => { throw new Error('POSIX must not call jobObject'); } },
      },
    });
    await start(posix, 'p1', 'writer', BROWSER_RUN, browserDraft());
    expect(resultOf(await settled(posix, 'p1')).outcome).toBe('completed');
  }
});

it.skipIf(process.platform === 'win32')('next Host start closes leftover setsid agent-browser daemons/Chrome from a killed Host without touching foreign processes or another Host', async () => {
  // Use `/tmp` so the real Unix socket path fits macOS's 104-byte sun_path limit.
  const host1 = await open(['setsid-daemon'], { runtimeBase: '/tmp' });
  const host2 = await open(['setsid-daemon'], { runtimeBase: '/tmp' });
  const foreign = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
  extraPids.push(foreign.pid!);

  await start(host1, 'c1', 'writer', BROWSER_RUN, browserDraft());
  expect(resultOf(await settled(host1, 'c1')).outcome).toBe('completed');
  await start(host2, 'c2', 'writer', BROWSER_RUN, browserDraft());
  expect(resultOf(await settled(host2, 'c2')).outcome).toBe('completed');

  const log1 = await events(host1);
  const runner1 = log1.find(event => event.event === 'open')!.pid;
  const d1 = log1.find(event => event.event === 'setsid-daemon')!;
  const daemon1 = d1.daemonPid as number, chrome1 = d1.chromePid as number;
  extraPids.push(daemon1, chrome1);

  const log2 = await events(host2);
  const d2 = log2.find(event => event.event === 'setsid-daemon')!;
  const daemon2 = d2.daemonPid as number, chrome2 = d2.chromePid as number;
  extraPids.push(daemon2, chrome2);

  // Simulate a killed Host 1: kill only the runner process group and do NOT call host1.service.close().
  host1.skipClose = true;
  process.kill(-runner1, 'SIGKILL');
  await vi.waitFor(() => expect(alive(runner1)).toBe(false));
  // Process-group kill alone did not reach the setsid()ed daemon or its Chrome.
  expect(alive(daemon1)).toBe(true);
  expect(alive(chrome1)).toBe(true);

  // Plant the unrelated foreign PID in a stale `.pid` file under host1's runtimeRoot (simulating PID reuse).
  const staleSession = browserSessionName('stale-bot');
  const stalePaths = browserRuntimePaths(path.join(host1.runtimeRoot!, staleSession), staleSession);
  await mkdir(stalePaths.runDir, { recursive: true, mode: 0o700 });
  await chmod(path.join(host1.runtimeRoot!, staleSession), 0o700);
  await writeFile(stalePaths.pidPath, `${foreign.pid}\n`, { mode: 0o600 });

  // Next Host start for host1's storage root ends host1's leftovers on bind().
  const nextStore = HostStore.open(':memory:');
  const nextService = new EffectsService({
    hostStorageRoot: host1.root, runtimeBase: '/tmp',
    runner: { command: process.execPath, args: [FAKE_RUNNER, host1.log] },
    store: effectsSettingsStore(effectsSettingsFile(host1.root)), settings: SETTINGS, changed: () => {}, probe: okProbe,
    sessions: { cleanupGraceMs: 250 },
  });
  try {
    await nextService.bind({ store: nextStore, offerChanged: async () => {} }, []);
    await vi.waitFor(() => expect(alive(daemon1)).toBe(false));
    await vi.waitFor(() => expect(alive(chrome1)).toBe(false));
    expect((await events(host1)).some(event => event.event === 'daemon-socket-close' && event.daemonPid === daemon1)).toBe(true);
    await expect(stat(host1.runtimeRoot!)).rejects.toThrow(/ENOENT/);
    // Foreign process (even with its PID planted in a stale `.pid` file) and Host 2's same-bot session stay untouched.
    expect(alive(foreign.pid!)).toBe(true);
    expect(alive(daemon2)).toBe(true);
    expect(alive(chrome2)).toBe(true);
  } finally {
    await nextService.close();
    nextStore.close();
  }
});

it.skipIf(process.platform === 'win32')('next Host start SIGKILLs a hung setsid daemon/Chrome and an orphaned Chrome whose daemon exited', async () => {
  const hung = await open(['setsid-daemon-hang'], { runtimeBase: '/tmp' });
  await start(hung, 'h1', 'writer', BROWSER_RUN, browserDraft());
  expect(resultOf(await settled(hung, 'h1')).outcome).toBe('completed');
  const hungLog = await events(hung);
  const hungRunner = hungLog.find(event => event.event === 'open')!.pid;
  const hungEntry = hungLog.find(event => event.event === 'setsid-daemon')!;
  const hungDaemon = hungEntry.daemonPid as number, hungChrome = hungEntry.chromePid as number;
  extraPids.push(hungDaemon, hungChrome);

  // Also open a second Bot whose daemon spawns a detached Chrome and exits immediately (no socket, no pid file).
  const orphan = await open(['setsid-daemon-orphan-chrome'], { runtimeBase: '/tmp' });
  await start(orphan, 'o1', 'critic', BROWSER_RUN, browserDraft());
  expect(resultOf(await settled(orphan, 'o1')).outcome).toBe('completed');
  const orphanLog = await events(orphan);
  const orphanRunner = orphanLog.find(event => event.event === 'open')!.pid;
  const orphanChrome = orphanLog.find(event => event.event === 'setsid-daemon')!.chromePid as number;
  extraPids.push(orphanChrome);

  hung.skipClose = true;
  orphan.skipClose = true;
  process.kill(-hungRunner, 'SIGKILL');
  process.kill(-orphanRunner, 'SIGKILL');
  await vi.waitFor(() => expect(alive(hungRunner)).toBe(false));
  await vi.waitFor(() => expect(alive(orphanRunner)).toBe(false));
  expect(alive(hungDaemon)).toBe(true);
  expect(alive(hungChrome)).toBe(true);
  expect(alive(orphanChrome)).toBe(true);

  for (const target of [hung, orphan]) {
    const nextStore = HostStore.open(':memory:');
    const nextService = new EffectsService({
      hostStorageRoot: target.root, runtimeBase: '/tmp',
      runner: { command: process.execPath, args: [FAKE_RUNNER, target.log] },
      store: effectsSettingsStore(effectsSettingsFile(target.root)), settings: SETTINGS, changed: () => {}, probe: okProbe,
      sessions: { cleanupGraceMs: 150 },
    });
    try {
      await nextService.bind({ store: nextStore, offerChanged: async () => {} }, []);
    } finally {
      await nextService.close();
      nextStore.close();
    }
  }
  await vi.waitFor(() => expect(alive(hungDaemon)).toBe(false));
  await vi.waitFor(() => expect(alive(hungChrome)).toBe(false));
  await vi.waitFor(() => expect(alive(orphanChrome)).toBe(false));
});

it.skipIf(process.platform === 'win32')('session lease ends a leftover setsid daemon/Chrome on runner crash and before opening a new lease', async () => {
  // Runner crashes mid-run after opening a hung setsid daemon + Chrome: session finish must end both immediately.
  const f = await open(['setsid-daemon-hang', 'crash'], { runtimeBase: '/tmp' });
  await start(f, 'c1', 'writer', BROWSER_RUN, browserDraft());
  expect(await settled(f, 'c1')).toEqual({ error: expect.stringContaining('exited with code 3') });
  const entry = (await events(f)).find(event => event.event === 'setsid-daemon')!;
  const daemon1 = entry.daemonPid as number, chrome1 = entry.chromePid as number;
  extraPids.push(daemon1, chrome1);
  await vi.waitFor(() => expect(alive(daemon1)).toBe(false));
  await vi.waitFor(() => expect(alive(chrome1)).toBe(false));

  // Direct EffectSessions.#open() clears a pre-existing leftover daemon in runtimeDir before spawning a fresh runner.
  const left = await open(['setsid-daemon-hang'], { runtimeBase: '/tmp' });
  await start(left, 'l1', 'writer', BROWSER_RUN, browserDraft());
  expect(resultOf(await settled(left, 'l1')).outcome).toBe('completed');
  const leftLog = await events(left);
  const leftRunner = leftLog.find(event => event.event === 'open')!.pid;
  const leftEntry = leftLog.find(event => event.event === 'setsid-daemon')!;
  const leftDaemon = leftEntry.daemonPid as number, leftChrome = leftEntry.chromePid as number;
  extraPids.push(leftDaemon, leftChrome);
  left.skipClose = true;
  process.kill(-leftRunner, 'SIGKILL');
  await vi.waitFor(() => expect(alive(leftRunner)).toBe(false));
  expect(alive(leftDaemon)).toBe(true);
  expect(alive(leftChrome)).toBe(true);

  const layout = effectsLayout(left.root, '/tmp');
  const freshSessions = new EffectSessions({
    runner: { command: process.execPath, args: [FAKE_RUNNER, left.log] },
    config: () => ({
      backend: 'agent-browser', executable: SETTINGS.browser!.agentBrowser, chromeExecutable: SETTINGS.browser!.chrome,
      session: browserSessionName('writer'), profileDir: layout.profileDir('writer'),
      stateDir: layout.browserStateDir('writer'), runtimeDir: layout.browserRuntimeDir('writer'),
    }),
    changed: () => {},
    cleanupGraceMs: 150,
  });
  try {
    const outcome = await freshSessions.run({ kind: 'browser', botId: 'writer' }, {
      runId: 'l2', signal: new AbortController().signal, action: BROWSER_RUN, draft: browserDraft() as never,
    });
    expect(outcome.kind).toBe('report');
    await vi.waitFor(() => expect(alive(leftDaemon)).toBe(false));
    await vi.waitFor(() => expect(alive(leftChrome)).toBe(false));
  } finally {
    await freshSessions.close();
  }
});

it.skipIf(process.platform === 'win32')('refuses to follow a symlinked runtimeRoot during leftover cleanup', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'effects-symlink-'));
  extraDirs.push(dir);
  const target = path.join(dir, 'target');
  const link = path.join(dir, 'link');
  await mkdir(target, { mode: 0o700 });
  const marker = path.join(target, 'keep');
  await writeFile(marker, 'safe');
  await symlink(target, link);
  expect(await cleanupLeftoverBrowserSessions({ runtimeRoot: link, browserRoot: path.join(dir, 'browser') })).toEqual({ sessions: 0, terminated: 0 });
  expect(await readFile(marker, 'utf8')).toBe('safe');
});
