import { MAX_PENDING_APPROVALS_PER_TASK } from './constants.js';
import {
  terminalTokenFor,
  type TransitionRow,
} from './state.js';
import {
  approvalResolvedEffects,
  atom,
  dispatchApprovalEffects,
  removeValue,
  selectTerminal,
  taskOf,
  taskWith,
  terminalizeEffects,
} from './reducer-helpers.js';

const WITHDRAWN_REASON = 'approval request was withdrawn by its requester';

/** Approval rows (§7.4). */
export const APPROVAL_ROWS: readonly TransitionRow[] = [
  {
    id: 'A1',
    events: ['approval.requested'],
    phase: ['running', 'awaiting_approval'],
    when: (snapshot, event) =>
      snapshot.task !== undefined
      && snapshot.task.teardown.batcher === 'running'
      && snapshot.task.approval.pending === undefined
      && snapshot.task.approval.queue.length === 0
      && event.approvalId !== undefined
      && event.requestId !== undefined
      && event.kind !== undefined,
    apply: (snapshot, event) => {
      const task = taskOf(snapshot);
      return {
        runner: snapshot.runner,
        task: taskWith(task, {
          phase: 'awaiting_approval',
          approval: {
            pending: {
              approvalId: event.approvalId ?? '',
              requestId: event.requestId ?? '',
              kind: event.kind === 'task-terminal' ? 'task-terminal' : 'tool-authorization',
            },
            queue: [],
          },
        }),
        effects: dispatchApprovalEffects({
          approvalId: event.approvalId ?? '',
          requestId: event.requestId ?? '',
        }),
      };
    },
    rejection:
      'Non-active / terminalizing -> A3 fail-closed reject. onApprovalDispatched (audit) precedes deps.send; a non-empty queue uses A2 and never jumps ahead.',
  },
  {
    id: 'A2',
    events: ['approval.requested'],
    phase: ['running', 'awaiting_approval'],
    when: (snapshot, event) =>
      snapshot.task !== undefined
      && snapshot.task.approval.pending !== undefined
      && snapshot.task.approval.queue.length < MAX_PENDING_APPROVALS_PER_TASK
      && event.requestId !== undefined
      && event.kind !== undefined,
    apply: (snapshot, event) => {
      const task = taskOf(snapshot);
      return {
        runner: snapshot.runner,
        task: taskWith(task, {
          approval: {
            ...task.approval,
            queue: [
              ...task.approval.queue,
              {
                requestId: event.requestId ?? '',
                kind: event.kind === 'task-terminal' ? 'task-terminal' : 'tool-authorization',
              },
            ],
          },
        }),
        effects: [],
      };
    },
    rejection:
      'At the per-task ceiling the next request is A3. A withdrawn queued request is A9 and is removed without ever being dispatched.',
  },
  {
    id: 'A3',
    events: ['approval.requested'],
    phase: '*',
    when: (snapshot) => {
      const task = snapshot.task;
      if (task === undefined) return true;
      if (task.phase !== 'running' && task.phase !== 'awaiting_approval') return true;
      if (task.approval.pending !== undefined
        && task.approval.queue.length >= MAX_PENDING_APPROVALS_PER_TASK) return true;
      if (task.approval.pending === undefined && task.approval.queue.length > 0) return true;
      return false;
    },
    apply: (snapshot, event) => ({
      runner: snapshot.runner,
      task: snapshot.task,
      effects: [
        atom('resolve.approval_promise', {
          requestId: event.requestId,
          approved: false,
          reason: 'approval request rejected fail-closed',
        }),
      ],
      disposition: 'rejected',
    }),
    rejection:
      'Queue overflow or inactive task: resolve the request false immediately, register nothing and send no task.await_approval.',
  },
  {
    id: 'A4',
    events: ['approval.dispatch_next'],
    phase: ['running', 'awaiting_approval'],
    when: (snapshot) =>
      snapshot.task !== undefined
      && snapshot.task.approval.pending === undefined
      && snapshot.task.approval.queue.length > 0,
    apply: (snapshot, event) => {
      const task = taskOf(snapshot);
      const head = task.approval.queue[0];
      if (head === undefined) throw new Error('approval queue head missing');
      const approvalId = event.approvalId ?? terminalTokenFor(task.taskId, task.revision + 1);
      return {
        runner: snapshot.runner,
        task: taskWith(task, {
          phase: 'awaiting_approval',
          approval: {
            pending: {
              approvalId,
              requestId: head.requestId,
              kind: head.kind,
            },
            queue: task.approval.queue.slice(1),
          },
        }),
        effects: dispatchApprovalEffects({ approvalId, requestId: head.requestId }),
      };
    },
    rejection: 'Only the FIFO head dispatches; an empty queue drops on the fallback row.',
  },
  {
    id: 'A5',
    events: ['approval.decided'],
    phase: ['running', 'awaiting_approval', 'terminalizing'],
    when: (snapshot, event) =>
      snapshot.task?.approval.pending !== undefined
      && event.approvalId === snapshot.task.approval.pending.approvalId
      && event.decision === 'approve',
    apply: (snapshot, event) => {
      const task = taskOf(snapshot);
      return {
        runner: snapshot.runner,
        task: taskWith(task, {
          phase: task.terminal === undefined ? 'running' : task.phase,
          approval: { queue: task.approval.queue },
        }),
        effects: approvalResolvedEffects(event, true),
      };
    },
    rejection:
      'Mismatched approvalId -> dropped (A11). The registry already resolved; this row only updates state and queues the next request.',
  },
  {
    id: 'A6',
    events: ['approval.decided'],
    phase: ['running', 'awaiting_approval'],
    when: (snapshot, event) =>
      snapshot.task?.approval.pending !== undefined
      && event.approvalId === snapshot.task.approval.pending.approvalId
      && event.decision === 'reject'
      && snapshot.task.approval.pending.kind === 'tool-authorization',
    apply: (snapshot, event) => {
      const task = taskOf(snapshot);
      return {
        runner: snapshot.runner,
        task: taskWith(task, {
          phase: 'running',
          approval: { queue: task.approval.queue },
        }),
        effects: approvalResolvedEffects(event, false),
      };
    },
    rejection: 'A tool-authorization rejection denies that call only; the turn continues.',
  },
  {
    id: 'A8',
    events: ['approval.decided'],
    phase: ['running', 'awaiting_approval'],
    when: (snapshot, event) =>
      snapshot.task?.approval.pending !== undefined
      && event.approvalId === snapshot.task.approval.pending.approvalId
      && event.decision === 'reject'
      && snapshot.task.approval.pending.kind === 'task-terminal'
      && (event.origin === 'eviction'
        || (event.origin === 'fail-closed'
          && !(event.reason ?? '').startsWith('approval timed out'))),
    apply: (snapshot, event) => {
      const task = taskOf(snapshot);
      return {
        runner: snapshot.runner,
        task: taskWith(task, {
          phase: 'running',
          approval: { queue: task.approval.queue },
        }),
        effects: approvalResolvedEffects(event, false),
      };
    },
    rejection:
      'A system resolution that never selected a terminal (unsendable sealed frame, withdrawal, registry eviction) denies the approval, clears pending and lets the turn continue. A deliberate reject and a timeout (which registers its plan) are A7 and terminalize.'
  },
  {
    id: 'A7',
    events: ['approval.decided'],
    phase: ['running', 'awaiting_approval'],
    when: (snapshot, event) =>
      snapshot.task?.approval.pending !== undefined
      && event.approvalId === snapshot.task.approval.pending.approvalId
      && event.decision === 'reject'
      && snapshot.task.approval.pending.kind === 'task-terminal',
    apply: (snapshot, event) => {
      const task = taskOf(snapshot);
      const terminal = selectTerminal(task, {
        kind: 'failed',
        cause: 'rejected',
        reason: event.reason ?? 'rejected',
        retryable: false,
      });
      return {
        runner: snapshot.runner,
        task: taskWith(task, {
          phase: 'terminalizing',
          approval: { queue: task.approval.queue },
          terminal,
          teardown: { ...task.teardown, batcher: 'stopped', hostContexts: 'revoked' },
        }),
        effects: [
          ...approvalResolvedEffects(event, false),
          ...terminalizeEffects({ token: terminal.token, aborted: true }),
        ],
      };
    },
    rejection:
      'Resolve promise/next before the terminal (current handleReject order). Already terminal/finalizing -> retry the existing attempt only, never a second terminal.',
  },
  {
    id: 'A9',
    events: ['approval.withdrawn'],
    phase: '*',
    when: (snapshot, event) =>
      snapshot.task !== undefined
      && event.requestId !== undefined
      && snapshot.task.approval.queue.some(entry => entry.requestId === event.requestId),
    apply: (snapshot, event) => {
      const task = taskOf(snapshot);
      return {
        runner: snapshot.runner,
        task: taskWith(task, {
          approval: {
            ...task.approval,
            queue: removeValue(task.approval.queue, entry => entry.requestId === event.requestId),
          },
        }),
        effects: [
          atom('resolve.approval_promise', {
            requestId: event.requestId,
            approved: false,
            reason: event.reason ?? WITHDRAWN_REASON,
          }),
        ],
      };
    },
    rejection: 'A queued withdrawal never dispatches and never sends a wire message.',
  },
  {
    id: 'A10',
    events: ['approval.withdrawn'],
    phase: '*',
    when: (snapshot, event) =>
      snapshot.task?.approval.pending !== undefined
      && event.requestId === snapshot.task.approval.pending.requestId,
    apply: (snapshot, event) => {
      const task = taskOf(snapshot);
      const pending = task.approval.pending;
      if (pending === undefined) throw new Error('approval pending missing');
      const reason = event.reason ?? WITHDRAWN_REASON;
      return {
        runner: snapshot.runner,
        task: taskWith(task, {
          phase: task.terminal === undefined ? 'running' : task.phase,
          approval: { queue: task.approval.queue },
        }),
        // A dispatched withdrawal settles the caller and the registry here.
        // The registry's own onResolve still dispatches `approval.decided`,
        // which now drops as stale: a withdrawal never selects a terminal (the
        // requesting runtime alone decides whether the turn ends), and a
        // finish() drain never re-selects one either.
        effects: [
          atom('resolve.approval', {
            approvalId: pending.approvalId,
            decision: 'reject',
            origin: 'fail-closed',
            approved: false,
            reason,
          }),
          atom('clear.timeout', { approvalId: pending.approvalId }),
          atom('send.approval_resolved', {
            approvalId: pending.approvalId,
            decision: 'reject',
            reason,
          }),
          atom('resolve.approval_promise', {
            approvalId: pending.approvalId,
            approved: false,
            reason,
          }),
          atom('dispatch.next_approval', {}, {
            completion: { type: 'approval.dispatch_next' },
          }),
        ],
      };
    },
    rejection:
      'Dispatched withdrawal settles the registry, the timeout and the caller fail-closed, then lets the FIFO head dispatch. It never revives the request or selects a terminal.',
  },
  {
    id: 'A11',
    events: ['approval.stale'],
    phase: '*',
    apply: (snapshot) => ({
      runner: snapshot.runner,
      task: snapshot.task,
      effects: [],
      disposition: 'dropped',
    }),
    rejection: 'Stale or mistargeted decisions are dropped; never revive or re-send.',
  },
];
