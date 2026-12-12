import { mainThreadId } from '@byok-sdk/bot-collaboration/rules';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildReportEnvelope, composeReportPayload, REPORT_LAYOUT_SCHEMA_VERSION, REPORT_LIMITS, REPORT_SPEC_RULES, reportBlockStatus, reportEnvelopeFits,
  retryReportBlock, utf8Bytes,
  type ReportBlockAttempt, type ReportBlockSpec, type ReportEvidenceNumber, type ReportLayoutError, type ReportLayoutSpec, type ReportPatchOp,
} from '@byok-sdk/protocol/report-layout';
import {
  EVIDENCE, INVALID_CASES, INVALID_PATCH_CASES, NO_READY_ATTEMPTS, PATCH_SCENARIO, RETRY_SCENARIO, SUBJECT_CODES, VALID_SPEC,
} from '@byok-sdk/protocol/report-layout/testing';
import { BridgeError } from '../../bridge/protocol.ts';
import { ADDED, GOLDEN, LIVE_UPDATES } from '../../widgets/fixtures.ts';
import { WIDGET_LIMITS } from '../../widgets/limits.ts';
import { FINANCE_PROPS, type ModelArgs } from '../../widgets/spec.ts';
import type { FinanceItem, ReportToolOutcome } from '../../widgets/types.ts';
import { HostStore, StoreFormatError } from '../store/store.ts';
import type { WidgetCaller } from '../store/types.ts';
import { copyDigest, credentialTerms, defaultReportExtensions, financeEvidence, hostStoreOutlet, widgetBlockRegistry } from './defaults.ts';
import { BLOCK_REF_RULES, type BlockRefRule, type ReportBlockOutcome, type ReportExtensions } from './extensions.ts';
import { composeReport, fieldPointer, patchReport, readReport, ReportService } from './service.ts';

const WRITER = { id: 'writer', name: 'Writer', role: 'Writes drafts', persona: 'Short answers.', model: 'pi' };
const CRITIC = { ...WRITER, id: 'critic', name: 'Critic' };

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function openStore(): Promise<{ store: HostStore; file: string; close: () => void }> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'byok-report-'));
  const file = path.join(root, 'store.sqlite');
  const store = HostStore.open(file);
  let open = true;
  const close = () => { if (open) store.close(); open = false; };
  cleanups.push(() => rm(root, { recursive: true, force: true }), close);
  store.saveBot(WRITER, () => {});
  store.saveBot(CRITIC, () => {});
  return { store, file, close };
}

const turn = (id: string, botId = WRITER.id, threadId = mainThreadId(botId)): WidgetCaller => ({
  activeTurn: () => ({ id, botId, source: 'answer', threadId }), inputRoot: () => { throw new Error('Only a user Turn looks up its input'); },
});
const ended: WidgetCaller = { activeTurn: () => undefined, inputRoot: () => undefined };

const failureOf = <T>(outcome: ReportToolOutcome<T>) => {
  if (outcome.ok) throw new Error(`Expected a refusal, got ${JSON.stringify(outcome.value)}`);
  return outcome.failure;
};

/** The Host's refusal for an L1 validation error (ADR-056 D3, ADR-053 D6 body). */
function hostFailure(error: ReportLayoutError) {
  if (error.code === 'REPORT_SPEC_INVALID' && error.rule === 'schema') {
    const issues = error.issues.map(({ pointer, problem, expected }) => ({
      pointer, keyword: problem, message: expected === undefined ? expect.any(String) : expect.stringContaining(`; expected ${expected}`),
    }));
    return { error: error.code, reason: 'schema', issues, truncated: false };
  }
  const keyword = error.code === 'REPORT_SPEC_INVALID' ? error.rule : 'unsupported_number';
  const message = error.code === 'REPORT_SPEC_INVALID' ? expect.any(String) : expect.stringContaining(error.token);
  return { error: error.code, reason: keyword, issues: [{ pointer: fieldPointer(error.field), keyword, message }], truncated: false };
}

// ---------------------------------------------------------------------------------------------------------------------
// A test registry over L1's golden fixtures: each block resolves to a fixed first attempt, and a retry reruns as asked.

const GOLDEN_KINDS = new Set(['statement_chart', 'metric_compare', 'price_chart']);
const pinned = (attempt: ReportBlockAttempt): ReportBlockOutcome =>
  attempt.status === 'ready' ? { attempt, copy: { pinned: attempt.snapshot.ref } } : { attempt };

interface GoldenOptions {
  readonly attempts?: Readonly<Record<string, ReportBlockAttempt>>;
  readonly evidence?: Readonly<Record<string, readonly ReportEvidenceNumber[]>>;
  readonly forbidden?: readonly string[];
  readonly rerun?: (block: ReportBlockSpec, attemptId: string) => ReportBlockOutcome | null | Promise<ReportBlockOutcome | null>;
}

function goldenExtensions(store: HostStore, options: GoldenOptions = {}): ReportExtensions {
  const attempts: Readonly<Record<string, ReportBlockAttempt>> = options.attempts ?? RETRY_SCENARIO.firstAttempts;
  return {
    registry: {
      kindClass: kind => GOLDEN_KINDS.has(kind) ? 'host_bound' : kind === 'progress' ? 'model_filled' : undefined,
      sourceOf: block => block.blockId,
      resolve: block => {
        const attempt = attempts[block.blockId];
        return attempt ? { ok: true, value: { source: block.blockId, ...pinned(attempt) } } : { ok: false, rule: 'block_ref_not_found' };
      },
      rerun: async (block, attemptId) => (await options.rerun?.(block, attemptId)) ?? null,
    },
    evidence: { evidence: blockId => (options.evidence ?? EVIDENCE)[blockId] ?? null, subjects: () => SUBJECT_CODES },
    terms: { forbiddenTerm: text => options.forbidden?.find(term => text.includes(term)) ?? null },
    outlet: hostStoreOutlet(store),
  };
}

