import { expect, it } from 'vitest';
import { commandBots, decideCommand, MissingPortError, type Command, type CommandPorts, type CommandScopeState, type CommandState } from './commands';
import { advanceRoomSeats, roomInput, ROOM_GRACE_MS, seatTurn, type RoomsState } from './rooms';
import { addTurn, type TurnsState } from './turn';
import { turnCancelAnswer } from './delegation';
import { mainThreadId } from './threads';

/** A plain state slice: two Bots, a room with them and a person, a question and a card of Bot `b`. */
function state(): CommandScopeState {
  return {
    turns: { t: { botId: 'b' }, orphan: { botId: 'gone' } },
    questions: { q: { id: 'q', turnId: 't' }, lost: { id: 'lost', turnId: 'missing' } },
    cards: { c: { turnId: 't' } },
    threads: { [mainThreadId('a')]: { id: mainThreadId('a'), botId: 'a' }, [mainThreadId('b')]: { id: mainThreadId('b'), botId: 'b' } },
    team: { bots: { a: { archived: false }, b: { archived: false } },
      rooms: { r: { id: 'r', members: ['a', 'person', 'b'] } } },
  } as unknown as CommandScopeState;
}
const mentions = { bots: [] } as never;

it('names the Bots on whose devices each new command would create work', () => {
  const cases: Array<[Command, string[]]> = [
    [{ kind: 'input', origin: 'local' as const, threadId: mainThreadId('a'), key: 'k', request: 'hi', sender: 'owner' }, ['a']],
    [{ kind: 'receive', inbound: 'owner_input', key: 'k', botId: 'b', request: 'hi', sender: 'owner' }, ['b']],
    // A room input can seat any Bot member; a person is not a Bot.
    [{ kind: 'receive', inbound: 'room_input', key: 'k', roomId: 'r', text: 'hi', mentions, from: 'person' }, ['a', 'b']],
    [{ kind: 'room_input', key: 'k', roomId: 'r', text: 'hi', mentions }, ['a', 'b']],
    // An answer and a decided card add a Turn for the Bot of the question's or card's Turn.
    [{ kind: 'answer', questionId: 'q', answer: 'yes' }, ['b']],
    [{ kind: 'decide', cardId: 'c', decision: 'confirmed' }, ['b']],
  ];
  for (const [command, bots] of cases) expect(commandBots(state(), command), command.kind).toEqual(bots);
});

it('names no Bot for an unknown or prototype id, nor for a command that creates no new work', () => {
  const none: Command[] = [
    { kind: 'input', origin: 'local' as const, threadId: mainThreadId('missing'), key: 'k', request: 'hi', sender: 'owner' },
    { kind: 'input', origin: 'local' as const, threadId: mainThreadId('__proto__'), key: 'k', request: 'hi', sender: 'owner' },
    { kind: 'input', origin: 'local' as const, threadId: '__proto__', key: 'k', request: 'hi', sender: 'owner' },
    { kind: 'room_input', key: 'k', roomId: 'missing', text: 'hi', mentions },
    { kind: 'room_input', key: 'k', roomId: '__proto__', text: 'hi', mentions },
    { kind: 'answer', questionId: 'missing', answer: 'yes' },
    { kind: 'answer', questionId: 'lost', answer: 'yes' },
    { kind: 'answer', questionId: 'constructor', answer: 'yes' },
    { kind: 'decide', cardId: 'missing', decision: 'rejected' },
    { kind: 'decide', cardId: 'toString', decision: 'rejected' },
    { kind: 'outcome', turnId: 't', taskId: 'task', document: {} },
    { kind: 'cancel_turn', turnId: 't' },
    { kind: 'set_main_bot', botId: 'a', mainBot: true },
  ];
  for (const command of none) expect(commandBots(state(), command), JSON.stringify(command)).toEqual([]);
  // A Turn whose Bot is gone names none.
  const slice = state();
  (slice.questions as Record<string, unknown>).q = { id: 'q', turnId: 'orphan' };
  expect(commandBots(slice, { kind: 'answer', questionId: 'q', answer: 'yes' })).toEqual([]);
});

it('refuses an outcome with a typed missing_port error when the Host passes no outcome port, and changes no state', () => {
  const slice = state() as unknown as CommandState, before = structuredClone(slice), out: unknown[] = [];
  const error = (() => {
    try { decideCommand(slice, { kind: 'outcome', turnId: 't', taskId: 'task', document: {} }, { now: () => 0, publish: () => {} }, row => out.push(row)); }
    catch (thrown) { return thrown; }
  })();
  expect(error).toBeInstanceOf(MissingPortError);
  expect(error).toMatchObject({ code: 'missing_port', kind: 'outcome', name: 'MissingPortError', message: 'The Host has no port for outcome' });
  expect(slice).toEqual(before);
  expect(out).toEqual([]);
});

it('#2247: a cancel of a seat Turn without an intent settles its seat at once, and the deadline keeps its cancelled answer', () => {
  const published: string[] = [], publish = (id: string) => { published.push(id); };
  const team: RoomsState = { bots: { a: { archived: false }, b: { archived: false } }, rounds: {}, seats: {}, roots: {},
    rooms: { r: { id: 'r', name: 'Room', members: ['a', 'b'], mode: 'mention', announcement: '', visibleFrom: { a: 0, b: 0 }, messages: [] } } };
  const root = roomInput(team, 'key', 'r', 'Review', ['a', 'b'], publish), [first, second] = team.rounds[root]!.seats;
  const slice = { team, turns: {}, budgets: {}, delegations: {} } as unknown as CommandState & TurnsState & { team: RoomsState };
  const add = (id: string, botId: string, request: string) => { addTurn(slice, seatTurn(id, botId, request)); };
  advanceRoomSeats(slice, {}, 0, add, publish);
  const intents = { intent: () => undefined }, ports = { now: () => 1, publish, intents } as unknown as CommandPorts;
  decideCommand(slice, { kind: 'cancel_turn', turnId: first! }, ports, () => {});
  expect(team.seats[first!]).toMatchObject({ status: 'failed', released: true, reason: 'cancelled' });
  expect(published).toContain(`room-seat:r:${first}`);
  advanceRoomSeats(slice, {}, 1, add, publish);
  expect(team.seats[second!]!.status).toBe('queued');
  advanceRoomSeats(slice, {}, ROOM_GRACE_MS, add, publish);
  expect([slice.turns[first!]!.status, slice.turns[first!]!.conclusion]).toEqual(['failed', 'cancelled']);
  expect(turnCancelAnswer(slice, intents, first!)).toEqual({ result: 'already_settled', conclusion: 'cancelled' });
});
