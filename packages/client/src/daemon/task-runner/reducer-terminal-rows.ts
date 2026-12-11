import {
  terminalTokenFor,
  type TerminalKind,
  type TransitionRow,
} from './state.js';
import {
  CLEANUP,
  addUniqueBounded,
  atom,
  barrier,
  bestEffort,
  declineCleanupEffects,
  declinedTask,
  removeValue,
  runnerWith,
  selectTerminal,
  taskOf,
  taskWith,
  terminalCompleteEffects,
  terminalizeEffects,
} from './reducer-helpers.js';

/** Terminal / finish rows (§7.5). */
export const TERMINAL_ROWS: readonly TransitionRow[] = [
  {
    id: 'T1',
    events: ['turn.ended'],
    phase: ['running'],
    when: (snapshot) =>
      snapshot.task !== undefined
      && snapshot.task.terminal === undefined
      && snapshot.task.completion === undefined
      && snapshot.task.offer.message?.required === true
      && !snapshot.task.message.accepted,
    apply: (snapshot, event) => {
      const task = taskOf(snapshot);
      return {
        runner: snapshot.runner,
        task: taskWith(task, {
          completion: {
            token: event.completionToken ?? terminalTokenFor(task.taskId, task.revision + 1),
            kind: 'complete',
            atMs: event.atMs,
          },
        }),
        effects: [],
      };
    },
    rejection:
      'A required Agent message not yet accepted gates completion: no terminal is selected until M1/M2 resolves it.',
  },
  {
    id: 'T1b',
    events: ['turn.ended'],
    phase: ['running'],
    when: (snapshot) =>
      snapshot.task !== undefined
      && snapshot.task.terminal === undefined
      && snapshot.task.completion === undefined
      && !(snapshot.task.offer.message?.required === true && !snapshot.task.message.accepted),
    apply: (snapshot, event) => {
      const task = taskOf(snapshot);
      const terminal = selectTerminal(task, {
        kind: 'complete',
        cause: 'complete',
        reason: event.reason,
        retryable: false,
      });
      return {
        runner: snapshot.runner,
        task: taskWith(task, {
          phase: 'terminalizing',
          terminal,
          teardown: { ...task.teardown, batcher: 'stopped', hostContexts: 'revoked' },
        }),
        effects: terminalCompleteEffects(terminal.token, false),
      };
    },
    rejection: 'A turn_end after cancel is dropped (T5); the first terminal wins.',
  },
  {
    id: 'T2',
    events: ['terminal.requested'],
    phase: ['running', 'awaiting_approval'],
    when: (snapshot, event) =>
      snapshot.task !== undefined
      && snapshot.task.claim.sent
      && snapshot.task.terminal === undefined
      && snapshot.task.completion === undefined
      && event.kind === 'complete',
    apply: (snapshot) => {
      const task = taskOf(snapshot);
      const terminal = selectTerminal(task, {
        kind: 'complete',
        cause: 'complete',
        retryable: false,
      });
      return {
        runner: snapshot.runner,
        task: taskWith(task, {
          phase: 'terminalizing',
          terminal,
          teardown: { ...task.teardown, batcher: 'stopped', hostContexts: 'revoked' },
        }),
        effects: terminalCompleteEffects(terminal.token, false),
      };
    },
    rejection:
      'An existing terminal drops on T5. A completion gate that is still open must be resolved through M1/M2 first.',
  },
  {
    id: 'T3',
    events: ['terminal.requested', 'runtime.run_failed', 'stream.ended', 'resource.exceeded'],
    phase: ['claimed', 'running', 'awaiting_approval'],
    when: (snapshot, event) =>
      snapshot.task !== undefined
      && snapshot.task.claim.sent
      && snapshot.task.terminal === undefined
      && event.kind !== 'complete'
      && event.kind !== 'declined',
    apply: (snapshot, event) => {
      const task = taskOf(snapshot);
      const kind: TerminalKind = event.kind === 'cancelled' ? 'cancelled' : 'failed';
      const terminal = selectTerminal(task, {
        kind,
        cause: kind,
        reason: event.reason,
        retryable: event.retryable ?? false,
      });
      return {
        runner: snapshot.runner,
        task: taskWith(task, {
          phase: 'terminalizing',
          terminal,
          teardown: { ...task.teardown, batcher: 'stopped', hostContexts: 'revoked' },
        }),
        effects: terminalizeEffects({ token: terminal.token, aborted: true }),
      };
    },
    rejection:
      'Complete vs failed/cancelled: the first event wins; the loser is dropped. A cancel reason may be empty (task.cancelled schema).',
  },
  {
    id: 'T4',
    events: ['terminal.requested'],
    phase: ['received', 'admitting', 'claiming'],
    when: (snapshot, event) =>
      snapshot.task !== undefined
      && !snapshot.task.claim.sent
      && event.kind !== 'complete',
    apply: (snapshot, event) => {
      const task = taskOf(snapshot);
      const declined = declinedTask(snapshot, event, task.admission.stage);
      return {
        runner: runnerWith(snapshot.runner, {
          pendingCancelled: removeValue(
            snapshot.runner.pendingCancelled,
            value => value.taskId === task.taskId,
          ),
        }),
        task: declined.task,
        effects: [
          atom('send.decline', {
            reason: declined.reason,
            retryable: declined.task.terminal?.retryable ?? event.retryable ?? false,
          }),
          atom('consume.pendingCancelled'),
          ...declineCleanupEffects(),
        ],
        reason: declined.reason,
      };
    },
    rejection:
      'Pre-claim terminal requests must decline (Offered -> Failed); task.fail/task.cancelled are invalid before the claim boundary.',
  },
  {
    id: 'T5',
    events: ['terminal.requested', 'turn.ended', 'runtime.run_failed', 'stream.ended', 'resource.exceeded'],
    phase: '*',
    when: (snapshot) => snapshot.task?.terminal !== undefined,
    apply: (snapshot) => ({
      runner: snapshot.runner,
      task: snapshot.task,
      effects: [],
      disposition: 'dropped',
    }),
    rejection:
      'first-terminal-wins: token/kind/reason/retryable never change; no second terminal is sent.',
  },
  {
    id: 'T6',
    events: ['terminal.evidence'],
    phase: ['terminalizing'],
    when: (snapshot, event) =>
      snapshot.task?.terminal !== undefined
      && event.token === snapshot.task.terminal.token
      && snapshot.task.terminal.evidence === 'none',
    apply: (snapshot, event) => {
      const task = taskOf(snapshot);
      const terminal = task.terminal;
      if (terminal === undefined) throw new Error('terminal missing');
      return {
        runner: snapshot.runner,
        task: taskWith(task, {
          terminal: {
            ...terminal,
            evidence: event.ok === true ? 'ok' : 'degraded',
            stage: 'evidence',
          },
        }),
        effects: [barrier('prepare.envelope', { token: terminal.token })],
      };
    },
    rejection:
      'Degraded evidence still continues the terminal. Retries stay inside the evidence effect (bounded 3 attempts).',
  },
  {
    id: 'T7',
    events: ['terminal.envelope_ready'],
    phase: ['terminalizing'],
    when: (snapshot, event) =>
      snapshot.task?.terminal !== undefined
      && event.token === snapshot.task.terminal.token
      && snapshot.task.terminal.evidence !== 'none'
      && snapshot.task.terminal.envelope === 'none',
    apply: (snapshot) => {
      const task = taskOf(snapshot);
      const terminal = task.terminal;
      if (terminal === undefined) throw new Error('terminal missing');
      return {
        runner: snapshot.runner,
        task: taskWith(task, {
          terminal: { ...terminal, envelope: 'ready', stage: 'envelope' },
        }),
        effects: [
          atom('send.terminal', { token: terminal.token }, {
            completion: { type: 'terminal.sent' },
          }),
        ],
      };
    },
    rejection: 'Envelope bytes are built once; a failed build is T8 and never reselects the terminal.',
  },
  {
    id: 'T8',
    events: ['terminal.envelope_failed'],
    phase: ['terminalizing'],
    when: (snapshot, event) =>
      snapshot.task?.terminal !== undefined
      && event.token === snapshot.task.terminal.token,
    apply: (snapshot) => ({
      runner: snapshot.runner,
      task: snapshot.task,
      effects: [],
      threw: true,
    }),
    rejection:
      'Keep the current throw and do not decline: terminal envelope build failures stay outside #1217 scope; the selected terminal is never replaced.',
  },
  {
    id: 'T9',
    events: ['terminal.sent'],
    phase: ['terminalizing'],
    when: (snapshot, event) =>
      snapshot.task?.terminal !== undefined
      && event.token === snapshot.task.terminal.token
      && snapshot.task.terminal.envelope === 'ready',
    apply: (snapshot) => {
      const task = taskOf(snapshot);
      const terminal = task.terminal;
      if (terminal === undefined) throw new Error('terminal missing');
      return {
        runner: runnerWith(snapshot.runner, {
          finished: addUniqueBounded(snapshot.runner.finished, task.taskId),
        }),
        task: taskWith(task, {
          phase: 'retiring',
          terminal: { ...terminal, stage: 'sent' },
          teardown: { ...task.teardown, close: 'pending' },
        }),
        effects: [
          barrier('await.close', { token: terminal.token, stage: 'close' }),
        ],
      };
    },
    rejection:
      'Terminal is sent before close; a duplicate terminal.sent drops.',
  },
  {
    id: 'T10',
    events: ['terminal.close'],
    phase: ['retiring'],
    when: (snapshot, event) =>
      snapshot.task?.terminal !== undefined
      && event.token === snapshot.task.terminal.token
      && snapshot.task.terminal.stage === 'sent'
      && event.ok === true,
    apply: (snapshot) => {
      const task = taskOf(snapshot);
      const terminal = task.terminal;
      if (terminal === undefined) throw new Error('terminal missing');
      return {
        runner: snapshot.runner,
        task: taskWith(task, {
          terminal: { ...terminal, stage: 'closed' },
          teardown: { ...task.teardown, close: 'settled', commit: 'pending' },
        }),
        effects: [barrier('await.terminal_commit', { token: terminal.token, stage: 'commit' })],
      };
    },
    rejection: 'A failed close is T11: report, retain ownership, retry via T14; never reselect.',
  },
  {
    id: 'T11',
    events: ['terminal.close'],
    phase: ['retiring'],
    when: (snapshot, event) =>
      snapshot.task?.terminal !== undefined
      && event.token === snapshot.task.terminal.token
      && event.ok === false,
    apply: (snapshot) => {
      const task = taskOf(snapshot);
      return {
        runner: snapshot.runner,
        task: taskWith(task, {
          teardown: { ...task.teardown, close: 'failed' },
        }),
        effects: [
          atom('report.disposalFailure', { stage: 'close' }),
        ],
      };
    },
    rejection:
      'Retain active/lease ownership and stay retiring; retry.finalization retries close only, never re-sends the terminal.',
  },
  {
    id: 'T12',
    events: ['terminal.commit'],
    phase: ['retiring'],
    when: (snapshot, event) =>
      snapshot.task?.terminal !== undefined
      && event.token === snapshot.task.terminal.token
      && snapshot.task.teardown.close === 'settled'
      && event.ok === true,
    apply: (snapshot) => {
      const task = taskOf(snapshot);
      const terminal = task.terminal;
      if (terminal === undefined) throw new Error('terminal missing');
      return {
        runner: snapshot.runner,
        task: taskWith(task, {
          terminal: { ...terminal, stage: 'committed' },
          teardown: { ...task.teardown, commit: 'ok' },
        }),
        effects: [
          bestEffort('publish.record'),
          bestEffort('snapshot.memory'),
          bestEffort('persist.handoff'),
          barrier('release.lease', { token: terminal.token }, { requires: CLEANUP }),
          barrier('release.pin', { token: terminal.token }, { requires: CLEANUP }),
          atom('delete.contexts', {}, { requires: CLEANUP }),
          atom('finish', { token: terminal.token }, {
            requires: CLEANUP,
            completion: { type: 'finish.completed' },
          }),
        ],
      };
    },
    rejection:
      'Commit failure is T13 and retains ownership. Scratch is released by close (session.close + scratch.release).',
  },
  {
    id: 'T13',
    events: ['terminal.commit'],
    phase: ['retiring'],
    when: (snapshot, event) =>
      snapshot.task?.terminal !== undefined
      && event.token === snapshot.task.terminal.token
      && event.ok === false,
    apply: (snapshot) => {
      const task = taskOf(snapshot);
      return {
        runner: snapshot.runner,
        task: taskWith(task, {
          teardown: { ...task.teardown, commit: 'failed' },
        }),
        effects: [
          atom('report.disposalFailure', { stage: 'commit' }),
        ],
      };
    },
    rejection: 'Retain ownership until shutdown/retry; a retry reuses the same committed bytes and token.',
  },
  {
    id: 'T14',
    events: ['retry.finalization'],
    phase: ['retiring'],
    when: (snapshot) =>
      snapshot.task?.teardown.close === 'failed' || snapshot.task?.teardown.commit === 'failed',
    apply: (snapshot) => {
      const task = taskOf(snapshot);
      const token = task.terminal?.token;
      const closeFailed = task.teardown.close === 'failed';
      return {
        runner: snapshot.runner,
        task: snapshot.task,
        effects: [
          barrier(closeFailed ? 'retry.close' : 'retry.commit', {
            ...(token === undefined ? {} : { token }),
            stage: closeFailed ? 'close' : 'commit',
          }),
        ],
      };
    },
    rejection:
      'Only the failed barrier is retried; the token and terminal selection stay unchanged.',
  },
  {
    id: 'T14a',
    events: ['retry.finalization'],
    phase: ['terminalizing'],
    when: (snapshot) =>
      snapshot.task?.terminal !== undefined
      && snapshot.task.terminal.evidence === 'none'
      && snapshot.task.terminal.stage === 'selected',
    apply: (snapshot) => {
      const task = taskOf(snapshot);
      const token = task.terminal?.token;
      return {
        runner: snapshot.runner,
        task: snapshot.task,
        effects: [
          barrier('persist.evidence', {
            ...(token === undefined ? {} : { token }),
            stage: 'evidence',
          }),
        ],
      };
    },
    rejection:
      'A terminal whose prepare barrier failed retries that same barrier; the token and selection never change.',
  },
  {
    id: 'T14b',
    events: ['retry.finalization'],
    phase: ['terminalizing'],
    when: (snapshot) =>
      snapshot.task?.terminal !== undefined
      && snapshot.task.terminal.evidence !== 'none'
      && snapshot.task.terminal.envelope === 'none',
    apply: (snapshot) => {
      const task = taskOf(snapshot);
      const token = task.terminal?.token;
      return {
        runner: snapshot.runner,
        task: snapshot.task,
        effects: [
          barrier('prepare.envelope', {
            ...(token === undefined ? {} : { token }),
            stage: 'envelope',
          }),
        ],
      };
    },
    rejection:
      'Already-persisted evidence is not rewritten; only the envelope build is re-emitted from the cached bytes.',
  },
  {
    id: 'T14c',
    events: ['retry.finalization'],
    phase: ['terminalizing'],
    when: (snapshot) =>
      snapshot.task?.terminal !== undefined
      && snapshot.task.terminal.envelope === 'ready'
      && snapshot.task.terminal.stage === 'envelope',
    apply: (snapshot) => {
      const task = taskOf(snapshot);
      const token = task.terminal?.token;
      return {
        runner: snapshot.runner,
        task: snapshot.task,
        effects: [
          atom('send.terminal', {
            ...(token === undefined ? {} : { token }),
          }, { completion: { type: 'terminal.sent' as const } }),
        ],
      };
    },
    rejection:
      'A synchronous sender failure retains the exact envelope; retry re-sends the same bytes, never rebuilding or reselecting.',
  },
  {
    id: 'T15',
    events: ['finish.completed'],
    phase: '*',
    when: (snapshot) => snapshot.task !== undefined,
    apply: (snapshot) => {
      const task = taskOf(snapshot);
      return {
        runner: runnerWith(snapshot.runner, {
          finished: addUniqueBounded(snapshot.runner.finished, task.taskId),
        }),
        effects: [],
      };
    },
    rejection:
      'Task entry is removed; later events for this id drop as finished and no further wire message may be sent.',
  },
];
