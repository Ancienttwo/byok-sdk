import { expect, it } from 'vitest';
import type { BotTurnOutcome } from '@byok-sdk/protocol';
import { hash } from '@byok-sdk/server/execution-core/canonical';
import { addTurn, type Turn } from './turn';
import { admitUserInput, COALESCE_DEFAULTS, type BotFacts, type InputFields } from './coalesce';
import type { AutonomyGate } from './autonomy';
import { outcomeSchema, type ContextState } from './schema';
import { applyBotForward, applyOpenThread, closeThread, markThreadViewed, openOwnerThread, ownerForward, reopenThread, setReaction, type ThreadActionState } from './thread-actions';
import { addMainThread, addThread, BOT_THREAD_OPEN_MAX, cutTitle, mainThreadId, REACTION_MAX_PER_VIEWER, reactionMessageKey, routineThreadId, THREAD_OPEN_LIMIT, ThreadError, threadStatus,
  type ThreadFacts, type ThreadStatus } from './threads';
import { commitCommand, isKeyless, type CommandState } from './commands';

/** ADR-057 acceptance on plain rows: two Bots with their main threads, and an owner Turn of `main` in its main thread. */
const auto: AutonomyGate = { autonomy: 'auto', record: () => { throw new Error('auto records nothing'); } };
const MAIN = mainThreadId('main');
function setup() {
  const bot = (id: string) => ({ id, name: id, role: 'Member', mainBot: id === 'main', archived: false, readyRevision: '1',
    execution: { deviceId: 'device', payload: { agentRef: { agentId: id, profileRevision: '1' } } } });
  const state = {
    team: { bots: { main: bot('main'), helper: bot('helper') }, rooms: {}, rounds: {}, seats: {}, roots: {}, notes: [], homeOperations: [] },
    threads: {}, threadViews: {}, reactions: {}, turns: {}, budgets: {}, delegations: {}, batches: {}, units: {}, replies: {}, rejected: [], audit: [],
    cards: {}, questions: {}, sequence: 0, inputs: {}, inputBatches: {},
  } as unknown as ThreadActionState & ContextState;
  addMainThread(state, 'main', 0); addMainThread(state, 'helper', 0);
  const owner = addTurn(state, { id: 'owner', root: 'owner', source: 'user', request: 'Plan the week', botId: 'main', threadId: MAIN, hop: 0, authority: 'owner' });
  const refused: Array<[string, string]> = [];
  const accept = (action: string, work: () => void) => {
    try { work(); } catch (error) { refused.push([action, error instanceof ThreadError ? error.code : String(error)]); }
  };
  return { state, owner, refused, accept };
}
const opens = (...ids: string[]): BotTurnOutcome => ({ open_thread: ids.map((localId, n) => ({ localId, title: `Thread ${n}`, request: `Work ${n}` })) }) as never;
/** The Host's `contentDigest`. The rules import no Node module, so the test uses Web Crypto. */
const digest = async (text: string) => `sha256:${Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))).toString('hex')}`;

it('D3: a root opens at most four threads, and the fifth open_thread is refused with thread_budget_exhausted', () => {
  const { state, owner, refused, accept } = setup();
  applyOpenThread(state, owner, 'task-1', opens('new_thread_1', 'new_thread_2', 'new_thread_3'), 1, accept, auto);
  // A continuation of the same root shares its budget.
  const next = addTurn(state, { id: 'next', root: owner.root, source: 'continuation', request: 'More', botId: 'main', threadId: MAIN, hop: 0, authority: 'owner' });
  applyOpenThread(state, next, 'task-2', opens('new_thread_1', 'new_thread_2'), 2, accept, auto);
  expect(state.budgets[owner.root]!.thread).toBe(THREAD_OPEN_LIMIT);
  expect(refused).toEqual([['open_thread', 'thread_budget_exhausted']]);
  const opened = Object.values(state.threads).filter(thread => thread.origin === 'bot');
  expect(opened).toHaveLength(4);
  // Each new thread starts with a thread_open Turn that inherits the root, hop and authority, and names its parent thread.
  for (const thread of opened) {
    expect(thread).toMatchObject({ botId: 'main', state: 'open', parentThreadId: MAIN });
    expect(state.turns[hash(['thread_open', thread.id])]).toMatchObject({ source: 'thread_open', root: owner.root, hop: 0, authority: 'owner', threadId: thread.id });
  }
  // A replayed outcome opens nothing new and spends nothing.
  applyOpenThread(state, owner, 'task-1', opens('new_thread_1'), 3, accept, auto);
  expect(state.budgets[owner.root]!.thread).toBe(THREAD_OPEN_LIMIT);
});

