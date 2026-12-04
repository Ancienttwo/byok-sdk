import type { CollaborationState, Delegation, Turn } from '@byok-sdk/bot-collaboration/host-kit';
import { describe, expect, it } from 'vitest';
import type { BotRow, TurnRecord } from '../store/types.ts';
import { GROUP_LIMIT, groupThreads, mainThreadId, ThreadIndex, threadTitle, type ThreadSources, type ThreadSummary } from './project.ts';
import { THREAD_STATUSES, threadStatus, type ThreadFacts, type ThreadState } from './status.ts';

const none: ThreadFacts = { closed: false, open: [], questions: [], approvals: 0, delegations: [] };

/** Fixture vectors for the pure status function (ADR-057 D6 order: resolved > needs you > working > waiting > idle). */
const VECTORS: readonly (readonly [string, Partial<ThreadFacts>, ThreadState])[] = [
  ['nothing open is idle', {}, { status: 'idle' }],
  ['a closed thread is resolved, with its verdict', { closed: true, verdict: 'answered', questions: ['q'] }, { status: 'resolved', reason: { kind: 'verdict', verdict: 'answered' } }],
  ['a closed thread without a verdict', { closed: true }, { status: 'resolved' }],
  ['a question needs the owner first', { questions: ['Include the Windows fixes?', 'later'], approvals: 2, open: [{ turnId: 't' }] },
    { status: 'needs_you', reason: { kind: 'question', question: 'Include the Windows fixes?' } }],
  ['pending approvals need the owner', { approvals: 2, open: [{ turnId: 't' }] }, { status: 'needs_you', reason: { kind: 'approval', count: 2 } }],
  ['a blocked Turn needs the owner', { open: [{ turnId: 't1' }, { turnId: 't2', blocked: 'device_not_bound' }] },
    { status: 'needs_you', reason: { kind: 'blocked', code: 'device_not_bound' } }],
  ['an open Turn with nothing ahead is working', { open: [{ turnId: 't' }], delegations: [{ botId: 'b', threadId: 'x' }] }, { status: 'working' }],
  ['an open Turn behind another thread waits, saying behind whom', { open: [{ turnId: 't' }], ahead: { threadId: 'main:a', title: null, turns: 2 } },
    { status: 'waiting', reason: { kind: 'queued', after: { threadId: 'main:a', title: null }, ahead: 2 } }],
  ['an open delegation waits on its target', { delegations: [{ botId: 'b', threadId: 'delegation:d1' }, { botId: 'c', threadId: 'delegation:d2' }] },
    { status: 'waiting', reason: { kind: 'delegation', botId: 'b', threadId: 'delegation:d1', count: 2 } }],
];

describe('threadStatus', () => {
  it.each(VECTORS)('%s', (_name, facts, expected) => {
    expect(threadStatus({ ...none, ...facts })).toEqual(expected);
  });

  it('never yields ready_for_review before the last-viewed fact exists (phase 2)', () => {
    const results = VECTORS.map(([, facts]) => threadStatus({ ...none, ...facts }).status);
    expect(results).not.toContain('ready_for_review');
    expect(THREAD_STATUSES).toEqual(['needs_you', 'working', 'ready_for_review', 'waiting', 'idle', 'resolved']);
  });
});

describe('threadTitle', () => {
  it('keeps the first line and cuts it to 80 code points', () => {
    expect(threadTitle('  Draft the   notes\nwith detail')).toBe('Draft the notes');
    const long = threadTitle('字'.repeat(100));
    expect([...long]).toHaveLength(80);
    expect(long.endsWith('…')).toBe(true);
  });
});

const bot = (id: string, archived = false): BotRow => ({ id, name: id.toUpperCase(), role: 'r', persona: 'p', model: 'm', archived });
const turn = (id: string, botId: string, extra: Partial<Turn> = {}): Turn =>
  ({ id, root: id, botId, source: 'user', request: '', hop: 0, status: 'succeeded', conclusion: 'succeeded', ...extra }) as Turn;