describe('compose_report over the L1 golden fixtures', () => {
  it.each(INVALID_CASES)('refuses $name with the ADR-053 D6 body and writes nothing', async testCase => {
    const { store } = await openStore();
    const extensions = goldenExtensions(store, { ...testCase.evidence && { evidence: testCase.evidence }, ...testCase.forbidden && { forbidden: testCase.forbidden } });
    const outcome = composeReport(testCase.build(VALID_SPEC), turn('t1'), extensions);
    expect(outcome).toEqual({ ok: false, failure: hostFailure(testCase.expected) });
    expect(store.reports(WRITER.id)).toEqual([]);
  });

  it('tells the model what each L1 spec rule asks for, one message per rule', async () => {
    const { store } = await openStore();
    const messages = new Map<string, string>();
    for (const testCase of INVALID_CASES) {
      if (testCase.expected.code !== 'REPORT_SPEC_INVALID') continue;
      const extensions = goldenExtensions(store, { ...testCase.evidence && { evidence: testCase.evidence }, ...testCase.forbidden && { forbidden: testCase.forbidden } });
      const [issue] = failureOf(composeReport(testCase.build(VALID_SPEC), turn('t1'), extensions)).issues;
      messages.set(testCase.expected.rule, issue!.message);
    }
    expect([...messages.keys()].sort()).toEqual([...REPORT_SPEC_RULES].sort());
    expect(new Set(messages.values()).size).toBe(messages.size);
    expect(messages.get('root_not_report_root')).toBe('root must be the id of the one report_root element');
    expect(messages.get('depth')).toBe('The report may nest at most 4 levels, counting the report_root');
    for (const message of messages.values()) expect(message).not.toMatch(/breaks the/);
  });

  it('lists every field that the schema refuses, with what is wrong and what the schema takes', async () => {
    const { store } = await openStore();
    const spec = structuredClone(VALID_SPEC) as unknown as { elements: { props: Record<string, unknown>; [key: string]: unknown }[] };
    spec.elements[5]!.citations = spec.elements[5]!.props.citations;
    delete spec.elements[5]!.props.citations;
    spec.elements[0]!.props.title = 7;
    expect(failureOf(composeReport(spec, turn('t1'), goldenExtensions(store)))).toEqual({
      error: 'REPORT_SPEC_INVALID', reason: 'schema', truncated: false, issues: [
        { pointer: '/elements/0/props/title', keyword: 'type', message: 'This field has the wrong type; expected string' },
        { pointer: '/elements/5/props/citations', keyword: 'missing', message: 'This required field is missing; expected array' },
        { pointer: '/elements/5/citations', keyword: 'unknown', message: 'This object has no such field in the schema' },
      ],
    });
  });

  it('caps the schema issues at the tool failure limit and marks the rest truncated', async () => {
    const { store } = await openStore();
    const spec = structuredClone(VALID_SPEC) as unknown as { elements: { props: Record<string, unknown> }[] };
    for (let i = 0; i <= WIDGET_LIMITS.issues; i += 1) spec.elements[1]!.props[`extra_${i}`] = i;
    const failure = failureOf(composeReport(spec, turn('t1'), goldenExtensions(store)));
    expect(failure).toMatchObject({ error: 'REPORT_SPEC_INVALID', reason: 'schema', truncated: true });
    expect(failure.issues).toHaveLength(WIDGET_LIMITS.issues);
  });

  it('covers every L1 spec rule and every Host block rule with its own case', () => {
    const l1 = new Set(INVALID_CASES.flatMap(({ expected }) => expected.code === 'REPORT_SPEC_INVALID' ? [expected.rule] : []));
    expect(REPORT_SPEC_RULES.filter(rule => !l1.has(rule))).toEqual([]);
    // The block rules are covered one by one in "the default block registry" below.
    expect(BLOCK_REF_RULES).toHaveLength(8);
  });

  it('accepts the valid spec, stores the spec and the first attempts, and pins a copy per ready attempt', async () => {
    const { store } = await openStore();
    expect(composeReport(VALID_SPEC, turn('t1'), goldenExtensions(store))).toEqual({ ok: true, value: { id: 'r1', rev: 1 } });
    const [stored] = store.reports(WRITER.id);
    expect(stored).toMatchObject({ id: 'r1', botId: WRITER.id, turnId: 't1', rev: 1, subjects: [...SUBJECT_CODES] });
    expect(stored!.payload).toEqual({
      schemaVersion: REPORT_LAYOUT_SCHEMA_VERSION, reportId: 'r1', spec: VALID_SPEC,
      blocks: VALID_SPEC.blocks.map(({ blockId }) => ({ blockId, attempts: [RETRY_SCENARIO.firstAttempts[blockId as 'b_revenue' | 'b_margin']] })),
    });
    // L1 payloads carry no block data: the copy lives beside it, under the attempt's snapshot ref.
    expect(JSON.stringify(stored!.payload)).not.toContain('pinned');
    expect(stored!.items).toEqual([{ ref: RETRY_SCENARIO.firstAttempts.b_revenue.snapshot.ref, item: { pinned: RETRY_SCENARIO.firstAttempts.b_revenue.snapshot.ref } }]);
  });

  it('refuses a report with no ready block as REPORT_NO_READY_BLOCK and spends no id', async () => {
    const { store } = await openStore();
    const failure = failureOf(composeReport(VALID_SPEC, turn('t1'), goldenExtensions(store, { attempts: NO_READY_ATTEMPTS })));
    expect(failure).toMatchObject({ error: 'REPORT_NO_READY_BLOCK', issues: [{ pointer: '/blocks' }] });
    expect(store.reports(WRITER.id)).toEqual([]);
    expect(composeReport(VALID_SPEC, turn('t1'), goldenExtensions(store))).toEqual({ ok: true, value: { id: 'r1', rev: 1 } });
  });

  it('answers WIDGET_TASK_INACTIVE before anything else, and again when K8 ends the Turn before the write', async () => {
    const { store } = await openStore();
    const extensions = goldenExtensions(store);
    expect(failureOf(composeReport({ not: 'a spec' }, ended, extensions)).error).toBe('WIDGET_TASK_INACTIVE');
    let calls = 0;
    const late: WidgetCaller = { ...turn('t1'), activeTurn: () => calls++ === 0 ? { id: 't1', botId: WRITER.id, source: 'answer', threadId: mainThreadId(WRITER.id) } : undefined };
    expect(failureOf(composeReport(VALID_SPEC, late, extensions)).error).toBe('WIDGET_TASK_INACTIVE');
    expect(store.reports(WRITER.id)).toEqual([]);
  });

  it('allows one report per Turn: REPORT_TURN_LIMIT', async () => {
    const { store } = await openStore();
    const extensions = goldenExtensions(store);
    expect(WIDGET_LIMITS.reportsPerTurn).toBe(1);
    expect(composeReport(VALID_SPEC, turn('t1'), extensions)).toEqual({ ok: true, value: { id: 'r1', rev: 1 } });
    expect(composeReport(VALID_SPEC, turn('t1'), extensions)).toEqual({ ok: false, failure: {
      error: 'REPORT_TURN_LIMIT', reason: 'reports-per-turn', issues: [{ pointer: '', keyword: 'reports-per-turn', message: expect.any(String) }], truncated: false,
    } });
    expect(composeReport(VALID_SPEC, turn('t2'), extensions)).toEqual({ ok: true, value: { id: 'r2', rev: 1 } });
    expect(store.reports(WRITER.id).map(({ id, turnId }) => [id, turnId])).toEqual([['r1', 't1'], ['r2', 't2']]);
  });

  it('keeps a model-filled kind out of the blocks, before any number is judged', async () => {
    const { store } = await openStore();
    const spec = structuredClone(VALID_SPEC);
    spec.blocks[1] = { ...spec.blocks[1]!, kind: 'progress' };
    expect(failureOf(composeReport(spec, turn('t1'), goldenExtensions(store, { evidence: {} })))).toMatchObject({
      error: 'REPORT_SPEC_INVALID', reason: 'block_ref_model_filled', issues: [{ pointer: '/blocks/1/kind' }],
    });
  });
});

// ---------------------------------------------------------------------------------------------------------------------