it('D3: a Bot has at most eight open bot threads; the ninth is refused with bot_thread_limit and spends no budget', () => {
  const { state, owner, refused, accept } = setup();
  for (let n = 0; n < BOT_THREAD_OPEN_MAX; n++) addThread(state, { id: `bot-${n}`, botId: 'main', title: `T${n}`, origin: 'bot', createdAt: 0 });
  // Another Bot's bot threads do not count.
  addThread(state, { id: 'helper-bot', botId: 'helper', title: 'H', origin: 'bot', createdAt: 0 });
  applyOpenThread(state, owner, 'task', opens('new_thread_1'), 1, accept, auto);
  expect(refused).toEqual([['open_thread', 'bot_thread_limit']]);
  expect(state.budgets[owner.root]!.thread).toBe(0);
  // A closed bot thread frees a slot.
  state.threads['bot-0']!.state = 'closed';
  applyOpenThread(state, owner, 'task', opens('new_thread_1'), 2, accept, auto);
  expect(refused).toHaveLength(1);
});

it('D3: an observing Bot records open_thread as a would-do and opens nothing', () => {
  const { state, owner, refused, accept } = setup();
  const recorded: unknown[] = [];
  applyOpenThread(state, owner, 'task', opens('new_thread_1'), 1, accept, { autonomy: 'observe', record: (action, index, detail) => { recorded.push([action, index, detail]); } });
  expect(recorded).toEqual([['open_thread', 0, { localId: 'new_thread_1', title: 'Thread 0', request: 'Work 0' }]]);
  expect(refused).toEqual([]);
  expect(Object.values(state.threads).some(thread => thread.origin === 'bot')).toBe(false);
});

it('D4b: a forwarded Bot reply has bot authority, so its Turn gets no management, and a body that does not match is refused', async () => {
  const { state, owner } = setup();
  owner.status = 'succeeded'; owner.conclusion = 'succeeded';
  const body = 'The draft is ready.';
  state.replies.task = { turnId: owner.id, messageId: 'm1', contentHash: await digest(body), contentType: 'text/markdown', acceptedAt: 0 };
  const target = openOwnerThread(state, 'main', { requestId: 'r1', title: 'Review' }, 1);
  const other = await digest('Another text');
  expect(() => ownerForward(state, { turnId: owner.id }, { botId: 'main', threadId: target, body: { text: 'Another text', digest: other } }))
    .toThrow(expect.objectContaining({ code: 'content_mismatch' }));
  expect(() => ownerForward(state, { turnId: owner.id }, { botId: 'main', threadId: target })).toThrow(expect.objectContaining({ code: 'content_mismatch' }));
  const id = ownerForward(state, { turnId: owner.id }, { botId: 'main', threadId: target, note: 'Check this', body: { text: body, digest: await digest(body) } });
  const forwarded = state.turns[id]!;
  expect(forwarded).toMatchObject({ source: 'user', root: id, threadId: target, authority: 'bot', forwardedFrom: { turnId: owner.id } });
  expect(forwarded.request).toContain(body);
  // The Main Bot's management actions need owner authority (§6.1), so a forwarded Bot reply cannot reach them.
  const schema = outcomeSchema('main', state, forwarded);
  for (const action of ['create_bot', 'update_bot', 'delete_bot', 'team_note', 'cancel_delegation']) expect(schema.properties).not.toHaveProperty(action);
  // An owner input keeps owner authority.
  const input = ownerForward(state, { turnId: owner.id, inputId: owner.id }, { botId: 'main', threadId: target });
  expect(state.turns[input]).toMatchObject({ authority: 'owner', forwardedFrom: { turnId: owner.id, inputId: owner.id } });
});

