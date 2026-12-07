import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { desktopRef, validateDesktopDraft } from '../draft.ts';
import { desktopRunDraft, RUN_BUDGET_MS, type BrowserSessionConfig, type DesktopRunDraft, type DesktopStep } from '../protocol.ts';
import type { McpToolResult } from './mcp-client.ts';
import { BROWSER_TOOLS, startBrowserSession } from './browser.ts';
import { truncateUtf8, visibleRefs } from './observations.ts';
import { RunEngine } from './run.ts';
import { StepFailure, type EffectSession } from './session.ts';

interface RecordedCall { readonly name: string; readonly args: Readonly<Record<string, unknown>>; readonly timeoutMs: number }
type ToolHandler = (call: RecordedCall) => Promise<McpToolResult> | McpToolResult;
let browserHandler: ToolHandler | undefined;
const browserCalls: RecordedCall[] = [];

vi.mock('./mcp-client.ts', async importOriginal => {
  const actual = await importOriginal<typeof import('./mcp-client.ts')>();
  class StubMcpStdioClient {
    async initialize() {
      return { serverInfo: { name: 'agent-browser', version: '0.45.0' }, tools: Object.values(BROWSER_TOOLS).map(name => ({ name })) };
    }
    async callTool(name: string, args: Readonly<Record<string, unknown>>, timeoutMs: number): Promise<McpToolResult> {
      const call = { name, args, timeoutMs };
      browserCalls.push(call);
      if (!browserHandler) throw new Error(`unexpected MCP tool call: ${name}`);
      return browserHandler(call);
    }
    async close() {}
  }
  return { ...actual, McpStdioClient: StubMcpStdioClient };
});

/** A backend that answers at once and records what it ran; the tree shows one ref. */
function stubSession(onExecute: (step: DesktopStep) => void = () => {}): EffectSession<DesktopRunDraft, DesktopStep> & { executed: string[] } {
  const executed: string[] = [];
  return {
    executed,
    action: 'desktop_run', backend: 'agent-desktop', backendVersion: '1.4.0',
    schema: desktopRunDraft,
    validate: validateDesktopDraft,
    refOf: desktopRef,
    precheck: async () => {},
    execute: async step => { executed.push(step.op); onExecute(step); },
    postcheck: async () => {},
    observe: async () => '- button "Save" [ref=@s1abc:e1]',
    screenshot: async () => undefined,
    close: async () => {},
  };
}
const draft = (steps: DesktopStep[], basedOn = 'fresh') => ({ basedOn, app: 'notepad.exe', steps });

describe('RunEngine', () => {
  it('stops with run_budget once the run is over its budget, before the next step', async () => {
    let clock = 0;
    const session = stubSession(() => { clock += RUN_BUDGET_MS; });
    const report = await new RunEngine(session).run('r', draft([{ op: 'observe' }, { op: 'focus' }, { op: 'observe' }]), { aborted: () => false, now: () => clock });
    expect(report.outcome).toBe('run_budget');
    expect(session.executed).toEqual(['observe']);
    expect(report.steps.map(step => step.code)).toEqual([undefined, 'run_budget']);
  });

  it('clears the latest observation when a step leaves the state unknown', async () => {
    const session = stubSession(step => { if (step.op === 'focus') throw new StepFailure('tool_failed', 'focus did not answer in time', false); });
    const engine = new RunEngine(session);
    const first = await engine.run('r1', draft([{ op: 'observe' }]), { aborted: () => false });
    expect(first.latestObservation).toMatch(/^obs-/);
    const second = await engine.run('r2', draft([{ op: 'focus' }], first.latestObservation!), { aborted: () => false });
    expect(second).toMatchObject({ outcome: 'tool_failed', latestObservation: null, observations: [] });
    // With no latest observation only `fresh` is accepted.
    expect((await engine.run('r3', draft([{ op: 'focus' }], first.latestObservation!), { aborted: () => false })).outcome).toBe('stale_observation');
  });

  it('refuses a draft outside the closed schema', async () => {
    const engine = new RunEngine(stubSession());
    for (const bad of [
      { basedOn: 'fresh', app: 'notepad.exe', steps: [{ op: 'launch', command: 'calc' }] },
      { basedOn: 'fresh', app: 'notepad.exe', steps: [{ op: 'observe' }], session: 'other' },
      { basedOn: 'fresh', app: 'notepad.exe', steps: Array.from({ length: 13 }, () => ({ op: 'observe' })) },
      { basedOn: 'fresh', app: 'notepad.exe', origins: ['https://a.example'], steps: [{ op: 'observe' }] },
      { basedOn: 7, app: 'notepad.exe', steps: [{ op: 'observe' }] },
    ]) {
      expect((await engine.run('r', bad, { aborted: () => false })).outcome).toBe('invalid_draft');
    }
  });
});

