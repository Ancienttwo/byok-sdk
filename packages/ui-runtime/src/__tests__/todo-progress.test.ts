import type { ActivityTail, TimelineEvent } from '@byok-sdk/cloud';
import type { AgentEventSpill } from '@byok-sdk/protocol';
import { describe, expect, it } from 'vitest';
import { replayTimeline, todoProgress, type TaskTimelineSnapshot } from '../index';

const receivedAt = '2026-12-05T08:00:00.000Z';

function timelineEvent(
  batchSeq: number,
  eventIndex: number,
  event: TimelineEvent['event'],
  sourceEnvelopeId = `env-${batchSeq}`,
): TimelineEvent {
  return { taskId: 'task-1', sourceEnvelopeId, batchSeq, eventIndex, revision: batchSeq + 1, offset: eventIndex, receivedAt, event };
}

function snapshotOf(events: readonly TimelineEvent[]): TaskTimelineSnapshot {
  const groups = new Map<string, TimelineEvent[]>();
  for (const event of events) groups.set(event.sourceEnvelopeId, [...(groups.get(event.sourceEnvelopeId) ?? []), event]);
  const entries = [...groups.values()].map(group => ({
    kind: 'progress' as const,
    taskId: 'task-1',
    sourceEnvelopeId: group[0]!.sourceEnvelopeId,
    batchSeq: group[0]!.batchSeq,
    sourceDropped: 0,
    revision: group[0]!.revision,
    receivedAt,
    events: [...group].sort((a, b) => a.eventIndex - b.eventIndex).map(event => event.event),
  }));
  const tail: ActivityTail = {
    tenantId: 'tenant-1' as ActivityTail['tenantId'],
    taskId: 'task-1',
    entries,
    cursor: { version: 1, tenantId: 'tenant-1' as ActivityTail['tenantId'], taskId: 'task-1', generation: 'test', revision: entries.length },
    floor: 0,
    after: 0,
    sourceDropped: 0,
    byteCapacity: 4 * 1024 * 1024,
    retainedBytes: 0,
    dropped: 0,
    capacity: 50,
  };
  return replayTimeline(tail);
}

const piTodoOutput = (tasks: readonly unknown[], action = 'update') => ({
  result: {
    content: [{ type: 'text', text: 'Updated' }],
    details: { action, params: {}, tasks, nextId: tasks.length + 1 },
  },
});

const SPILL = (field: 'input' | 'output'): AgentEventSpill => ({
  field,
  totalBytes: 8192,
  omittedBytes: 7900,
  contentType: 'application/json',
  unstoredReason: 'exceeded inline cap',
});