it('D4b: a repeat forward of the same message to the same thread is the same Turn and spends nothing', () => {
  const { state, owner, refused, accept } = setup();
  const target = openOwnerThread(state, 'main', { requestId: 'r1', title: 'Errands' }, 1);
  const first = ownerForward(state, { turnId: owner.id, inputId: owner.id }, { botId: 'main', threadId: target });
  expect(ownerForward(state, { turnId: owner.id, inputId: owner.id }, { botId: 'main', threadId: target })).toBe(first);
  // A Bot forward of its own owner input spends the root's thread budget once, and a repeat spends nothing.
  const forward = { forward_to_thread: [{ messageRef: owner.id, threadId: target }] } as unknown as BotTurnOutcome;
  const other = openOwnerThread(state, 'main', { requestId: 'r2', title: 'Other' }, 1);
  const toOther = { forward_to_thread: [{ messageRef: owner.id, threadId: other, note: 'For you' }] } as unknown as BotTurnOutcome;
  applyBotForward(state, owner, toOther, accept);
  applyBotForward(state, owner, toOther, accept);
  expect(state.budgets[owner.root]!.thread).toBe(1);
  const botForward = Object.values(state.turns).find(turn => turn.source === 'forward')!;
  expect(botForward).toMatchObject({ root: owner.root, threadId: other, authority: 'owner' });
  // The owner already forwarded it to `target`: the Bot's forward there is that same Turn.
  applyBotForward(state, owner, forward, accept);
  expect(state.budgets[owner.root]!.thread).toBe(1);
  expect(refused).toEqual([]);
  // A forward Turn cannot forward again.
  applyBotForward(state, botForward, forward, accept);
  expect(refused).toEqual([['forward_to_thread', 'not_forwardable']]);
});

it('D1, D4: inputs that alternate between two threads of a busy Bot coalesce per thread', () => {
  const { state } = setup();
  const a = openOwnerThread(state, 'main', { requestId: 'a', title: 'A' }, 0), b = openOwnerThread(state, 'main', { requestId: 'b', title: 'B' }, 0);
  const busy: BotFacts = { busy: true, configKey: ['1', 'default'], archived: false };
  const input = (key: string, threadId: string): InputFields => ({ id: hash(['user', threadId, key]), key, botId: 'main', threadId, request: key, sender: 'owner', authority: 'owner' });
  const order = [['a1', a], ['b1', b], ['a2', a], ['b2', b]] as const;
  order.forEach(([key, thread], n) => admitUserInput(state, input(key, thread), { bot: busy }, COALESCE_DEFAULTS, 1000 + n));
  const batches = Object.values(state.inputBatches!);
  expect(batches.map(batch => [batch.threadId, batch.inputIds.length, batch.state])).toEqual([[a, 2, 'open'], [b, 2, 'open']]);
  // The next Turn of the Bot seals both, in the order they opened, each in its own thread.
  const next = addTurn(state, { id: 'answer', root: 'owner', source: 'answer', request: 'x', botId: 'main', threadId: MAIN, hop: 0, authority: 'owner' });
  const sealed = Object.values(state.turns).filter(turn => turn.inputIds);
  expect(sealed.map(turn => turn.threadId)).toEqual([a, b]);
  expect(Object.keys(state.turns).indexOf(next.id)).toBeGreaterThan(Object.keys(state.turns).indexOf(sealed[1]!.id));
});

