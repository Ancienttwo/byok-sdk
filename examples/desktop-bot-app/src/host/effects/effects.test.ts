import { spawn } from 'node:child_process';
import { getEventListeners } from 'node:events';
import { readFileSync, realpathSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import { Win32JobObjectFailure, type OwnedTreeJob } from '@byok-sdk/client/adapters';
import { botLedgerOptions, type BotOptions } from '@byok-sdk/bot-collaboration';
import { commitInLedger, outcomeOffer, outcomeSchema, stateOf, type CardStart } from '@byok-sdk/bot-collaboration/host-kit';
import { HostLedger, type Json } from '@byok-sdk/server/execution-core';
import { BROWSER_RUN, DESKTOP_RUN, EFFECT_RUN_DEADLINE_MS } from '../../effects/protocol.ts';
import { browserRuntimePaths, browserSessionName, ensurePrivateDir } from '../../effects/private-dir.ts';
import { EFFECT_SHOTS_PER_BOT, HostStore } from '../store/store.ts';
import { cleanupLeftoverBrowserSessions } from './browser-cleanup.ts';
import { untilTurnedOff, type CardPort } from './connector.ts';
import type { HostContext } from '../domains.ts';
import { createEffectsDomain } from './domain.ts';
import { UNTRUSTED_NOTICE } from './report.ts';
import { RunnerProcess, runnerEnvironment } from './runner-process.ts';
import { EffectsService, effectsLayout, type EffectsServiceOptions } from './service.ts';
import { EffectSessions } from './sessions.ts';
import { DEFAULT_EFFECTS_SETTINGS, effectsSettingsFile, effectsSettingsStore, EffectsSettingsDamagedError } from './settings.ts';
import { EffectsTools, type BrowserTools, type DesktopTools, type InstalledTools } from './tools.ts';
import { installTools, offlineFetch } from './fake-tools.ts';
import type { EffectsSettings } from './types.ts';

const FAKE_RUNNER = fileURLToPath(new URL('./fake-runner.mjs', import.meta.url));
const ON: EffectsSettings = { browser: true, desktop: true };
/** A Chrome for Testing path for configs built by hand; the fake runner never starts it. */
const FAKE_CHROME = '/opt/chrome/chrome';

interface Fixture {
  root: string; runtimeRoot: string | undefined; log: string; store: HostStore; service: EffectsService; connector: BotOptions['connector'];
  settles: { cardId: string; outcome: { result: unknown } | { error: string } }[];
  owners: Map<string, { botId: string; turnId: string }>; offerChanges: number;
  tools: InstalledTools;
  skipClose?: boolean;
}
let fixtures: Fixture[] = [];
const extraPids: number[] = [];
const extraDirs: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const f of fixtures) {
    if (!f.skipClose) await f.service.close();
    f.store.close();
    if (f.runtimeRoot) await rm(f.runtimeRoot, { recursive: true, force: true });
    await rm(f.root, { recursive: true, force: true });
  }
  fixtures = [];
  for (const pid of extraPids.splice(0)) {
    try { process.kill(-pid, 'SIGKILL'); } catch {}
    try { process.kill(pid, 'SIGKILL'); } catch {}
  }
  for (const dir of extraDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function open(modes: string[] = [], options: Partial<EffectsServiceOptions> = {}, agentBrowser?: string): Promise<Fixture> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'effects-'));
  const tools = await installTools(root, agentBrowser);
  const log = path.join(root, 'runner.log');
  await writeFile(log, '');
  const store = HostStore.open(':memory:');
  const settles: Fixture['settles'] = [];
  const owners = new Map<string, { botId: string; turnId: string }>();
  const runtimeBase = options.runtimeBase ?? root;
  const layout = effectsLayout(root, runtimeBase, options.sessions?.platform);
  const fixture = { root, runtimeRoot: layout.runtimeRoot, log, store, settles, owners, offerChanges: 0, tools } as Fixture;
  const service = new EffectsService({
    hostStorageRoot: root, runner: { command: process.execPath, args: [FAKE_RUNNER, log, ...modes] },
    store: effectsSettingsStore(effectsSettingsFile(root)), settings: ON, changed: () => {},
    runtimeBase,
    ...options,
    sessions: { idleMs: 60_000, abortGraceMs: 200, closeGraceMs: 1_000, cleanupGraceMs: 2_000, ...options.sessions },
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

const browserDraft = (basedOn = 'fresh', steps: Json[] = [{ op: 'open', url: 'https://example.com/' }]) =>
  ({ basedOn, origins: ['https://example.com'], steps });
const desktopDraft = (basedOn = 'fresh') => ({ basedOn, app: 'com.apple.TextEdit', steps: [{ op: 'observe' }] });

it.each([
  { action: DESKTOP_RUN, draft: { ...desktopDraft(), steps: [{ op: 'focus' }] }, reason: 'a fresh card starts with observe' },
  { action: DESKTOP_RUN, draft: desktopDraft(), reason: undefined },
  { action: BROWSER_RUN, draft: { ...browserDraft(), steps: [{ op: 'observe' }] }, reason: 'a fresh card starts with open' },
  { action: BROWSER_RUN, draft: browserDraft(), reason: undefined },
  { action: BROWSER_RUN, draft: { ...browserDraft(), steps: [{ op: 'open', url: 'https://other.example/' }] },
    reason: 'open goes to https://other.example, which is not in origins' },
])('stages $action with draft $draft and refusal $reason', async ({ action, draft, reason }) => {
  const f = await open();
  const ledger = new HostLedger(':memory:', 'effects', botLedgerOptions);
  try {
    const botId = 'writer', threadId = 'thread', turnId = 'turn', taskId = 'task';
    ledger.transaction(s => {
      const state = stateOf(s.application);
      state.team.bots[botId] = { id: botId, name: 'Writer', role: 'Writer', persona: '', model: 'default',
        mainBot: true, archived: false, revision: '1', readyRevision: '1',
        execution: { deviceId: 'device', payload: { target: { lane: 'harness', harnessId: 'pi', selection: { mode: 'device-default' } },
          session: { mode: 'fresh' }, instruction: 'Inspect', agentRef: { agentId: botId, profileRevision: '1' },
          terminalProjection: { mode: 'result-document', contract: 'test', schema: { type: 'object' } } } } };
      const turn = state.turns[turnId] = { id: turnId, root: turnId, threadId, botId, source: 'user', status: 'processing', request: 'Inspect', hop: 0 };
      const offer = outcomeOffer({ confirmable: f.service.offer.confirmable() });
      state.schemas[turnId] = outcomeSchema(botId, state, turn, ['default'], [], offer);
    });
    const proposal = { action, summary: 'Inspect', draft };
    const publish = vi.fn(), deliver = vi.fn();
    commitInLedger(ledger, { scope: ledger.tenant, commandId: taskId, command: {
      kind: 'outcome', taskId, turnId, document: { confirmable_action: [proposal] },
    } }, () => ({
      now: () => 0, publish, deliver,
      outcome: {
        committed: { intent: () => undefined }, manage: () => {},
        createRoutine: () => { throw new Error('Unexpected routine'); }, updateRoutine: () => {}, cancelRoutine: () => {},
        validateDraft: (action, draft) => f.connector.validateDraft?.(action, draft),
      },
    }));
    const state = stateOf(ledger.snapshot().application);
    if (reason !== undefined) {
      expect(state.cards).toEqual({});
      expect(publish).not.toHaveBeenCalled();
      expect(deliver).not.toHaveBeenCalled();
      expect(state.rejected).toEqual([{ botId, threadId, taskId, action: 'confirmable_action', reason: `invalid_draft: ${reason}` }]);
    } else {
      expect(Object.values(state.cards)).toMatchObject([{ state: 'pending', action: proposal }]);
      expect(state.rejected).toEqual([]);
    }
  } finally {
    ledger.close();
  }
});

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

it('turns each kind on and off: saves the switch atomically, ends its sessions and changes the offer; stops on a damaged file', async () => {
  const f = await open();
  expect(f.service.view()).toEqual({ settings: ON, tools: { browser: 'ready', desktop: 'ready' }, browserSessions: {}, desktopSession: null });
  // No file yet: both kinds are on.
  await expect(readFile(effectsSettingsFile(f.root))).rejects.toThrow(/ENOENT/);
  expect(await effectsSettingsStore(effectsSettingsFile(f.root)).read()).toEqual(DEFAULT_EFFECTS_SETTINGS);

  await start(f, 'c1', 'writer', BROWSER_RUN, browserDraft());
  expect(resultOf(await settled(f, 'c1')).outcome).toBe('completed');
  await vi.waitFor(() => expect(f.service.view().browserSessions.writer?.state).toBe('ready'));

  expect(await f.service.setEnabled({ backend: 'browser', enabled: false })).toMatchObject({
    settings: { browser: false, desktop: true }, tools: { browser: 'off', desktop: 'ready' }, browserSessions: {},
  });
  expect(JSON.parse(await readFile(effectsSettingsFile(f.root), 'utf8'))).toEqual({ schemaVersion: 1, browser: false, desktop: true });
  expect(f.offerChanges).toBe(1);
  expect(f.service.offer.confirmable().map(spec => spec.action)).toEqual([DESKTOP_RUN]);
  // The same switch again changes nothing.
  await f.service.setEnabled({ backend: 'browser', enabled: false });
  expect(f.offerChanges).toBe(1);
  await expect(start(f, 'c2', 'writer', BROWSER_RUN, browserDraft())).rejects.toThrow('Browser use is turned off');

  expect((await f.service.setEnabled({ backend: 'browser', enabled: true })).tools.browser).toBe('ready');
  expect(f.offerChanges).toBe(2);

  await writeFile(effectsSettingsFile(f.root), JSON.stringify({ schemaVersion: 1, browser: { agentBrowser: '/x' }, desktop: true }));
  await expect(effectsSettingsStore(effectsSettingsFile(f.root)).read()).rejects.toBeInstanceOf(EffectsSettingsDamagedError);
});

/** Tools whose browser install finishes only when the test says so, from a complete install under `root`. */
class ManualTools extends EffectsTools {
  #open = false;
  #release = () => {};
  readonly #gate = new Promise<void>(resolve => { this.#release = resolve; });
  finish(): void {
    this.#open = true;
    this.#release();
  }
  override state(kind: 'browser' | 'desktop') {
    return kind === 'browser' && !this.#open ? 'installing' as const : super.state(kind);
  }
  override ensure(kind: 'browser'): Promise<BrowserTools>;
  override ensure(kind: 'desktop'): Promise<DesktopTools>;
  override async ensure(kind: 'browser' | 'desktop'): Promise<BrowserTools | DesktopTools> {
    if (kind === 'browser') await this.#gate;
    return super.ensure(kind as 'browser');
  }
}

it('turning a kind off settles the cards still waiting for its install as not run, and a later install starts none of them', async () => {
  const toolsRoot = await mkdtemp(path.join(os.tmpdir(), 'effects-pending-'));
  extraDirs.push(toolsRoot);
  await installTools(toolsRoot);
  const tools = new ManualTools({ root: path.join(toolsRoot, 'tools'), changed: () => {}, fetch: offlineFetch });
  const f = await open([], { tools });
  await start(f, 'c1', 'writer', BROWSER_RUN, browserDraft());
  expect(f.service.view().tools.browser).toBe('installing');
  expect(f.settles).toEqual([]);

  await f.service.setEnabled({ backend: 'browser', enabled: false });
  expect(await settled(f, 'c1')).toEqual({ error: 'Nothing ran: Browser use was turned off' });
  await f.service.setEnabled({ backend: 'browser', enabled: true });
  // The install the card waited for now succeeds; the card stays settled once and the runner never starts for it.
  tools.finish();
  await vi.waitFor(() => expect(f.service.view().tools.browser).toBe('ready'));
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(f.settles.filter(row => row.cardId === 'c1')).toHaveLength(1);
  expect((await events(f)).filter(event => event.event === 'open')).toEqual([]);

  // A card confirmed after turning it on again runs.
  await start(f, 'c2', 'writer', BROWSER_RUN, browserDraft());
  expect(resultOf(await settled(f, 'c2')).outcome).toBe('completed');
});

it('leaves no listener on the turned-off signal once a wait ends, however it ends', async () => {
  const off = new AbortController();
  for (let index = 0; index < 3; index += 1) expect(await untilTurnedOff(Promise.resolve('installed'), off.signal)).toBe('installed');
  await expect(untilTurnedOff(Promise.reject(new Error('no registry')), off.signal)).rejects.toThrow('no registry');
  expect(getEventListeners(off.signal, 'abort')).toHaveLength(0);

  const waiting = untilTurnedOff(new Promise<never>(() => {}), off.signal);
  expect(getEventListeners(off.signal, 'abort')).toHaveLength(1);
  off.abort();
  expect(await waiting).toBe('off');
  expect(getEventListeners(off.signal, 'abort')).toHaveLength(0);
  expect(await untilTurnedOff(Promise.resolve('installed'), off.signal)).toBe('off');
});

it('offers browser_run and desktop_run only while their switch is on', async () => {
  const f = await open([], { settings: { browser: false, desktop: false } });
  expect(f.service.offer.confirmable()).toEqual([]);
  expect(f.service.offer.choices('writer')).toEqual({});

  await f.service.setEnabled({ backend: 'browser', enabled: true });
  expect(f.service.offer.confirmable().map(spec => [spec.action, spec.runDeadlineMs])).toEqual([[BROWSER_RUN, EFFECT_RUN_DEADLINE_MS]]);
  expect(f.service.offer.choices('writer')).toEqual({ [BROWSER_RUN]: { basedOn: ['fresh'] } });

  await f.service.setEnabled({ backend: 'desktop', enabled: true });
  const confirmable = f.service.offer.confirmable();
  expect(confirmable.map(spec => spec.action)).toEqual([BROWSER_RUN, DESKTOP_RUN]);
  // K8 takes it: each draft within the protocol's limits.
  expect(() => outcomeOffer({ actions: { turn: ['confirmable_action'] }, confirmable })).not.toThrow();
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
    backend: 'agent-browser', executable: f.tools.browser.agentBrowser, chromeExecutable: f.tools.browser.chrome,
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

it('refuses at start a card it cannot run: another action, an unknown card, a kind that is turned off', async () => {
  const f = await open([], { settings: { browser: true, desktop: false } });
  await expect(start(f, 's1', 'writer', 'send_message', { text: 'hi' })).rejects.toThrow('no connector for send_message');
  await expect(start(f, 'x1', 'writer', DESKTOP_RUN, desktopDraft())).rejects.toThrow('Computer use is turned off');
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

it('keeps each Bot\'s newest screenshots in a schema 13 store', async () => {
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
    expect(db.prepare(`SELECT value FROM meta WHERE key = 'schema'`).get()).toEqual({ value: 13 });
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
  const f = await open([], { settings: { browser: false, desktop: false } });
  const { handlers } = await createEffectsDomain({ effects: f.service } as unknown as HostContext);
  const call = (method: keyof typeof handlers, params: unknown) => Promise.resolve().then(() => handlers[method](params));
  expect(await call('effects.settings', undefined)).toEqual({
    settings: { browser: false, desktop: false }, tools: { browser: 'off', desktop: 'off' }, browserSessions: {}, desktopSession: null,
  });
  await expect(call('effects.setEnabled', { backend: 'cua', enabled: true })).rejects.toMatchObject({ code: 'invalid_params' });
  await expect(call('effects.setEnabled', { backend: 'desktop' })).rejects.toMatchObject({ code: 'invalid_params' });
  expect(await call('effects.setEnabled', { backend: 'desktop', enabled: true })).toMatchObject({
    settings: { browser: false, desktop: true }, tools: { browser: 'off', desktop: 'ready' },
  });
  await expect(call('effects.retryInstall', {})).rejects.toMatchObject({ code: 'invalid_params' });
  expect(await call('effects.retryInstall', { backend: 'desktop' })).toMatchObject({ tools: { desktop: 'ready' } });
  await expect(call('effects.closeSession', { botId: 'writer', desktop: true })).rejects.toMatchObject({ code: 'invalid_params' });
  expect(await call('effects.closeSession', { desktop: true })).toBeNull();
  await expect(call('effects.shot', {})).rejects.toMatchObject({ code: 'invalid_params' });
  expect(await call('effects.shot', { id: 'shot-unknown' })).toBeNull();
});

it('on Windows, assigns the runner to a kill-on-close Job Object before sending open and releases it on session end', async () => {
  let releaseGate!: () => void;
  const gate = new Promise<void>(resolve => { releaseGate = resolve; });
  const assigned: number[] = [];
  const released: number[] = [];
  const f = await open([], {
    sessions: {
      platform: 'win32',
      jobObject: {
        async assign(pid): Promise<OwnedTreeJob> {
          assigned.push(pid);
          await gate;
          let done = false;
          return {
            release() {
              if (done) return;
              done = true;
              released.push(pid);
              try { process.kill(pid, 'SIGKILL'); } catch {}
            },
          };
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
  // The job handle stays open while the session lives.
  expect(released).toEqual([]);

  await f.service.closeSession({ botId: 'writer' });
  expect(released).toEqual([runnerPid]);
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

/** Executable fake `agent-browser` CLI: logs every invocation and sends `close` to the session socket it derives from its own args/env. */
async function createFakeAgentBrowser(): Promise<{
  readonly executable: string;
  readonly log: string;
  invocations(): Promise<Array<{ readonly argv: readonly string[]; readonly cwd: string; readonly env: Record<string, string | undefined> }>>;
}> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fake-ab-'));
  extraDirs.push(dir);
  const log = path.join(dir, 'cli.jsonl');
  await writeFile(log, '');
  const script = path.join(dir, 'cli.mjs');
  const executable = path.join(dir, 'agent-browser');
  await writeFile(script, `
    import { appendFileSync } from 'node:fs';
    import net from 'node:net';
    import path from 'node:path';
    const [logFile, ...argv] = process.argv.slice(2);
    appendFileSync(logFile, JSON.stringify({
      argv,
      cwd: process.cwd(),
      env: {
        AGENT_BROWSER_SOCKET_DIR: process.env.AGENT_BROWSER_SOCKET_DIR,
        AGENT_BROWSER_SESSION: process.env.AGENT_BROWSER_SESSION,
        AGENT_BROWSER_NAMESPACE: process.env.AGENT_BROWSER_NAMESPACE,
        TMPDIR: process.env.TMPDIR,
        BYOK_TEST_HOST_SECRET: process.env.BYOK_TEST_HOST_SECRET,
      },
    }) + '\\n');
    const flag = name => {
      const idx = argv.indexOf(name);
      return idx === -1 ? undefined : argv[idx + 1];
    };
    const session = flag('--session') ?? process.env.AGENT_BROWSER_SESSION;
    const namespace = flag('--namespace') ?? process.env.AGENT_BROWSER_NAMESPACE ?? session;
    const socketDir = process.env.AGENT_BROWSER_SOCKET_DIR;
    if (!argv.includes('close') || !session || !namespace || !socketDir) process.exit(2);
    const socketPath = path.join(socketDir, 'namespaces', namespace, 'run', \`\${session}.sock\`);
    const socket = net.createConnection(socketPath);
    socket.once('connect', () => {
      socket.write(JSON.stringify({ id: 'cli-close', action: 'close' }) + '\\n');
    });
    socket.on('data', chunk => {
      if (chunk.includes(0x0a)) { socket.destroy(); process.exit(0); }
    });
    socket.once('error', () => process.exit(1));
  `);
  await writeFile(executable, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} ${JSON.stringify(log)} "$@"\n`);
  await chmod(executable, 0o755);
  return {
    executable,
    log,
    invocations: async () => (await readFile(log, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line)),
  };
}

/**
 * Simulates a Host killed before its session cleanup could run: starts `fake-runner` directly under `root`'s private
 * `runtimeRoot`, opens one `setsid` fake daemon session, then SIGKILLs only the runner process group so the detached
 * daemon and Chrome stay behind with zero Host `onExit` cleanup having run.
 */
async function spawnKilledHostLeftover(botId: string, mode: 'setsid-daemon' | 'setsid-daemon-hang', executable: string): Promise<{
  readonly root: string;
  readonly log: string;
  readonly runtimeRoot: string;
  readonly session: string;
  readonly sessionDir: string;
  readonly daemonPid: number;
  readonly chromePid: number;
}> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'effects-killed-'));
  extraDirs.push(root);
  const log = path.join(root, 'runner.log');
  await writeFile(log, '');
  const layout = effectsLayout(root, '/tmp');
  const runtimeRoot = layout.runtimeRoot!;
  extraDirs.push(runtimeRoot);
  const session = browserSessionName(botId);
  const sessionDir = layout.browserRuntimeDir(botId);
  await mkdir(layout.browserStateDir(botId), { recursive: true, mode: 0o700 });
  await mkdir(layout.profileDir(botId), { recursive: true, mode: 0o700 });
  ensurePrivateDir(sessionDir, { parentToo: true });

  const child = spawn(process.execPath, [FAKE_RUNNER, log, mode], { detached: true, stdio: ['pipe', 'pipe', 'inherit'] });
  const ready = new Promise<void>((resolve, reject) => {
    const rl = createInterface({ input: child.stdout });
    rl.on('line', line => {
      if (JSON.parse(line).type === 'ready') { rl.close(); resolve(); }
    });
    child.once('error', reject);
    child.once('exit', code => reject(new Error(`fake-runner exited (${code}) before ready`)));
  });
  child.stdin.write(`${JSON.stringify({
    type: 'open',
    config: {
      backend: 'agent-browser', executable, chromeExecutable: FAKE_CHROME,
      session, profileDir: layout.profileDir(botId), stateDir: layout.browserStateDir(botId), runtimeDir: sessionDir,
    },
  })}\n`);
  await ready;
  const exited = new Promise<void>(resolve => child.once('exit', () => resolve()));
  process.kill(-child.pid!, 'SIGKILL');
  await exited;

  const logEntries = (await readFile(log, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>);
  const entry = logEntries.find(item => item.event === 'setsid-daemon')!;
  const daemonPid = entry.daemonPid as number;
  const chromePid = entry.chromePid as number;
  extraPids.push(daemonPid, chromePid);
  return { root, log, runtimeRoot, session, sessionDir, daemonPid, chromePid };
}

it.skipIf(process.platform === 'win32')('next Host start closes owned leftover browser sessions via agent-browser CLI without touching another Host or signalling any process', async () => {
  const cli = await createFakeAgentBrowser();
  const killed = await spawnKilledHostLeftover('writer', 'setsid-daemon', cli.executable);
  await installTools(killed.root, cli.executable);
  // Use `/tmp` so the real Unix socket path fits macOS's 104-byte sun_path limit.
  const host2 = await open(['setsid-daemon'], { runtimeBase: '/tmp' }, cli.executable);
  await start(host2, 'c2', 'writer', BROWSER_RUN, browserDraft());
  expect(resultOf(await settled(host2, 'c2')).outcome).toBe('completed');

  const log2 = await events(host2);
  const d2 = log2.find(event => event.event === 'setsid-daemon')!;
  const daemon2 = d2.daemonPid as number, chrome2 = d2.chromePid as number;
  extraPids.push(daemon2, chrome2);

  expect(alive(killed.daemonPid)).toBe(true);
  expect(alive(killed.chromePid)).toBe(true);
  expect(await cli.invocations()).toEqual([]);

  const writerPaths = browserRuntimePaths(killed.sessionDir, killed.session);
  const writerDirReal = realpathSync(killed.sessionDir);

  // Next Host start for killed Host's storage root closes its leftover session through agent-browser CLI, never calling process.kill.
  const killSpy = vi.spyOn(process, 'kill');
  const nextStore = HostStore.open(':memory:');
  const nextService = new EffectsService({
    hostStorageRoot: killed.root, runtimeBase: '/tmp',
    runner: { command: process.execPath, args: [FAKE_RUNNER, killed.log] },
    store: effectsSettingsStore(effectsSettingsFile(killed.root)), settings: ON, changed: () => {},
    sessions: {
      cleanupGraceMs: 2_000,
      env: { ...process.env, BYOK_TEST_HOST_SECRET: 'must-not-leak' },
    },
  });
  try {
    await nextService.bind({ store: nextStore, offerChanged: async () => {} }, []);
    expect(killSpy).not.toHaveBeenCalled();
    killSpy.mockRestore();
    expect(await cli.invocations()).toEqual([{
      argv: ['--session', killed.session, '--namespace', killed.session, 'close'],
      cwd: writerDirReal,
      env: {
        AGENT_BROWSER_SOCKET_DIR: writerPaths.socketDir,
        AGENT_BROWSER_SESSION: killed.session,
        AGENT_BROWSER_NAMESPACE: killed.session,
        TMPDIR: writerPaths.tmpDir,
      },
    }]);
    await vi.waitFor(() => expect(alive(killed.daemonPid)).toBe(false));
    await vi.waitFor(() => expect(alive(killed.chromePid)).toBe(false));
    const killedLog = (await readFile(killed.log, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>);
    expect(killedLog.some(event => event.event === 'daemon-socket-close' && event.daemonPid === killed.daemonPid)).toBe(true);
    await expect(stat(killed.runtimeRoot)).rejects.toThrow(/ENOENT/);
    // Host 2's same-bot session stays untouched.
    expect(alive(daemon2)).toBe(true);
    expect(alive(chrome2)).toBe(true);
  } finally {
    killSpy.mockRestore();
    await nextService.close();
    nextStore.close();
  }
});

it.skipIf(process.platform === 'win32')('leftover cleanup leaves an unresponsive daemon to its idleTimeout without deleting its session dir or signalling it', async () => {
  const cli = await createFakeAgentBrowser();
  const hung = await spawnKilledHostLeftover('writer', 'setsid-daemon-hang', cli.executable);
  await installTools(hung.root, cli.executable);
  expect(alive(hung.daemonPid)).toBe(true);
  expect(alive(hung.chromePid)).toBe(true);
  expect(await cli.invocations()).toEqual([]);

  const socketPath = browserRuntimePaths(hung.sessionDir, hung.session).socketPath;

  const killSpy = vi.spyOn(process, 'kill');
  const nextStore = HostStore.open(':memory:');
  const nextService = new EffectsService({
    hostStorageRoot: hung.root, runtimeBase: '/tmp',
    runner: { command: process.execPath, args: [FAKE_RUNNER, hung.log] },
    store: effectsSettingsStore(effectsSettingsFile(hung.root)), settings: ON, changed: () => {},
    sessions: { cleanupGraceMs: 1_500 },
  });
  try {
    await nextService.bind({ store: nextStore, offerChanged: async () => {} }, []);
    expect(killSpy).not.toHaveBeenCalled();
    expect(await cli.invocations()).toHaveLength(1);
    expect((await cli.invocations())[0]!.argv).toEqual(['--session', hung.session, '--namespace', hung.session, 'close']);
    // Daemon did not answer: left to its idleTimeout, and its session dir stays intact while the socket remains.
    expect((await stat(socketPath)).isSocket()).toBe(true);
    expect((await stat(hung.sessionDir)).isDirectory()).toBe(true);
  } finally {
    await nextService.close();
    // Host close must also preserve a session dir whose unanswered daemon still holds its socket.
    expect((await stat(hung.sessionDir)).isDirectory()).toBe(true);
    killSpy.mockRestore();
    expect(alive(hung.daemonPid)).toBe(true);
    expect(alive(hung.chromePid)).toBe(true);
    nextStore.close();
  }
});

it.skipIf(process.platform === 'win32')('session lease asks agent-browser CLI to close leftover daemons on runner crash and before opening a new lease without signalling them', async () => {
  const cli = await createFakeAgentBrowser();
  const writerSession = browserSessionName('writer');

  // 1) Runner crashes mid-run after opening a setsid daemon: session finish sends CLI close and removes runtimeDir.
  const killSpyCrash = vi.spyOn(process, 'kill');
  const crashed = await open(['setsid-daemon', 'crash'], { runtimeBase: '/tmp' }, cli.executable);
  await start(crashed, 'c1', 'writer', BROWSER_RUN, browserDraft());
  expect(await settled(crashed, 'c1')).toEqual({ error: expect.stringContaining('exited with code 3') });
  const crashedLog = await events(crashed);
  const crashedRunner = crashedLog.find(event => event.event === 'open')!.pid;
  const entry = crashedLog.find(event => event.event === 'setsid-daemon')!;
  const daemon1 = entry.daemonPid as number, chrome1 = entry.chromePid as number;
  extraPids.push(daemon1, chrome1);
  await vi.waitFor(async () => {
    await expect(stat(path.join(crashed.runtimeRoot!, writerSession))).rejects.toThrow(/ENOENT/);
  }, { timeout: 5_000 });
  // Host only ever signalled the runner's own process group, never the daemon or Chrome.
  expect(killSpyCrash.mock.calls.every(([pid]) => pid === -crashedRunner)).toBe(true);
  killSpyCrash.mockRestore();
  await vi.waitFor(() => expect(alive(daemon1)).toBe(false));
  await vi.waitFor(() => expect(alive(chrome1)).toBe(false));
  expect((await cli.invocations()).map(call => call.argv)).toEqual([
    ['--session', writerSession, '--namespace', writerSession, 'close'],
  ]);

  // 2) Pre-existing leftover daemon before EffectSessions.#open(): closes it via CLI without signalling any process.
  const left = await spawnKilledHostLeftover('writer', 'setsid-daemon', cli.executable);
  expect(alive(left.daemonPid)).toBe(true);
  expect(alive(left.chromePid)).toBe(true);

  const layout = effectsLayout(left.root, '/tmp');
  const freshSessions = new EffectSessions({
    runner: { command: process.execPath, args: [FAKE_RUNNER, left.log] },
    config: () => ({
      backend: 'agent-browser', executable: cli.executable, chromeExecutable: FAKE_CHROME,
      session: left.session, profileDir: layout.profileDir('writer'),
      stateDir: layout.browserStateDir('writer'), runtimeDir: layout.browserRuntimeDir('writer'),
    }),
    changed: () => {},
    cleanupGraceMs: 2_000,
  });
  const killSpyOpen = vi.spyOn(process, 'kill');
  try {
    const outcome = await freshSessions.run({ kind: 'browser', botId: 'writer' }, {
      runId: 'l2', signal: new AbortController().signal, action: BROWSER_RUN, draft: browserDraft() as never,
    });
    expect(outcome.kind).toBe('report');
    expect(killSpyOpen).not.toHaveBeenCalled();
    killSpyOpen.mockRestore();
    await vi.waitFor(() => expect(alive(left.daemonPid)).toBe(false));
    await vi.waitFor(() => expect(alive(left.chromePid)).toBe(false));
    expect((await cli.invocations()).map(call => call.argv)).toEqual([
      ['--session', writerSession, '--namespace', writerSession, 'close'],
      ['--session', writerSession, '--namespace', writerSession, 'close'],
    ]);
  } finally {
    killSpyOpen.mockRestore();
    await freshSessions.close();
  }
});

it.skipIf(process.platform === 'win32')('leftover cleanup sends close only for verified 0700 owned sessions and leaves foreign or unsafe dirs untouched', async () => {
  const cli = await createFakeAgentBrowser();
  const base = await mkdtemp(path.join('/tmp', 'fx-safe-'));
  extraDirs.push(base);

  // 1) Symlinked runtimeRoot and open-permission (0755) runtimeRoot are both refused without running close.
  const target = path.join(base, 'target');
  const link = path.join(base, 'link');
  await mkdir(target, { mode: 0o700 });
  await writeFile(path.join(target, 'keep'), 'safe');
  await symlink(target, link);

  const openRoot = path.join(base, 'open-root');
  await mkdir(openRoot, { mode: 0o755 });
  await chmod(openRoot, 0o755);
  const openRootSession = browserSessionName('open-root-bot');
  await mkdir(path.join(openRoot, openRootSession), { mode: 0o700 });
  await writeFile(path.join(openRoot, openRootSession, 'keep'), 'safe');

  // 2) Inside a verified 0700 runtimeRoot: foreign-named dir, symlinked session dir, and open-mode (0755) session dir
  // with a real Unix socket all stay untouched; only a verified 0700 owned session gets `close` and removal.
  const rtRoot = path.join(base, 'rt');
  await mkdir(rtRoot, { mode: 0o700 });
  await chmod(rtRoot, 0o700);

  const foreignDir = path.join(rtRoot, 'not-a-session');
  await mkdir(foreignDir, { mode: 0o700 });
  await writeFile(path.join(foreignDir, 'keep'), 'foreign');

  const symlinkSession = browserSessionName('symlink-bot');
  const symlinkOutside = path.join(base, 'outside');
  await mkdir(symlinkOutside, { mode: 0o700 });
  await writeFile(path.join(symlinkOutside, 'keep'), 'outside');
  await symlink(symlinkOutside, path.join(rtRoot, symlinkSession));

  const unsafeSession = browserSessionName('unsafe-bot');
  const unsafeDir = path.join(rtRoot, unsafeSession);
  const unsafePaths = browserRuntimePaths(unsafeDir, unsafeSession);
  await mkdir(unsafePaths.runDir, { recursive: true, mode: 0o700 });
  await chmod(unsafeDir, 0o755);
  await writeFile(path.join(unsafeDir, 'keep'), 'unsafe');
  const unsafeServer = net.createServer();
  await new Promise<void>(resolve => unsafeServer.listen(unsafePaths.socketPath, resolve));

  const ownedSession = browserSessionName('owned-bot');
  const ownedDir = path.join(rtRoot, ownedSession);
  const ownedPaths = browserRuntimePaths(ownedDir, ownedSession);
  await mkdir(ownedPaths.runDir, { recursive: true, mode: 0o700 });
  await chmod(ownedDir, 0o700);
  const ownedServer = net.createServer(conn => {
    conn.once('data', () => {
      conn.end(`${JSON.stringify({ id: 'cli-close', success: true })}\n`, () => {
        ownedServer.close(() => { void rm(ownedPaths.socketPath, { force: true }); });
      });
    });
  });
  await new Promise<void>(resolve => ownedServer.listen(ownedPaths.socketPath, resolve));

  const killSpy = vi.spyOn(process, 'kill');
  try {
    expect(await cleanupLeftoverBrowserSessions({ runtimeRoot: link, executable: cli.executable })).toEqual({ sessions: 0, closeSent: 0, removed: 0 });
    expect(await cleanupLeftoverBrowserSessions({ runtimeRoot: openRoot, executable: cli.executable })).toEqual({ sessions: 0, closeSent: 0, removed: 0 });
    expect(await cleanupLeftoverBrowserSessions({ runtimeRoot: rtRoot, executable: cli.executable, graceMs: 2_000 })).toEqual({
      sessions: 2, closeSent: 1, removed: 1,
    });
    expect(killSpy).not.toHaveBeenCalled();
    expect((await cli.invocations()).map(call => call.argv)).toEqual([
      ['--session', ownedSession, '--namespace', ownedSession, 'close'],
    ]);
    await expect(stat(ownedDir)).rejects.toThrow(/ENOENT/);
    expect(await readFile(path.join(target, 'keep'), 'utf8')).toBe('safe');
    expect(await readFile(path.join(openRoot, openRootSession, 'keep'), 'utf8')).toBe('safe');
    expect(await readFile(path.join(foreignDir, 'keep'), 'utf8')).toBe('foreign');
    expect(await readFile(path.join(symlinkOutside, 'keep'), 'utf8')).toBe('outside');
    expect(await readFile(path.join(unsafeDir, 'keep'), 'utf8')).toBe('unsafe');
    expect((await stat(rtRoot)).isDirectory()).toBe(true);
  } finally {
    killSpy.mockRestore();
    unsafeServer.close();
    ownedServer.close();
  }
});

it.skipIf(process.platform === 'win32')('drains in-flight pre-open browser cleanup before session end so a replacement lease cannot overlap it', async () => {
  const cli = await createFakeAgentBrowser();
  const root = await mkdtemp(path.join(os.tmpdir(), 'effects-overlap-'));
  extraDirs.push(root);
  const log = path.join(root, 'runner.log');
  await writeFile(log, '');
  const layout = effectsLayout(root, '/tmp');
  extraDirs.push(layout.runtimeRoot!);
  const session = browserSessionName('writer');
  const runtimeDir = layout.browserRuntimeDir('writer');
  const paths = browserRuntimePaths(runtimeDir, session);
  ensurePrivateDir(runtimeDir, { parentToo: true });
  await mkdir(paths.runDir, { recursive: true, mode: 0o700 });

  // Fake leftover daemon socket: unlinks its socket on CLI `close`, then holds the CLI open until released so
  // session 1 stays inside pre-open `cleanupBrowserSession` while session 1 is closed and a replacement opens.
  let notifyCloseReceived!: () => void;
  const closeReceived = new Promise<void>(resolve => { notifyCloseReceived = resolve; });
  let releaseClose!: () => void;
  const closeReleased = new Promise<void>(resolve => { releaseClose = resolve; });
  let notifyCliClosed!: () => void;
  const cliClosed = new Promise<void>(resolve => { notifyCliClosed = resolve; });
  const leftoverServer = net.createServer(conn => {
    conn.once('data', () => {
      void (async () => {
        await rm(paths.socketPath, { force: true });
        notifyCloseReceived();
        await closeReleased;
        conn.once('close', () => notifyCliClosed());
        conn.end(`${JSON.stringify({ id: 'cli-close', success: true })}\n`, () => {
          leftoverServer.close();
        });
      })();
    });
  });
  await new Promise<void>(resolve => leftoverServer.listen(paths.socketPath, resolve));

  const sessions = new EffectSessions({
    runner: { command: process.execPath, args: [FAKE_RUNNER, log, 'touch-runtime'] },
    config: () => ({
      backend: 'agent-browser', executable: cli.executable, chromeExecutable: FAKE_CHROME,
      session, profileDir: layout.profileDir('writer'),
      stateDir: layout.browserStateDir('writer'), runtimeDir,
    }),
    changed: () => {},
    cleanupGraceMs: 5_000,
  });

  try {
    const run1 = sessions.run({ kind: 'browser', botId: 'writer' }, {
      runId: 'r1', signal: new AbortController().signal, action: BROWSER_RUN, draft: browserDraft() as never,
    });
    await closeReceived;

    let closeDone = false;
    const closing = sessions.end({ kind: 'browser', botId: 'writer' }, 'The owner closed the session')
      .then(() => { closeDone = true; });
    const run2 = sessions.run({ kind: 'browser', botId: 'writer' }, {
      runId: 'r2', signal: new AbortController().signal, action: BROWSER_RUN, draft: browserDraft() as never,
    });

    await Promise.race([run2, new Promise(resolve => setTimeout(resolve, 250))]);
    const closeResolvedBeforeDrain = closeDone;
    const openedBeforeDrain = (await readFile(log, 'utf8')).trim().length > 0;

    releaseClose();
    await cliClosed;
    await closing;
    expect(await run1).toEqual({ kind: 'not_run', message: 'The owner closed the session' });
    expect((await run2).kind).toBe('report');
    // Allow any stray background cleanup from session 1 to finish if it was not drained before session 2 opened.
    await new Promise(resolve => setTimeout(resolve, 100));

    const openEvents = (await readFile(log, 'utf8')).split('\n').filter(Boolean)
      .map(line => JSON.parse(line) as Record<string, unknown>)
      .filter(event => event.event === 'open');
    expect(openEvents).toHaveLength(1);
    expect(await readFile(path.join(runtimeDir, 't', 'marker'), 'utf8')).toBe(String(openEvents[0]!.pid));
    expect(closeResolvedBeforeDrain).toBe(false);
    expect(openedBeforeDrain).toBe(false);
    expect(await cli.invocations()).toHaveLength(1);
  } finally {
    releaseClose();
    leftoverServer.close();
    await sessions.close();
  }
});

it.skipIf(process.platform === 'win32')('on POSIX, kill treats EPERM as quiesced only when a validated snapshot shows no live member in the group', async () => {
  const eperm = () => Object.assign(new Error('kill EPERM'), { code: 'EPERM' });
  const noop = () => {};

  // 1. EPERM with no live non-zombie member remaining (macOS zombie-group race): resolves cleanly after exit.
  const gone = new RunnerProcess({ command: process.execPath, args: ['-e', 'process.exit(0)'] }, {
    onMessage: noop, onMalformed: noop, onExit: noop,
    posixKill: () => { throw eperm(); },
    posixGroupLive: () => false,
  });
  await gone.exited;
  await expect(gone.kill()).resolves.toBeUndefined();

  // 2. EPERM while a live member still holds the group: fails closed with EPERM.
  const stillLive = new RunnerProcess({ command: process.execPath, args: ['-e', 'process.exit(0)'] }, {
    onMessage: noop, onMalformed: noop, onExit: noop,
    posixKill: () => { throw eperm(); },
    posixGroupLive: () => true,
  });
  await stillLive.exited;
  await expect(stillLive.kill()).rejects.toMatchObject({ code: 'EPERM' });

  // 3. EPERM when the process-group snapshot fails: fails closed with EPERM.
  const snapshotFailed = new RunnerProcess({ command: process.execPath, args: ['-e', 'process.exit(0)'] }, {
    onMessage: noop, onMalformed: noop, onExit: noop,
    posixKill: () => { throw eperm(); },
    posixGroupLive: () => { throw new Error('ps unavailable'); },
  });
  await snapshotFailed.exited;
  await expect(snapshotFailed.kill()).rejects.toMatchObject({ code: 'EPERM' });
});
