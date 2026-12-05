import { expect, it } from 'vitest';
import type { HandoffPack } from '@byok-sdk/protocol';
import { hash, canonical } from '@byok-sdk/server/execution-core/canonical';
import { botHistory, botTurnInstruction, contextPack, contextTurns, historyRowFromTurn, turnInstruction, type BotHistoryState, type ContextHistory } from './context';
import { REACTION_CONTEXT_MAX, reactionMessageKey } from './threads';
import type { ContextState } from './schema';
import type { Turn } from './turn';

const STORED_HISTORY = ['cards', 'questions', 'rejected', 'schemas', 'inputs', 'inputBatches'];
/** Team rows from an external authority. Turn rows are read only for thread ids; a read of a stored history row throws. */
function authority(): ContextState {
  const state: ContextState = {
    team: { bots: { main: { id: 'main', name: 'Main', role: 'Team owner', mainBot: true, archived: false, readyRevision: '1' } },
      rooms: {}, rounds: {}, seats: {}, notes: [{ id: 'n1', text: 'Note' }], homeOperations: [] },
    delegations: {}, replies: {}, turns: {},
    threads: { thread: { id: 'thread', botId: 'main', title: 'Main', origin: 'main', state: 'open', createdAt: 0 } },
  };
  return new Proxy(state, { get(target, key, receiver) {
    if (STORED_HISTORY.includes(String(key))) throw new Error(`Read stored ${String(key)}`);
    return Reflect.get(target, key, receiver);
  } });
}
function turn(id: string, request: string, status: Turn['status'] = 'succeeded'): Turn {
  return { id, root: id, botId: 'main', threadId: 'thread', source: 'user', request, hop: 0, status, authority: 'owner', ...(status === 'succeeded' ? { conclusion: 'succeeded' } : {}) };
}
const limits = { turnLimit: 100, contextMaxBytes: 32_768, instructionMaxBytes: 65_536 };

it('#606 acceptance 4: freezes the ContextPack from injected history, and reads no stored history', () => {
  const current = turn('t3', 'And now?', 'queued');
  const history: ContextHistory = {
    turns: [turn('t1', 'First'), turn('t2', 'Second'), current],
    cards: [{ id: 'c1', turnId: 't1', action: { action: 'send_message', summary: 'Send', draft: { text: 'hi' } }, state: 'pending', expiresAt: 10 }],
    questions: [{ id: 'q1', turnId: 't2', value: { question: 'Which?', answerKind: 'text' }, answer: 'This' }],
    rejected: [{ botId: 'main', taskId: 'task', action: 'delegate', reason: 'hop_limit' }],
  };
  const injected = structuredClone(history);
  const { context, instruction } = turnInstruction(authority(), history, current, limits);
  if (!('history' in context)) throw new Error('Expected a Bot Turn context');
  expect(context.history.recent).toEqual(injected.turns.slice(0, 2).map(row => ({ lines: [{ speaker: row.source, text: row.request }],
    meta: { id: row.id, root: row.root, hop: row.hop, status: row.status, conclusion: row.conclusion, outcomeSummary: [] } })));
  expect(context.cards).toEqual(injected.cards);
  expect(context.questions).toEqual(injected.questions);
  expect(context.rejectedActions).toEqual(injected.rejected);
  expect(context.teamNotes).toEqual([{ id: 'n1', text: 'Note' }]);
  expect(instruction.endsWith(`\n\nRequest:\nAnd now?\n\nContextPack:\n${JSON.stringify(context)}`)).toBe(true);
  expect(history).toEqual(injected);
});

it('informs only observing Bots that cross-Bot delegations will not be sent', () => {
  const current = turn('t1', 'Delegate this', 'queued');
  const history: ContextHistory = { turns: [current], cards: [], questions: [], rejected: [] };
  const state = authority();
  const instruction = (autonomy?: 'observe' | 'auto') => turnInstruction({ ...state, team: { ...state.team,
    bots: { ...state.team.bots, main: { ...state.team.bots.main!, ...(autonomy === undefined ? {} : { autonomy }) } } } },
  history, current, limits).instruction;
  const notice = 'You are in observe mode. Cross-Bot delegate actions will not be sent; they are recorded as observations.';
  expect(instruction('observe')).toContain(notice);
  expect(instruction()).toContain(notice);
  expect(instruction('auto')).not.toContain(notice);
});