it('D4a: closing a thread disposes of its open work, refuses new Turns there, and reopening revives nothing', () => {
  const { state } = setup();
  const thread = openOwnerThread(state, 'main', { requestId: 'r', title: 'Trip' }, 0);
  const turn = (id: string): Turn => addTurn(state, { id, root: id, source: 'user', request: id, botId: 'main', threadId: thread, hop: 0, authority: 'owner' });
  const queued = turn('queued'), frozen = turn('frozen'), running = turn('running'), done = turn('done');
  done.status = 'succeeded'; done.conclusion = 'succeeded';
  state.cards.c = { id: 'c', turnId: done.id, action: { action: 'send_message', summary: 'Send', draft: { text: 'x' } }, state: 'pending', expiresAt: 10 };
  state.questions.q = { id: 'q', turnId: done.id, value: { question: 'Which?', answerKind: 'text' } };
  admitUserInput(state, { id: 'later', key: 'later', botId: 'main', threadId: thread, request: 'later', sender: 'owner', authority: 'owner' },
    { bot: { busy: true, configKey: ['1', 'default'], archived: false } }, COALESCE_DEFAULTS, 1);
  const published: string[] = [];
  const facts = { intent: (id: string) => id === 'frozen' || id === 'running' ? { taskId: `task-${id}` } : undefined, submitted: (id: string) => id === 'running' };
  expect(closeThread(state, thread, 5, facts, key => { published.push(key); }, false)).toEqual({ cancel: ['frozen'], deliver: false });
  expect(state.threads[thread]).toMatchObject({ state: 'closed', closedAt: 5 });
  expect(queued).toMatchObject({ status: 'failed', conclusion: 'cancelled' });
  expect(published).toEqual([`bot-turn:${queued.id}`]);
  expect(running.conclusion).toBeUndefined();
  expect(state.cards.c!.state).toBe('expired');
  expect(state.questions.q!.closed).toBe(true);
  expect(Object.values(state.inputBatches!)).toEqual([expect.objectContaining({ state: 'sealed', sealReason: 'thread_closed' })]);
  expect(() => turn('new')).toThrow(expect.objectContaining({ code: 'thread_closed' }));
  // A repeat close changes nothing. The main thread never closes; an open routine's thread waits for the routine to end.
  expect(closeThread(state, thread, 6, facts, () => {}, false)).toEqual({ cancel: [], deliver: false });
  expect(() => closeThread(state, MAIN, 6, facts, () => {}, false)).toThrow(expect.objectContaining({ code: 'main_thread' }));
  addThread(state, { id: routineThreadId('main', 'r1'), botId: 'main', title: 'Daily', origin: 'routine', createdAt: 0 });
  expect(() => closeThread(state, routineThreadId('main', 'r1'), 6, facts, () => {}, true)).toThrow(expect.objectContaining({ code: 'routine_open' }));
  reopenThread(state, thread);
  expect(state.threads[thread]).not.toHaveProperty('closedAt');
  expect([queued.conclusion, state.cards.c!.state, state.questions.q!.closed]).toEqual(['cancelled', 'expired', true]);
});

it('D7: openThread only creates the thread, idempotently by requestId; the first message comes through input', () => {
  const { state } = setup();
  const turns = Object.keys(state.turns).length;
  const id = openOwnerThread(state, 'main', { requestId: 'r1', title: 'Trip' }, 1);
  expect(openOwnerThread(state, 'main', { requestId: 'r1', title: 'Trip' }, 2)).toBe(id);
  expect(state.threads[id]).toEqual({ id, botId: 'main', title: 'Trip', origin: 'owner', state: 'open', createdAt: 1 });
  expect(Object.keys(state.turns)).toHaveLength(turns);
  expect(() => openOwnerThread(state, 'main', { requestId: 'r2', title: ' ' }, 1)).toThrow(expect.objectContaining({ code: 'invalid_title' }));
  expect(() => openOwnerThread(state, 'main', { requestId: 'r3', title: 'x'.repeat(81) }, 1)).toThrow(expect.objectContaining({ code: 'invalid_title' }));
  state.sequence = 7;
  expect(markThreadViewed(state, id, 'owner')).toBe(7);
  expect(state.threadViews[id]).toEqual({ owner: 7 });
});