describe('todoProgress', () => {
  it('folds Pi bundled todo tool results, counting completed and excluding deleted', () => {
    const snapshot = snapshotOf([
      timelineEvent(0, 0, { type: 'tool_use', tool: 'todo', toolCallId: 'c1', input: { action: 'create', subject: 'A' } }),
      timelineEvent(0, 1, {
        type: 'tool_result',
        tool: 'todo',
        toolCallId: 'c1',
        isError: false,
        output: piTodoOutput([
          { id: 1, subject: 'A', status: 'completed' },
          { id: 2, subject: 'B', status: 'in_progress', activeForm: 'working on B' },
          { id: 3, subject: 'C', status: 'pending' },
          { id: 4, subject: 'D', status: 'deleted' },
        ]),
      }),
    ]);

    expect(todoProgress(snapshot)).toEqual({ done: 1, total: 3 });
    expect(todoProgress(snapshot.items)).toEqual({ done: 1, total: 3 });
  });

  it('folds Claude Code TodoWrite calls from input.todos', () => {
    const snapshot = snapshotOf([
      timelineEvent(0, 0, {
        type: 'tool_use',
        tool: 'TodoWrite',
        toolCallId: 'toolu_1',
        input: {
          todos: [
            { content: 'Step 1', status: 'completed', activeForm: 'Doing step 1' },
            { content: 'Step 2', status: 'completed', activeForm: 'Doing step 2' },
            { content: 'Step 3', status: 'in_progress', activeForm: 'Doing step 3' },
            { content: 'Step 4', status: 'pending', activeForm: 'Doing step 4' },
          ],
        },
      }),
      timelineEvent(0, 1, {
        type: 'tool_result',
        tool: 'TodoWrite',
        toolCallId: 'toolu_1',
        isError: false,
        output: { content: 'Todos have been modified successfully.' },
      }),
    ]);

    expect(todoProgress(snapshot)).toEqual({ done: 2, total: 4 });
  });

  it('folds Codex update_plan calls from input.plan', () => {
    const snapshot = snapshotOf([
      timelineEvent(0, 0, {
        type: 'tool_use',
        tool: 'update_plan',
        toolCallId: 'call_plan_1',
        input: {
          plan: [
            { step: 'Inspect code', status: 'completed' },
            { step: 'Write fix', status: 'in_progress' },
            { step: 'Run tests', status: 'pending' },
          ],
        },
      }),
      timelineEvent(0, 1, {
        type: 'tool_result',
        tool: 'update_plan',
        toolCallId: 'call_plan_1',
        isError: false,
        output: 'Plan updated',
      }),
    ]);

    expect(todoProgress(snapshot)).toEqual({ done: 1, total: 3 });
  });

  it('takes the latest readable todo call in timeline order: a failed or pending call does not count, an input list with an unknown result does', () => {
    const snapshot = snapshotOf([
      timelineEvent(0, 0, { type: 'tool_use', tool: 'todo', toolCallId: 'c1', input: { action: 'create' } }),
      timelineEvent(0, 1, {
        type: 'tool_result',
        tool: 'todo',
        toolCallId: 'c1',
        isError: false,
        output: piTodoOutput([
          { id: 1, subject: 'A', status: 'pending' },
          { id: 2, subject: 'B', status: 'pending' },
        ]),
      }),
      timelineEvent(1, 0, { type: 'tool_use', tool: 'todo', toolCallId: 'c2', input: { action: 'update', id: 1, status: 'completed' } }),
      timelineEvent(1, 1, {
        type: 'tool_result',
        tool: 'todo',
        toolCallId: 'c2',
        isError: false,
        output: piTodoOutput([
          { id: 1, subject: 'A', status: 'completed' },
          { id: 2, subject: 'B', status: 'in_progress' },
        ]),
      }),
      // Later failed call must not overwrite c2.
      timelineEvent(2, 0, { type: 'tool_use', tool: 'todo', toolCallId: 'c3', input: { action: 'update', id: 2, status: 'completed' } }),
      timelineEvent(2, 1, {
        type: 'tool_result',
        tool: 'todo',
        toolCallId: 'c3',
        isError: true,
        output: piTodoOutput([
          { id: 1, subject: 'A', status: 'completed' },
          { id: 2, subject: 'B', status: 'completed' },
        ]),
      }),
      // A later TodoWrite whose result is unknown (no isError) still carries its list in its input: it counts.
      timelineEvent(3, 0, {
        type: 'tool_use',
        tool: 'TodoWrite',
        toolCallId: 'c4',
        input: { todos: [{ content: 'X', status: 'completed' }] },
      }),
      timelineEvent(3, 1, {
        type: 'tool_result',
        tool: 'TodoWrite',
        toolCallId: 'c4',
        output: { content: 'ok' },
      }),
      // Later in-flight call (input-available) must not overwrite c2.
      timelineEvent(4, 0, {
        type: 'tool_use',
        tool: 'TodoWrite',
        toolCallId: 'c5',
        input: { todos: [{ content: 'Y', status: 'completed' }] },
      }),
      // Non-todo tool calls after c2 are ignored.
      timelineEvent(5, 0, { type: 'tool_use', tool: 'bash', toolCallId: 'c6', input: { command: 'ls' } }),
      timelineEvent(5, 1, { type: 'tool_result', tool: 'bash', toolCallId: 'c6', isError: false, output: 'ok' }),
    ]);

    expect(todoProgress(snapshot)).toEqual({ done: 1, total: 1 });
  });

  it('skips spilled or malformed todo snapshots and falls back to the previous readable one', () => {
    const snapshot = snapshotOf([
      // Readable snapshot #1: 1/3
      timelineEvent(0, 0, { type: 'tool_use', tool: 'todo', toolCallId: 'c1', input: { action: 'update' } }),
      timelineEvent(0, 1, {
        type: 'tool_result',
        tool: 'todo',
        toolCallId: 'c1',
        isError: false,
        output: piTodoOutput([
          { id: 1, subject: 'A', status: 'completed' },
          { id: 2, subject: 'B', status: 'pending' },
          { id: 3, subject: 'C', status: 'pending' },
        ]),
      }),
      // Spilled Pi todo output ({ preview } + outputSpill) -> skip.
      timelineEvent(1, 0, { type: 'tool_use', tool: 'todo', toolCallId: 'c2', input: { action: 'update' } }),
      timelineEvent(1, 1, {
        type: 'tool_result',
        tool: 'todo',
        toolCallId: 'c2',
        isError: false,
        output: { preview: { head: '{"result":', tail: '}' } },
        spill: SPILL('output'),
      }),
      // Spilled Pi todo output even if payload still looks object-shaped -> outputSpill skips it.
      timelineEvent(2, 0, { type: 'tool_use', tool: 'todo', toolCallId: 'c3', input: { action: 'update' } }),
      timelineEvent(2, 1, {
        type: 'tool_result',
        tool: 'todo',
        toolCallId: 'c3',
        isError: false,
        output: piTodoOutput([{ id: 1, subject: 'A', status: 'completed' }]),
        spill: SPILL('output'),
      }),
      // Malformed Pi todo snapshot (unknown status) -> skip whole snapshot.
      timelineEvent(3, 0, { type: 'tool_use', tool: 'todo', toolCallId: 'c4', input: { action: 'update' } }),
      timelineEvent(3, 1, {
        type: 'tool_result',
        tool: 'todo',
        toolCallId: 'c4',
        isError: false,
        output: piTodoOutput([{ id: 1, subject: 'A', status: 'completed' }, { id: 2, subject: 'B', status: 'bogus' }]),
      }),
      // Spilled Claude TodoWrite input -> skip.
      timelineEvent(4, 0, {
        type: 'tool_use',
        tool: 'TodoWrite',
        toolCallId: 'c5',
        input: { preview: { head: '{"todos":', tail: '}' } },
        spill: SPILL('input'),
      }),
      timelineEvent(4, 1, { type: 'tool_result', tool: 'TodoWrite', toolCallId: 'c5', isError: false, output: 'ok' }),
      // Wrong shape Codex update_plan -> skip.
      timelineEvent(5, 0, {
        type: 'tool_use',
        tool: 'update_plan',
        toolCallId: 'c6',
        input: { plan: ['truncated'] },
      }),
      timelineEvent(5, 1, { type: 'tool_result', tool: 'update_plan', toolCallId: 'c6', isError: false, output: 'ok' }),
    ]);

    expect(todoProgress(snapshot)).toEqual({ done: 1, total: 3 });
  });

  it('still reads Pi todo when only input was spilled and output is intact', () => {
    const snapshot = snapshotOf([
      timelineEvent(0, 0, {
        type: 'tool_use',
        tool: 'todo',
        toolCallId: 'c1',
        input: { preview: { head: '{"action":"create"', tail: '}' } },
        spill: SPILL('input'),
      }),
      timelineEvent(0, 1, {
        type: 'tool_result',
        tool: 'todo',
        toolCallId: 'c1',
        isError: false,
        output: piTodoOutput([
          { id: 1, subject: 'A', status: 'completed' },
          { id: 2, subject: 'B', status: 'pending' },
        ]),
      }),
    ]);

    expect(todoProgress(snapshot)).toEqual({ done: 1, total: 2 });
  });

  it('returns undefined when there are no todo calls, when the latest list is cleared, or when all items are deleted', () => {
    expect(todoProgress([])).toBeUndefined();
    expect(todoProgress(snapshotOf([timelineEvent(0, 0, { type: 'progress', text: 'working' })]))).toBeUndefined();

    // Non-empty list followed by clear (empty tasks[]) -> undefined, must not fall back to the cleared list.
    const cleared = snapshotOf([
      timelineEvent(0, 0, { type: 'tool_use', tool: 'todo', toolCallId: 'c1', input: { action: 'create' } }),
      timelineEvent(0, 1, {
        type: 'tool_result',
        tool: 'todo',
        toolCallId: 'c1',
        isError: false,
        output: piTodoOutput([{ id: 1, subject: 'A', status: 'completed' }]),
      }),
      timelineEvent(1, 0, { type: 'tool_use', tool: 'todo', toolCallId: 'c2', input: { action: 'clear' } }),
      timelineEvent(1, 1, {
        type: 'tool_result',
        tool: 'todo',
        toolCallId: 'c2',
        isError: false,
        output: piTodoOutput([], 'clear'),
      }),
    ]);
    expect(todoProgress(cleared)).toBeUndefined();

    // All items deleted -> total 0 -> undefined.
    const allDeleted = snapshotOf([
      timelineEvent(0, 0, { type: 'tool_use', tool: 'todo', toolCallId: 'c1', input: { action: 'delete', id: 1 } }),
      timelineEvent(0, 1, {
        type: 'tool_result',
        tool: 'todo',
        toolCallId: 'c1',
        isError: false,
        output: piTodoOutput([
          { id: 1, subject: 'A', status: 'deleted' },
          { id: 2, subject: 'B', status: 'deleted' },
        ]),
      }),
    ]);
    expect(todoProgress(allDeleted)).toBeUndefined();

    // Empty TodoWrite / update_plan -> undefined.
    const emptyClaude = snapshotOf([
      timelineEvent(0, 0, { type: 'tool_use', tool: 'TodoWrite', toolCallId: 'c1', input: { todos: [] } }),
      timelineEvent(0, 1, { type: 'tool_result', tool: 'TodoWrite', toolCallId: 'c1', isError: false, output: 'ok' }),
    ]);
    expect(todoProgress(emptyClaude)).toBeUndefined();

    const emptyCodex = snapshotOf([
      timelineEvent(0, 0, { type: 'tool_use', tool: 'update_plan', toolCallId: 'c1', input: { plan: [] } }),
      timelineEvent(0, 1, { type: 'tool_result', tool: 'update_plan', toolCallId: 'c1', isError: false, output: 'ok' }),
    ]);
    expect(todoProgress(emptyCodex)).toBeUndefined();
  });
});
