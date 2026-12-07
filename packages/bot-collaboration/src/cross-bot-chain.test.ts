import { afterEach, expect, it } from 'vitest';
import { hash } from '@byok-sdk/server/execution-core';
import { openTeam, type TestTeam } from './__tests__/team.test-support';
import { crossBot, openTeamWithQueuedDelegation } from './__tests__/cross-bot.test-support';
import { stateOf } from './model';
import { outcomeSchema } from './schema';

let fixture: TestTeam;
afterEach(async () => { await fixture?.close(); });
const t = crossBot(() => fixture);
const MANAGEMENT = ['create_bot', 'update_bot', 'delete_bot', 'create_room', 'update_room', 'team_note'];

it('delegation thread continues itself keeping hop, never cross-delegates, and a main Turn at hop 4 refuses cross-Bot delegate at hop 5', async () => {
  fixture = await openTeam({ routeMessages: true });
  const [b] = await t.createBots(1) as [string];
  const root = await t.host().input('ping-pong', 'Start the chain', { threadId: t.host().mainThreadId() });
  await t.finish(root, { delegate: [{ to: b, title: 'Task', request: 'r1' }] });
  const d1 = t.delegationOf(t.taskOf(root));
  expect(t.host().snapshot().turns[d1.id]).toMatchObject({ botId: b, authority: 'bot', source: 'bot_request', hop: 1 });
  // Executor delegation thread offers only self-continuation (no cross-Bot delegate).
  await t.running(d1.id);
  expect(t.host().snapshot().schemas[d1.id]!.properties!.delegate!.items!.properties!.to!.enum).toEqual([b]);
  await t.finish(d1.id, { delegate: [{ to: b, title: 'Task', request: 'continue at hop 1' }] });
  const continuation = hash([t.taskOf(d1.id), 'delegate', 0]);
  expect(t.host().snapshot().turns[continuation]).toMatchObject({ source: 'continuation', hop: 1, authority: 'bot', delegationId: d1.id });
  expect(t.delegation(d1.id).chainTurnIds).toEqual([d1.id, continuation]);
  expect(t.delegation(d1.id).verdict).toBeUndefined();
  await t.finish(continuation);
  expect(t.delegation(d1.id)).toMatchObject({ verdict: 'answered', reply: t.taskOf(continuation) });
  await t.finish(hash(['bot_reply', d1.id]));

  // A main Turn at hop 4 refuses cross-Bot delegate at hop 5 with hop_limit and creates a refusal report Turn.
  const deep = await t.host().input('deep-hop', 'Delegate at hop 4', { threadId: t.host().mainThreadId() });
  await t.running(deep);
  fixture.ledger.transaction(s => { stateOf(s.application).turns[deep]!.hop = 4; });
  await t.finish(deep, { delegate: [{ to: b, title: 'Task', request: 'too deep' }] });
  const d5 = t.delegationOf(t.taskOf(deep));
  expect(d5).toMatchObject({ hop: 5, verdict: 'refused', reason: 'hop_limit' });
  expect(t.host().snapshot().turns[d5.id]).toBeUndefined();
  const report = t.host().snapshot().turns[hash(['bot_reply', t.taskOf(deep)])]!;
  expect(report).toMatchObject({ botId: 'main', refusalReport: true, hop: 4, authority: 'owner', replies: [expect.objectContaining({ reason: 'hop_limit' })] });
});