const OPEN = { id: 't', botId: 'main', title: 'T', origin: 'owner', state: 'open', createdAt: 0 } as const;
const facts = (fields: Partial<ThreadFacts> = {}): ThreadFacts => ({ turns: [], questions: [], cards: [], actions: [], delegations: [], ahead: [], ...fields });
const queuedTurn = { id: 'q', status: 'queued' }, endedTurn = { id: 'e', status: 'succeeded', conclusion: 'succeeded', endSeq: 4, statusNote: 'Waiting on quotes' };
/** D6 vectors: one row per status and reason, and the priority between them. */
const STATUS_VECTORS: Array<[string, typeof OPEN | { state: 'closed'; closedAt: number }, ThreadFacts, Omit<ThreadStatus, 'threadId'>]> = [
  ['a closed thread is resolved', { state: 'closed', closedAt: 9 }, facts({ questions: ['q1'] }), { status: 'resolved', reason: { kind: 'closed', closedAt: 9 } }],
  ['a question needs the owner before a card', OPEN, facts({ questions: ['q1'], cards: ['c1'], running: 'r' }), { status: 'needs_you', reason: { kind: 'question', questionId: 'q1' } }],
  ['a pending card needs the owner', OPEN, facts({ cards: ['c1'], running: 'r' }), { status: 'needs_you', reason: { kind: 'card', cardId: 'c1' } }],
  ['a blocked Turn needs the owner', OPEN, facts({ turns: [{ id: 'b', status: 'blocked', blockedReason: 'device_offline' }] }),
    { status: 'needs_you', reason: { kind: 'blocked', turnId: 'b', reason: 'device_offline' } }],
  ['a running Turn is working', OPEN, facts({ turns: [queuedTurn], running: 'r' }), { status: 'working', reason: { kind: 'running', turnId: 'r' } }],
  ['a running card is working (ADR-058 D4)', OPEN, facts({ turns: [endedTurn], actions: ['c2'], delegations: ['d1'] }), { status: 'working', reason: { kind: 'action', cardId: 'c2' } }],
  ['a pending card needs the owner before a running card', OPEN, facts({ cards: ['c1'], actions: ['c2'] }), { status: 'needs_you', reason: { kind: 'card', cardId: 'c1' } }],
  ['a queued Turn waits behind the nearest queue item', OPEN, facts({ turns: [queuedTurn], ahead: [{ kind: 'turn', id: 'x', threadId: 'other' }, { kind: 'dream', id: 'd' }] }),
    { status: 'waiting', reason: { kind: 'queued', turnId: 'q', behind: { kind: 'turn', id: 'x', threadId: 'other' }, ahead: 2 } }],
  ['a queued Turn first in the queue waits behind nothing', OPEN, facts({ turns: [queuedTurn] }),
    { status: 'waiting', reason: { kind: 'queued', turnId: 'q', behind: null, ahead: 0 } }],
  ['an open batch waits for its seal', OPEN, facts({ batch: { id: 'b', sealAt: 50 } }), { status: 'waiting', reason: { kind: 'batch', batchId: 'b', sealAt: 50 } }],
  ['an open delegation waits', OPEN, facts({ delegations: ['d1'], turns: [endedTurn] }), { status: 'waiting', reason: { kind: 'delegation', delegationIds: ['d1'] } }],
  ['an unseen ended Turn is ready for review', OPEN, facts({ turns: [endedTurn], lastViewedSeq: 3 }), { status: 'ready_for_review', reason: { kind: 'reply', turnId: 'e', seq: 4 } }],
  ['the latest completion by ledger sequence decides, not insertion order', OPEN,
    facts({ turns: [{ ...endedTurn, id: 'late', endSeq: 9, statusNote: 'Latest' }, endedTurn], lastViewedSeq: 4 }),
    { status: 'ready_for_review', reason: { kind: 'reply', turnId: 'late', seq: 9 } }],
  ['a seen thread shows the note of its latest completion', OPEN,
    facts({ turns: [{ ...endedTurn, id: 'late', endSeq: 9, statusNote: 'Latest' }, endedTurn], lastViewedSeq: 9 }), { status: 'idle', note: 'Latest' }],
  ['a seen routine thread shows its next run', OPEN, facts({ turns: [endedTurn], lastViewedSeq: 4, nextRunAt: 99 }), { status: 'idle', reason: { kind: 'scheduled', nextRunAt: 99 } }],
  ['a seen thread is idle with the last status note', OPEN, facts({ turns: [endedTurn], lastViewedSeq: 4 }), { status: 'idle', note: 'Waiting on quotes' }],
  ['a new thread is idle', OPEN, facts(), { status: 'idle' }],
];

