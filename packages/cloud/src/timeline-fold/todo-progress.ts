import type { HarnessTodoTool } from '@byok-sdk/protocol';
import type { TaskTimelineSnapshot, TimelineItem, ToolTimelineItem } from './types.js';

/** Done/total step counts folded from a task timeline's latest readable todo snapshot. */
export interface TodoProgress {
  readonly done: number;
  readonly total: number;
}

const PI_TODO_STATUSES: ReadonlySet<string> = new Set(['pending', 'in_progress', 'completed', 'deleted']);
const HARNESS_TODO_STATUSES: ReadonlySet<string> = new Set(['pending', 'in_progress', 'completed']);
const INPUT_LIST_STATES: ReadonlySet<ToolTimelineItem['state']> = new Set(['output-available', 'output-unknown']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Counts a validated todo list into `{ done, total }`, or `null` when the list is readable but empty (0 active items).
 * Returns `undefined` when any entry is malformed so the caller skips an unreadable/corrupt snapshot.
 */
function countEntries(
  entries: readonly unknown[],
  statuses: ReadonlySet<string>,
): TodoProgress | null | undefined {
  let done = 0;
  let total = 0;
  for (const entry of entries) {
    if (!isRecord(entry) || typeof entry.status !== 'string' || !statuses.has(entry.status)) {
      return undefined;
    }
    if (entry.status === 'deleted') continue;
    total += 1;
    if (entry.status === 'completed') done += 1;
  }
  return total === 0 ? null : Object.freeze({ done, total });
}

/**
 * Reads one successful todo tool item into `{ done, total }`, `null` for a readable empty list, or `undefined` when the
 * item is not a supported todo call or its snapshot is unreadable (e.g. spilled or malformed).
 */
function readTodoItem(item: ToolTimelineItem): TodoProgress | null | undefined {
  switch (item.tool as HarnessTodoTool) {
    case 'todo': {
      if (item.state !== 'output-available') return undefined;
      // Pi's bundled rpiv-todo tool puts the full committed task list under output.result.details.tasks[].
      if (item.outputSpill !== undefined || !isRecord(item.output)) return undefined;
      const result = item.output.result;
      if (!isRecord(result) || !isRecord(result.details) || !Array.isArray(result.details.tasks)) return undefined;
      return countEntries(result.details.tasks, PI_TODO_STATUSES);
    }
    // The list is the call's input: a call that did not fail carries it, also when its result is unknown (Claude Code
    // reports a result without `is_error`).
    case 'TodoWrite': {
      if (!INPUT_LIST_STATES.has(item.state)) return undefined;
      if (item.inputSpill !== undefined || !isRecord(item.input) || !Array.isArray(item.input.todos)) return undefined;
      return countEntries(item.input.todos, HARNESS_TODO_STATUSES);
    }
    case 'update_plan': {
      if (!INPUT_LIST_STATES.has(item.state)) return undefined;
      if (item.inputSpill !== undefined || !isRecord(item.input) || !Array.isArray(item.input.plan)) return undefined;
      return countEntries(item.input.plan, HARNESS_TODO_STATUSES);
    }
    default:
      return undefined;
  }
}

/**
 * Folds a task's timeline into `{ done, total }` from the latest readable todo tool call of `HARNESS_TODO_TOOLS`: Pi's
 * bundled `todo` once it succeeded (its list is the result), Claude Code's `TodoWrite` and Codex's `update_plan` once
 * they did not fail (their list is the input).
 *
 * A todo call whose snapshot is unreadable (spilled or malformed) is skipped so the previous readable snapshot counts.
 * A readable snapshot whose non-deleted item count is 0 (e.g. cleared or all deleted) yields `undefined`.
 */
export function todoProgress(timeline: TaskTimelineSnapshot | readonly TimelineItem[]): TodoProgress | undefined {
  const items: readonly TimelineItem[] = Array.isArray(timeline) ? timeline : (timeline as TaskTimelineSnapshot).items;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]!;
    if (item.kind !== 'tool') continue;
    const progress = readTodoItem(item);
    if (progress === undefined) continue;
    return progress === null ? undefined : progress;
  }
  return undefined;
}
