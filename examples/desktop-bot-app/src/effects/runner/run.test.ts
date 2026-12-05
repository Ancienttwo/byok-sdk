import { describe, expect, it } from 'vitest';
import { desktopRunDraft, RUN_BUDGET_MS, type DesktopRunDraft, type DesktopStep } from '../protocol.ts';
import { truncateUtf8, visibleRefs } from './observations.ts';
import { RunEngine } from './run.ts';
import { StepFailure, type EffectSession } from './session.ts';

/** A backend that answers at once and records what it ran; the tree shows one ref. */
function stubSession(onExecute: (step: DesktopStep) => void = () => {}): EffectSession<DesktopRunDraft, DesktopStep> & { executed: string[] } {
  const executed: string[] = [];
  return {
    executed,
    action: 'desktop_run', backend: 'agent-desktop', backendVersion: '1.4.0', freshOp: 'observe',
    schema: desktopRunDraft,
    validate: () => undefined,
    refOf: step => (step.op === 'click' ? step.ref : undefined),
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