describe('single-block retry (RETRY_SCENARIO)', () => {
  async function composed(options: GoldenOptions = {}) {
    const { store } = await openStore();
    const extensions = goldenExtensions(store, options);
    expect(composeReport(VALID_SPEC, turn('t1'), extensions)).toEqual({ ok: true, value: { id: 'r1', rev: 1 } });
    const changed = vi.fn();
    const service = new ReportService({ store, extensions, changed });
    const retry = (blockId: string) => service.retryBlock({ botId: WRITER.id, itemKey: 'r1', blockId });
    const stored = () => store.report(WRITER.id, 'r1')!;
    return { store, service, retry, stored, changed };
  }
  const retried = (_block: ReportBlockSpec, attemptId: string): ReportBlockOutcome => pinned({ ...RETRY_SCENARIO.retry.attempt, attemptId });

  it('retries only the failed block: the layout and the ready block stay byte-identical', async () => {
    const rerun = vi.fn(retried);
    const { retry, stored, changed, store, service } = await composed({ rerun });
    const before = stored();
    const envelopeBefore = await buildReportEnvelope(before.payload, before.subjects);
    expect(before.payload.blocks.map(reportBlockStatus)).toEqual(['ready', 'failed']);
    expect(envelopeBefore).toMatchObject({ status: RETRY_SCENARIO.expectedBefore.status, summary: {
      readyBlockCount: RETRY_SCENARIO.expectedBefore.readyBlockCount, degradedBlockCount: RETRY_SCENARIO.expectedBefore.degradedBlockCount,
    } });

    expect(await retry(RETRY_SCENARIO.retry.blockId)).toEqual({ rev: 2 });
    expect(rerun).toHaveBeenCalledOnce();
    expect(rerun.mock.calls[0]!.slice(1)).toEqual([RETRY_SCENARIO.retry.attempt.attemptId]);
    expect(changed).toHaveBeenCalledOnce();
    const after = stored();
    expect(after.rev).toBe(2);
    expect(JSON.stringify(after.payload.spec)).toBe(JSON.stringify(before.payload.spec));
    expect(JSON.stringify(after.payload.blocks[0])).toBe(JSON.stringify(before.payload.blocks[0]));
    expect(after.payload.blocks[1]!.attempts).toEqual([...before.payload.blocks[1]!.attempts, RETRY_SCENARIO.retry.attempt]);
    expect(after.items).toEqual([...before.items, { ref: RETRY_SCENARIO.retry.attempt.snapshot.ref, item: { pinned: RETRY_SCENARIO.retry.attempt.snapshot.ref } }]);
    const envelopeAfter = await buildReportEnvelope(after.payload, after.subjects);
    expect(envelopeAfter).toMatchObject({ status: RETRY_SCENARIO.expectedAfter.status, summary: {
      readyBlockCount: RETRY_SCENARIO.expectedAfter.readyBlockCount, degradedBlockCount: RETRY_SCENARIO.expectedAfter.degradedBlockCount,
      asOf: RETRY_SCENARIO.expectedAfter.asOf,
    } });
    expect(envelopeAfter.digest).not.toBe(envelopeBefore.digest);
    expect(service.read({ botId: WRITER.id, itemKey: 'r1' })).toEqual({ rev: 2, payload: after.payload, items: after.items });
    // A retry is no widget of the Turn: the widget table and its quota are untouched.
    expect(store.widgets(WRITER.id)).toEqual([]);
  });

  it.each(RETRY_SCENARIO.rejected)('maps the rejected retry $rule ($blockId, $attemptId)', async ({ blockId, attemptId, rule }) => {
    const rerun = vi.fn((block: ReportBlockSpec, next: string) => attemptId === null ? null : retried(block, attemptId ?? next));
    const { retry, stored, changed } = await composed({ rerun });
    const before = stored();
    const answer = retry(blockId);
    switch (rule) {
      case 'block_ready':
        // Not a refusal: the block is ready, so the answer is the current rev.
        await expect(answer).resolves.toEqual({ rev: 1 });
        expect(rerun).not.toHaveBeenCalled();
        break;
      case 'unknown_block':
        await expect(answer).rejects.toMatchObject({ name: 'BridgeError', code: 'invalid_params' });
        expect(rerun).not.toHaveBeenCalled();
        break;
      case 'binding_unavailable':
        await expect(answer).rejects.toMatchObject({ name: 'BridgeError', code: 'invalid_params', message: 'This block cannot be fetched again' });
        break;
      case 'duplicate_attempt': {
        // The Host numbers its attempts itself, so a registry that reuses an id is a Host defect, not a bridge refusal.
        const error = await answer.catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(Error);
        expect(error).not.toBeInstanceOf(BridgeError);
        break;
      }
    }
    expect(stored()).toEqual(before);
    expect(changed).not.toHaveBeenCalled();
  });

  it('refuses an attempt that L1 does not accept as a Host defect', async () => {
    const { retry, stored } = await composed({ rerun: (_block, attemptId) => ({ attempt: { attemptId, status: 'failed', code: 'lower case' } as ReportBlockAttempt }) });
    const before = stored();
    const error = await retry('b_margin').catch((caught: unknown) => caught);
    expect([error instanceof Error, error instanceof BridgeError]).toEqual([true, false]);
    expect(stored()).toEqual(before);
  });

  it('stops at the attempt limit before it reruns the binding', async () => {
    const rerun = vi.fn((_block: ReportBlockSpec, attemptId: string): ReportBlockOutcome => ({ attempt: { attemptId, status: 'failed', code: 'WIDGET_SOURCE_NOT_FOUND' } }));
    const { retry, stored } = await composed({ rerun });
    for (let rev = 2; rev <= REPORT_LIMITS.maxAttemptsPerBlock; rev++) expect(await retry('b_margin')).toEqual({ rev });
    expect(stored().payload.blocks[1]!.attempts.map(({ attemptId }) => attemptId)).toEqual(['a1', 'a2', 'a3', 'a4']);
    expect(rerun).toHaveBeenCalledTimes(REPORT_LIMITS.maxAttemptsPerBlock - 1);
    await expect(retry('b_margin')).rejects.toMatchObject({ name: 'BridgeError', code: 'method_failed', message: 'This block has no retries left' });
    expect(rerun).toHaveBeenCalledTimes(REPORT_LIMITS.maxAttemptsPerBlock - 1);
    expect(stored().rev).toBe(REPORT_LIMITS.maxAttemptsPerBlock);
  });

  it('runs one retry per block at a time and answers a repeat with the same result', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const rerun = vi.fn(async (block: ReportBlockSpec, attemptId: string) => { await gate; return retried(block, attemptId); });
    const { retry, stored, changed } = await composed({ rerun });
    const first = retry('b_margin'), second = retry('b_margin');
    expect(second).toBe(first);
    release();
    expect(await Promise.all([first, second])).toEqual([{ rev: 2 }, { rev: 2 }]);
    expect(rerun).toHaveBeenCalledOnce();
    expect(changed).toHaveBeenCalledOnce();
    // Once ready, the block answers its rev again and reruns nothing.
    expect(await retry('b_margin')).toEqual({ rev: 2 });
    expect(rerun).toHaveBeenCalledOnce();
    expect(stored().payload.blocks[1]!.attempts).toHaveLength(2);
  });

  it('applies concurrent retries of different blocks one after the other', async () => {
    const attempts = { ...RETRY_SCENARIO.firstAttempts, b_extra: { ...RETRY_SCENARIO.firstAttempts.b_margin } };
    const spec = structuredClone(VALID_SPEC);
    spec.blocks.push({ blockId: 'b_extra', kind: 'price_chart', binding: { opaque: 'extra' } });
    (spec.elements[2] as { children: string[] }).children.push('extra');
    spec.elements.push({ id: 'extra', type: 'data_block', props: { blockId: 'b_extra', emphasis: 'compact' } });
    const { store } = await openStore();
    const extensions = goldenExtensions(store, { attempts, rerun: async (block, attemptId) => retried(block, attemptId) });
    expect(composeReport(spec, turn('t1'), extensions)).toEqual({ ok: true, value: { id: 'r1', rev: 1 } });
    const service = new ReportService({ store, extensions, changed: () => {} });
    const revs = await Promise.all(['b_margin', 'b_extra'].map(blockId => service.retryBlock({ botId: WRITER.id, itemKey: 'r1', blockId })));
    expect(revs.map(({ rev }) => rev).sort()).toEqual([2, 3]);
    expect(store.report(WRITER.id, 'r1')!.payload.blocks.map(reportBlockStatus)).toEqual(['ready', 'ready', 'ready']);
  });

  // A wide report: eight blocks, two sections and a long narrative, with attempts at L1's field caps. Control characters
  // cost six bytes each in JSON, so these attempts outgrow the payload, and distinct stale datasets the envelope.
  const wide = (length: number) => '\u0001'.repeat(length);
  const WIDE_IDS = Array.from({ length: REPORT_LIMITS.maxBlocks }, (_, index) => `b_${index}`);
  const WIDE_SPEC = {
    schemaVersion: REPORT_LAYOUT_SCHEMA_VERSION, root: 'root',
    elements: [
      { id: 'root', type: 'report_root', props: { title: 'Wide', layout: 'report' }, children: ['one', 'two', 'reading'] },
      { id: 'one', type: 'section', props: { heading: 'One' }, children: WIDE_IDS.slice(0, 4).map(id => `d${id}`) },
      { id: 'two', type: 'section', props: { heading: 'Two' }, children: WIDE_IDS.slice(4).map(id => `d${id}`) },
      ...WIDE_IDS.map(id => ({ id: `d${id}`, type: 'data_block', props: { blockId: id, emphasis: 'compact' } })),
      { id: 'reading', type: 'narrative', props: { markdown: wide(1990), citations: [WIDE_IDS[0]] } },
    ],
    blocks: WIDE_IDS.map(blockId => ({ blockId, kind: 'statement_chart', binding: null })),
  } as unknown as ReportLayoutSpec;
  /** Eight stale datasets at the 48-character cap: equal ones, which the envelope lists once, or distinct ones, which overflow it. */
  const STALE = {
    same: Array.from({ length: 8 }, () => wide(48)),
    distinct: Array.from({ length: 8 }, (_, index) => `${index}${wide(47)}`),
  };
  const wideReady = (attemptId: string, staleDatasets: readonly string[] = STALE.same): ReportBlockAttempt => ({
    attemptId, status: 'ready', ref: wide(160), snapshot: { ref: `${attemptId}${wide(150)}`, digest: 'c'.repeat(64) }, asOf: '2026-11-28',
    staleDatasets: [...staleDatasets],
  });
  const wideFailed = (attemptId: string): ReportBlockAttempt => ({ attemptId, status: 'failed', ref: wide(160), code: 'WIDGET_SOURCE_NOT_FOUND' });

  it('refuses at compose a report whose envelope would pass 2 KiB as REPORT_PAYLOAD_LIMIT, and writes nothing', async () => {
    const { store } = await openStore();
    const attempts = (staleDatasets: readonly string[]) =>
      Object.fromEntries(WIDE_IDS.map((id, index) => [id, index === 0 ? wideReady('a1', staleDatasets) : wideFailed('a1')]));
    // The payload itself fits 64 KiB; only its envelope is over L1's limit.
    const payload = composeReportPayload('r1', WIDE_SPEC, attempts(STALE.distinct));
    if (!payload.ok) throw new Error(JSON.stringify(payload.error));
    expect(reportEnvelopeFits(payload.value, SUBJECT_CODES)).toBe(false);
    await expect(buildReportEnvelope(payload.value, SUBJECT_CODES)).rejects.toThrow();

    expect(composeReport(WIDE_SPEC, turn('t1'), goldenExtensions(store, { attempts: attempts(STALE.distinct), evidence: {} }))).toEqual({ ok: false, failure: {
      error: 'REPORT_PAYLOAD_LIMIT', reason: 'payload_limit', issues: [{ pointer: '', keyword: 'payload_limit', message: 'The report is over the payload limit' }], truncated: false,
    } });
    expect(store.reports(WRITER.id)).toEqual([]);
    // No id and no turn quota were spent: the same Turn composes the report whose envelope fits, as r1.
    expect(composeReport(WIDE_SPEC, turn('t1'), goldenExtensions(store, { attempts: attempts(STALE.same), evidence: {} }))).toEqual({ ok: true, value: { id: 'r1', rev: 1 } });
    const [stored] = store.reports(WRITER.id);
    expect(utf8Bytes(JSON.stringify(await buildReportEnvelope(stored!.payload, stored!.subjects)))).toBeLessThanOrEqual(REPORT_LIMITS.maxEnvelopeBytes);
  });

  it('refuses a retry past the 64 KiB payload as method_failed and keeps the report', async () => {
    const { store } = await openStore();
    const rerun = (attemptId: string) => attemptId === 'a4' ? wideReady(attemptId) : wideFailed(attemptId);
    const extensions = goldenExtensions(store, {
      attempts: Object.fromEntries(WIDE_IDS.map((id, index) => [id, index === 0 ? wideReady('a1') : wideFailed('a1')])), evidence: {},
      rerun: (_block, attemptId) => attemptId === 'a4' ? pinned(rerun(attemptId)) : { attempt: rerun(attemptId) },
    });
    expect(composeReport(WIDE_SPEC, turn('t1'), extensions)).toEqual({ ok: true, value: { id: 'r1', rev: 1 } });
    const service = new ReportService({ store, extensions, changed: () => {} });
    let refusal: unknown;
    outer: for (const blockId of WIDE_IDS.slice(1)) {
      for (let attempt = 2; attempt <= REPORT_LIMITS.maxAttemptsPerBlock; attempt++) {
        const before = store.report(WRITER.id, 'r1')!;
        // Every stored rev has an envelope that fits: the stale datasets are equal, so the envelope lists them once.
        expect(reportEnvelopeFits(before.payload, before.subjects)).toBe(true);
        refusal = await service.retryBlock({ botId: WRITER.id, itemKey: 'r1', blockId }).then(() => undefined, (error: unknown) => error);
        if (refusal !== undefined) {
          expect(store.report(WRITER.id, 'r1')).toEqual(before);
          expect(utf8Bytes(JSON.stringify(before.payload))).toBeLessThanOrEqual(REPORT_LIMITS.maxPayloadBytes);
          // The refusal is L1's payload limit, not the envelope check.
          expect(retryReportBlock(before.payload, blockId, rerun(`a${attempt}`))).toEqual({ ok: false, error: { code: 'REPORT_PAYLOAD_LIMIT' } });
          break outer;
        }
      }
    }
    expect(refusal).toMatchObject({ name: 'BridgeError', code: 'method_failed', message: 'The report is over the payload limit' });
  });

  it('refuses a retry whose envelope would pass 2 KiB as method_failed, and keeps the old rev and payload', async () => {
    const overflowing = (attemptId: string) => pinned(wideReady(attemptId, STALE.distinct));
    const rerun = vi.fn((_block: ReportBlockSpec, attemptId: string) => overflowing(attemptId));
    const { retry, stored, changed } = await composed({ rerun });
    const before = stored();
    // L1 accepts the retry and its payload fits 64 KiB; only its envelope does not fit.
    const next = retryReportBlock(before.payload, 'b_margin', overflowing('a2').attempt);
    if (!next.ok) throw new Error(JSON.stringify(next.error));
    expect(reportEnvelopeFits(next.value, before.subjects)).toBe(false);

    await expect(retry('b_margin')).rejects.toMatchObject({ name: 'BridgeError', code: 'method_failed', message: 'The report is over the payload limit' });
    expect(rerun).toHaveBeenCalledOnce();
    expect(stored()).toEqual(before);
    expect(stored()).toMatchObject({ rev: 1, payload: before.payload, items: before.items });
    expect(changed).not.toHaveBeenCalled();
    expect(reportEnvelopeFits(stored().payload, stored().subjects)).toBe(true);
  });

  it('cannot reach the payload limit at compose: first attempts at L1 caps over a full spec fit 64 KiB', () => {
    // So `compose_report` maps L1's code, but no registry can produce it; at compose, REPORT_PAYLOAD_LIMIT comes only
    // from the envelope check (ADR-056 D3).
    const ids = Array.from({ length: REPORT_LIMITS.maxBlocks }, (_, index) => `b_${index}`);
    const specWith = (pad: number) => ({
      schemaVersion: REPORT_LAYOUT_SCHEMA_VERSION, root: 'root',
      elements: [
        { id: 'root', type: 'report_root', props: { title: wide(80), layout: 'report' }, children: ['one', 'two', 'reading'] },
        { id: 'one', type: 'section', props: { heading: 'One' }, children: ids.slice(0, 4).map(id => `d${id}`) },
        { id: 'two', type: 'section', props: { heading: 'Two' }, children: ids.slice(4).map(id => `d${id}`) },
        ...ids.map(id => ({ id: `d${id}`, type: 'data_block', props: { blockId: id, emphasis: 'compact' } })),
        { id: 'reading', type: 'narrative', props: { markdown: wide(2000), citations: [ids[0]] } },
      ],
      blocks: ids.map(blockId => ({ blockId, kind: 'statement_chart', binding: wide(pad) })),
    } as unknown as ReportLayoutSpec);
    // The bindings fill the spec to its byte cap.
    let pad = 0;
    while (utf8Bytes(JSON.stringify(specWith(pad + 1))) <= REPORT_LIMITS.maxSpecBytes) pad++;
    const spec = specWith(pad);
    expect(utf8Bytes(JSON.stringify(spec))).toBeGreaterThan(REPORT_LIMITS.maxSpecBytes - 8 * 6);
    const attempt: ReportBlockAttempt = {
      attemptId: 'a999', status: 'ready', ref: wide(160), snapshot: { ref: wide(160), digest: 'c'.repeat(64) }, asOf: '2026-11-28',
      staleDatasets: Array.from({ length: 8 }, () => wide(48)),
    };
    const payload = composeReportPayload(`r${Number.MAX_SAFE_INTEGER}`, spec, Object.fromEntries(ids.map(id => [id, attempt])));
    expect(payload.ok).toBe(true);
  });

  it('answers binding_unavailable from the default registry, which cannot rerun a binding (O3)', async () => {
    const { store } = await openStore();
    expect(composeReport(VALID_SPEC, turn('t1'), goldenExtensions(store))).toEqual({ ok: true, value: { id: 'r1', rev: 1 } });
    const before = store.report(WRITER.id, 'r1');
    const changed = vi.fn();
    const service = new ReportService({ store, extensions: defaultReportExtensions(store), changed });
    expect(await widgetBlockRegistry(store).rerun(VALID_SPEC.blocks[1]!, 'a2', { botId: WRITER.id, turnId: 't1' })).toBeNull();
    await expect(service.retryBlock({ botId: WRITER.id, itemKey: 'r1', blockId: 'b_margin' }))
      .rejects.toMatchObject({ name: 'BridgeError', code: 'invalid_params', message: 'This block cannot be fetched again' });
    expect(store.report(WRITER.id, 'r1')).toEqual(before);
    expect(changed).not.toHaveBeenCalled();
  });

  it('refuses an unknown report, another Bot\'s report and malformed params as invalid_params', async () => {
    const { service } = await composed();
    for (const params of [
      { botId: WRITER.id, itemKey: 'r2', blockId: 'b_margin' }, { botId: CRITIC.id, itemKey: 'r1', blockId: 'b_margin' },
      { botId: WRITER.id, itemKey: 'r01', blockId: 'b_margin' }, { botId: WRITER.id, itemKey: 'r1' }, null,
    ]) {
      await expect(service.retryBlock(params)).rejects.toMatchObject({ name: 'BridgeError', code: 'invalid_params' });
    }
    expect(() => service.read({ botId: CRITIC.id, itemKey: 'r1' })).toThrow(expect.objectContaining({ code: 'invalid_params', message: 'Unknown report for this Bot' }));
    expect(() => service.read({ botId: WRITER.id })).toThrow(expect.objectContaining({ code: 'invalid_params' }));
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// The public app's defaults (ADR-056 D12): finance widgets of the same Turn, their snapshot numbers, credential terms.

const fixture = (name: string) => [...GOLDEN, ...ADDED].find(candidate => candidate.name === name)!;
const ofComponent = (component: string) => [...GOLDEN, ...ADDED].find(candidate => candidate.args.component === component && !('replaces' in candidate.args))!;

function render(store: HostStore, caller: WidgetCaller, args: ModelArgs, payload?: unknown): `w${number}` {
  const outcome = store.writeWidget(args, caller, payload);
  if (!outcome.ok) throw new Error(`The fixture did not render: ${JSON.stringify(outcome.failure)}`);
  return outcome.value.id;
}
const renderFixture = (store: HostStore, caller: WidgetCaller, name: string) => render(store, caller, fixture(name).args, fixture(name).payload);

interface Cite { readonly blockId: string; readonly kind: string; readonly binding: unknown }
const cite = (blockId: string, kind: string, widgetId: string): Cite => ({ blockId, kind, binding: { widgetId } });

/** A report of `blocks`, four to a section, and one narrative citing all of them. */
function reportOver(blocks: readonly Cite[], markdown = 'The blocks show the data.', title = 'Report'): unknown {
  const sections = Array.from({ length: Math.ceil(blocks.length / 4) }, (_, index) => blocks.slice(index * 4, index * 4 + 4));
  return {
    schemaVersion: REPORT_LAYOUT_SCHEMA_VERSION, root: 'root',
    elements: [
      { id: 'root', type: 'report_root', props: { title, layout: 'report' }, children: [...sections.map((_, index) => `s${index}`), 'reading'] },
      ...sections.map((section, index) => ({ id: `s${index}`, type: 'section', props: { heading: 'Data' }, children: section.map(block => `d_${block.blockId}`) })),
      ...blocks.map(block => ({ id: `d_${block.blockId}`, type: 'data_block', props: { blockId: block.blockId, emphasis: 'compact' } })),
      { id: 'reading', type: 'narrative', props: { markdown, citations: blocks.map(block => block.blockId) } },
    ],
    blocks,
  };
}

describe('the default block registry', () => {
  it('pins each cited finance widget at its rev with the digest of its item, and lists its subjects', async () => {
    const { store } = await openStore();
    const t1 = turn('t1');
    const compare = renderFixture(store, t1, 'w01'), peers = renderFixture(store, t1, 'w08');
    expect(composeReport(reportOver([cite('b_compare', 'metric_compare', compare), cite('b_peers', 'peer_comparison', peers)]), t1, defaultReportExtensions(store)))
      .toEqual({ ok: true, value: { id: 'r1', rev: 1 } });
    const [report] = store.reports(WRITER.id);
    const items = store.widgets(WRITER.id).map(({ item }) => item as FinanceItem);
    expect(report!.payload.blocks).toEqual(items.map((item, index) => ({
      blockId: ['b_compare', 'b_peers'][index],
      attempts: [{ attemptId: 'a1', status: 'ready', ref: item.id, snapshot: { ref: `${item.id}@1`, digest: copyDigest(item) }, asOf: item.source.asOf }],
    })));
    expect(report!.items).toEqual(items.map(item => ({ ref: `${item.id}@1`, item })));
    expect(report!.subjects).toEqual(['HBLH', 'KWNE', 'PRLR', 'TMSQ', 'LNTU']);
    const envelope = await buildReportEnvelope(report!.payload, report!.subjects);
    expect(envelope.summary).toMatchObject({ subjects: report!.subjects, blockCount: 2, readyBlockCount: 2, degradedBlockCount: 0 });
  });

  it('refuses each block_ref rule at the block\'s kind or binding', async () => {
    const { store } = await openStore();
    const t1 = turn('t1'), t0 = turn('t0');
    const earlier = renderFixture(store, t0, 'w02');
    const elsewhere = renderFixture(store, turn('t9', CRITIC.id), 'w02');
    const compare = renderFixture(store, t1, 'w01');
    const progress = render(store, t1, ofComponent('progress').args);
    const extensions = defaultReportExtensions(store);
    const refused = (blocks: Cite[], caller = t1) => failureOf(composeReport(reportOver(blocks), caller, extensions));
    const expectRule = (blocks: Cite[], rule: BlockRefRule, pointer: string, caller = t1) =>
      expect(refused(blocks, caller)).toEqual({ error: 'REPORT_SPEC_INVALID', reason: rule, issues: [{ pointer, keyword: rule, message: expect.any(String) }], truncated: false });
    const ok = cite('b_ok', 'metric_compare', compare);

    expectRule([ok, cite('b_x', 'pie_chart', compare)], 'block_ref_unknown_kind', '/blocks/1/kind');
    // Model-filled kinds, an interactive one and `tabs` among them, are never data blocks (O11).
    for (const kind of ['progress', 'key_value', 'choice', 'tabs', 'form', 'confirm_action']) expectRule([ok, cite('b_x', kind, progress)], 'block_ref_model_filled', '/blocks/1/kind');
    for (const binding of [null, 'w1', { widgetId: 'x1' }, { widgetId: compare, rev: 1 }, { widgetId: 'w01' }]) {
      expectRule([ok, { blockId: 'b_x', kind: 'metric_compare', binding }], 'block_ref_binding', '/blocks/1/binding');
    }
    expectRule([ok, cite('b_x', 'statement_chart', 'w99')], 'block_ref_not_found', '/blocks/1/binding');
    // Another Bot's widget does not exist for this Bot.
    expectRule([ok, cite('b_x', 'statement_chart', elsewhere)], 'block_ref_not_found', '/blocks/1/binding');
    expectRule([ok, cite('b_x', 'statement_chart', earlier)], 'block_ref_other_turn', '/blocks/1/binding');
    expectRule([ok, cite('b_x', 'statement_chart', compare)], 'block_ref_kind_mismatch', '/blocks/1/kind');
    // A base widget cited under a finance kind is a mismatch too.
    expectRule([ok, cite('b_x', 'metric_compare', progress)], 'block_ref_kind_mismatch', '/blocks/1/kind');
    expectRule([ok, cite('b_x', 'metric_compare', compare)], 'block_ref_duplicate', '/blocks/1/binding');
    // The first block that fails is reported; a structure error of L1 comes before any block rule.
    expectRule([cite('b_x', 'progress', progress), cite('b_y', 'statement_chart', 'w99')], 'block_ref_model_filled', '/blocks/0/kind');
    const html = reportOver([cite('b_x', 'statement_chart', 'w99')], 'See <b>this</b>.');
    expect(failureOf(composeReport(html, t1, extensions))).toMatchObject({ reason: 'raw_html', issues: [{ pointer: '/elements/3/props/markdown' }] });
    // A bad reference is reported as itself, not as the unsupported number it would cause.
    expect(failureOf(composeReport(reportOver([cite('b_x', 'statement_chart', 'w99')], 'Revenue 48,210.'), t1, extensions)))
      .toMatchObject({ error: 'REPORT_SPEC_INVALID', reason: 'block_ref_not_found' });
    expect(store.reports(WRITER.id)).toEqual([]);
  });

  it('refuses a widget that a clear folded', async () => {
    const { store } = await openStore();
    const t1 = turn('t1');
    const compare = renderFixture(store, t1, 'w01');
    store.recordClear('c1', WRITER.id, mainThreadId(WRITER.id));
    expect(failureOf(composeReport(reportOver([cite('b_x', 'metric_compare', compare)]), t1, defaultReportExtensions(store))))
      .toMatchObject({ error: 'REPORT_SPEC_INVALID', reason: 'block_ref_folded', issues: [{ pointer: '/blocks/0/binding' }] });
  });

  it('cites as many blocks as one Turn can render widgets', async () => {
    expect(REPORT_LIMITS.maxBlocks).toBeLessThanOrEqual(WIDGET_LIMITS.widgetsPerTurn);
    const { store } = await openStore();
    const t1 = turn('t1');
    const names = ['w01', 'w02', 'w03', 'w04', 'w05', 'w07', 'w08', 'w09'];
    const blocks = names.map(name => cite(`b_${name}`, fixture(name).args.component, renderFixture(store, t1, name)));
    expect(blocks).toHaveLength(REPORT_LIMITS.maxBlocks);
    expect(composeReport(reportOver(blocks), t1, defaultReportExtensions(store))).toEqual({ ok: true, value: { id: 'r1', rev: 1 } });
  });

  it('keeps the report content when a later Turn replaces a cited widget', async () => {
    const { store } = await openStore();
    const price = fixture('w05'), next = LIVE_UPDATES.find(update => update.name === 'w05 rev 2')!;
    const widgetId = render(store, turn('t1'), price.args, price.payload);
    expect(composeReport(reportOver([cite('b_price', 'price_chart', widgetId)]), turn('t1'), defaultReportExtensions(store))).toMatchObject({ ok: true });
    const before = store.report(WRITER.id, 'r1')!;
    const envelope = await buildReportEnvelope(before.payload, before.subjects);
    expect(store.writeWidget({ ...next.args, replaces: widgetId } as ModelArgs, turn('t2'), next.payload)).toEqual({ ok: true, value: { id: widgetId, rev: 2 } });
    const after = store.report(WRITER.id, 'r1')!;
    expect(after).toEqual(before);
    expect(after.items[0]!.item).toMatchObject({ id: widgetId, rev: 1 });
    expect((await buildReportEnvelope(after.payload, after.subjects)).digest).toBe(envelope.digest);
    // The new rev is of another Turn now, so it cannot be cited from there either.
    expect(failureOf(composeReport(reportOver([cite('b_price', 'price_chart', widgetId)]), turn('t2'), defaultReportExtensions(store))).reason).toBe('block_ref_other_turn');
  });
});

describe('report patches', () => {
  const args = (baseRev: number, ops: readonly ReportPatchOp[] = PATCH_SCENARIO.title) => ({ reportId: 'r1', baseRev, ops });
  const removeMargin = [...PATCH_SCENARIO.reviseReading, ...PATCH_SCENARIO.removeMargin];

  it.each(INVALID_PATCH_CASES)('maps $name to the tool failure and keeps the stored report intact', async ({ input, expected }) => {
    const { store } = await openStore();
    const extensions = goldenExtensions(store);
    expect(composeReport(VALID_SPEC, turn('t1'), extensions).ok).toBe(true);
    const before = store.report(WRITER.id, 'r1');
    expect(failureOf(patchReport({ ...input as object, reportId: 'r1' }, turn('t2'), extensions))).toMatchObject({
      error: expected.code, reason: expected.rule,
      issues: expected.rule === 'schema'
        ? expected.issues.map(({ pointer, problem }) => ({ pointer, keyword: problem }))
        : [{ pointer: expected.rule === 'patch_bytes' ? '' : `/ops/${expected.opIndex}/path`, keyword: expected.rule }],
    });
    expect(store.report(WRITER.id, 'r1')).toEqual(before);
  });

  it('extends a report across Turns with pinned evidence and recomputes subjects when a block is removed', async () => {
    const { store } = await openStore();
    const t1 = turn('t1'), t2 = turn('t2');
    const extensions = defaultReportExtensions(store);
    const price = renderFixture(store, t1, 'w05');
    expect(composeReport(reportOver([cite('b_price', 'price_chart', price)]), t1, extensions).ok).toBe(true);
    const before = store.report(WRITER.id, 'r1')!;
    const update = LIVE_UPDATES.find(candidate => candidate.name === 'w05 rev 2')!;
    expect(store.writeWidget({ ...update.args, replaces: price } as ModelArgs, t2, update.payload).ok).toBe(true);
    const peers = renderFixture(store, t2, 'w08');
    const add = (block: Cite): ReportPatchOp[] => [
      { op: 'add', path: '/blocks/-', value: block },
      { op: 'add', path: '/elements/-', value: { id: 'peers', type: 'data_block', props: { blockId: block.blockId, emphasis: 'compact' } } },
      { op: 'add', path: '/elements/1/children/-', value: 'peers' },
    ];
    expect(failureOf(patchReport(args(1, add(cite('b_old', 'price_chart', price))), t2, extensions))).toMatchObject({
      reason: 'block_ref_other_turn',
    });
    expect(patchReport(args(1, add(cite('b_peers', 'peer_comparison', peers))), t2, extensions))
      .toEqual({ ok: true, value: { id: 'r1', rev: 2 } });
    const extended = store.report(WRITER.id, 'r1')!;
    expect(extended).toMatchObject({ turnId: before.turnId, anchor: before.anchor });
    expect(extended.items[0]).toEqual(before.items[0]);
    expect(extended.payload.blocks[0]).toEqual(before.payload.blocks[0]);
    expect(extended.subjects).toEqual(expect.arrayContaining(['HBLH', 'LNTU']));
    expect(patchReport(args(2, [
      { op: 'remove', path: '/elements/1/children/1' }, { op: 'remove', path: '/elements/4' }, { op: 'remove', path: '/blocks/1' },
    ]), t2, extensions).ok).toBe(true);
    expect(store.report(WRITER.id, 'r1')).toMatchObject({ rev: 3, subjects: before.subjects, items: before.items });
    expect(composeReport(reportOver([cite('b_peers', 'peer_comparison', peers)]), t2, extensions))
      .toEqual({ ok: true, value: { id: 'r2', rev: 1 } });
  });

  it('checks retained and newly added sources for duplicates in the composing Turn', async () => {
    const { store } = await openStore();
    const caller = turn('t1');
    const extensions = defaultReportExtensions(store);
    const widgetId = renderFixture(store, caller, 'w05');
    expect(composeReport(reportOver([cite('b_price', 'price_chart', widgetId)]), caller, extensions).ok).toBe(true);
    expect(failureOf(patchReport(args(1, [
      { op: 'add', path: '/blocks/-', value: cite('b_duplicate', 'price_chart', widgetId) },
      { op: 'add', path: '/elements/-', value: { id: 'duplicate', type: 'data_block', props: { blockId: 'b_duplicate', emphasis: 'compact' } } },
      { op: 'add', path: '/elements/1/children/-', value: 'duplicate' },
    ]), caller, extensions))).toMatchObject({ reason: 'block_ref_duplicate', issues: [{ pointer: '/blocks/1/binding' }] });
  });

  it('refuses missing, cross-Bot, cross-thread and folded reports uniformly for both model tools', async () => {
    const { store } = await openStore();
    const extensions = goldenExtensions(store);
    expect(composeReport(VALID_SPEC, turn('t1'), extensions).ok).toBe(true);
    const assertHidden = (reportId: string, caller: WidgetCaller) => {
      const refusal = failureOf(patchReport({ ...args(1), reportId }, caller, extensions));
      expect(refusal).toMatchObject({ error: 'REPORT_NOT_FOUND', issues: [{
        pointer: '/reportId', message: 'No visible report has this id; call read_report without reportId to list visible reports in this thread',
      }] });
      expect(failureOf(readReport({ reportId }, caller, store))).toEqual(refusal);
    };
    assertHidden('r2', turn('t2'));
    for (const caller of [turn('t2', CRITIC.id, mainThreadId(WRITER.id)), turn('t2', WRITER.id, 'another-thread')]) {
      assertHidden('r1', caller);
      expect(readReport({}, caller, store)).toEqual({ ok: true, value: { reports: [], truncated: false } });
    }
    store.recordClear('clear', WRITER.id, mainThreadId(WRITER.id));
    assertHidden('r1', turn('t2'));
    expect(readReport({}, turn('t2'), store)).toEqual({ ok: true, value: { reports: [], truncated: false } });
  });

  it('lists at most 20 reports by descending anchor and numeric id, and flags any overflow', async () => {
    const { store } = await openStore();
    const threadId = mainThreadId(WRITER.id);
    const extensions = goldenExtensions(store);
    store.recordInput('early', WRITER.id, threadId, 'earlier');
    store.bindInput('early', 'older-turn');
    store.recordInput('late', WRITER.id, threadId, 'later');
    for (let id = 1; id <= 20; id++) {
      expect(composeReport(VALID_SPEC, turn(`t${id}`), extensions)).toEqual({ ok: true, value: { id: `r${id}`, rev: 1 } });
    }
    const expected = Array.from({ length: 20 }, (_, i) => ({ id: `r${20 - i}` }));
    expect(readReport({}, turn('reader'), store)).toMatchObject({ ok: true, value: { reports: expected, truncated: false } });
    expect(composeReport(VALID_SPEC, turn('older-turn'), extensions)).toEqual({ ok: true, value: { id: 'r21', rev: 1 } });
    expect(readReport({}, turn('reader'), store)).toMatchObject({ ok: true, value: { reports: expected, truncated: true } });
  });

  it('rejects unknown read_report arguments', async () => {
    const { store } = await openStore();
    expect(failureOf(readReport({ limit: 1 }, turn('reader'), store))).toMatchObject({ error: 'REPORT_SPEC_INVALID', reason: 'schema' });
  });

  it('counts only committed patches, persists the Turn quota and checks it before revision conflicts', async () => {
    const { store, file, close } = await openStore();
    const caller = turn('t1');
    const extensions = goldenExtensions(store);
    expect(composeReport(VALID_SPEC, caller, extensions).ok).toBe(true);
    expect(failureOf(patchReport(args(1, PATCH_SCENARIO.removeMargin), caller, extensions)).error).toBe('REPORT_NARRATIVE_UNSUPPORTED_NUMBER');
    expect(failureOf(patchReport(args(2), caller, extensions))).toMatchObject({ error: 'REPORT_REV_CONFLICT', currentRev: 1 });
    for (let rev = 1; rev <= WIDGET_LIMITS.reportPatchesPerTurn; rev++) {
      expect(patchReport(args(rev), caller, extensions)).toEqual({ ok: true, value: { id: 'r1', rev: rev + 1 } });
    }
    close();
    const reopened = HostStore.open(file);
    cleanups.push(() => reopened.close());
    const next = goldenExtensions(reopened);
    expect(failureOf(patchReport(args(1), caller, next))).toMatchObject({ error: 'REPORT_TURN_LIMIT', reason: 'report-patches-per-turn' });
    expect(patchReport(args(WIDGET_LIMITS.reportPatchesPerTurn + 1), turn('t2'), next).ok).toBe(true);
  });

  it('rejects an oversized envelope before committing the new block', async () => {
    const { store } = await openStore();
    const extensions = goldenExtensions(store, { attempts: { ...RETRY_SCENARIO.firstAttempts, b_price: PATCH_SCENARIO.overEnvelopeAttempt } });
    expect(composeReport(VALID_SPEC, turn('t1'), extensions).ok).toBe(true);
    const before = store.report(WRITER.id, 'r1');
    expect(failureOf(patchReport(args(1, PATCH_SCENARIO.addBlock), turn('t2'), extensions)).error).toBe('REPORT_PAYLOAD_LIMIT');
    expect(store.report(WRITER.id, 'r1')).toEqual(before);
  });

  it('applies the report revision ceiling only to model patches', async () => {
    const { store, file } = await openStore();
    const extensions = goldenExtensions(store, { rerun: () => pinned(RETRY_SCENARIO.retry.attempt) });
    expect(composeReport(VALID_SPEC, turn('t1'), extensions).ok).toBe(true);
    const db = new DatabaseSync(file);
    try { db.prepare('UPDATE reports SET rev = ? WHERE id = 1').run(WIDGET_LIMITS.revsPerReport); } finally { db.close(); }
    expect(failureOf(patchReport(args(1), turn('t2'), extensions))).toMatchObject({ error: 'REPORT_TURN_LIMIT', reason: 'revs-per-report' });
    const service = new ReportService({ store, extensions, changed: vi.fn() });
    await expect(service.retryBlock({ botId: WRITER.id, itemKey: 'r1', blockId: 'b_margin' })).resolves.toEqual({ rev: WIDGET_LIMITS.revsPerReport + 1 });
  });

  it.each(['retain', 'remove', 'rebind'] as const)('handles an in-flight retry when patches %s its block', async change => {
    const { store } = await openStore();
    let finish!: (outcome: ReportBlockOutcome) => void;
    const pending = new Promise<ReportBlockOutcome>(resolve => { finish = resolve; });
    const extensions = goldenExtensions(store, { rerun: () => pending });
    expect(composeReport(VALID_SPEC, turn('t1'), extensions).ok).toBe(true);
    const service = new ReportService({ store, extensions, changed: vi.fn() });
    const retry = service.retryBlock({ botId: WRITER.id, itemKey: 'r1', blockId: 'b_margin' });
    const t2 = turn('t2');
    expect(patchReport(args(1, change === 'retain' ? PATCH_SCENARIO.title : removeMargin), t2, extensions).ok).toBe(true);
    if (change === 'rebind') {
      expect(patchReport(args(2, [
        { op: 'add', path: '/blocks/-', value: { ...VALID_SPEC.blocks[1], binding: { opaque: 'new binding' } } },
        { op: 'add', path: '/elements/-', value: VALID_SPEC.elements[4] },
        { op: 'add', path: '/elements/1/children/-', value: 'margin' },
      ]), t2, extensions).ok).toBe(true);
    }
    const before = store.report(WRITER.id, 'r1')!;
    finish(pinned(RETRY_SCENARIO.retry.attempt));
    if (change === 'retain') {
      await expect(retry).resolves.toEqual({ rev: 3 });
      expect(store.report(WRITER.id, 'r1')).toMatchObject({ rev: 3, payload: { spec: before.payload.spec, blocks: [
        before.payload.blocks[0], { attempts: [RETRY_SCENARIO.firstAttempts.b_margin, RETRY_SCENARIO.retry.attempt] },
      ] } });
    } else {
      await expect(retry).rejects.toMatchObject({ code: 'invalid_params' });
      expect(store.report(WRITER.id, 'r1')).toEqual(before);
    }
  });
});


describe('the default number evidence', () => {
  /** Each check composes in a Turn of its own, over that Turn's own renders of the same three widgets. */
  async function checker() {
    const { store } = await openStore();
    const statement = fixture('w02');
    // The exempt subject code comes from the bound snapshot only, never from model-written props (ADR-068 D3.5).
    const statementSnapshot = (statement.payload as { statement: object }).statement;
    let next = 0;
    return (markdown: string, only?: readonly string[]) => {
      const caller = turn(`t${++next}`);
      const blocks = [
        cite('b_compare', 'metric_compare', renderFixture(store, caller, 'w01')),
        cite('b_peers', 'peer_comparison', renderFixture(store, caller, 'w08')),
        cite('b_statement', 'statement_chart', render(store, caller, statement.args, { statement: { ...statementSnapshot, subject: { code: '00700', name: 'Tencent' } } })),
      ].filter(block => only === undefined || only.includes(block.blockId));
      const outcome = composeReport(reportOver(blocks, markdown), caller, defaultReportExtensions(store));
      if (outcome.ok) return null;
      expect(outcome.failure).toMatchObject({ error: 'REPORT_NARRATIVE_UNSUPPORTED_NUMBER', reason: 'unsupported_number' });
      expect(outcome.failure.issues[0]!.pointer).toMatch(/^\/elements\/\d+\/props\/markdown$/);
      return outcome.failure.issues[0]!.message;
    };
  }

  // metric_compare (HKD million): revenue 48,210 vs 44,875; net income 6,742 vs 6,105; gross margin 39.29% vs 37.93%.
  // peer_comparison: ROE 14.2% and P/E 11.4 for HBLH, five companies. statement_chart: subject code 00700 from its snapshot.
  it.each([
    ['plain, with separators and a trailing zero', 'Revenue 48,210 against 44,875; 48210.0 in full.'],
    ['rounded percent', 'Gross margin 39.3%, or 39%, after 37.9%.'],
    ['亿 of a million unit', 'Revenue 482.1亿.'],
    ['万 of a million unit', 'Net income 674,200万.'],
    ['bn', 'Revenue 48.2bn.'],
    ['m', 'Revenue 48,210m.'],
    ['k', 'Revenue 48,210,000k.'],
    ['倍', 'P/E 11.4倍.'],
    ['x', 'P/E 11.4x, ROE 14.2%.'],
    ['negative value written with its sign', 'TMSQ ROE -2.4%.'],
    ['dates, years and periods', 'FY2025 against FY2024, as of 2026-03-27 and 2025年12月; H1 and Q3.'],
    ['subject code', '腾讯控股（00700）'],
    ['ordinals and counts of subjects', '第3名，前5家，共 6 家公司。'],
    ['list markers', '1. Revenue\n2. Margin'],
  ])('accepts %s', async (_label, markdown) => {
    expect((await checker())(markdown)).toBeNull();
  });

  it.each([
    ['wrong rounding', 'Gross margin 39.4%.', '39.4%'],
    ['over-precise rounding', 'Gross margin 39.3%, then 39.30%.', '39.30%'],
    ['derived difference', 'Revenue grew by 3,335.', '3,335'],
    ['derived growth', 'Revenue grew 7.4%.', '7.4%'],
    ['wrong 亿', 'Revenue 482.2亿.', '482.2亿'],
    ['wrong 万', 'Net income 674,300万.', '674,300万'],
    ['wrong bn', 'Revenue 48.3bn.', '48.3bn'],
    ['wrong m', 'Revenue 48,211m.', '48,211m'],
    ['wrong k', 'Revenue 48,211,000k.', '48,211,000k'],
    ['wrong 倍', 'P/E 11.5倍.', '11.5倍'],
    ['wrong x', 'P/E 11.5x.', '11.5x'],
    ['a count above the subjects', '共 7 家公司。', '7'],
    ['a sign the data does not have', 'Gross margin -39.3%.', '-39.3%'],
  ])('refuses %s', async (_label, markdown, token) => {
    expect((await checker())(markdown)).toContain(token);
  });

  it('takes evidence only from the cited blocks', async () => {
    const check = await checker();
    expect(check('Revenue 48,210.', ['b_compare'])).toBeNull();
    expect(check('Revenue 48,210.', ['b_peers'])).toContain('48,210');
  });

  // event_timeline w11: "HK$0.42 per share; ex-date 2026-12-12", "2.1M shares at HK$37.10–38.25 over 6 sessions",
  // "1 new share for every 10 held", "120M shares at HK$31.60, 4.8% discount".
  it('takes the numbers a cited timeline shows in its event text', async () => {
    const { store } = await openStore();
    let next = 0;
    const check = (markdown: string) => {
      const caller = turn(`t${++next}`);
      const outcome = composeReport(reportOver([cite('b_actions', 'event_timeline', renderFixture(store, caller, 'w11'))], markdown), caller, defaultReportExtensions(store));
      return outcome.ok ? null : outcome.failure.issues[0]!.message;
    };
    expect(check('An interim dividend of HK$0.42 per share, ex on 2026-12-12; a final of HK$0.88.')).toBeNull();
    expect(check('Shares bought at HK$37.10–38.25 over 6 sessions; 1 new share for every 10 held.')).toBeNull();
    expect(check('A placing at HK$31.60, a 4.8% discount.')).toBeNull();
    expect(check('An interim dividend of HK$0.43 per share.')).toContain('0.43');
    expect(check('A placing at a 4.9% discount.')).toContain('4.9%');
    expect(check('The two dividends total HK$1.30.')).toContain('1.30');
  });

  it('reads every figure of every finance snapshot, as a percent where the metric is one', () => {
    const withNumbers = new Set<string>();
    for (const { args, item } of [...GOLDEN, ...LIVE_UPDATES, ...ADDED]) {
      if (!('snapshotRef' in args)) continue;
      const evidence = financeEvidence(item as FinanceItem);
      for (const number of evidence) expect(Number.isFinite(number.value)).toBe(true);
      if (evidence.length > 0) withNumbers.add(item.component);
    }
    expect([...withNumbers].sort()).toEqual(Object.keys(FINANCE_PROPS).sort());
    const peers = financeEvidence(fixture('w08').item as FinanceItem);
    expect(peers).toContainEqual({ value: 14.2, unit: 'percent' });
    expect(peers).toContainEqual({ value: 11.4, unit: 'plain' });
    expect(peers).not.toContainEqual({ value: 14.2, unit: 'plain' });
    // ADR-056 D15: a KPI counts at its full amount, and a pp change is a plain number, never a percent change.
    const kpis = financeEvidence(fixture('key figures').item as FinanceItem);
    expect(kpis).toContainEqual({ value: 1245.6 * 1e8, unit: 'plain' });
    expect(kpis).toContainEqual({ value: 1.23, unit: 'percent' });
    expect(kpis).toContainEqual({ value: 0.3, unit: 'plain' });
    expect(kpis).not.toContainEqual({ value: 0.3, unit: 'percent' });
    expect(financeEvidence(fixture('trailing and nine-month comparison in trillions').item as FinanceItem))
      .toContainEqual({ value: 1.5 * 1e12, unit: 'plain' });
    // Every cell, both axes and the reference of a sensitivity grid are shown, so each is evidence.
    const grid = financeEvidence(fixture('valuation sensitivity').item as FinanceItem);
    for (const shown of [{ value: 48.3, unit: 'plain' }, { value: 8.5, unit: 'percent' }, { value: 2.5, unit: 'percent' }, { value: 41.85, unit: 'plain' }]) {
      expect(grid).toContainEqual(shown);
    }
    const actions = financeEvidence(fixture('w11').item as FinanceItem);
    expect(actions).toContainEqual({ value: 0.42, unit: 'plain' });
    expect(actions).toContainEqual({ value: 4.8, unit: 'percent' });
    // The event date and the year in a title are dates, not figures.
    expect(actions).not.toContainEqual({ value: 2026, unit: 'plain' });
    expect(actions).not.toContainEqual({ value: 2025, unit: 'plain' });
    // A link label names a source; its numbers are not event data.
    const w11 = fixture('w11').item as Extract<FinanceItem, { component: 'event_timeline' }>;
    const labelled = { ...w11, snapshot: { ...w11.snapshot, events: w11.snapshot.events.map((event) => ({ ...event, link: { label: 'Circular 7731, page 46', url: 'https://www.hkexnews.hk/index.htm' } })) } };
    const fromLabel = financeEvidence(labelled);
    expect(fromLabel).not.toContainEqual({ value: 7731, unit: 'plain' });
    expect(fromLabel).not.toContainEqual({ value: 46, unit: 'plain' });
  });
});

describe('the default forbidden terms', () => {
  it('refuses credential shapes and nothing else', async () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl';
    for (const text of [`Use ${jwt} to sign in.`, 'Set ANTHROPIC_API_KEY=abc123 first.', `The key is sk-${'a'.repeat(24)}.`]) {
      expect(credentialTerms.forbiddenTerm(text)).toBe('credential');
    }
    for (const text of ['Revenue grew.', 'AiphaBee', '建议买入']) expect(credentialTerms.forbiddenTerm(text)).toBeNull();

    const { store } = await openStore();
    const t1 = turn('t1');
    const blocks = [cite('b_compare', 'metric_compare', renderFixture(store, t1, 'w01'))];
    const failure = failureOf(composeReport(reportOver(blocks, `Sign in with ${jwt}.`), t1, defaultReportExtensions(store)));
    expect(failure).toEqual({
      error: 'REPORT_SPEC_INVALID', reason: 'forbidden_term',
      issues: [{ pointer: '/elements/3/props/markdown', keyword: 'forbidden_term', message: expect.any(String) }], truncated: false,
    });
    // The refusal never echoes the matched text.
    expect(JSON.stringify(failure)).not.toContain(jwt);
  });
});

describe('the report envelope', () => {
  it('stays within 2 KiB for the widest report the default registry can store', async () => {
    const ids = Array.from({ length: REPORT_LIMITS.maxBlocks }, (_, index) => `b_${index}`);
    const spec = reportOver(ids.map(blockId => cite(blockId, 'metric_compare', 'w1')), 'x', '\u0001'.repeat(80)) as ReportLayoutSpec;
    const attempt: ReportBlockAttempt = {
      attemptId: 'a1', status: 'ready', ref: `w${Number.MAX_SAFE_INTEGER}`, snapshot: { ref: `w${Number.MAX_SAFE_INTEGER}@100`, digest: 'c'.repeat(64) }, asOf: '2026-11-28',
    };
    const payload = composeReportPayload(`r${Number.MAX_SAFE_INTEGER}`, spec, Object.fromEntries(ids.map(id => [id, attempt])));
    if (!payload.ok) throw new Error(JSON.stringify(payload.error));
    const envelope = await buildReportEnvelope(payload.value, Array.from({ length: 8 }, (_, index) => `${index}`.padEnd(24, 'X')));
    expect(utf8Bytes(JSON.stringify(envelope))).toBeLessThanOrEqual(REPORT_LIMITS.maxEnvelopeBytes);
  });
});

describe('the store\'s reports table', () => {
  it('keeps a report under its Turn\'s thread', async () => {
    const { store } = await openStore();
    const t1 = turn('t1');
    store.recordInput('a1', WRITER.id, mainThreadId(WRITER.id), 'one');
    const compare = renderFixture(store, t1, 'w01');
    expect(composeReport(reportOver([cite('b_compare', 'metric_compare', compare)]), t1, defaultReportExtensions(store))).toEqual({ ok: true, value: { id: 'r1', rev: 1 } });
    expect(store.reports(WRITER.id)).toMatchObject([{ id: 'r1', threadId: mainThreadId(WRITER.id), anchor: 1, rev: 1 }]);
  });

  it('refuses a store of schema 15 and says to start fresh', async () => {
    const { file, close } = await openStore();
    close();
    const old = new DatabaseSync(file);
    old.exec(`UPDATE meta SET value = 15 WHERE key = 'schema';`);
    old.close();
    expect(() => HostStore.open(file)).toThrow(StoreFormatError);
    expect(() => HostStore.open(file)).toThrow(/schema 15; this Host reads only schema 17\. Start fresh/);
  });

  it('refuses a stored report that is not an L1 payload under its own id', async () => {
    const { store, file } = await openStore();
    expect(composeReport(VALID_SPEC, turn('t1'), goldenExtensions(store))).toMatchObject({ ok: true });
    const db = new DatabaseSync(file);
    cleanups.push(() => { db.close(); });
    const payload = (db.prepare('SELECT payload FROM reports WHERE id = 1').get() as { payload: string }).payload;
    for (const broken of [
      JSON.stringify({ ...JSON.parse(payload) as object, reportId: 'r2' }),
      JSON.stringify({ ...JSON.parse(payload) as object, blocks: [] }),
      '{',
    ]) {
      db.prepare('UPDATE reports SET payload = ? WHERE id = 1').run(broken);
      expect(() => store.report(WRITER.id, 'r1')).toThrow(StoreFormatError);
    }
    db.prepare('UPDATE reports SET payload = ?, items = ? WHERE id = 1').run(payload, '[{"ref":"x"}]');
    expect(() => store.reports(WRITER.id)).toThrow(StoreFormatError);
  });
});
