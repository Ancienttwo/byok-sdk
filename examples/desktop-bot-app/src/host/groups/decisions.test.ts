import { describe, expect, it } from 'vitest';
import type { Card, CollaborationState, Turn } from '@byok-sdk/bot-collaboration/host-kit';
import type { TaskApprovalSnapshot } from '@byok-sdk/server';
import type { LedgerState } from '@byok-sdk/server/execution-core';
import { hash } from '@byok-sdk/server/execution-core/canonical';
import { expandTopicRoots, topicDecisions, topicTaskTurns } from './decisions.ts';

type LedgerSlice = Pick<LedgerState, 'intents' | 'executions'>;
type StateSlice = Pick<CollaborationState, 'turns' | 'questions' | 'cards'>;

function makeTurn(overrides: Partial<Turn> & Pick<Turn, 'id' | 'root' | 'botId' | 'threadId'>): Turn {
  return {
    ordinal: 1,
    source: 'user',
    request: '',
    hop: 0,
    status: 'succeeded',
    conclusion: 'succeeded',
    ...overrides,
  };
}

function addIntent(ledger: LedgerSlice, turnId: string, taskId: string, offeredAt?: string): void {
  const id = hash(turnId);
  ledger.intents[id] = {
    id, key: turnId, source: 'user', execution: {} as never, waitUntil: 0,
    retry: { maxAttempts: 1, delaysMs: [], retryFailures: false },
    agent: 'bot', sequence: 1, phase: 'settled', generation: 0, taskId, notBefore: 0, attempts: 1, conclusion: 'succeeded',
  };
  ledger.executions[taskId] = {
    input: {} as never, submission: 'delivered', started: true,
    ...(offeredAt === undefined ? {} : { attempt: { offeredAt } as never }),
  };
}

function approvalSnapshot(taskId: string, items: Array<{ approvalId: string; summary?: string; status: 'pending' | 'approved' | 'rejected'; resolvedAt?: string }>): TaskApprovalSnapshot {
  return {
    taskId,
    dropped: 0,
    cursor: items.length,
    items: items.map((item, index) => ({
      kind: 'approval',
      approvalId: item.approvalId,
      lifecycle: item.status === 'pending' ? 'approval-requested' : 'approval-responded',
      status: item.status,
      correlation: item.status === 'pending' ? 'unpaired-request' : 'paired',
      firstRevision: index + 1,
      sourceRevisions: [index + 1],
      sourceEnvelopeIds: [`env-${taskId}-${index}`],
      ...(item.summary === undefined ? {} : { summary: item.summary }),
      ...(item.status === 'pending' ? {} : {
        decision: item.status === 'approved' ? 'approve' as const : 'reject' as const,
        resolvedBy: 'host' as const,
        resolvedAt: item.resolvedAt ?? new Date(0).toISOString(),
      }),
    })),
  };
}