describe('observations', () => {
  it('truncates on a code point boundary', () => {
    expect(truncateUtf8('aé€😀', 4)).toEqual({ text: 'aé', truncated: true });
    expect(truncateUtf8('aé€😀', 6)).toEqual({ text: 'aé€', truncated: true });
    expect(truncateUtf8('abc', 3)).toEqual({ text: 'abc', truncated: false });
  });

  it('reads only whole refs inside an attribute list', () => {
    expect([...visibleRefs('- a [ref=e1]\n- b [checked=false, ref=e2]\n- c [ref=e3, nth=1]\n- cut [ref=e1')]).toEqual(['e1', 'e2', 'e3']);
    expect([...visibleRefs('- d [focused, ref=@s0001x:e12]')]).toEqual(['@s0001x:e12']);
  });
});

describe('BrowserSession (Windows agent-browser 0.45.0 result shapes)', () => {
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const tempDirs: string[] = [];

  afterEach(() => {
    browserHandler = undefined;
    browserCalls.length = 0;
    for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  async function openWindowsSession(handler: ToolHandler) {
    browserHandler = handler;
    browserCalls.length = 0;
    const root = mkdtempSync(path.join(tmpdir(), 'byok-win-browser-'));
    tempDirs.push(root);
    const stateDir = path.join(root, 'run');
    mkdirSync(stateDir, { recursive: true });
    const config: BrowserSessionConfig = {
      backend: 'agent-browser',
      executable: 'C:\\tools\\agent-browser-win32-x64.exe',
      chromeExecutable: 'C:\\tools\\chrome.exe',
      session: 'b0123456789abcdef',
      profileDir: path.join(root, 'profile'),
      stateDir,
      runtimeDir: path.join(stateDir, 'rt'),
    };
    const started = await startBrowserSession(config, 'win32');
    if ('code' in started) throw new Error(`startBrowserSession refused: ${started.code}: ${started.message}`);
    return new RunEngine(started);
  }

  const okResult = (data: Record<string, unknown>, extraContent: McpToolResult['content'] = []): McpToolResult => ({
    content: [{ type: 'text', text: 'ok' }, ...extraContent],
    structuredContent: { exitCode: 0, stderr: '', response: { success: true, error: null, data } },
    isError: false,
  });

  it('launches Chrome via get_url with a launch timeout before the first open, avoiding cold-start ERR_ABORTED and reusing the launched browser', async () => {
    let launched = false;
    let currentUrl = 'about:blank';
    const engine = await openWindowsSession(({ name, args }) => {
      switch (name) {
        case BROWSER_TOOLS.getUrl:
          launched = true;
          return okResult({ url: currentUrl });
        case BROWSER_TOOLS.open:
          if (!launched) {
            launched = true;
            return {
              content: [{ type: 'text', text: 'Navigation failed: net::ERR_ABORTED' }],
              structuredContent: {
                exitCode: 1, stderr: '',
                response: { data: { lifecycle: { launched: true } }, error: 'Navigation failed: net::ERR_ABORTED', success: false },
              },
              isError: true,
            };
          }
          currentUrl = `${String(args.url).replace(/\/$/, '')}/`;
          return okResult({ url: currentUrl, title: 'Example Domain' });
        case BROWSER_TOOLS.tabList:
          return okResult({ tabs: [{ tabId: 't1', url: currentUrl, title: 'Example Domain', active: true }] });
        case BROWSER_TOOLS.snapshot:
          return okResult({ origin: currentUrl, snapshot: '- link "Learn more" [ref=e1]' });
        case BROWSER_TOOLS.screenshot:
          return okResult({ path: args.path }, [{ type: 'image', data: PNG, mimeType: 'image/png' }]);
        default:
          return okResult({});
      }
    });

    const first = await engine.run('r1', {
      basedOn: 'fresh', origins: ['https://example.com'], steps: [{ op: 'open', url: 'https://example.com' }],
    }, { aborted: () => false });
    expect(first.outcome).toBe('completed');
    expect(first.observations[0]!.text).toContain('url: https://example.com/');
    expect(first.shots).toHaveLength(1);

    // Cold launch runs get_url first with a launch budget (>30 s Chrome startup + daemon spawn), then open (>30 s CLI socket read).
    expect(browserCalls[0]!.name).toBe(BROWSER_TOOLS.getUrl);
    expect(Number(browserCalls[0]!.args.timeoutMs)).toBeGreaterThanOrEqual(60_000);
    expect(browserCalls[0]!.timeoutMs).toBeGreaterThan(Number(browserCalls[0]!.args.timeoutMs));
    expect(browserCalls[1]!.name).toBe(BROWSER_TOOLS.open);
    expect(Number(browserCalls[1]!.args.timeoutMs)).toBeGreaterThanOrEqual(35_000);
    expect(browserCalls[1]!.timeoutMs).toBeGreaterThan(Number(browserCalls[1]!.args.timeoutMs));

    // Once launched, a later fresh open goes straight to agent_browser_open without another launch probe.
    const beforeSecond = browserCalls.length;
    const second = await engine.run('r2', {
      basedOn: 'fresh', origins: ['https://example.com'], steps: [{ op: 'open', url: 'https://example.com' }],
    }, { aborted: () => false });
    expect(second.outcome).toBe('completed');
    expect(browserCalls[beforeSecond]!.name).toBe(BROWSER_TOOLS.open);
  });

  it.each([
    ['CLI timeout killed while daemon finishes in the background', {
      content: [{ type: 'text', text: 'agent-browser command timed out after 35000ms' }],
      structuredContent: { exitCode: null, response: null, stderr: 'agent-browser command timed out after 35000ms', stdout: '' },
      isError: true,
    } satisfies McpToolResult],
    ['CLI lost daemon reply (outcome_unknown)', {
      content: [{ type: 'text', text: 'Failed to read: timed out (the command reached the daemon but no response came back)' }],
      structuredContent: {
        exitCode: 1, stderr: '',
        response: { success: false, error: 'Failed to read: timed out', code: 'outcome_unknown' },
      },
      isError: true,
    } satisfies McpToolResult],
  ])('treats %s as unknown state without observing or screenshotting the still-running page', async (_label, openError) => {
    // Even if the detached daemon finished loading example.com after the CLI timed out, the runner must not run
    // postcheck/observe/screenshot on top of an unanswered command and contradict the failed step.
    let currentUrl = 'about:blank';
    const engine = await openWindowsSession(({ name, args }) => {
      switch (name) {
        case BROWSER_TOOLS.getUrl:
          return okResult({ url: currentUrl });
        case BROWSER_TOOLS.open:
          currentUrl = 'https://example.com/';
          return openError;
        case BROWSER_TOOLS.tabList:
          return okResult({ tabs: [{ tabId: 't1', url: currentUrl, title: 'Example Domain', active: true }] });
        case BROWSER_TOOLS.snapshot:
          return okResult({ origin: currentUrl, snapshot: '- link "Learn more" [ref=e1]' });
        case BROWSER_TOOLS.screenshot:
          return okResult({ path: args.path }, [{ type: 'image', data: PNG, mimeType: 'image/png' }]);
        default:
          return okResult({});
      }
    });

    const report = await engine.run('r-timeout', {
      basedOn: 'fresh', origins: ['https://example.com'], steps: [{ op: 'open', url: 'https://example.com' }],
    }, { aborted: () => false });
    expect(report.outcome).toBe('tool_failed');
    expect(report.steps).toEqual([{ index: 0, op: 'open', ok: false, code: 'tool_failed', message: 'open did not answer in time' }]);
    expect(report.latestObservation).toBeNull();
    expect(report.observations).toEqual([]);
    expect(report.shots).toEqual([]);
    expect(browserCalls.map(call => call.name)).not.toContain(BROWSER_TOOLS.tabList);
    expect(browserCalls.map(call => call.name)).not.toContain(BROWSER_TOOLS.snapshot);
    expect(browserCalls.map(call => call.name)).not.toContain(BROWSER_TOOLS.screenshot);
  });

  it('keeps state known when the daemon returns a settled action failure on an allowed page', async () => {
    let currentUrl = 'about:blank';
    const engine = await openWindowsSession(({ name, args }) => {
      switch (name) {
        case BROWSER_TOOLS.getUrl:
          return okResult({ url: currentUrl });
        case BROWSER_TOOLS.open:
          currentUrl = 'https://example.com/';
          return okResult({ url: currentUrl, title: 'Example Domain' });
        case BROWSER_TOOLS.click:
          return {
            content: [{ type: 'text', text: 'Element is not visible' }],
            structuredContent: { exitCode: 1, stderr: '', response: { success: false, error: 'Element is not visible' } },
            isError: true,
          };
        case BROWSER_TOOLS.tabList:
          return okResult({ tabs: [{ tabId: 't1', url: currentUrl, title: 'Example Domain', active: true }] });
        case BROWSER_TOOLS.snapshot:
          return okResult({ origin: currentUrl, snapshot: '- link "Learn more" [ref=e1]' });
        case BROWSER_TOOLS.screenshot:
          return okResult({ path: args.path }, [{ type: 'image', data: PNG, mimeType: 'image/png' }]);
        default:
          return okResult({});
      }
    });

    const report = await engine.run('r-known', {
      basedOn: 'fresh', origins: ['https://example.com'],
      steps: [{ op: 'open', url: 'https://example.com' }, { op: 'click', ref: 'e1' }],
    }, { aborted: () => false });
    expect(report.outcome).toBe('tool_failed');
    expect(report.steps[1]).toMatchObject({ index: 1, op: 'click', ok: false, code: 'tool_failed', message: 'click failed in the browser' });
    expect(report.latestObservation).toMatch(/^obs-/);
    expect(report.observations).toHaveLength(2);
    expect(report.shots).toHaveLength(2);
  });
});