it('selects the current Turn by id and keeps it out of the history rows', () => {
  const rows = [turn('t1', 'First'), turn('t2', 'Now', 'queued'), turn('t3', 'Later', 'queued')];
  const history: ContextHistory = { turns: rows, cards: [], questions: [], rejected: [] };
  const { context } = turnInstruction(authority(), history, rows[1]!, limits);
  if (!('history' in context)) throw new Error('Expected a Bot Turn context');
  const ids = (pack: HandoffPack) => pack.recent.map(row => (row.meta as { id: string }).id);
  expect(ids(context.history)).toEqual(['t1', 't3']);
  // The turn limit selects no history, and the candidate of a snapshot view is the newest turn of `recent`.
  expect(ids(contextPack(history, 2).history)).toEqual(['t1', 't2', 't3']);
  expect(ids(contextPack(history, 2, 't2').history)).toEqual(['t1', 't3', 't2']);
  // A candidate that does not fit leaves `recent` empty: it never reads as the last turn of `earlier`.
  const budgets = { recentBytes: 10, earlyBytes: 4096, totalBytes: 8192 };
  expect(contextPack(history, 2, undefined, undefined, undefined, undefined, undefined, undefined, budgets).history).toMatchObject({ recent: [], omittedTurns: 1 });
  expect(() => contextPack(history, 2, 'missing')).toThrow('Missing ContextPack candidate');
});

it('takes injected rows in the ContextPack row shape, and refuses any other shape', () => {
  const injected = contextTurns([{ id: 'c1', root: 'c1', threadId: 'thread', source: 'user', request: 'Cloud', hop: 0, status: 'succeeded', outcomeSummary: ['ask_user'], reply: 'Seen' }], 'thread');
  const current = turn('t1', 'Now', 'queued');
  const history: ContextHistory = { turns: [...injected, current], cards: [], questions: [], rejected: [] };
  const { context } = turnInstruction(authority(), history, current, limits);
  if (!('history' in context)) throw new Error('Expected a Bot Turn context');
  expect(context.history.recent).toEqual([{ lines: [{ speaker: 'user', text: 'Cloud' }, { speaker: 'bot', text: 'Seen' }],
    meta: { id: 'c1', root: 'c1', hop: 0, status: 'succeeded', outcomeSummary: ['ask_user'] } }]);
  for (const bad of [null, {}, [null], [{ ...injected[0], source: 'other' }], [{ ...injected[0], hop: -1 }], [{ ...injected[0], outcomeSummary: [1] }],
    [{ ...injected[0], conclusion: 3 }], [{ ...injected[0], reply: 3 }], [{ ...injected[0], threadId: 'other' }]]) expect(() => contextTurns(bad, 'thread')).toThrow('Invalid injected history');
});

it('#1318: builds a history row from a bot-turn projection and its reply, which contextTurns takes as it is', () => {
  const projection = JSON.parse(JSON.stringify({ owner: 'main', ...turn('t1', 'Compare A and B'), outcome: { ask_user: {} }, reported: true, reply: 'A wins' }));
  const row = historyRowFromTurn(projection);
  expect(row).toEqual({ id: 't1', root: 't1', threadId: 'thread', source: 'user', request: 'Compare A and B', hop: 0, status: 'succeeded', conclusion: 'succeeded',
    outcomeSummary: ['ask_user'], reply: 'A wins' });
  expect(hash(canonical(contextTurns([row], 'thread')))).toBe(hash(canonical([row])));
  const { reply: _reply, ...plain } = projection;
  expect(historyRowFromTurn(plain)).not.toHaveProperty('reply');
});