describe('topicDecisions (#3049)', () => {
  it('derives single_choice, text, confirmable_action, and tool approvals across two Bots oldest first', () => {
    const tChoiceAt = Date.parse('2026-12-01T10:01:00.000Z');
    const tCardApproveAt = Date.parse('2026-12-01T10:02:00.000Z');
    const tTextAt = Date.parse('2026-12-01T10:03:00.000Z');
    const tToolApproveAt = Date.parse('2026-12-01T10:04:00.000Z');
    const tToolDeclineAt = Date.parse('2026-12-01T10:05:00.000Z');
    const tCardRejectAt = Date.parse('2026-12-01T10:06:00.000Z');

    const wMain = makeTurn({ id: 'w-main-1', root: 'w-main-1', botId: 'writer', threadId: 'main:writer', endedAt: tChoiceAt - 10_000 });
    const wAnswerId = hash(['answer', 'q-choice']);
    const wAnswer = makeTurn({ id: wAnswerId, root: wAnswerId, botId: 'writer', threadId: 'main:writer', source: 'answer', endedAt: tChoiceAt + 5_000 });

    const rChild = makeTurn({ id: 'r-child-1', root: 'r-root', botId: 'reader', threadId: 'thread:r1', source: 'thread_open', endedAt: tTextAt - 5_000 });
    const rAnswerId = hash(['answer', 'q-text']);
    const rAnswer = makeTurn({ id: rAnswerId, root: rAnswerId, botId: 'reader', threadId: 'thread:r1', source: 'answer', endedAt: tTextAt + 2_000 });

    const cardApproveResultId = hash(['action_result', 'c-approve']);
    const cardApproveResult = makeTurn({ id: cardApproveResultId, root: 'r-root', botId: 'reader', threadId: 'thread:r1', source: 'action_result' });
    const cardRejectResultId = hash(['action_result', 'c-reject']);
    const cardRejectResult = makeTurn({ id: cardRejectResultId, root: rAnswerId, botId: 'reader', threadId: 'thread:r1', source: 'action_result' });

    const otherTurn = makeTurn({ id: 'other-1', root: 'other-root', botId: 'writer', threadId: 'main:writer', endedAt: tChoiceAt });

    const state: StateSlice = {
      turns: {
        [wMain.id]: wMain,
        [wAnswer.id]: wAnswer,
        [rChild.id]: rChild,
        [rAnswer.id]: rAnswer,
        [cardApproveResult.id]: cardApproveResult,
        [cardRejectResult.id]: cardRejectResult,
        [otherTurn.id]: otherTurn,
      },
      questions: {
        'q-choice': {
          id: 'q-choice', turnId: wMain.id, answer: 'local',
          value: {
            question: 'Where to store drafts?',
            answerKind: 'single_choice',
            options: [
              { id: 'local', label: 'Keep local', consequence: 'Offline only' },
              { id: 'cloud', label: 'Sync cloud' },
            ],
            recommended: 'local',
          },
        },
        'q-unanswered': {
          id: 'q-unanswered', turnId: wMain.id,
          value: { question: 'Still open?', answerKind: 'text' },
        },
        'q-text': {
          id: 'q-text', turnId: rChild.id, answer: 'Q4 2026',
          value: { question: 'Which quarter?', answerKind: 'text' },
        },
        'q-other-topic': {
          id: 'q-other-topic', turnId: otherTurn.id, answer: 'Ignore me',
          value: { question: 'Other topic?', answerKind: 'text' },
        },
      },
      cards: {
        'c-approve': {
          id: 'c-approve', turnId: rChild.id, state: 'confirmed', expiresAt: tCardApproveAt + 86_400_000,
          action: { action: 'create_bot', summary: 'Create Analyst Bot', draft: {} },
        } satisfies Card,
        // Card proposed inside the child thread's `answer` continuation (tests root expansion through child-thread answers).
        'c-reject': {
          id: 'c-reject', turnId: rAnswer.id, state: 'rejected', expiresAt: tCardRejectAt + 86_400_000,
          action: { action: 'cloudflare_put_secret', summary: 'Rotate webhook secret', draft: {} },
        } satisfies Card,
        'c-pending': {
          id: 'c-pending', turnId: rChild.id, state: 'pending', expiresAt: tCardApproveAt + 86_400_000,
          action: { action: 'create_bot', summary: 'Pending card', draft: {} },
        } satisfies Card,
        'c-expired': {
          id: 'c-expired', turnId: rChild.id, state: 'expired', expiresAt: tCardApproveAt,
          action: { action: 'create_bot', summary: 'Expired card', draft: {} },
        } satisfies Card,
        'c-other': {
          id: 'c-other', turnId: otherTurn.id, state: 'confirmed', expiresAt: tCardApproveAt + 86_400_000,
          action: { action: 'create_bot', summary: 'Other topic card', draft: {} },
        } satisfies Card,
      },
    };

    const ledger: LedgerSlice = { intents: {}, executions: {} };
    addIntent(ledger, wAnswer.id, 'task-w-ans', new Date(tChoiceAt).toISOString());
    addIntent(ledger, cardApproveResult.id, 'task-c-app', new Date(tCardApproveAt).toISOString());
    addIntent(ledger, rAnswer.id, 'task-r-ans', new Date(tTextAt).toISOString());
    addIntent(ledger, cardRejectResult.id, 'task-c-rej', new Date(tCardRejectAt).toISOString());
    addIntent(ledger, rChild.id, 'task-r-child');
    addIntent(ledger, otherTurn.id, 'task-other');

    const rootsByBot = new Map<string, Set<string>>([
      ['writer', new Set(['w-main-1'])],
      ['reader', new Set(['r-root'])],
    ]);

    const expanded = expandTopicRoots(state, rootsByBot);
    expect(expanded.get('reader')?.has(rAnswerId)).toBe(true);
    expect([...topicTaskTurns(ledger, state, expanded).keys()].sort()).toEqual([
      'task-c-app', 'task-c-rej', 'task-r-ans', 'task-r-child', 'task-w-ans',
    ]);

    const approvalsByTask = new Map<string, TaskApprovalSnapshot>([
      ['task-r-child', approvalSnapshot('task-r-child', [
        { approvalId: 'ap-1', summary: 'Run git status', status: 'approved', resolvedAt: new Date(tToolApproveAt).toISOString() },
        { approvalId: 'ap-pending', summary: 'Still pending', status: 'pending' },
      ])],
      ['task-r-ans', approvalSnapshot('task-r-ans', [
        { approvalId: 'ap-2', summary: 'Delete staging bucket', status: 'rejected', resolvedAt: new Date(tToolDeclineAt).toISOString() },
      ])],
      ['task-other', approvalSnapshot('task-other', [
        { approvalId: 'ap-other', summary: 'Other topic tool', status: 'approved', resolvedAt: new Date(tToolApproveAt).toISOString() },
      ])],
    ]);

    expect(topicDecisions({ ledger, state, rootsByBot, approvalsByTask })).toEqual([
      { at: tChoiceAt, botId: 'writer', kind: 'choice', question: 'Where to store drafts?', answer: 'Keep local', consequence: 'Offline only', by: 'owner' },
      { at: tCardApproveAt, botId: 'reader', kind: 'approve', question: 'Create Analyst Bot', answer: 'approve', by: 'owner' },
      { at: tTextAt, botId: 'reader', kind: 'text', question: 'Which quarter?', answer: 'Q4 2026', by: 'owner' },
      { at: tToolApproveAt, botId: 'reader', kind: 'approve', question: 'Run git status', answer: 'approve', by: 'owner' },
      { at: tToolDeclineAt, botId: 'reader', kind: 'decline', question: 'Delete staging bucket', answer: 'decline', by: 'owner' },
      { at: tCardRejectAt, botId: 'reader', kind: 'decline', question: 'Rotate webhook secret', answer: 'decline', by: 'owner' },
    ]);
  });

  it('omits consequence when the chosen option has none', () => {
    const turn = makeTurn({ id: 't1', root: 't1', botId: 'writer', threadId: 'main:writer', endedAt: 1000 });
    const state: StateSlice = {
      turns: { t1: turn },
      questions: {
        q1: {
          id: 'q1', turnId: 't1', answer: 'b',
          value: {
            question: 'Format?', answerKind: 'single_choice', recommended: 'a',
            options: [{ id: 'a', label: 'PDF', consequence: 'Fixed layout' }, { id: 'b', label: 'Markdown' }],
          },
        },
      },
      cards: {},
    };
    const decisions = topicDecisions({
      ledger: { intents: {}, executions: {} },
      state,
      rootsByBot: new Map([['writer', new Set(['t1'])]]),
    });
    expect(decisions).toEqual([{ at: 1000, botId: 'writer', kind: 'choice', question: 'Format?', answer: 'Markdown', by: 'owner' }]);
    expect('consequence' in decisions[0]!).toBe(false);
    expect('note' in decisions[0]!).toBe(false);
  });
});