it('normal A -> Main Bot B -> B continues itself: no management fragments, and apply refuses management from an older offer', async () => {
  const queued = await openTeamWithQueuedDelegation();
  fixture = queued.fixture;
  const [a] = await t.createBots(1) as [string];
  const ask = await t.host().input('ask-main', 'Ask the Main Bot', { threadId: t.host().mainThreadId(a) });
  const busy = queued.queueOwnTurnAfter(t.taskOf(ask), 'main');
  await t.finish(ask, { delegate: [{ to: 'main', title: 'Task', request: 'Create a Bot and write a note' }] });
  const d = t.delegationOf(t.taskOf(ask));
  const request = t.host().snapshot().turns[d.id]!;
  expect(request).toMatchObject({ botId: 'main', authority: 'bot' });
  for (const kind of MANAGEMENT) expect(t.host().snapshot().schemas[d.id]!.properties).not.toHaveProperty(kind);
  // Simulate an offer frozen before the authority/role gate: the queued input carries management alongside self-delegate.
  const mainSchema = outcomeSchema('main', t.host().snapshot(), { ...request, threadId: t.host().mainThreadId(), authority: 'owner' });
  const older = { ...mainSchema, properties: { ...mainSchema.properties, delegate: t.host().snapshot().schemas[d.id]!.properties!.delegate! } };
  expect(older.properties).toHaveProperty('team_note');
  fixture.ledger.transaction(s => {
    const intent = s.intents[hash(d.id)]!;
    expect(intent.phase).toBe('queued');
    stateOf(s.application).schemas[d.id] = older;
    for (const execution of [intent.execution, s.executions[intent.taskId]!.input]) {
      execution.payload.terminalProjection = { ...execution.payload.terminalProjection!, schema: older } as typeof execution.payload.terminalProjection;
    }
  });
  expect(await fixture.server.tasks.attempt(t.taskOf(d.id))).toBeUndefined();
  await t.finish(busy);
  await t.finish(d.id, { team_note: { text: 'From another Bot' }, delegate: [{ to: 'main', title: 'Task', request: 'continue' }] });
  expect(t.host().snapshot().team.notes).toEqual([]);
  expect(t.host().snapshot().rejected).toContainEqual(expect.objectContaining({ botId: 'main', action: 'team_note', reason: 'Management needs owner authority' }));
  const continuation = hash([t.taskOf(d.id), 'delegate', 0]);
  expect(t.host().snapshot().turns[continuation]).toMatchObject({ authority: 'bot', hop: 1, delegationId: d.id });
  await t.running(continuation);
  for (const kind of MANAGEMENT) expect(t.host().snapshot().schemas[continuation]!.properties).not.toHaveProperty(kind);
  // The Main Bot keeps management on its owner-rooted Turns.
  const own = await t.host().input('main-owner', 'Owner request', { threadId: t.host().mainThreadId() });
  await t.finish(continuation);
  await t.finish(hash(['bot_reply', d.id]));
  expect(t.host().snapshot().schemas[own]!.properties).toHaveProperty('team_note');
});

it('the last allowed continuation proposes another: refused, and the verdict comes from that Turn\'s accepted reply', async () => {
  fixture = await openTeam({ routeMessages: true });
  const [a, b] = await t.createBots(2) as [string, string];
  const root = await t.host().input('long-task', 'Delegate a long task', { threadId: t.host().mainThreadId(a) });
  await t.finish(root, { delegate: [{ to: b, title: 'Task', request: 'Long task' }] });
  const d = t.delegationOf(t.taskOf(root));
  let current = d.id;
  for (let step = 1; step <= 4; step++) {
    await t.finish(current, { delegate: [{ to: b, title: 'Task', request: `step ${step}` }] });
    current = hash([t.taskOf(current), 'delegate', 0]);
    expect(t.delegation(d.id).verdict).toBeUndefined();
  }
  await t.finish(current, { delegate: [{ to: b, title: 'Task', request: 'step 5' }] });
  expect(t.host().snapshot().budgets[root]!.continuation).toBe(4);
  expect(t.host().snapshot().rejected).toContainEqual(expect.objectContaining({ botId: b, action: 'delegate', reason: 'Continuation budget is 4' }));
  expect(t.delegation(d.id)).toMatchObject({ verdict: 'answered', reply: t.taskOf(current), continuationRefused: true });
  expect(t.delegation(d.id).chainTurnIds).toHaveLength(5);
  const reply = t.host().snapshot().turns[hash(['bot_reply', d.id])]!;
  expect(reply.replies).toEqual([expect.objectContaining({ verdict: 'answered', continuationRefused: true, reply: t.taskOf(current) })]);
  await t.running(reply.id);
  expect(t.instruction(reply.id)).toContain('"continuationRefused":true');
});