it('#2751: botHistory includes only this thread\'s owner reactions newer than the previous ended Turn, newest first and capped at 16', () => {
  const other = { id: 'other', botId: 'main', title: 'Other', origin: 'owner' as const, state: 'open' as const, createdAt: 0 };
  const t1: Turn = { ...turn('t1', 'First\n\nmessage   ' + 'a'.repeat(100)), endSeq: 5 };
  const t2: Turn = { ...turn('t2', 'Second message'), endSeq: 10 };
  const tOther: Turn = { ...turn('to', 'Other thread message'), threadId: 'other', endSeq: 1 };
  const current = turn('t3', 'Next question', 'queued');
  const reactions: NonNullable<BotHistoryState['reactions']> = {
    // Old reaction at seq <= prevEndSeq (10) must be excluded.
    [reactionMessageKey({ turnId: 't1' })]: { owner: { emoji: ['👀'], seq: 10 } },
    // Newer owner input reaction on t1 (seq 11) and reply reaction on t2 (seq 12).
    [reactionMessageKey({ turnId: 't1', inputId: 't1' })]: { owner: { emoji: ['❤️'], seq: 11 } },
    [reactionMessageKey({ turnId: 't2' })]: { owner: { emoji: ['👍', '🎉'], seq: 12 }, someoneElse: { emoji: ['🔥'], seq: 13 } },
    // Another thread's reaction must not leak.
    [reactionMessageKey({ turnId: 'to', inputId: 'to' })]: { owner: { emoji: ['🔥'], seq: 99 } },
  };
  const state: ContextState & BotHistoryState = {
    team: authority().team, delegations: {}, replies: {},
    threads: { ...authority().threads, other },
    turns: { t1, t2, to: tOther, t3: current },
    cards: {}, questions: {}, rejected: [], reactions,
  };
  const injected = contextTurns([
    { id: 't1', root: 't1', threadId: 'thread', source: 'user', request: t1.request, hop: 0, status: 'succeeded', conclusion: 'succeeded', outcomeSummary: [], reply: 'Old reply' },
    { id: 't2', root: 't2', threadId: 'thread', source: 'user', request: t2.request, hop: 0, status: 'succeeded', conclusion: 'succeeded', outcomeSummary: [], reply: 'Here is\nthe plan' },
  ], 'thread');
  const { context } = botTurnInstruction(state, current, limits, [], injected, undefined, undefined, undefined, undefined, 'owner');
  if (!('reactions' in context) || !context.reactions) throw new Error('Expected reactions in ContextPack');
  expect(context.reactions).toEqual([
    'Owner reacted 👍 🎉 to your reply: "Here is the plan"',
    `Owner reacted ❤️ to their message: "${'First message ' + 'a'.repeat(65)}…"`,
  ]);
  expect(context.reactions[1]!.split(': "')[1]!.slice(0, -1)).toHaveLength(80);
  // Without injected reply text or stored reply body, a reply reaction still renders without inventing text.
  const ledgerOnly = botHistory(state, current, undefined, undefined, undefined, 'owner');
  expect(ledgerOnly.reactions?.[0]).toBe('Owner reacted 👍 🎉 to your reply');
  // Cap at 16 newest lines when more than 16 messages have newer reactions.
  const manyTurns: Record<string, Turn> = { prev: { ...turn('prev', 'Prev'), endSeq: 1 }, now: current };
  const manyReactions: Record<string, Record<string, { emoji: string[]; seq: number }>> = {};
  for (let i = 0; i < 20; i++) {
    const id = `m${i}`;
    manyTurns[id] = { ...turn(id, `Msg ${i}`), endSeq: 1 };
    manyReactions[reactionMessageKey({ turnId: id, inputId: id })] = { owner: { emoji: ['👍'], seq: 2 + i } };
  }
  const capped = botHistory({ ...state, turns: manyTurns, reactions: manyReactions }, current, undefined, undefined, undefined, 'owner');
  expect(capped.reactions).toHaveLength(REACTION_CONTEXT_MAX);
  expect(capped.reactions![0]).toBe('Owner reacted 👍 to their message: "Msg 19"');
  expect(capped.reactions!.at(-1)).toBe('Owner reacted 👍 to their message: "Msg 4"');
});