it('D6: threadStatus gives each fixture vector its status and reason, in priority order', () => {
  for (const [name, thread, input, expected] of STATUS_VECTORS) {
    expect(threadStatus({ ...OPEN, ...thread } as never, input), name).toEqual({ threadId: 't', ...expected });
  }
});

it('derives a single-line thread title from the first line of a routine prompt (#2713)', () => {
  expect(cutTitle('  Summarise the news\nKeep it short')).toBe('Summarise the news');
  expect(cutTitle('x'.repeat(100))).toHaveLength(80);
  expect(cutTitle('\n  \n')).toBe('Untitled');
});

it('#2751: set_reaction toggles idempotently, cleans up empty entries, and checks every refusal code', () => {
  const { state, owner } = setup();
  const inputRef = { turnId: owner.id, inputId: owner.id };
  const replyRef = { turnId: owner.id };
  const inputKey = reactionMessageKey(inputRef);
  const replyKey = reactionMessageKey(replyRef);

  // Keyless command commits cleanly and toggles on/off idempotently.
  const cmd = (ref: typeof inputRef | typeof replyRef, emoji: string, on: boolean, viewer = 'owner') => {
    const command = { kind: 'set_reaction' as const, ref, viewer, emoji, on };
    expect(isKeyless(command)).toBe(true);
    return commitCommand(state as unknown as CommandState, { scope: 's', commandId: 'c', command },
      { scope: 's', recordCallbacks: false, archived: () => undefined, admitted: () => {} },
      { now: () => 0, publish: () => {} });
  };

  expect(cmd(inputRef, '👍', true).disposition).toEqual({ outcome: 'accepted', value: ['👍'] });
  expect(state.reactions[inputKey]).toEqual({ owner: { emoji: ['👍'], seq: 1 } });
  // Idempotent no-op add commits cleanly without advancing seq or sequence.
  const seqAfterFirst = state.sequence;
  expect(cmd(inputRef, '👍', true).disposition).toEqual({ outcome: 'accepted', value: ['👍'] });
  expect(state.sequence).toBe(seqAfterFirst);
  expect(state.reactions[inputKey]).toEqual({ owner: { emoji: ['👍'], seq: 1 } });

  // Valid RGI emoji variants: variation selector, skin tone, flag, keycap, ZWJ family (<=32 UTF-8 bytes).
  for (const emoji of ['❤️', '⚠️', '🎉', '👀', '👍🏽', '🇺🇸', '1️⃣']) {
    expect(setReaction(state, inputRef, 'owner', emoji, true)).toContain(emoji);
  }
  expect(state.reactions[inputKey]!.owner!.emoji).toHaveLength(REACTION_MAX_PER_VIEWER);
  // Adding a 9th distinct emoji refuses with reaction_limit; re-adding an existing one stays a no-op.
  expect(() => setReaction(state, inputRef, 'owner', '🔥', true)).toThrow(expect.objectContaining({ code: 'reaction_limit' }));
  expect(setReaction(state, inputRef, 'owner', '👍', true)).toHaveLength(REACTION_MAX_PER_VIEWER);
  // Another viewer has an independent budget, and removing all of a viewer's emoji removes its entry.
  expect(setReaction(state, inputRef, 'other', '👨‍👩‍👧‍👦', true)).toEqual(['👨‍👩‍👧‍👦']);
  expect(setReaction(state, inputRef, 'other', '🔥', false)).toEqual(['👨‍👩‍👧‍👦']); // no-op off
  expect(setReaction(state, inputRef, 'other', '👨‍👩‍👧‍👦', false)).toEqual([]);
  expect(state.reactions[inputKey]!.other).toBeUndefined();
  // Removing all of owner's emoji removes the message bucket too.
  for (const emoji of ['👍', '❤️', '⚠️', '🎉', '👀', '👍🏽', '🇺🇸', '1️⃣']) setReaction(state, inputRef, 'owner', emoji, false);
  expect(Object.hasOwn(state.reactions, inputKey)).toBe(false);
  expect(setReaction(state, inputRef, 'owner', '👍', false)).toEqual([]);

  // Bot reply requires a succeeded Turn with an accepted reply.
  expect(() => setReaction(state, replyRef, 'owner', '👍', true)).toThrow(expect.objectContaining({ code: 'message_not_found' }));
  owner.status = 'succeeded'; owner.conclusion = 'succeeded';
  expect(() => setReaction(state, replyRef, 'owner', '👍', true)).toThrow(expect.objectContaining({ code: 'message_not_found' }));
  state.replies.t1 = { turnId: owner.id, messageId: 'm1', contentHash: 'sha256:0', contentType: 'text/markdown', acceptedAt: 0 };
  expect(setReaction(state, replyRef, 'owner', '🎉', true)).toEqual(['🎉']);
  expect(state.reactions[replyKey]!.owner!.emoji).toEqual(['🎉']);

  // Invalid refs refuse with message_not_found (unknown turn, wrong inputId, non-user turn, room seat without threadId).
  expect(() => setReaction(state, { turnId: 'missing' }, 'owner', '👍', true)).toThrow(expect.objectContaining({ code: 'message_not_found' }));
  expect(() => setReaction(state, { turnId: owner.id, inputId: 'other' }, 'owner', '👍', true)).toThrow(expect.objectContaining({ code: 'message_not_found' }));
  addTurn(state, { id: 'cont', root: owner.id, source: 'continuation', request: 'more', botId: 'main', threadId: MAIN, hop: 0, authority: 'owner' });
  expect(() => setReaction(state, { turnId: 'cont', inputId: 'cont' }, 'owner', '👍', true)).toThrow(expect.objectContaining({ code: 'message_not_found' }));
  addTurn(state, { id: 'seat', root: 'seat', source: 'room_slot', request: 'hi', botId: 'main', hop: 0, authority: 'bot' });
  expect(() => setReaction(state, { turnId: 'seat' }, 'owner', '👍', true)).toThrow(expect.objectContaining({ code: 'message_not_found' }));

  // Coalesced batch Turn inputs react by individual inputId, and a forwarded Turn's input resolves to its source message.
  const batchTurn = addTurn(state, { id: 'b1', root: 'b1', source: 'user', request: 'm1\nm2', botId: 'main', threadId: MAIN, hop: 0, authority: 'owner', inputIds: ['i1', 'i2'] });
  state.inputs = {
    i1: { id: 'i1', key: 'k1', botId: 'main', threadId: MAIN, request: 'First', sender: 'owner', authority: 'owner', bytes: 5, receivedAt: 0, batchId: 'b1' },
    i2: { id: 'i2', key: 'k2', botId: 'main', threadId: MAIN, request: 'Second', sender: 'owner', authority: 'owner', bytes: 6, receivedAt: 0, batchId: 'b1' },
  };
  expect(setReaction(state, { turnId: batchTurn.id, inputId: 'i2' }, 'owner', '👀', true)).toEqual(['👀']);
  expect(() => setReaction(state, { turnId: batchTurn.id, inputId: 'b1' }, 'owner', '👀', true)).toThrow(expect.objectContaining({ code: 'message_not_found' }));

  // Invalid emoji refuse with invalid_emoji (empty, plain text, multi-grapheme, non-RGI presentation, >32 UTF-8 bytes).
  for (const bad of ['', ' ', 'a', '1', '#', '©', '👍👎', '👍 ', '❤', '⚠', '👨‍👩‍👧‍👦‍👧', '👩🏻‍❤️‍💋‍👨🏽', 'x'.repeat(33)]) {
    expect(() => setReaction(state, inputRef, 'owner', bad, true), JSON.stringify(bad)).toThrow(expect.objectContaining({ code: 'invalid_emoji' }));
  }

  // Closed thread refuses with thread_closed.
  const topic = openOwnerThread(state, 'main', { requestId: 'r-closed', title: 'Topic' }, 1);
  const topicTurn = addTurn(state, { id: 'tt', root: 'tt', source: 'user', request: 'Hi', botId: 'main', threadId: topic, hop: 0, authority: 'owner' });
  state.threads[topic]!.state = 'closed';
  expect(() => setReaction(state, { turnId: topicTurn.id, inputId: topicTurn.id }, 'owner', '👍', true)).toThrow(expect.objectContaining({ code: 'thread_closed' }));
});
