import { expect, vi } from 'vitest';
import { hash, type Json } from '@byok-sdk/server/execution-core';
import { autoBots, openTeam, type TestTeam } from './team.test-support.js';
import { addTurn, stateOf, type Delegation } from '../model.js';

/** Fill the reader's device slot after K8 freezes the reader and before K4 dispatches it (ADR-057 D3). */
export async function openTeamWithQueuedDelegation() {
  let next: { task: string; botId: string; turnId: string } | undefined;
  const fixture: TestTeam = await openTeam({ routeMessages: true, bot: { deviceConcurrency: 2 }, wrapServer: server => ({ ...server,
    tasks: { ...server.tasks, deviceTerminal: async taskId => {
      const terminal = await server.tasks.deviceTerminal(taskId);
      if (terminal && next?.task === taskId) {
        const { botId, turnId } = next;
        next = undefined;
        // The owner Turn and the delegation become eligible in the same K8 pass. K4 dispatches the writer first.
        fixture.ledger.transaction(s => addTurn(stateOf(s.application), { id: turnId, root: turnId, botId,
          threadId: fixture.host.mainThreadId(botId), source: 'user', origin: 'local' as const, authority: 'owner', hop: 0, request: 'Own work' }));
      }
      return terminal;
    } },
  }) });
  return { fixture, queueOwnTurnAfter(task: string, botId: string) {
    const turnId = hash(['queued-delegation-fixture-own', task]);
    next = { task, botId, turnId };
    return turnId;
  } };
}

/** Helpers over the real embedded server, daemon and submit_result helper. */
export function crossBot(fixture: () => TestTeam) {
  const host = () => fixture().host;
  const taskOf = (id: string) => host().core.intent(id)!.taskId;
  async function running(id: string) {
    const taskId = await vi.waitFor(async () => {
      await host().drain();
      const intent = host().core.intent(id);
      expect(intent).toBeDefined();
      return intent!.taskId;
    }, { timeout: 5000 });
    return fixture().adapter.whenStarted(taskId);
  }
  async function finish(id: string, document: unknown = {}) {
    await (await running(id)).finish(document);
    await vi.waitFor(async () => { await host().drain(); expect(host().snapshot().turns[id]?.status).toBe('succeeded'); }, { timeout: 5000 });
  }
  async function createBots(count: number) {
    const id = await host().input('create-bots', 'Create the team', { threadId: host().mainThreadId() });
    await finish(id, { create_bot: Array.from({ length: count }, (_, i) => ({ localId: `new_bot_${i + 1}`, name: `Bot ${i + 1}`,
      role: 'Reviewer', persona: `Persona ${i + 1}`, model: 'default' })) });
    const bots = Object.values(host().snapshot().team.bots).filter(b => b.id !== 'main').map(b => b.id);
    await vi.waitFor(async () => {
      await host().drain();
      for (const bot of bots) expect(host().snapshot().team.bots[bot]!.readyRevision).toBe(host().snapshot().team.bots[bot]!.revision);
    }, { timeout: 5000 });
    // Test fixture: these Bots run the autonomous actions that the cross-Bot cases exercise (#1229).
    autoBots(fixture().ledger, bots);
    return bots;
  }
  const delegation = (id: string): Delegation => host().snapshot().delegations[id]!;
  const delegationOf = (taskId: string, index = 0): Delegation => delegation(hash([taskId, 'delegate', index]));
  const instruction = (id: string) => String(fixture().ledger.snapshot().executions[taskOf(id)]!.input.payload.instruction);
  const context = (id: string) => JSON.parse(instruction(id).split('\n\nContextPack:\n')[1]!);
  /** Every delegation event in the K4 outbox, in commit order. */
  const events = (id: string) => Object.values(fixture().ledger.snapshot().outbox)
    .filter(row => row.kind === 'projection' && row.id.startsWith(`delegation:${id}:`))
    .map(row => (row as { value: Json }).value as unknown as Pick<Delegation, 'revision' | 'status' | 'verdict' | 'reason' | 'replyTurnId'>);
  return { host, taskOf, running, finish, createBots, delegation, delegationOf, instruction, context, events };
}
