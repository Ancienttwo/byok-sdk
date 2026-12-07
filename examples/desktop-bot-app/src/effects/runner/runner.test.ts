/**
 * End to end: the real `byok-effects-runner` role as a process, driving a scripted fake of agent-browser and
 * agent-desktop over stdio MCP. The fake logs every message the runner sends, so the tests assert what reached the
 * backend, not only what the runner reports.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { Json } from '@byok-sdk/server/execution-core';
import { OBSERVATION_RUN_MAX_BYTES, OBSERVATION_STEP_MAX_BYTES, type RunReport } from '../protocol.ts';
import { cardItem } from '../../host/conversation/cards.ts';
import { settleOf } from '../../host/effects/report.ts';
import { startDesktopSession } from './desktop.ts';
import { RunEngine } from './run.ts';
import { browserConfig, desktopConfig, fakeBackend, HOST_SECRET, removeFakeBackends, Runner, type FakeBackend } from './test/harness.ts';

const A = 'https://a.example';
const EVIL = 'https://evil.example';
const PAGES = {
  [`${A}/`]: {
    snapshot: '- link "Next" [ref=e1]\n- textbox "Name" [ref=e2]\n- button "Away" [ref=e3]\n- link "Popup" [ref=e4]\n- combobox "Size" [ref=e5]',
    clicks: { e1: { goto: `${A}/next` }, e3: { goto: `${EVIL}/` }, e4: { newTab: `${EVIL}/pop` } },
  },
  [`${A}/next`]: { snapshot: '- button "Done" [checked=false, ref=e7]' },
  [`${A}/redirect`]: { redirect: `${EVIL}/landing` },
  [`${A}/long`]: { snapshot: `${'- text "lorem ipsum dolor"\n'.repeat(400)}- button "Hidden" [ref=e99]` },
};
const browserScenario = (extra: Record<string, unknown> = {}) => ({ server: 'agent-browser', version: '0.45.0', pages: PAGES, ...extra });
const fresh = (steps: unknown[], origins = [A]) => ({ basedOn: 'fresh', origins, steps });
const OBSERVATION_ID = /^obs-[0-9a-f]{16}$/;

const runners: Runner[] = [];
function runner(args: readonly string[] = []): Runner {
  const started = new Runner(args);
  runners.push(started);
  return started;
}
afterEach(async () => {
  const stopping = runners.splice(0);
  for (const started of stopping) started.child.kill('SIGKILL');
  await Promise.all(stopping.map(started => started.child.exitCode !== null || started.child.signalCode !== null
    ? undefined : new Promise(resolve => started.child.once('exit', resolve))));
});
// After the last test: a killed runner's fake backend exits on its stdin EOF and may still append to its log until then.
afterAll(() => removeFakeBackends());

async function openBrowser(scenario = browserScenario()): Promise<{ runner: Runner; backend: FakeBackend }> {
  const backend = fakeBackend(scenario);
  const started = runner();
  expect(await started.open(browserConfig(backend))).toEqual({ type: 'ready', backend: 'agent-browser', backendVersion: '0.45.0' });
  return { runner: started, backend };
}

const callNames = (backend: FakeBackend) => backend.calls().map(call => call.name);

describe.skipIf(process.platform === 'win32')('byok-effects-runner', () => {
  it('refuses any argument after the command', async () => {
    const started = runner(['--session', 'other']);
    expect(await started.exited).toBe(2);
    expect(started.stderr).toContain('takes no arguments');
  });

  it('refuses a backend whose tools/list lacks a tool it calls, across tools/list pages', async () => {
    const backend = fakeBackend(browserScenario({ omit: ['agent_browser_tab_list'] }));
    const started = runner();
    const refused = await started.open(browserConfig(backend));
    expect(refused).toMatchObject({ type: 'refused', code: 'tools_mismatch' });
    expect(refused.type === 'refused' && refused.message).toContain('agent_browser_tab_list');
    expect(await started.exited).toBe(1);
    expect(backend.calls()).toEqual([]);
  });

  it('refuses an executable that is not the expected server', async () => {
    const backend = fakeBackend(browserScenario({ name: 'some-other-server' }));
    const started = runner();
    expect(await started.open(browserConfig(backend))).toMatchObject({ type: 'refused', code: 'tools_mismatch' });
  });

  it('fixes the session in a trusted config and gives the backend a minimal environment', async () => {
    const { runner: started, backend } = await openBrowser();
    await started.run('browser_run', fresh([{ op: 'open', url: `${A}/` }, { op: 'click', ref: 'e1' }]));
    const config = browserConfig(backend);
    const start = backend.log().find(entry => entry.kind === 'start')!;
    const configFile = path.join(config.stateDir, 'browser-config.json');
    expect(start.argv).toEqual(['mcp', '--config', configFile]);
    expect(start.cwd).toBe(config.stateDir);
    expect(JSON.parse(readFileSync(configFile, 'utf8'))).toMatchObject({
      session: 'bot-b1', namespace: 'bot-b1', profile: config.profileDir, executablePath: config.chromeExecutable,
      headed: false, autoConnect: false,
    });
    const env = start.env!;
    expect(env[HOST_SECRET]).toBeUndefined();
    expect(Object.keys(env).filter(name => !['PATH', 'LANG', 'LC_ALL', 'TZ', 'HOME', 'TMPDIR', 'AGENT_BROWSER_SOCKET_DIR'].includes(name)
      // Variables the platform's sh/node set for every process.
      && !['PWD', 'SHLVL', '_', 'OLDPWD', ...(process.platform === 'darwin' ? ['__CF_USER_TEXT_ENCODING'] : [])].includes(name))).toEqual([]);
    expect(env.HOME!.startsWith(config.stateDir)).toBe(true);
    expect(env.AGENT_BROWSER_SOCKET_DIR).toBe(path.join(config.runtimeDir, 's'));
    expect(env.TMPDIR).toBe(path.join(config.runtimeDir, 't'));
    // No call ever names a session, namespace or any other per-call override.
    for (const call of backend.calls()) {
      expect(Object.keys(call.arguments).filter(key => !['url', 'selector', 'text', 'values', 'key', 'direction', 'path', 'interactive', 'compact', 'timeoutMs'].includes(key))).toEqual([]);
    }
  });

  it('runs a fresh card, observes after every step and hands back the latest observation', async () => {
    const { runner: started, backend } = await openBrowser();
    const report = await started.run('browser_run', fresh([{ op: 'open', url: `${A}/` }, { op: 'fill', ref: 'e2', text: 'Ada' }, { op: 'click', ref: 'e1' }]));
    expect(report.outcome).toBe('completed');
    expect(report.steps.map(step => [step.op, step.ok])).toEqual([['open', true], ['fill', true], ['click', true]]);
    expect(report.steps.every(step => OBSERVATION_ID.test(step.observationId!))).toBe(true);
    expect(report.latestObservation).toBe(report.steps[2]!.observationId);
    expect(report.observations[0]!.text).toContain(`url: ${A}/`);
    expect(report.observations[2]!.text).toContain('[checked=false, ref=e7]');
    expect(report.shots.map(shot => [shot.step, shot.width, shot.height])).toEqual([[0, 1, 1], [1, 1, 1], [2, 1, 1]]);
    expect(callNames(backend)).toContain('agent_browser_tab_list');
  });

  it('requires a fresh card to start with open, running nothing otherwise', async () => {
    const { runner: started, backend } = await openBrowser();
    const report = await started.run('browser_run', fresh([{ op: 'click', ref: 'e1' }]));
    expect(report).toMatchObject({ outcome: 'invalid_draft', latestObservation: null, observations: [] });
    expect(backend.calls()).toEqual([]);
  });

  it('fails a card based on an observation that is not the latest with stale_observation, running no step', async () => {
    const { runner: started, backend } = await openBrowser();
    const first = await started.run('browser_run', fresh([{ op: 'open', url: `${A}/` }]));
    const second = await started.run('browser_run', { basedOn: first.latestObservation, origins: [A], steps: [{ op: 'click', ref: 'e1' }] });
    expect(second.outcome).toBe('completed');
    const before = backend.calls().length;
    const stale = await started.run('browser_run', { basedOn: first.latestObservation, origins: [A], steps: [{ op: 'observe' }] });
    expect(stale).toEqual({ runId: expect.any(String), outcome: 'stale_observation', steps: [], latestObservation: second.latestObservation, observations: [], shots: [] });
    expect(backend.calls().length).toBe(before);
    const unknown = await started.run('browser_run', { basedOn: 'obs-0123456789abcdef', origins: [A], steps: [{ op: 'observe' }] });
    expect(unknown.outcome).toBe('stale_observation');
  });

  it('refuses origins that are not canonical https origins and open targets outside them, before any step', async () => {
    const { runner: started, backend } = await openBrowser();
    for (const draft of [
      fresh([{ op: 'open', url: `${A}/` }], ['https://A.example']),
      fresh([{ op: 'open', url: `${A}/` }], ['http://a.example']),
      fresh([{ op: 'open', url: `${A}/` }], [`${A}/path`]),
      fresh([{ op: 'open', url: `${EVIL}/` }]),
      fresh([{ op: 'open', url: 'http://a.example/' }]),
      fresh([{ op: 'open', url: `${A}/` }, { op: 'open', url: `${EVIL}/` }]),
    ]) {
      expect((await started.run('browser_run', draft)).outcome).toBe('invalid_draft');
    }
    expect(backend.calls()).toEqual([]);
  });

  it('stops with origin_not_allowed on a redirect, a navigation or a new tab outside the origins', async () => {
    for (const steps of [
      [{ op: 'open', url: `${A}/redirect` }],
      [{ op: 'open', url: `${A}/` }, { op: 'click', ref: 'e3' }, { op: 'observe' }],
      [{ op: 'open', url: `${A}/` }, { op: 'click', ref: 'e4' }, { op: 'observe' }],
    ]) {
      const { runner: started } = await openBrowser();
      const report = await started.run('browser_run', fresh(steps));
      expect(report.outcome).toBe('origin_not_allowed');
      expect(report.steps.at(-1)).toMatchObject({ ok: false, code: 'origin_not_allowed', index: steps.length > 1 ? 1 : 0 });
      expect(report.steps.at(-1)!.message).toContain(EVIL);
      // The page left the card's origins: nothing of it is observed and the next card must be fresh.
      expect(report.latestObservation).toBeNull();
      expect(report.observations.length).toBe(steps.length > 1 ? 1 : 0);
    }
  });

  it('checks a continuing card against the current page before its first step', async () => {
    const { runner: started, backend } = await openBrowser();
    const first = await started.run('browser_run', fresh([{ op: 'open', url: `${A}/` }]));
    const report = await started.run('browser_run', { basedOn: first.latestObservation, origins: ['https://b.example'], steps: [{ op: 'click', ref: 'e1' }] });
    expect(report.outcome).toBe('origin_not_allowed');
    expect(callNames(backend)).not.toContain('agent_browser_click');
  });

  it('uses only refs the model was shown, and never calls a tool with an unseen ref', async () => {
    const { runner: started, backend } = await openBrowser();
    const first = await started.run('browser_run', fresh([{ op: 'open', url: `${A}/` }]));
    const unseen = await started.run('browser_run', { basedOn: first.latestObservation, origins: [A], steps: [{ op: 'click', ref: 'e9' }] });
    expect(unseen.steps).toEqual([expect.objectContaining({ index: 0, op: 'click', ok: false, code: 'ref_unknown' })]);
    // A refused ref changes nothing: the latest observation stands.
    expect(unseen.latestObservation).toBe(first.latestObservation);
    // `fresh` makes earlier refs unusable, even ones the backend still knows.
    const reopened = await started.run('browser_run', fresh([{ op: 'open', url: `${A}/next` }, { op: 'click', ref: 'e1' }]));
    expect(reopened.outcome).toBe('ref_unknown');
    expect(callNames(backend).filter(name => name === 'agent_browser_click')).toEqual([]);
  });

  it('reports a shown ref the backend no longer resolves as ref_unknown and stops', async () => {
    const { runner: started } = await openBrowser();
    const first = await started.run('browser_run', fresh([{ op: 'open', url: `${A}/` }]));
    const report = await started.run('browser_run', {
      basedOn: first.latestObservation, origins: [A], steps: [{ op: 'click', ref: 'e1' }, { op: 'click', ref: 'e2' }, { op: 'observe' }],
    });
    expect(report.outcome).toBe('ref_unknown');
    expect(report.steps.map(step => [step.ok, step.code])).toEqual([[true, undefined], [false, 'ref_unknown']]);
    expect(report.steps[1]!.message).toBe('ref e2 is unknown or stale on this page');
    // The backend answered, so the page is known and observed.
    expect(report.latestObservation).toBe(report.steps[1]!.observationId);
  });

  it('bounds observation text per step and per run, and only refs inside the bound are usable', async () => {
    const { runner: started, backend } = await openBrowser();
    const report = await started.run('browser_run', fresh([{ op: 'open', url: `${A}/long` }, ...Array.from({ length: 5 }, () => ({ op: 'observe' }))]));
    expect(report.outcome).toBe('completed');
    const sizes = report.observations.map(observation => Buffer.byteLength(observation.text));
    expect(Math.max(...sizes)).toBeLessThanOrEqual(OBSERVATION_STEP_MAX_BYTES);
    expect(sizes.reduce((sum, size) => sum + size, 0)).toBeLessThanOrEqual(OBSERVATION_RUN_MAX_BYTES);
    expect(report.observations.every(observation => observation.truncated)).toBe(true);
    expect(report.observations.at(-1)!.text).toBe('');
    const hidden = await started.run('browser_run', { basedOn: report.latestObservation, origins: [A], steps: [{ op: 'click', ref: 'e99' }] });
    expect(hidden.outcome).toBe('ref_unknown');
    expect(callNames(backend)).not.toContain('agent_browser_click');
  });

  it('stops before the next step on abort', async () => {
    const { runner: started } = await openBrowser(browserScenario({ delayMs: { agent_browser_open: 600 } }));
    started.send({ type: 'run', runId: 'r1', action: 'browser_run', draft: fresh([{ op: 'open', url: `${A}/` }, { op: 'click', ref: 'e1' }]) });
    await new Promise(resolve => setTimeout(resolve, 150));
    started.send({ type: 'abort', runId: 'r1' });
    const message = await started.next();
    const report = (message as { report: RunReport }).report;
    expect(report.outcome).toBe('aborted');
    expect(report.steps.map(step => [step.op, step.ok, step.code])).toEqual([['open', true, undefined], ['click', false, 'aborted']]);
  });

  it('closes the browser session explicitly on close, then exits', async () => {
    const { runner: started, backend } = await openBrowser();
    await started.run('browser_run', fresh([{ op: 'open', url: `${A}/` }]));
    expect(await started.close()).toBe(0);
    const log = backend.log();
    expect(log.at(-2)?.message?.params?.name).toBe('agent_browser_close');
    expect(log.at(-1)?.kind).toBe('eof');
  });

  it('treats stdin EOF as the Host gone: aborts the running card and closes the browser session', async () => {
    const { runner: started, backend } = await openBrowser(browserScenario({ delayMs: { agent_browser_open: 400 } }));
    started.send({ type: 'run', runId: 'r1', action: 'browser_run', draft: fresh([{ op: 'open', url: `${A}/` }, { op: 'observe' }]) });
    await new Promise(resolve => setTimeout(resolve, 100));
    started.child.stdin.end();
    expect(await started.exited).toBe(0);
    expect(callNames(backend).at(-1)).toBe('agent_browser_close');
  });

  it('fails a step whose backend died with tool_failed and clears the latest observation', async () => {
    const { runner: started } = await openBrowser(browserScenario({ exitOn: 'agent_browser_click' }));
    const report = await started.run('browser_run', fresh([{ op: 'open', url: `${A}/` }, { op: 'click', ref: 'e1' }]));
    expect(report.outcome).toBe('tool_failed');
    expect(report.latestObservation).toBeNull();
    expect(await started.close()).toBe(0);
  });
});

describe.skipIf(process.platform === 'win32')('byok-effects-runner on agent-desktop', () => {
  const TREE = {
    role: 'window', name: 'Untitled', children: [
      { ref_id: '@SID:e1', role: 'button', name: 'Save' },
      { ref_id: '@SID:e2', role: 'textfield', name: 'Body "main"', states: ['focused'] },
    ],
  };
  const desktopScenario = (extra: Record<string, unknown> = {}) => ({ server: 'agent-desktop', version: '1.4.0', tree: TREE, focused: '@SID:e2', ...extra });
  async function openDesktop(scenario = desktopScenario()) {
    const backend = fakeBackend(scenario);
    const started = runner();
    expect(await started.open(desktopConfig(backend))).toEqual({ type: 'ready', backend: 'agent-desktop', backendVersion: '1.4.0' });
    return { runner: started, backend };
  }
  const draft = (basedOn: string, steps: unknown[]) => ({ basedOn, app: 'com.apple.TextEdit', steps });

  it('starts the server with a fixed session and requires a fresh card to observe first', async () => {
    const { runner: started, backend } = await openDesktop();
    expect(backend.log()[0]!.argv).toEqual(['mcp', '--session=byok-effects']);
    const first = await started.run('desktop_run', draft('fresh', [{ op: 'observe' }]));
    expect(first.outcome).toBe('completed');
    expect(first.latestObservation).toMatch(OBSERVATION_ID);
    const before = backend.calls().length;
    expect(await started.run('desktop_run', draft('fresh', [{ op: 'focus' }]))).toMatchObject({
      outcome: 'invalid_draft', latestObservation: first.latestObservation, observations: [],
    });
    expect(backend.calls()).toHaveLength(before);
  });

  it('starts the Windows server in headed mode for confirmed focus and type steps', async () => {
    const backend = fakeBackend(desktopScenario({
      headedTools: ['desktop_focus_window', 'desktop_type'],
    }));
    const session = await startDesktopSession(desktopConfig(backend), 'win32');
    if ('code' in session) throw new Error(session.message);
    try {
      const engine = new RunEngine(session);
      const report = await engine.run('confirmed', {
        basedOn: 'fresh', app: 'notepad.exe', steps: [{ op: 'observe' }, { op: 'focus' }, { op: 'type', text: 'hello' }],
      }, { aborted: () => false });
      expect(report.outcome).toBe('completed');
      expect(backend.log()[0]!.argv).toEqual(['mcp', '--session=byok-effects', '--headed']);
      expect(backend.calls().filter(call => ['desktop_focus_window', 'desktop_find', 'desktop_type'].includes(call.name))).toEqual([
        { name: 'desktop_focus_window', arguments: { app: 'notepad.exe' } },
        { name: 'desktop_find', arguments: { app: 'notepad.exe', states: ['focused=true'], first: true } },
        { name: 'desktop_type', arguments: { ref_id: expect.stringMatching(/^@s\w+f:e2$/), text: 'hello' } },
      ]);
    } finally {
      await session.close();
    }
  });

  it('carries a backend policy denial from the runner to the settled card without backend text', async () => {
    const backendText = 'raw backend text: blocked by policy';
    const { runner: started, backend } = await openDesktop(desktopScenario({ denied: ['desktop_focus_window'] }));
    const deniedDraft: Json = { basedOn: 'fresh', app: 'com.apple.TextEdit', steps: [
      { op: 'observe' }, { op: 'focus' }, { op: 'type', text: 'hello' },
    ] };
    const report = await started.run('desktop_run', deniedDraft);
    const failure = { index: 1, op: 'focus', code: 'device_denied' };
    expect(report.outcome).toBe('device_denied');
    expect(report.steps[1]).toMatchObject({ ...failure, ok: false });
    expect(callNames(backend)).toContain('desktop_focus_window');
    expect(callNames(backend)).not.toContain('desktop_type');

    const settled = settleOf('desktop_run', { kind: 'report', report }, new Map(), ['fresh']);
    if (!('result' in settled)) throw new Error(settled.error);
    expect(settled.result).toMatchObject({ outcome: 'device_denied', failedStep: failure });
    const card = cardItem({
      id: report.runId, turnId: 'turn', state: 'confirmed', expiresAt: 100, conclusion: 'succeeded',
      action: { action: 'desktop_run', draft: deniedDraft, summary: 'Focus and type' }, result: settled.result,
    }, new Set(), new Map());
    expect(card.run).toMatchObject({
      outcome: 'device_denied',
      steps: [{ index: 0, op: 'observe', ok: true }, { ...failure, ok: false }],
    });
    expect(await started.close()).toBe(0);
    const surfaced = JSON.stringify([report, settled, card, started.stderr]);
    expect(surfaced).not.toContain(backendText);
    expect(surfaced).not.toContain('POLICY_DENIED');
  });

  it('ends a run the operating system has not allowed as needs_permission, at the first observe, without backend text', async () => {
    const { runner: started, backend } = await openDesktop(desktopScenario({ noPermission: true }));
    const report = await started.run('desktop_run', { basedOn: 'fresh', app: 'Calculator', steps: [{ op: 'observe' }, { op: 'focus' }] });
    expect(report.outcome).toBe('needs_permission');
    expect(report.steps[0]).toMatchObject({ index: 0, op: 'observe', ok: false, code: 'needs_permission' });
    expect(callNames(backend)).not.toContain('desktop_focus_window');
    expect(await started.close()).toBe(0);
    expect(JSON.stringify([report, started.stderr])).not.toContain('Accessibility permission not granted');
  });

  it('acts on refs from the accessibility tree, types at the focused element and maps chords per platform', async () => {
    const { runner: started, backend } = await openDesktop();
    const first = await started.run('desktop_run', draft('fresh', [{ op: 'observe' }]));
    const text = first.observations[0]!.text;
    expect(text).toContain('app: com.apple.TextEdit window: "Untitled"');
    expect(text).toContain('- textfield "Body \\"main\\"" [focused, ref=@s0001x:e2]');
    const report = await started.run('desktop_run', draft(first.latestObservation!, [
      { op: 'focus' }, { op: 'click', ref: '@s0001x:e1' }, { op: 'type', text: 'hello' }, { op: 'press', chord: 'select_all' }, { op: 'scroll', direction: 'down' },
    ]));
    expect(report.outcome).toBe('completed');
    expect(report.shots.length).toBe(5);
    const calls = backend.calls().filter(call => call.name !== 'desktop_snapshot' && call.name !== 'desktop_screenshot');
    const modifier = process.platform === 'darwin' ? 'cmd' : 'ctrl';
    expect(calls).toEqual([
      { name: 'desktop_focus_window', arguments: { app: 'com.apple.TextEdit' } },
      { name: 'desktop_click', arguments: { ref_id: '@s0001x:e1' } },
      { name: 'desktop_find', arguments: { app: 'com.apple.TextEdit', states: ['focused=true'], first: true } },
      { name: 'desktop_type', arguments: { ref_id: expect.stringMatching(/^@s\w+f:e2$/), text: 'hello' } },
      { name: 'desktop_press', arguments: { combo: `${modifier}+a`, app: 'com.apple.TextEdit' } },
      { name: 'desktop_find', arguments: { app: 'com.apple.TextEdit', states: ['focused=true'], first: true } },
      { name: 'desktop_scroll', arguments: { ref_id: expect.stringMatching(/^@s\w+f:e2$/), direction: 'down' } },
    ]);
  });

  it('refuses unseen refs without a call and maps STALE_REF to ref_unknown', async () => {
    const { runner: started, backend } = await openDesktop(desktopScenario({ staleRefs: ['@SID:e1'] }));
    const first = await started.run('desktop_run', draft('fresh', [{ op: 'observe' }]));
    const unseen = await started.run('desktop_run', draft(first.latestObservation!, [{ op: 'click', ref: '@s0001x:e7' }]));
    expect(unseen.outcome).toBe('ref_unknown');
    expect(callNames(backend)).not.toContain('desktop_click');
    const stale = await started.run('desktop_run', draft(first.latestObservation!, [{ op: 'click', ref: '@s0001x:e1' }]));
    expect(stale.steps[0]).toMatchObject({ ok: false, code: 'ref_unknown', message: 'ref @s0001x:e1 is unknown or stale in this app' });
  });

  it('fails type when the app has no focused element, and reports a step without a screenshot', async () => {
    const { runner: started } = await openDesktop(desktopScenario({ focused: null, shot: false }));
    const report = await started.run('desktop_run', draft('fresh', [{ op: 'observe' }, { op: 'type', text: 'x' }]));
    expect(report.outcome).toBe('tool_failed');
    expect(report.shots).toEqual([]);
    expect(report.steps[1]!.message).toBe('type needs a focused element in com.apple.TextEdit, and there is none');
    expect(await started.close()).toBe(0);
  });

  it('maps a device refusal of the focus lookup, the action or the snapshot to device_denied, never the backend text', async () => {
    const lookup = await openDesktop(desktopScenario({ denied: ['desktop_find'] }));
    const first = await lookup.runner.run('desktop_run', draft('fresh', [{ op: 'observe' }]));
    const refused = await lookup.runner.run('desktop_run', draft(first.latestObservation!, [{ op: 'type', text: 'x' }, { op: 'press', chord: 'enter' }]));
    expect(refused.outcome).toBe('device_denied');
    expect(refused.steps).toEqual([expect.objectContaining({ index: 0, ok: false, code: 'device_denied', message: 'the device refused type in the app' })]);
    expect(callNames(lookup.backend)).not.toContain('desktop_type');
    expect(callNames(lookup.backend)).not.toContain('desktop_press');
    expect(JSON.stringify(refused)).not.toContain('raw backend text');

    const action = await openDesktop(desktopScenario({ denied: ['desktop_type'] }));
    const seen = await action.runner.run('desktop_run', draft('fresh', [{ op: 'observe' }]));
    const typed = await action.runner.run('desktop_run', draft(seen.latestObservation!, [{ op: 'type', text: 'x' }]));
    expect(typed.steps[0]).toMatchObject({ ok: false, code: 'device_denied', message: 'the device refused type in the app' });

    const snapshot = await openDesktop(desktopScenario({ denied: ['desktop_snapshot'] }));
    const observed = await snapshot.runner.run('desktop_run', draft('fresh', [{ op: 'observe' }]));
    expect(observed.outcome).toBe('device_denied');
    expect(observed.steps[0]).toMatchObject({ ok: false, code: 'device_denied', message: 'the device refused observing in the app' });
  });

  it('refuses an option-shaped app', async () => {
    const { runner: started, backend } = await openDesktop();
    expect((await started.run('desktop_run', { basedOn: 'fresh', app: '--headed', steps: [{ op: 'observe' }] })).outcome).toBe('invalid_draft');
    expect(backend.calls()).toEqual([]);
  });
});
