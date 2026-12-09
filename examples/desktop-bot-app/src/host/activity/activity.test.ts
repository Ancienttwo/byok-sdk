import { describe, expect, it, vi } from 'vitest';
import type { ByokServer } from '@byok-sdk/server';
import type { HostContext } from '../domains.ts';
import { TaskLinks } from '../task-links.ts';
import { createActivityDomain } from './domain.ts';

type Tasks = ByokServer['tasks'];
const NOW = '2026-11-12T00:00:00.000Z';

/** A server event feed that yields `task.created` for each id, then waits until `return()`. */
function createdEvents(taskIds: readonly string[]): ByokServer['events'] {
  return {
    subscribe: () => ({
      [Symbol.asyncIterator]: () => {
        const pending = taskIds.map(taskId => ({ kind: 'task.created' as const, taskId, at: NOW }));
        let release: () => void = () => {};
        const released = new Promise<void>(resolve => { release = resolve; });
        return {
          next: async () => {
            const value = pending.shift();
            if (value) return { value, done: false as const };
            await released;
            return { value: undefined, done: true as const };
          },
          return: async () => { release(); return { value: undefined, done: true as const }; },
        };
      },
    }),
  };
}

/** One state entry, then the feed stays open until its signal aborts, or fails with `failure`. */
const feed = (failure?: Error): Tasks['events'] => async function* (_taskId, options) {
  if (failure) throw failure;
  yield { cursor: 'c1', event: { kind: 'state' } } as never;
  await new Promise(resolve => options?.signal?.addEventListener('abort', resolve));
};

const activity = {
  tenantId: 'tenant', taskId: 'task-1', floor: 0, after: 0, sourceDropped: 0, byteCapacity: 1024, retainedBytes: 0, dropped: 0,
  entries: [{
    kind: 'progress', taskId: 'task-1', sourceEnvelopeId: 'env-1', batchSeq: 1, sourceDropped: 0, revision: 1, receivedAt: NOW,
    events: [
      { type: 'tool_use', tool: 'read', toolCallId: 'a', input: {} },
      { type: 'tool_result', tool: 'read', toolCallId: 'a', output: 'boom', isError: true },
      { type: 'tool_use', tool: 'write', toolCallId: 'b', input: {} },
    ],
  }],
} as unknown as Awaited<ReturnType<Tasks['activity']>>;
type ApprovalEvent = { type: 'approval_requested'; approvalId: string; summary: string } | { type: 'approval_resolved'; approvalId: string; decision: 'approve' };
/** An approval timeline of one task with these events, in order. */
const timeline = (taskId: string, events: readonly ApprovalEvent[]) => ({
  tenantId: 'tenant', taskId, dropped: 0, cursor: events.length,
  entries: events.map((event, index) => ({
    taskId, sourceEnvelopeId: `${taskId}-approval-${index}`, revision: index + 1, receivedAt: NOW,
    event: event.type === 'approval_resolved' ? { ...event, resolvedBy: 'local', at: NOW } : event,
  })),
}) as unknown as Awaited<ReturnType<Tasks['approvalTimeline']>>;
const approvals = timeline('task-1', [{ type: 'approval_requested', approvalId: 'ap-1', summary: 'Write?' }]);
/** The server's task records: task-1 has ended, task-2 still runs, and the server no longer holds the others. */
const records: Record<string, { createdAt: string; updatedAt: string; terminalAt?: string; result?: unknown }> = {
  'task-1': { createdAt: NOW, terminalAt: '2026-11-12T00:02:30.000Z', updatedAt: '2026-11-12T00:09:00.000Z', result: { status: 'succeeded' } },
  'task-2': { createdAt: NOW, updatedAt: '2026-11-12T00:01:00.000Z' },
};

function domain(events: Tasks['events'], options: { taskIds?: readonly string[]; timelines?: Record<string, ReturnType<typeof timeline>>; links?: TaskLinks } = {}) {
  const changed = vi.fn();
  const approve = vi.fn<Tasks['approve']>(async () => {});
  const timelines = options.timelines ?? { 'task-1': approvals };
  const tasks = {
    events, approve, reject: vi.fn(),
    activity: async (taskId: string) => taskId === 'task-1' ? activity : undefined,
    approvalTimeline: async (taskId: string) => timelines[taskId],
    get: async (taskId: string) => records[taskId],
  };
  const server = { events: createdEvents(options.taskIds ?? ['task-0', 'task-1']), tasks } as unknown as ByokServer;
  const links = options.links ?? new TaskLinks();
  return { changed, approve, links, created: createActivityDomain({ server, changed, tasks: links } as unknown as HostContext) };
}