const record = (seq: number, value: Turn): TurnRecord => ({ turnId: value.id, botId: value.botId, root: value.root, seq, projection: { ...value, owner: 'host' } });
const delegation = (id: string, from: string, fromTurnId: string, to: string, extra: Partial<Delegation> = {}): Delegation =>
  ({ id, root: fromTurnId, fromBotId: from, fromTurnId, fromTaskId: `${fromTurnId}:task`, index: 0, toBotId: to, request: `Work ${id}\nmore`,
    hop: 1, chainTurnIds: [id], batch: 'b', status: 'running', revision: 0, ...extra }) as Delegation;

function sources(state: Partial<Pick<CollaborationState, 'turns' | 'questions' | 'delegations'>>, extra: Partial<ThreadSources> = {}): ThreadSources {
  return {
    bots: [bot('a'), bot('b'), bot('c')],
    state: { turns: {}, questions: {}, delegations: {}, ...state },
    records: new Map(), times: [], approvals: new Map(),
    ...extra,
  };
}

describe('ThreadIndex', () => {
  it('gives every Bot a main thread and a thread per cross-Bot delegation it received', () => {
    const d = delegation('d1', 'a', 'ta', 'b');
    const index = new ThreadIndex(sources({
      turns: { ta: turn('ta', 'a', { status: 'processing', conclusion: undefined }), d1: turn('d1', 'b', { source: 'bot_request', hop: 1, root: 'ta', delegationId: 'd1', status: 'processing', conclusion: undefined }) },
      delegations: { d1: d },
    }));
    expect(index.threads('a').map(thread => thread.id)).toEqual([mainThreadId('a')]);
    expect(index.threads('b')).toEqual([
      expect.objectContaining({ id: mainThreadId('b'), origin: 'main', title: null, status: 'idle' }),
      expect.objectContaining({ id: 'delegation:d1', origin: 'delegation', title: 'Work d1', from: 'a', status: 'working' }),
    ]);
    expect(index.threadOf('b', 'd1')).toBe('delegation:d1');
    // A's main runs its own Turn, so it works; the card names B's thread.
    expect(index.thread(mainThreadId('a'))).toMatchObject({ status: 'working' });
    expect(index.cards('a', mainThreadId('a'))).toEqual([{ delegationId: 'd1', anchorTurnId: 'ta', thread: expect.objectContaining({ id: 'delegation:d1' }) }]);
    expect(index.activity('b')).toEqual({ status: 'working', threadId: 'delegation:d1', title: 'Work d1' });
  });

  it('keeps a continuation in its own thread: a self-delegation is never a thread', () => {
    const index = new ThreadIndex(sources({
      turns: {
        d1: turn('d1', 'b', { source: 'bot_request', hop: 1, root: 'ta', delegationId: 'd1' }),
        c1: turn('c1', 'b', { source: 'continuation', root: 'ta', delegationId: 'd1', status: 'queued', conclusion: undefined }),
        m1: turn('m1', 'b'), m2: turn('m2', 'b', { source: 'continuation', root: 'm1', status: 'queued', conclusion: undefined }),
      },
      delegations: { d1: delegation('d1', 'a', 'ta', 'b') },
    }));
    expect(index.threads('b').map(thread => thread.id)).toEqual([mainThreadId('b'), 'delegation:d1']);
    expect(index.threadOf('b', 'c1')).toBe('delegation:d1');
    expect(index.threadOf('b', 'm2')).toBe(mainThreadId('b'));
  });

  it('waits behind another thread of the same Bot, naming it', () => {
    const index = new ThreadIndex(sources({
      turns: {
        d1: turn('d1', 'b', { source: 'bot_request', hop: 1, root: 'ta', delegationId: 'd1', status: 'processing', conclusion: undefined }),
        u1: turn('u1', 'b', { status: 'queued', conclusion: undefined }),
      },
      delegations: { d1: delegation('d1', 'a', 'ta', 'b') },
    }));
    expect(index.thread(mainThreadId('b'))).toMatchObject({
      status: 'waiting', reason: { kind: 'queued', after: { threadId: 'delegation:d1', title: 'Work d1' }, ahead: 1 },
    });
    expect(index.thread('delegation:d1')).toMatchObject({ status: 'working' });
  });

  it('puts a question, an approval and a blocked Turn in the thread of their Turn', () => {
    const index = new ThreadIndex(sources({
      turns: {
        d1: turn('d1', 'b', { source: 'bot_request', hop: 1, root: 'ta', delegationId: 'd1' }),
        u1: turn('u1', 'c', { status: 'processing', conclusion: undefined }),
        u2: turn('u2', 'a', { status: 'blocked', blockedReason: 'model_unavailable', conclusion: undefined }),
      },
      questions: { q1: { id: 'q1', turnId: 'd1', value: { question: 'Which week?', answerKind: 'text' } } },
      delegations: { d1: delegation('d1', 'a', 'ta', 'b') },
    }, { approvals: new Map([['u1', 3]]) }));
    expect(index.thread('delegation:d1')).toMatchObject({ status: 'needs_you', reason: { kind: 'question', question: 'Which week?' } });
    expect(index.thread(mainThreadId('c'))).toMatchObject({ status: 'needs_you', reason: { kind: 'approval', count: 3 } });
    expect(index.thread(mainThreadId('a'))).toMatchObject({ status: 'needs_you', reason: { kind: 'blocked', code: 'model_unavailable' } });
    expect(index.activity('b')).toMatchObject({ status: 'needs_you', threadId: 'delegation:d1' });
  });

  it('waits on an open delegation it sent; resolves a delegation thread with its verdict', () => {
    const index = new ThreadIndex(sources({
      turns: { ta: turn('ta', 'a'), d1: turn('d1', 'b', { source: 'bot_request', hop: 1, root: 'ta', delegationId: 'd1' }) },
      delegations: { d1: delegation('d1', 'a', 'ta', 'b', { status: 'reply_pending' }), d2: delegation('d2', 'a', 'ta', 'c', { status: 'resolved', verdict: 'refused' }) },
    }));
    expect(index.thread(mainThreadId('a'))).toMatchObject({ status: 'waiting', reason: { kind: 'delegation', botId: 'b', threadId: 'delegation:d1', count: 1 } });
    expect(index.thread('delegation:d2')).toMatchObject({ status: 'resolved', reason: { kind: 'verdict', verdict: 'refused' } });
    expect(index.cards('a', mainThreadId('a')).map(card => card.delegationId)).toEqual(['d1', 'd2']);
  });

  it('keeps a delegation thread and its card from the store records once K8 retained the delegation', () => {
    const request = turn('d1', 'b', { source: 'bot_request', hop: 1, root: 'ta', request: 'Summarize open PRs', delegationId: 'd1' });
    const reply = turn('r1', 'a', { source: 'bot_reply', root: 'ta', replies: [{ delegationId: 'd1', from: 'b', request: 'Summarize open PRs', verdict: 'answered' }] });
    const index = new ThreadIndex(sources({}, {
      records: new Map([['a', [record(1, turn('ta', 'a')), record(3, reply)]], ['b', [record(2, request)]]]),
      times: [{ botId: 'b', turnId: 'd1', at: 50 }, { botId: 'b', at: 10 }],
    }));
    expect(index.thread('delegation:d1')).toEqual({
      id: 'delegation:d1', botId: 'b', origin: 'delegation', title: 'Summarize open PRs', from: 'a', status: 'resolved',
      reason: { kind: 'verdict', verdict: 'answered' }, at: 50,
    });
    expect(index.thread(mainThreadId('b'))).toMatchObject({ at: 10 });
    expect(index.cards('a', mainThreadId('a'))).toEqual([{ delegationId: 'd1', anchorTurnId: 'r1', thread: expect.objectContaining({ id: 'delegation:d1' }) }]);
  });

  it('keeps a delegation refused at admission from the sender\'s report once K8 retained it', () => {
    // A refused delegation never had a bot_request Turn: only the reply entry names its target, request and verdict.
    const reply = turn('r1', 'a', { source: 'bot_reply', root: 'ta', replies: [{ delegationId: 'd9', from: 'c', request: 'Check the budget', verdict: 'refused', reason: 'budget_exhausted' }] });
    const index = new ThreadIndex(sources({}, { records: new Map([['a', [record(1, turn('ta', 'a')), record(2, reply)]]]) }));
    expect(index.thread('delegation:d9')).toEqual({
      id: 'delegation:d9', botId: 'c', origin: 'delegation', title: 'Check the budget', from: 'a', status: 'resolved',
      reason: { kind: 'verdict', verdict: 'refused' },
    });
    expect(index.cards('a', mainThreadId('a'))).toEqual([{ delegationId: 'd9', anchorTurnId: 'r1', thread: expect.objectContaining({ id: 'delegation:d9' }) }]);
  });

  it('keeps an owner Turn and its replies in main when a chain comes back to its Bot (A -> B -> A)', () => {
    // After retention: A's owner Turn sent d1 to B, B sent d2 back to A, and both replies came home. Root and hop tell
    // the incoming thread's Turns (hop 2) from A's main (hop 0).
    const index = new ThreadIndex(sources({}, {
      records: new Map([
        ['a', [
          record(1, turn('ta', 'a')),
          record(3, turn('d2', 'a', { source: 'bot_request', hop: 2, root: 'ta', delegationId: 'd2' })),
          record(4, turn('r2', 'a', { source: 'bot_reply', hop: 2, root: 'ta', replies: [{ delegationId: 'd3', from: 'c', request: 'Look it up', verdict: 'answered' }] })),
          record(6, turn('r1', 'a', { source: 'bot_reply', root: 'ta', replies: [{ delegationId: 'd1', from: 'b', request: 'Ask A back', verdict: 'answered' }] })),
        ]],
        ['b', [record(2, turn('d1', 'b', { source: 'bot_request', hop: 1, root: 'ta', delegationId: 'd1' }))]],
        ['c', [record(5, turn('d3', 'c', { source: 'bot_request', hop: 3, root: 'ta', delegationId: 'd3' }))]],
      ]),
    }));
    expect(index.threadOf('a', 'ta')).toBe(mainThreadId('a'));
    expect(index.threadOf('a', 'r1')).toBe(mainThreadId('a'));
    expect(index.threadOf('a', 'd2')).toBe('delegation:d2');
    expect(index.threadOf('a', 'r2')).toBe('delegation:d2');
    expect(index.cards('a', mainThreadId('a')).map(card => card.delegationId)).toEqual(['d1']);
    expect(index.cards('a', 'delegation:d2').map(card => card.delegationId)).toEqual(['d3']);
  });

  it('groups the board without idle threads or archived Bots, needs-you first', () => {
    const index = new ThreadIndex(sources({
      turns: { u1: turn('u1', 'a', { status: 'processing', conclusion: undefined }) },
      questions: { q1: { id: 'q1', turnId: 'u1', value: { question: 'Go?', answerKind: 'text' } } },
    }, { bots: [bot('a'), bot('b'), bot('z', true)] }));
    expect(index.groups(['a', 'b'], { omitIdle: true })).toEqual([
      { status: 'needs_you', threads: [expect.objectContaining({ id: mainThreadId('a') })], total: 1 },
    ]);
    expect(index.groups(['a', 'b']).map(group => group.status)).toEqual(['needs_you', 'idle']);
  });
});

describe('groupThreads', () => {
  it('orders groups by status, threads most recent first, and cuts a group at the limit', () => {
    const at = (id: string, status: ThreadSummary['status'], time?: number): ThreadSummary =>
      ({ id, botId: 'b', origin: 'delegation', title: id, status, ...(time === undefined ? {} : { at: time }) });
    const resolved = Array.from({ length: GROUP_LIMIT + 5 }, (_, n) => at(`r${n}`, 'resolved', n));
    const groups = groupThreads([at('w', 'waiting'), at('i1', 'idle', 1), at('i2', 'idle', 2), ...resolved, at('n', 'needs_you')]);
    expect(groups.map(group => group.status)).toEqual(['needs_you', 'waiting', 'idle', 'resolved']);
    expect(groups[2]!.threads.map(thread => thread.id)).toEqual(['i2', 'i1']);
    expect(groups[3]).toMatchObject({ total: GROUP_LIMIT + 5 });
    expect(groups[3]!.threads).toHaveLength(GROUP_LIMIT);
    expect(groups[3]!.threads[0]!.id).toBe(`r${GROUP_LIMIT + 4}`);
  });
});
