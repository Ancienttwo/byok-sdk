/**
 * One card's run inside a session (ADR-058 D2, D5): `basedOn`, ref provenance, the run budget, per-step checks and
 * observations. The engine is the same for both backends; a backend only translates steps.
 *
 * The session's latest observation lives here and is the authority for `basedOn`. Its refs are the ones the model was
 * shown in that observation's bounded text; a card may use those and the refs of its own earlier steps, nothing else.
 */
import { validateResultOutcome } from '@byok-sdk/protocol';
import { BASED_ON_FRESH, OBSERVATION_ID_MAX_LENGTH, RUN_BUDGET_MS, STEPS_MAX, type RunFailureCode, type RunReport, type StepLog } from '../protocol.ts';
import { normalizeShot } from './image/normalize.ts';
import { newObservationId, ObservationBudget, truncateUtf8, visibleRefs } from './observations.ts';
import { diagnostic, sleep, StepFailure, type EffectSession } from './session.ts';

const MESSAGE_MAX_BYTES = 512;

interface Latest { readonly id: string; readonly refs: ReadonlySet<string> }

export interface RunControl {
  /** True once the Host asked to stop; checked before every step. */
  readonly aborted: () => boolean;
  readonly now?: () => number;
}

/** An open session as the role's loop sees it, whatever its backend. */
export interface SessionRunner {
  readonly backend: string;
  readonly backendVersion: string;
  run(runId: string, draft: unknown, control: RunControl): Promise<RunReport>;
  close(): Promise<void>;
}

export class RunEngine<Draft extends { readonly basedOn: string; readonly steps: readonly Step[] }, Step extends { readonly op: string }> implements SessionRunner {
  #latest: Latest | null = null;
  readonly session: EffectSession<Draft, Step>;

  constructor(session: EffectSession<Draft, Step>) {
    this.session = session;
  }

  get backend(): string {
    return this.session.backend;
  }

  get backendVersion(): string {
    return this.session.backendVersion;
  }

  close(): Promise<void> {
    return this.session.close();
  }

  async run(runId: string, draft: unknown, control: RunControl): Promise<RunReport> {
    const now = control.now ?? Date.now;
    const steps: StepLog[] = [];
    const observations: { step: number; text: string; truncated: boolean }[] = [];
    const shots: { step: number; png: string; width: number; height: number }[] = [];
    const report = (outcome: RunReport['outcome']): RunReport =>
      ({ runId, outcome, steps, latestObservation: this.#latest?.id ?? null, observations, shots });
    const fail = (index: number, op: string, code: RunFailureCode, message: string, observationId?: string): RunReport => {
      steps.push({ index, op, ok: false, code, message: truncateUtf8(message, MESSAGE_MAX_BYTES).text, ...(observationId ? { observationId } : {}) });
      return report(code);
    };

    const basedOn = (draft as { basedOn?: unknown } | null)?.basedOn;
    if (typeof basedOn !== 'string' || basedOn.length > OBSERVATION_ID_MAX_LENGTH) return fail(0, 'draft', 'invalid_draft', 'basedOn is missing');
    const checked = validateResultOutcome({ contract: this.session.action, schema: this.session.schema([BASED_ON_FRESH, basedOn]) }, draft);
    if (!checked.ok) return fail(0, 'draft', 'invalid_draft', `the draft does not match the ${this.session.action} schema`);
    const card = checked.canonical as Draft;
    // The runner's own latest observation decides, not the Host's view: another thread's card may have moved the page.
    if (basedOn !== BASED_ON_FRESH && basedOn !== this.#latest?.id) return report('stale_observation');
    const first = card.steps[0]!;
    if (basedOn === BASED_ON_FRESH && first.op !== this.session.freshOp) {
      return fail(0, first.op, 'invalid_draft', `a fresh card starts with ${this.session.freshOp}`);
    }
    const problem = this.session.validate(card);
    if (problem !== undefined) return fail(problem.index, card.steps[problem.index]?.op ?? 'draft', 'invalid_draft', problem.message);

    // `fresh` makes every earlier ref unusable; otherwise the card may use what its basedOn observation showed.
    const allowed = new Set(basedOn === BASED_ON_FRESH ? [] : this.#latest!.refs);
    const budget = new ObservationBudget();
    const started = now();
    for (const [index, step] of card.steps.slice(0, STEPS_MAX).entries()) {
      if (control.aborted()) return fail(index, step.op, 'aborted', 'stopped before this step');
      if (now() - started >= RUN_BUDGET_MS) return fail(index, step.op, 'run_budget', 'the run budget ran out before this step');
      const ref = this.session.refOf(step);
      if (ref !== undefined && !allowed.has(ref)) {
        return fail(index, step.op, 'ref_unknown', `ref ${ref} was not shown by the basedOn observation or an earlier step`);
      }
      if (index === 0 && step.op !== this.session.freshOp) {
        try {
          await this.session.precheck(card);
        } catch (error) {
          return this.#stop(error, index, step.op, fail);
        }
      }

      let failure: StepFailure | undefined;
      try {
        if (step.op === 'wait') await sleep((step as unknown as { ms: number }).ms);
        else await this.session.execute(step, card);
      } catch (error) {
        if (!(error instanceof StepFailure) || !error.stateKnown) return this.#stop(error, index, step.op, fail);
        failure = error;
      }
      let observationId: string;
      try {
        await this.session.postcheck(card);
        const bounded = budget.take(await this.session.observe(card));
        observationId = newObservationId();
        const refs = visibleRefs(bounded.text);
        for (const shown of refs) allowed.add(shown);
        this.#latest = { id: observationId, refs };
        observations.push({ step: index, text: bounded.text, truncated: bounded.truncated });
      } catch (error) {
        // A step that failed and left the page elsewhere (a failed open shows Chrome's error page) reports its own failure.
        return this.#stop(failure ?? error, index, step.op, fail);
      }
      await this.#shot(card, index, shots);
      if (failure !== undefined) return fail(index, step.op, failure.code, failure.message, observationId);
      steps.push({ index, op: step.op, ok: true, observationId });
    }
    return report('completed');
  }

  /** A failure after which the session's state is unknown: no observation, and the next card must be `fresh`. */
  #stop(error: unknown, index: number, op: string, fail: (index: number, op: string, code: RunFailureCode, message: string) => RunReport): RunReport {
    this.#latest = null;
    if (error instanceof StepFailure) return fail(index, op, error.code, error.message);
    diagnostic(`step ${index} failed unexpectedly: ${(error as Error).message}`);
    return fail(index, op, 'tool_failed', `${op} failed in the runner`);
  }

  async #shot(card: Draft, index: number, shots: { step: number; png: string; width: number; height: number }[]): Promise<void> {
    try {
      const raw = await this.session.screenshot(card);
      const shot = raw === undefined ? undefined : normalizeShot(raw.bytes, raw.mimeType);
      if (shot !== undefined) shots.push({ step: index, png: Buffer.from(shot.png).toString('base64'), width: shot.width, height: shot.height });
    } catch {
      // A step without a screenshot is reported as such (ADR-058 D8); the observation text stands.
    }
  }
}