describe('activity domain', () => {
  it('folds each created task into a card, hints on feed entries and approves the named approval', async () => {
    const { changed, approve, created } = domain(feed());
    const { handlers, close } = await created;
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(4));

    const cards = await handlers['activity.cards'](undefined);
    expect(cards.map(card => card.taskId)).toEqual(['task-1', 'task-0']);
    expect(cards[0]!.summary).toEqual({ tools: 2, activeTool: 'write', failures: 1, pendingApprovals: 1 });
    // #2704: the server record dates the task; its last update is its end once it has a result.
    expect([cards[0]!.startedAt, cards[0]!.endedAt]).toEqual([Date.parse(NOW), Date.parse('2026-11-12T00:02:30.000Z')]);
    expect(cards[0]!.approvals!.items[0]).toMatchObject({ approvalId: 'ap-1', status: 'pending' });
    expect(cards[1]).toEqual({ taskId: 'task-0', timeline: null, approvals: null, summary: { tools: 0, failures: 0, pendingApprovals: 0 } });

    await expect(handlers['activity.approve']({ taskId: 'task-1' })).rejects.toMatchObject({ code: 'invalid_params' });
    await handlers['activity.approve']({ taskId: 'task-1', approvalId: 'ap-1' });
    expect(approve).toHaveBeenCalledWith('task-1', { approvalId: 'ap-1' });
    await close!();
  });

  it('links each card to its Bot and Turn and counts a Bot\'s pending approvals as the sum over its cards (#2698 D2)', async () => {
    const links = new TaskLinks();
    links.bindOwners(() => new Map([
      ['task-1', { botId: 'writer', turnId: 'turn-1', turnOrdinal: 22 }], ['task-2', { botId: 'writer', turnId: 'turn-2', turnOrdinal: 23 }],
      ['task-3', { botId: 'reviewer', turnId: 'turn-3' }], ['task-4', { botId: 'reviewer' }],
    ]));
    const { changed, created } = domain(feed(), {
      links, taskIds: ['task-0', 'task-1', 'task-2', 'task-3', 'task-4'],
      timelines: {
        // An unowned task's approval counts on its card and for no Bot.
        'task-0': timeline('task-0', [{ type: 'approval_requested', approvalId: 'ap-0', summary: 'Deploy?' }]),
        'task-1': approvals,
        'task-2': timeline('task-2', [
          { type: 'approval_requested', approvalId: 'ap-2', summary: 'Run git push?' }, { type: 'approval_requested', approvalId: 'ap-5', summary: 'Tag v1?' },
          { type: 'approval_requested', approvalId: 'ap-3', summary: 'Read?' }, { type: 'approval_resolved', approvalId: 'ap-3', decision: 'approve' },
        ]),
        'task-3': timeline('task-3', [{ type: 'approval_requested', approvalId: 'ap-4', summary: 'Edit?' }, { type: 'approval_resolved', approvalId: 'ap-4', decision: 'approve' }]),
      },
    });
    const { handlers, close } = await created;
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(10));

    const cards = await handlers['activity.cards'](undefined);
    expect(cards.map(card => [card.taskId, card.botId, card.turnId, card.turnOrdinal, card.summary.pendingApprovals])).toEqual([
      ['task-4', 'reviewer', undefined, undefined, 0], ['task-3', 'reviewer', 'turn-3', undefined, 0], ['task-2', 'writer', 'turn-2', 23, 2],
      ['task-1', 'writer', 'turn-1', 22, 1], ['task-0', undefined, undefined, undefined, 1],
    ]);
    expect(await handlers['activity.card']({ taskId: 'task-2' })).toMatchObject({ botId: 'writer', turnId: 'turn-2', turnOrdinal: 23, startedAt: Date.parse(NOW) });
    expect((await handlers['activity.card']({ taskId: 'task-2' })).endedAt).toBeUndefined();

    const pending = await links.approvals();
    const sums = new Map<string, number>();
    for (const card of cards) if (card.botId !== undefined) sums.set(card.botId, (sums.get(card.botId) ?? 0) + card.summary.pendingApprovals);
    for (const botId of sums.keys()) expect(pending.byBot.get(botId) ?? 0).toBe(sums.get(botId));
    expect([...pending.byBot]).toEqual([['writer', 3]]);
    expect(new Map(pending.byTask)).toEqual(new Map([
      ['task-1', [{ approvalId: 'ap-1', summary: 'Write?', undoability: 'unknown' }]],
      ['task-2', [{ approvalId: 'ap-2', summary: 'Run git push?', undoability: 'unknown' }, { approvalId: 'ap-5', summary: 'Tag v1?', undoability: 'unknown' }]],
    ]));
    await close!();
  });

  it('refuses the card list once a task feed failed', async () => {
    const { changed, created } = domain(feed(new Error('feed broke')));
    const { handlers, close } = await created;
    await vi.waitFor(() => expect(changed).toHaveBeenCalled());
    await vi.waitFor(() => expect(handlers['activity.cards'](undefined)).rejects.toThrow('feed broke'));
    await close!();
  });
});
